/**
 * DriveJobService — Google Drive Pipeline Folder Operations
 * 
 * Uses Drive REST API v3 with `drive.file` scope for user-visible folders.
 * Separate from DriveSyncEngine which uses `drive.appdata` for backups.
 * 
 * Folder structure:
 *   mcq_pipeline/
 *     input/       — raw JSON files awaiting processing
 *     processing/  — files currently being processed
 *     completed/   — successfully processed files + results
 *     failed/      — files with unrecoverable errors + error reports
 */

const DRIVE_API = 'https://www.googleapis.com/drive/v3/files';
const DRIVE_UPLOAD = 'https://www.googleapis.com/upload/drive/v3/files';

const ROOT_FOLDER = 'mcq_pipeline';
const SUB_FOLDERS = ['input', 'processing', 'completed', 'failed'] as const;
export type PipelineDriveFolder = typeof SUB_FOLDERS[number];

export interface DriveFileInfo {
  id: string;
  name: string;
  size: number;
  createdTime: string;
  modifiedTime: string;
  mimeType: string;
}

interface FolderIds {
  root: string;
  input: string;
  processing: string;
  completed: string;
  failed: string;
}

export class DriveJobService {
  private token: string;
  private folderIds: FolderIds | null = null;
  private folderIdsCacheKey = 'pipeline_drive_folder_ids';

  constructor(token: string) {
    this.token = token;
    // Try to load cached folder IDs
    try {
      const cached = localStorage.getItem(this.folderIdsCacheKey);
      if (cached) this.folderIds = JSON.parse(cached);
    } catch { /* ignore */ }
  }

  // ── Core Drive helpers ──

