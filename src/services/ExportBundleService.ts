import { StorageService } from './StorageService';

async function sha256Hex(input: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
  return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');
}

export async function exportDatasetBundle(datasetId: string): Promise<{ blob: Blob; fileName: string; content: string }> {
  const [dataset, questions, snapshots] = await Promise.all([
    StorageService.getDataset(datasetId),
    StorageService.getQuestions(datasetId),
    StorageService.getSnapshots(datasetId),
  ]);
  if (!dataset) throw new Error('Dataset not found');

  const data = {
    dataset,
    questions,
  };
  const dataString = JSON.stringify(data);
  const integrity_hash = await sha256Hex(dataString);

  const bundle = {
    metadata: {
      dataset_id: dataset.id,
      exported_at: new Date().toISOString(),
      question_count: questions.length,
      snapshot_version: snapshots[0]?.version_number || 0,
      integrity_hash,
    },
    data,
  };

  const content = JSON.stringify(bundle, null, 2);
  const fileName = `${dataset.name.replace(/[^a-z0-9-_]/gi, '_').toLowerCase()}_${new Date().toISOString().split('T')[0]}.mcqsbundle`;
  return { blob: new Blob([content], { type: 'application/json' }), fileName, content };
}

export async function verifyBundle(content: string): Promise<{ valid: boolean; parsed?: any; error?: string }> {
  try {
    const parsed = JSON.parse(content);
    if (!parsed?.metadata?.integrity_hash || !parsed?.data) return { valid: false, error: 'Invalid bundle format' };
    const expected = parsed.metadata.integrity_hash;
    const actual = await sha256Hex(JSON.stringify(parsed.data));
    if (expected !== actual) return { valid: false, parsed, error: 'Integrity hash mismatch' };
    return { valid: true, parsed };
  } catch {
    return { valid: false, error: 'Bundle parse failed' };
  }
}
