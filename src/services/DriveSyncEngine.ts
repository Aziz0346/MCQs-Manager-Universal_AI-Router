/* eslint-disable @typescript-eslint/no-explicit-any */
import { getDB } from '@/lib/db';
import type { Dataset, Question, ContentArtifact, AppSetting, AIProviderInstance, AIProviderKey } from '@/lib/types';
import { StorageService } from './StorageService';

/**
 * DriveSyncEngine handles exporting the local IndexedDB to granular JSON files
 * and pushing them to the Google Drive `appDataFolder`.
 */
export class DriveSyncEngine {
  private accessToken: string;
  private isSyncing = false;

  constructor(accessToken: string) {
    this.accessToken = accessToken;
  }

  private async fetchDrive(url: string, options: RequestInit = {}): Promise<Response> {
    const headers = new Headers(options.headers);
    headers.set('Authorization', `Bearer ${this.accessToken}`);
    
    const res = await fetch(url, { ...options, headers });
    if (!res.ok) {
        throw new Error(`Drive API Error: ${res.status} ${res.statusText}`);
    }
    return res;
  }

  private async findFileByName(filename: string): Promise<string | null> {
    const url = new URL('https://www.googleapis.com/drive/v3/files');
    url.searchParams.append('spaces', 'appDataFolder');
    url.searchParams.append('q', `name='${filename}'`);
    url.searchParams.append('fields', 'files(id, name)');

    const res = await this.fetchDrive(url.toString());
    const data = await res.json();
    if (data.files && data.files.length > 0) {
      return data.files[0].id;
    }
    return null;
  }

  private async uploadFile(filename: string, content: Blob): Promise<void> {
    const existingId = await this.findFileByName(filename);

    const metadata = {
      name: filename,
      parents: existingId ? undefined : ['appDataFolder']
    };

    const form = new FormData();
    form.append('metadata', new Blob([JSON.stringify(metadata)], { type: 'application/json' }));
    form.append('file', content);

    const url = existingId 
      ? `https://www.googleapis.com/upload/drive/v3/files/${existingId}?uploadType=multipart`
      : 'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart';

    const res = await this.fetchDrive(url, {
      method: existingId ? 'PATCH' : 'POST',
      body: form
    });
    
    await res.json();
  }

  private mergeItems(localItems: Record<string, any>[], cloudItems: Record<string, any>[], keyField: string, updatedField?: string): { merged: Record<string, any>[], toLocal: Record<string, any>[] } {
    const localMap = new Map(localItems.map(item => [item[keyField] as string, item]));
    const merged: Record<string, any>[] = [];
    const toLocal: Record<string, any>[] = [];

    for (const cloudItem of cloudItems) {
      const key = cloudItem[keyField];
      const localItem = localMap.get(key);
      
      if (!localItem) {
        merged.push(cloudItem);
        toLocal.push(cloudItem);
      } else {
        if (updatedField && cloudItem[updatedField] && localItem[updatedField]) {
          const cloudTime = new Date(cloudItem[updatedField]).getTime();
          const localTime = new Date(localItem[updatedField]).getTime();
          if (cloudTime > localTime) {
            merged.push(cloudItem);
            toLocal.push(cloudItem);
          } else {
            merged.push(localItem);
          }
        } else {
          // Without an update timestamp, local wins
          merged.push(localItem);
        }
        localMap.delete(key);
      }
    }

    for (const localItem of localMap.values()) {
      merged.push(localItem);
    }

    return { merged, toLocal };
  }

