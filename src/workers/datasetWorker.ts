import { getDB } from '../lib/db';

self.onmessage = async (e: MessageEvent) => {
  const { type, datasetId, messageId } = e.data;
  if (!datasetId || !type) return;

  try {
    if (type === 'CALCULATE_HEALTH_SCORE') {
      const db = await getDB();
      const questions = await db.getAllFromIndex('questions', 'by-dataset', datasetId);
      if (questions.length === 0) {
        const ds = await db.get('datasets', datasetId);
        if (ds) { ds.health_score = 100; await db.put('datasets', ds); }
        self.postMessage({ success: true, type, datasetId, score: 100, messageId });
        return;
      }
      const completeCount = questions.filter((q: any) => q.status === 'complete').length;
      const score = Math.round((completeCount / questions.length) * 100);
      const ds = await db.get('datasets', datasetId);
      if (ds) { ds.health_score = score; await db.put('datasets', ds); }
      self.postMessage({ success: true, type, datasetId, score, messageId });
    } else if (type === 'CALCULATE_SUMMARY') {
      const db = await getDB();
      const [total, complete, incomplete, flagged] = await Promise.all([
        db.countFromIndex('questions', 'by-dataset', datasetId),
        db.countFromIndex('questions', 'by-dataset-status', [datasetId, 'complete']),
        db.countFromIndex('questions', 'by-dataset-status', [datasetId, 'incomplete']),
        db.countFromIndex('questions', 'by-dataset-status', [datasetId, 'flagged']),
      ]);

      let duplicateCount = 0;
      let nearDuplicateCount = 0;
      const qStore = db.transaction('questions', 'readonly').objectStore('questions').index('by-dataset');
      let cursor = await qStore.openCursor(datasetId);
      while (cursor) {
        const q = cursor.value;
        if (q.duplicate_group_id) duplicateCount++;
        if (q.near_duplicate_score != null && q.near_duplicate_score > 0) nearDuplicateCount++;
        cursor = await cursor.continue();
      }

      const ds = await db.get('datasets', datasetId);
      if (ds) {
        ds.summary = {
          total_questions: total,
          complete_count: complete,
          flagged_count: flagged,
          incomplete_count: incomplete,
          duplicate_count: duplicateCount,
          near_duplicate_count: nearDuplicateCount,
          last_integrity_scan_at: new Date().toISOString(),
        };
        await db.put('datasets', ds);
      }
      self.postMessage({ success: true, type, datasetId, messageId });
    }
  } catch (error) {
    self.postMessage({ success: false, type, datasetId, error: String(error), messageId });
  }
};