  private async fetchDrive(url: string, options: RequestInit = {}): Promise<Response> {
    const headers = new Headers(options.headers);
    headers.set('Authorization', `Bearer ${this.token}`);
    const res = await fetch(url, { ...options, headers });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      if (res.status === 401 || res.status === 403) {
        throw new Error(`DRIVE_AUTH_ERROR: Drive API ${res.status} Unauthorized. Please reconnect.`);
      }
      throw new Error(`Drive API ${res.status}: ${text}`);
    }
    return res;
  }

  private async findFolder(name: string, parentId?: string): Promise<string | null> {
    const q = parentId
      ? `name='${name}' and '${parentId}' in parents and mimeType='application/vnd.google-apps.folder' and trashed=false`
      : `name='${name}' and mimeType='application/vnd.google-apps.folder' and trashed=false`;
    const url = new URL(DRIVE_API);
    url.searchParams.set('q', q);
    url.searchParams.set('fields', 'files(id)');
    url.searchParams.set('pageSize', '1');
    const res = await this.fetchDrive(url.toString());
    const data = await res.json();
    return data.files?.[0]?.id ?? null;
  }

  private async createFolder(name: string, parentId?: string): Promise<string> {
    const metadata: Record<string, any> = {
      name,
      mimeType: 'application/vnd.google-apps.folder',
    };
    if (parentId) metadata.parents = [parentId];
    const res = await this.fetchDrive(DRIVE_API, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(metadata),
    });
    const data = await res.json();
    return data.id;
  }

  // ── Public API ──

  /**
   * Ensures mcq_pipeline/{input,processing,completed,failed} folders exist.
   * Caches folder IDs in localStorage.
   */
  async ensureFolderStructure(): Promise<FolderIds> {
    if (this.folderIds) {
      // Validate root still exists
      try {
        await this.fetchDrive(`${DRIVE_API}/${this.folderIds.root}?fields=id`);
        return this.folderIds;
      } catch {
        this.folderIds = null;
        localStorage.removeItem(this.folderIdsCacheKey);
      }
    }

    // Find or create root
    let rootId = await this.findFolder(ROOT_FOLDER);
    if (!rootId) rootId = await this.createFolder(ROOT_FOLDER);

    // Find or create sub-folders
    const ids: Record<string, string> = { root: rootId };
    for (const sub of SUB_FOLDERS) {
      let subId = await this.findFolder(sub, rootId);
      if (!subId) subId = await this.createFolder(sub, rootId);
      ids[sub] = subId;
    }

    this.folderIds = ids as unknown as FolderIds;
    localStorage.setItem(this.folderIdsCacheKey, JSON.stringify(this.folderIds));
    return this.folderIds;
  }

  /**
   * Lists .json files in a given pipeline folder.
   */
  async listFiles(folder: PipelineDriveFolder): Promise<DriveFileInfo[]> {
    const folders = await this.ensureFolderStructure();
    const folderId = folders[folder];
    const q = `'${folderId}' in parents and mimeType='application/json' and trashed=false`;
    const url = new URL(DRIVE_API);
    url.searchParams.set('q', q);
    url.searchParams.set('fields', 'files(id,name,size,createdTime,modifiedTime,mimeType)');
    url.searchParams.set('orderBy', 'createdTime');
    url.searchParams.set('pageSize', '100');
    const res = await this.fetchDrive(url.toString());
    const data = await res.json();
    return (data.files || []).map((f: any) => ({
      id: f.id,
      name: f.name,
      size: parseInt(f.size || '0', 10),
      createdTime: f.createdTime,
      modifiedTime: f.modifiedTime,
      mimeType: f.mimeType,
    }));
  }

  /**
   * Scans the /input folder for new .json files.
   */
  async scanInputFolder(): Promise<DriveFileInfo[]> {
    return this.listFiles('input');
  }

  /**
   * Downloads and parses a JSON file from Drive.
   */
  async downloadFile(fileId: string): Promise<any[]> {
    const res = await this.fetchDrive(`${DRIVE_API}/${fileId}?alt=media`);
    const data = await res.json();
    if (!Array.isArray(data)) {
      throw new Error('File content is not a JSON array');
    }
    return data;
  }

  /**
   * Moves a file from one folder to another.
   */
  async moveFile(fileId: string, fromFolderId: string, toFolderId: string): Promise<void> {
    const url = `${DRIVE_API}/${fileId}?addParents=${toFolderId}&removeParents=${fromFolderId}`;
    await this.fetchDrive(url, { method: 'PATCH' });
  }

  /**
   * Moves a file between named pipeline folders.
   */
  async moveFileBetween(fileId: string, from: PipelineDriveFolder, to: PipelineDriveFolder): Promise<void> {
    const folders = await this.ensureFolderStructure();
    await this.moveFile(fileId, folders[from], folders[to]);
  }

  /**
   * Uploads a result file with partial upload protection:
   * 1. Upload as .tmp
   * 2. Rename to final name
   */
  async uploadResult(fileName: string, data: any[], folderId: string): Promise<string> {
    const baseName = fileName.replace(/\.json$/i, '');
    const tmpName = `${baseName}_processed.tmp`;
    const finalName = `${baseName}_processed.json`;

    // Upload as .tmp
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const metadata = { name: tmpName, parents: [folderId] };
    const form = new FormData();
    form.append('metadata', new Blob([JSON.stringify(metadata)], { type: 'application/json' }));
    form.append('file', blob);
    const res = await this.fetchDrive(`${DRIVE_UPLOAD}?uploadType=multipart`, {
      method: 'POST',
      body: form,
    });
    const uploaded = await res.json();

    // Rename to final name
    await this.fetchDrive(`${DRIVE_API}/${uploaded.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: finalName }),
    });

    return uploaded.id;
  }

  /**
   * Uploads result to /completed folder.
   */
  async uploadResultToCompleted(fileName: string, data: any[]): Promise<string> {
    const folders = await this.ensureFolderStructure();
    return this.uploadResult(fileName, data, folders.completed);
  }

  /**
   * Uploads an error report to /failed folder.
   */
  async uploadErrorReport(fileName: string, report: any): Promise<string> {
    const folders = await this.ensureFolderStructure();
    const baseName = fileName.replace(/\.json$/i, '');
    const errorName = `${baseName}_errors.json`;
    const blob = new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' });
    const metadata = { name: errorName, parents: [folders.failed] };
    const form = new FormData();
    form.append('metadata', new Blob([JSON.stringify(metadata)], { type: 'application/json' }));
    form.append('file', blob);
    const res = await this.fetchDrive(`${DRIVE_UPLOAD}?uploadType=multipart`, {
      method: 'POST',
      body: form,
    });
    const uploaded = await res.json();
    return uploaded.id;
  }

  /**
   * Uploads a JSON file to the /input folder.
   */
  async uploadToInput(fileName: string, data: any[]): Promise<string> {
    const folders = await this.ensureFolderStructure();
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const metadata = { name: fileName, parents: [folders.input] };
    const form = new FormData();
    form.append('metadata', new Blob([JSON.stringify(metadata)], { type: 'application/json' }));
    form.append('file', blob);
    const res = await this.fetchDrive(`${DRIVE_UPLOAD}?uploadType=multipart`, {
      method: 'POST',
      body: form,
    });
    const uploaded = await res.json();
    return uploaded.id;
  }

  /**
   * Delete a file from Drive permanently.
   */
  async deleteFile(fileId: string): Promise<void> {
    await this.fetchDrive(`${DRIVE_API}/${fileId}`, { method: 'DELETE' });
  }

  /**
   * Gets folder IDs (must call ensureFolderStructure first).
   */
  getFolderIds(): FolderIds | null {
    return this.folderIds;
  }
}
