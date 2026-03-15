import { v4 as uuid } from 'uuid';
import { CryptoService } from './CryptoService';
import { StorageService } from './StorageService';
import { detectConflict } from './ConflictResolverService';
import type { DatasetSnapshot } from '@/lib/types';

export interface EncryptedBackupFile {
  metadata: {
    dataset_id: string;
    snapshot_version: number;
    device_id: string;
    exported_at: string;
    integrity_hash: string;
  };
  encrypted_payload: string;
  encrypted_key: string;
  iv: string;
}

export const EncryptedBackupService = {
  async createEncryptedBackup(datasetId: string, passphrase?: string): Promise<{ blob: Blob; fileName: string }> {
    const device = await StorageService.ensureDeviceIdentity();
    const snapshot = await StorageService.createDatasetSnapshot(datasetId, `device:${device.id}`);
    const plain = snapshot.snapshot_data;
    const integrity_hash = await CryptoService.hashSHA256(plain);

    let wrapped: { encryptedPayloadB64: string; encryptedKeyB64: string; ivB64: string };
    if (passphrase) {
      const key = await CryptoService.deriveKeyFromPassphrase(passphrase);
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const cipher = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(plain));
      wrapped = {
        encryptedPayloadB64: CryptoService.toB64(new Uint8Array(cipher)),
        encryptedKeyB64: 'passphrase',
        ivB64: CryptoService.toB64(iv),
      };
    } else {
      const publicKey = await StorageService.getDevicePublicKey();
      if (!publicKey) throw new Error('Device public key not found');
      wrapped = await CryptoService.encryptData(plain, publicKey);
    }

    await StorageService.setSyncMetadata({
      dataset_id: datasetId,
      last_synced_at: Date.now(),
      last_snapshot_version: snapshot.version_number,
      last_device_id: device.id,
    });

    const payload: EncryptedBackupFile = {
      metadata: {
        dataset_id: datasetId,
        snapshot_version: snapshot.version_number,
        device_id: device.id,
        exported_at: new Date().toISOString(),
        integrity_hash,
      },
      encrypted_payload: wrapped.encryptedPayloadB64,
      encrypted_key: wrapped.encryptedKeyB64,
      iv: wrapped.ivB64,
    };

    const fileName = `dataset-${datasetId}-${new Date().toISOString().split('T')[0]}.mcqsbackup`;
    return { blob: new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' }), fileName };
  },

  async restoreEncryptedBackup(file: File, passphrase?: string): Promise<{ restoredDatasetId: string; conflict?: ReturnType<typeof detectConflict> }> {
    const text = await file.text();
    const parsed = JSON.parse(text) as EncryptedBackupFile;

    let plain = '';
    if (parsed.encrypted_key === 'passphrase') {
      if (!passphrase) throw new Error('Passphrase required');
      const key = await CryptoService.deriveKeyFromPassphrase(passphrase);
      const iv = CryptoService.fromB64(parsed.iv);
      const data = CryptoService.fromB64(parsed.encrypted_payload);
      const decrypted = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: new Uint8Array(iv) }, key, new Uint8Array(data));
      plain = new TextDecoder().decode(decrypted);
    } else {
      const privateKey = await StorageService.getDevicePrivateKey();
      if (!privateKey) throw new Error('Device private key unavailable');
      plain = await CryptoService.decryptData(
        new Uint8Array(CryptoService.fromB64(parsed.encrypted_payload)).buffer as ArrayBuffer,
        privateKey,
        new Uint8Array(CryptoService.fromB64(parsed.encrypted_key)).buffer as ArrayBuffer,
        CryptoService.fromB64(parsed.iv)
      );
    }

    const hash = await CryptoService.hashSHA256(plain);
    if (hash !== parsed.metadata.integrity_hash) throw new Error('Integrity check failed');

    const snapPayload = plain.startsWith('raw:') ? plain.slice(4) : plain;
    const snapParsed = JSON.parse(snapPayload) as { dataset: { name: string }; questions: any[] };

    const ds = await StorageService.createDataset(`${snapParsed.dataset.name} (Synced)`);
    const now = new Date().toISOString();
    const questions = (snapParsed.questions || []).map((q: any) => ({
      ...q,
      id: uuid(),
      dataset_id: ds.id,
      created_at: q.created_at || now,
      updated_at: q.updated_at || now,
      source_file: q.source_file || 'encrypted-backup',
      parser_version: q.parser_version || 'sync-restore',
      raw_block_text: q.raw_block_text || q.question || '',
      source_line_start: q.source_line_start || 0,
      source_line_end: q.source_line_end || 0,
      tags: q.tags || [],
      subject: q.subject || 'General',
      topic: q.topic || 'General',
      topics: q.topics || [],
      category: q.category || '',
      paper_info: q.paper_info || '',
      source_subject: q.source_subject || q.subject || '',
      difficulty: q.difficulty || 'medium',
    }));
    await StorageService.addQuestions(questions);
    const restoredSnapshot = await StorageService.createDatasetSnapshot(ds.id, 'encrypted-restore');

    const localLatest = (await StorageService.getSnapshots(ds.id))[0] as DatasetSnapshot | undefined;
    const conflict = localLatest ? detectConflict(localLatest, restoredSnapshot) : undefined;

    await StorageService.setSyncMetadata({
      dataset_id: ds.id,
      last_synced_at: Date.now(),
      last_snapshot_version: restoredSnapshot.version_number,
      last_device_id: parsed.metadata.device_id,
    });

    return { restoredDatasetId: ds.id, conflict };
  },
};
