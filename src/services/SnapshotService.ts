import { StorageService } from './StorageService';

export async function exportDatasetSnapshot(datasetId: string): Promise<string> {
  const [dataset, questions] = await Promise.all([
    StorageService.getDataset(datasetId),
    StorageService.getQuestions(datasetId),
  ]);

  if (!dataset) throw new Error('Dataset not found');

  const summary = {
    totalQuestions: questions.length,
    duplicates: questions.filter(q => q.duplicate_group_id).length,
    flagged: questions.filter(q => q.status === 'flagged').length,
    complete: questions.filter(q => q.status === 'complete').length,
  };

  const payload = {
    version: 'phase5-snapshot-v1',
    exported_at: new Date().toISOString(),
    dataset,
    questions: questions.map(q => ({
      ...q,
      integrity_flags: q.integrity_flags || [],
      duplicate_group_id: q.duplicate_group_id || null,
    })),
    summary,
  };

  return JSON.stringify(payload, null, 2);
}
