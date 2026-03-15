import type { DatasetSnapshot } from '@/lib/types';

export interface ConflictResult {
  conflict: boolean;
  strategyOptions: Array<'keep_local' | 'keep_remote' | 'merge_preview'>;
  mergePreview?: {
    added: string[];
    removed: string[];
    modified: string[];
  };
}

interface SnapshotQuestion {
  id?: string;
  question_hash?: string;
  updated_at?: string;
}

function parseQuestions(snapshot: DatasetSnapshot): SnapshotQuestion[] {
  try {
    const raw = snapshot.snapshot_data.startsWith('raw:') ? snapshot.snapshot_data.slice(4) : snapshot.snapshot_data;
    const parsed = JSON.parse(raw) as { questions?: SnapshotQuestion[] };
    return (parsed.questions || []).filter(q => q.id);
  } catch {
    return [];
  }
}

export function detectConflict(localSnapshot: DatasetSnapshot, incomingSnapshot: DatasetSnapshot): ConflictResult {
  const sameDataset = localSnapshot.dataset_id === incomingSnapshot.dataset_id;
  const sameVersion = localSnapshot.version_number === incomingSnapshot.version_number;
  const differentHash = localSnapshot.content_hash !== incomingSnapshot.content_hash;

  if (!(sameDataset && sameVersion && differentHash)) {
    return { conflict: false, strategyOptions: ['keep_local', 'keep_remote', 'merge_preview'] };
  }

  const localQuestions = parseQuestions(localSnapshot);
  const remoteQuestions = parseQuestions(incomingSnapshot);

  const localMap = new Map(localQuestions.map(q => [q.id!, q]));
  const remoteMap = new Map(remoteQuestions.map(q => [q.id!, q]));

  const localIds = new Set(localMap.keys());
  const remoteIds = new Set(remoteMap.keys());

  const added = [...remoteIds].filter(id => !localIds.has(id));
  const removed = [...localIds].filter(id => !remoteIds.has(id));

  // Only mark as modified if content actually differs (by hash or updated_at)
  const modified = [...localIds].filter(id => {
    if (!remoteIds.has(id)) return false;
    const local = localMap.get(id)!;
    const remote = remoteMap.get(id)!;
    if (local.question_hash && remote.question_hash) {
      return local.question_hash !== remote.question_hash;
    }
    if (local.updated_at && remote.updated_at) {
      return local.updated_at !== remote.updated_at;
    }
    return true; // Can't determine — assume modified for safety
  });

  return {
    conflict: true,
    strategyOptions: ['keep_local', 'keep_remote', 'merge_preview'],
    mergePreview: { added, removed, modified },
  };
}