  /**
   * Performs a 2-way sync (Last-Write-Wins merge) instead of blindly overwriting.
   */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  async pushLocalToDrive(onProgress?: (msg: string) => void): Promise<void> {
    if (this.isSyncing) return;
    this.isSyncing = true;
    
    try {
      const db = await getDB();
      
      onProgress?.('Fetching cloud state for merge...');
      const url = new URL('https://www.googleapis.com/drive/v3/files');
      url.searchParams.append('spaces', 'appDataFolder');
      url.searchParams.append('fields', 'files(id, name)');
      
      const res = await this.fetchDrive(url.toString());
      const data = await res.json();
      const files = data.files || [];
      const fileIdMap = new Map<string, string>(files.map((f: Record<string, any>) => [f.name, f.id]));

      const backupData: Record<string, { merged: Record<string, any>[], toLocal: Record<string, any>[], storeName: string }> = {};

      const collections = [
        { name: 'datasets.json', store: 'datasets', key: 'id', updated: undefined },
        { name: 'questions.json', store: 'questions', key: 'id', updated: 'updated_at' },
        { name: 'artifacts.json', store: 'contentArtifacts', key: 'id', updated: 'updated_at' }
      ];

      for (const col of collections) {
        onProgress?.(`Merging ${col.name}...`);
        const storeName = col.store as 'datasets' | 'questions' | 'contentArtifacts';
        const localItems = await db.getAll(storeName);
        let cloudItems: Record<string, any>[] = [];
        if (fileIdMap.has(col.name)) {
          const cloudData = await this.downloadFile(fileIdMap.get(col.name)!);
          cloudItems = Array.isArray(cloudData) ? cloudData : [];
        }
        backupData[col.name] = { ...this.mergeItems(localItems, cloudItems, col.key, col.updated), storeName: col.store };
      }

      // Settings is a special composite file
      onProgress?.(`Merging settings.json...`);
      const localSettings = await db.getAll('appSettings');
      const localProviders = await db.getAll('aiProviderInstances');
      const localKeys = await db.getAll('aiProviderKeys');
      
      let cloudSettingsList: Record<string, any>[] = [], cloudProviders: Record<string, any>[] = [], cloudKeys: Record<string, any>[] = [];
      if (fileIdMap.has('settings.json')) {
        const cData = (await this.downloadFile(fileIdMap.get('settings.json')!)) as any;
        cloudSettingsList = cData.settings || [];
        cloudProviders = cData.providers || [];
        cloudKeys = cData.keys || [];
      }

      const mSettings = this.mergeItems(localSettings, cloudSettingsList, 'key');
      const mProviders = this.mergeItems(localProviders, cloudProviders, 'id');
      const mKeys = this.mergeItems(localKeys, cloudKeys, 'id');

      // 1. Upload Merged Data
      const finalBlobs: Record<string, Blob> = {
        'datasets.json': new Blob([JSON.stringify(backupData['datasets.json'].merged, null, 2)], { type: 'application/json' }),
        'questions.json': new Blob([JSON.stringify(backupData['questions.json'].merged, null, 2)], { type: 'application/json' }),
        'artifacts.json': new Blob([JSON.stringify(backupData['artifacts.json'].merged, null, 2)], { type: 'application/json' }),
        'settings.json': new Blob([JSON.stringify({ 
          settings: mSettings.merged, 
          providers: mProviders.merged, 
          keys: mKeys.merged 
        }, null, 2)], { type: 'application/json' })
      };

      const fileKeys = Object.keys(finalBlobs);
      for (let i = 0; i < fileKeys.length; i++) {
        const file = fileKeys[i];
        onProgress?.(`Uploading merged ${file} (${i+1}/${fileKeys.length})...`);
        await this.uploadFile(file, finalBlobs[file]);
      }

      // 2. Write cloud-inherited items back to local IndexedDB to finalize merge
      onProgress?.('Applying remote updates locally...');
      const tx = db.transaction(['datasets', 'questions', 'contentArtifacts', 'appSettings', 'aiProviderInstances', 'aiProviderKeys'], 'readwrite');
      
      for (const col of collections) {
        const storeName = col.store as 'datasets' | 'questions' | 'contentArtifacts';
        for (const item of backupData[col.name].toLocal) await tx.objectStore(storeName).put(item as any);
      }
      for (const s of mSettings.toLocal) await tx.objectStore('appSettings').put(s as AppSetting);
      for (const p of mProviders.toLocal) await tx.objectStore('aiProviderInstances').put(p as AIProviderInstance);
      for (const k of mKeys.toLocal) await tx.objectStore('aiProviderKeys').put(k as AIProviderKey);

      await tx.done;
      onProgress?.('2-Way Sync completed successfully!');
    } catch (err: unknown) {
      if (err instanceof Error) {
        onProgress?.(`Sync failed: ${err.message}`);
      } else {
        onProgress?.(`Sync failed: String(err)`);
      }
      throw err;
    } finally {
      this.isSyncing = false;
    }
  }

  /**
   * Downloads a file from appDataFolder
   */
  private async downloadFile(fileId: string): Promise<Record<string, unknown> | unknown[]> {
    const res = await this.fetchDrive(`https://www.googleapis.com/drive/v3/files/${fileId}?alt=media`);
    return await res.json();
  }

  /**
   * Performs an emergency restore from Drive to Local (replacing local data).
   */
  async pullDriveToLocal(onProgress?: (msg: string) => void): Promise<void> {
    if (this.isSyncing) return;
    this.isSyncing = true;
    
    try {
      onProgress?.('Fetching snapshot list from Drive...');
      const url = new URL('https://www.googleapis.com/drive/v3/files');
      url.searchParams.append('spaces', 'appDataFolder');
      url.searchParams.append('fields', 'files(id, name)');
      
      const res = await this.fetchDrive(url.toString());
      const data = await res.json();
      const files = data.files || [];
      
      if (files.length === 0) {
        onProgress?.('No backups found in Google Drive.');
        return;
      }

      const db = await getDB();
      const tx = db.transaction([
        'datasets', 'questions', 'contentArtifacts', 
        'appSettings', 'aiProviderInstances', 'aiProviderKeys'
      ], 'readwrite');

      for (let i = 0; i < files.length; i++) {
        const file = files[i];
        onProgress?.(`Downloading and restoring ${file.name} (${i+1}/${files.length})...`);
        const content = await this.downloadFile(file.id);
        
        if (file.name === 'datasets.json') {
          for (const ds of (content as unknown[])) await tx.objectStore('datasets').put(ds as Dataset);
        } else if (file.name === 'questions.json') {
          for (const q of (content as unknown[])) await tx.objectStore('questions').put(q as Question);
        } else if (file.name === 'artifacts.json') {
          for (const art of (content as unknown[])) await tx.objectStore('contentArtifacts').put(art as ContentArtifact);
        } else if (file.name === 'settings.json') {
          const typedContent = content as { settings?: unknown[], providers?: unknown[], keys?: unknown[] };
          if (typedContent.settings) {
            for (const s of typedContent.settings) await tx.objectStore('appSettings').put(s as AppSetting);
          }
          if (typedContent.providers) {
            for (const p of typedContent.providers) await tx.objectStore('aiProviderInstances').put(p as AIProviderInstance);
          }
          if (typedContent.keys) {
            for (const k of typedContent.keys) await tx.objectStore('aiProviderKeys').put(k as AIProviderKey);
          }
        }
      }

      await tx.done;
      onProgress?.('Restore completed successfully!');
    } catch (err: unknown) {
      if (err instanceof Error) {
        onProgress?.(`Restore failed: ${err.message}`);
      } else {
        onProgress?.(`Restore failed: String(err)`);
      }
      throw err;
    } finally {
      this.isSyncing = false;
    }
  }
}
