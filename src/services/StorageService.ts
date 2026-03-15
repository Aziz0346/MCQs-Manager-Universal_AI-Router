import { getDB } from '@/lib/db';
import type {
  Dataset, Question, QuestionSummary, ImportLog, ActivityLog, ActionType, Exam, ExamResult,
  ContentArtifact, ContentArtifactVersion, AIProviderInstance, AIProviderKey, AIJob, AIJobFeedback, BackgroundTask, DatasetSnapshot,
} from '@/lib/types';
import { v4 as uuid } from 'uuid';
import DatasetWorker from '@/workers/datasetWorker?worker';

let datasetWorkerInstance: Worker | null = null;
let msgIdCounter = 0;
const pendingResolvers = new Map<number, { resolve: Function, reject: Function }>();

function getDatasetWorker() {
  if (!datasetWorkerInstance) {
    datasetWorkerInstance = new DatasetWorker();
    datasetWorkerInstance.onmessage = (e) => {
      const { messageId, error, ...data } = e.data;
      const resolver = pendingResolvers.get(messageId);
      if (resolver) {
        if (error) resolver.reject(new Error(error));
        else resolver.resolve(data);
        pendingResolvers.delete(messageId);
      }
    };
    // Reject all pending tasks if the worker crashes
    datasetWorkerInstance.onerror = (err) => {
      console.error('[DatasetWorker] crashed:', err);
      for (const [id, resolver] of pendingResolvers) {
        resolver.reject(new Error('Worker crashed: ' + err.message));
        pendingResolvers.delete(id);
      }
      datasetWorkerInstance = null; // Allow re-creation on next task
    };
    // Clean up the worker when the page unloads
    window.addEventListener('beforeunload', () => {
      datasetWorkerInstance?.terminate();
      datasetWorkerInstance = null;
    }, { once: true });
  }
  return datasetWorkerInstance;
}

function runWorkerTask(type: string, datasetId: string): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const worker = getDatasetWorker();
    const messageId = ++msgIdCounter;
    
    const timeout = setTimeout(() => {
      if (pendingResolvers.has(messageId)) {
        pendingResolvers.delete(messageId);
        reject(new Error(`Worker task ${type} timed out after 30s`));
      }
    }, 30000);

    pendingResolvers.set(messageId, { 
      resolve: (data: any) => {
        clearTimeout(timeout);
        resolve(data);
      }, 
      reject: (err: any) => {
        clearTimeout(timeout);
        reject(err);
      } 
    });
    worker.postMessage({ type, datasetId, messageId });
  });
}

/** Project a full Question to a lightweight QuestionSummary */


async function sha256Hex(input: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
  return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');
}

async function compressString(input: string): Promise<string> {
  if (typeof CompressionStream === 'undefined') return `raw:${input}`;
  const cs = new CompressionStream('gzip');
  const writer = cs.writable.getWriter();
  writer.write(new TextEncoder().encode(input));
  writer.close();
  const compressed = await new Response(cs.readable).arrayBuffer();
  const b64 = btoa(String.fromCharCode(...new Uint8Array(compressed)));
  return `gzip:${b64}`;
}

async function decompressString(input: string): Promise<string> {
  if (input.startsWith('raw:')) return input.slice(4);
  if (input.startsWith('gzip:') && typeof DecompressionStream !== 'undefined') {
    const b64 = input.slice(5);
    const bytes = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
    const ds = new DecompressionStream('gzip');
    const writer = ds.writable.getWriter();
    writer.write(bytes);
    writer.close();
    return await new Response(ds.readable).text();
  }
  return input;
}

function toSummary(q: Question): QuestionSummary {
  return {
    id: q.id,
    dataset_id: q.dataset_id,
    question: q.question,
    subject: q.subject,
    topic: q.topic,
    topics: q.topics,
    category: q.category,
    paper_info: q.paper_info,
    source_subject: q.source_subject,
    difficulty: q.difficulty,
    status: q.status,
    integrity_score: q.integrity_score,
    updated_at: q.updated_at,
    created_at: q.created_at,
    source_file: q.source_file,
    correct_option: q.correct_option,
    tags: q.tags,
    stem_hash: q.stem_hash,
    integrity_flags: q.integrity_flags,
    duplicate_group_id: q.duplicate_group_id,
    near_duplicate_score: q.near_duplicate_score,
    exam_usage_count: q.exam_usage_count,
    categorization_confidence: q.categorization_confidence,
    classification_method: q.classification_method,
    source_type: q.source_type,
    generation_method: q.generation_method,
  };
}

export interface BackupSnapshotV1 {
  backup_version: '1.0';
  app: 'MCQsMind';
  exported_at: string;
  db_version: number;
  stores: Record<string, unknown[]>;
}

export const StorageService = {
  // ── Datasets ──
  async getDatasets(): Promise<Dataset[]> {
    const db = await getDB();
    const all = await db.getAll('datasets');
    return all.sort((a, b) => b.created_at.localeCompare(a.created_at));
  },

  async getDataset(id: string): Promise<Dataset | undefined> {
    const db = await getDB();
    return db.get('datasets', id);
  },

  async createDataset(name: string): Promise<Dataset> {
    const db = await getDB();
    const dataset: Dataset = {
      id: uuid(),
      name,
      created_at: new Date().toISOString(),
      health_score: 100,
    };
    await db.add('datasets', dataset);
    return dataset;
  },

  async renameDataset(id: string, name: string): Promise<void> {
    const db = await getDB();
    const ds = await db.get('datasets', id);
    if (ds) {
      const institutional = await this.isInstitutionalModeEnabled();
      if (institutional) await this.createDatasetSnapshot(id, 'system-rename');
      ds.name = name;
      await db.put('datasets', ds);
    }
  },

  async updateDatasetMeta(id: string, updates: Partial<Dataset>): Promise<void> {
    const db = await getDB();
    const ds = await db.get('datasets', id);
    if (ds) {
      Object.assign(ds, updates);
      await db.put('datasets', ds);
    }
  },

  async deleteDataset(id: string): Promise<void> {
    const db = await getDB();
    const tx = db.transaction(
      ['datasets', 'questions', 'importLogs', 'activityLogs', 'exams', 'examResults', 'contentArtifacts', 'contentArtifactVersions'],
      'readwrite'
    );

    const qIndex = tx.objectStore('questions').index('by-dataset');
    let qCursor = await qIndex.openCursor(id);
    while (qCursor) {
      await qCursor.delete();
      qCursor = await qCursor.continue();
    }

    const ilIndex = tx.objectStore('importLogs').index('by-dataset');
    let ilCursor = await ilIndex.openCursor(id);
    while (ilCursor) {
      await ilCursor.delete();
      ilCursor = await ilCursor.continue();
    }

    const alIndex = tx.objectStore('activityLogs').index('by-dataset');
    let alCursor = await alIndex.openCursor(id);
    while (alCursor) {
      await alCursor.delete();
      alCursor = await alCursor.continue();
    }

    const exIndex = tx.objectStore('exams').index('by-dataset');
    let exCursor = await exIndex.openCursor(id);
    while (exCursor) {
      await exCursor.delete();
      exCursor = await exCursor.continue();
    }

    const erIndex = tx.objectStore('examResults').index('by-dataset');
    let erCursor = await erIndex.openCursor(id);
    while (erCursor) {
      await erCursor.delete();
      erCursor = await erCursor.continue();
    }

    // Phase 3: clean up content artifacts and their versions
    const caIndex = tx.objectStore('contentArtifacts').index('by-dataset');
    let caCursor = await caIndex.openCursor(id);
    const artifactIds: string[] = [];
    while (caCursor) {
      artifactIds.push(caCursor.value.id);
      await caCursor.delete();
      caCursor = await caCursor.continue();
    }
    // Delete versions for those artifacts
    for (const artId of artifactIds) {
      const vIndex = tx.objectStore('contentArtifactVersions').index('by-artifact');
      let vCursor = await vIndex.openCursor(artId);
      while (vCursor) {
        await vCursor.delete();
        vCursor = await vCursor.continue();
      }
    }

    await tx.objectStore('datasets').delete(id);
    await tx.done;
  },

  async getDatasetQuestionCount(id: string): Promise<number> {
    const db = await getDB();
    return db.countFromIndex('questions', 'by-dataset', id);
  },

  async updateDatasetHealthScore(datasetId: string): Promise<number> {
    const res = await runWorkerTask('CALCULATE_HEALTH_SCORE', datasetId);
    return (res.score as number) || 100;
  },

  /**
   * Update dataset summary projection via web worker to avoid blocking main thread.
   */
  async updateDatasetSummary(datasetId: string): Promise<void> {
    await runWorkerTask('CALCULATE_SUMMARY', datasetId);
  },

  // ── Questions ──
  async getQuestions(datasetId: string): Promise<Question[]> {
    const db = await getDB();
    return db.getAllFromIndex('questions', 'by-dataset', datasetId);
  },

  async getQuestionsCreatedInRange(datasetId: string, startIso: string, endIso: string): Promise<Question[]> {
    const db = await getDB();
    const tx = db.transaction('questions', 'readonly');
    const index = tx.objectStore('questions').index('by-dataset');
    const results: Question[] = [];
    let cursor = await index.openCursor(datasetId);
    while (cursor) {
      const createdAt = cursor.value.created_at;
      if (createdAt >= startIso && createdAt <= endIso) results.push(cursor.value);
      cursor = await cursor.continue();
    }
    return results;
  },

  async getQuestionsCreatedInRangeAcrossDatasets(startIso: string, endIso: string): Promise<Question[]> {
    const db = await getDB();
    const tx = db.transaction('questions', 'readonly');
    const store = tx.objectStore('questions');
    const results: Question[] = [];
    let cursor = await store.openCursor();
    while (cursor) {
      const createdAt = cursor.value.created_at;
      if (createdAt >= startIso && createdAt <= endIso) results.push(cursor.value);
      cursor = await cursor.continue();
    }
    return results;
  },

  async getQuestionsChunked(
    datasetId: string,
    batchSize: number,
    onBatch: (loaded: Question[], totalLoaded: number) => void
  ): Promise<Question[]> {
    const db = await getDB();
    const tx = db.transaction('questions', 'readonly');
    const index = tx.objectStore('questions').index('by-dataset');
    let cursor = await index.openCursor(datasetId);
    const allResults: Question[] = [];
    let batch: Question[] = [];

    while (cursor) {
      const q = cursor.value as Question;
      allResults.push(q);
      batch.push(q);

      if (batch.length >= batchSize) {
        onBatch(batch, allResults.length);
        batch = [];
      }
      cursor = await cursor.continue();
    }

    if (batch.length > 0) {
      onBatch(batch, allResults.length);
    }

    await tx.done;
    return allResults;
  },

  async processQuestionsInBatches(
    datasetId: string,
    batchSize: number,
    onBatch: (batch: Question[], processedCount: number) => void | Promise<void>
  ): Promise<void> {
    const db = await getDB();
    const tx = db.transaction('questions', 'readonly');
    const index = tx.objectStore('questions').index('by-dataset');

    let cursor = await index.openCursor(datasetId);
    let processed = 0;
    let batch: Question[] = [];

    while (cursor) {
      batch.push(cursor.value as Question);
      processed++;

      if (batch.length >= batchSize) {
        await onBatch(batch, processed);
        batch = [];
      }

      cursor = await cursor.continue();
    }

    if (batch.length > 0) {
      await onBatch(batch, processed);
    }

    await tx.done;
  },

  async getQuestionSummariesChunked(
    datasetId: string,
    batchSize: number,
    onBatch: (totalLoaded: number) => void
  ): Promise<QuestionSummary[]> {
    const db = await getDB();
    const all = await db.getAllFromIndex('questions', 'by-dataset', datasetId);

    const summaries: QuestionSummary[] = new Array(all.length);
    for (let i = 0; i < all.length; i += batchSize) {
      const end = Math.min(i + batchSize, all.length);
      for (let j = i; j < end; j++) {
        summaries[j] = toSummary(all[j]);
      }
      onBatch(end);
      await new Promise(resolve => setTimeout(resolve, 0));
    }
    return summaries;
  },

  async getQuestion(id: string): Promise<Question | undefined> {
    const db = await getDB();
    return db.get('questions', id);
  },

  async addQuestions(questions: Question[]): Promise<void> {
    const db = await getDB();
    const tx = db.transaction('questions', 'readwrite');
    for (const q of questions) {
      await tx.store.add(q);
    }
    await tx.done;
  },

  async updateQuestion(id: string, updates: Partial<Question>): Promise<void> {
    const db = await getDB();
    const q = await db.get('questions', id);
    if (q) {
      Object.assign(q, updates, { updated_at: new Date().toISOString() });
      await db.put('questions', q);
    }
  },

  async deleteQuestions(ids: string[]): Promise<void> {
    const db = await getDB();
    const tx = db.transaction('questions', 'readwrite');
    for (const id of ids) {
      await tx.store.delete(id);
    }
    await tx.done;
  },

  async getQuestionsByStatus(datasetId: string, status: string): Promise<Question[]> {
    const db = await getDB();
    return db.getAllFromIndex('questions', 'by-dataset-status', [datasetId, status]);
  },

  async getQuestionStats(datasetId: string) {
    const db = await getDB();
    const all = await db.getAllFromIndex('questions', 'by-dataset', datasetId);
    return {
      total: all.length,
      complete: all.filter(q => q.status === 'complete').length,
      incomplete: all.filter(q => q.status === 'incomplete').length,
      flagged: all.filter(q => q.status === 'flagged').length,
    };
  },

  async getQuestionStatsEfficient(datasetId: string) {
    const db = await getDB();
    const [total, complete, incomplete, flagged] = await Promise.all([
      db.countFromIndex('questions', 'by-dataset', datasetId),
      db.countFromIndex('questions', 'by-dataset-status', [datasetId, 'complete']),
      db.countFromIndex('questions', 'by-dataset-status', [datasetId, 'incomplete']),
      db.countFromIndex('questions', 'by-dataset-status', [datasetId, 'flagged']),
    ]);
    return { total, complete, incomplete, flagged };
  },

  async updateQuestionsBatch(updates: { id: string; changes: Partial<Question> }[]): Promise<void> {
    const db = await getDB();
    const tx = db.transaction('questions', 'readwrite');
    for (const { id, changes } of updates) {
      const q = await tx.store.get(id);
      if (q) {
        Object.assign(q, changes, { updated_at: new Date().toISOString() });
        await tx.store.put(q);
      }
    }
    await tx.done;
  },

  async getQuestionsForRecalc(datasetId: string): Promise<Partial<Question>[]> {
    const db = await getDB();
    const all = await db.getAllFromIndex('questions', 'by-dataset', datasetId);
    return all.map(q => ({
      id: q.id,
      dataset_id: q.dataset_id,
      question: q.question,
      option_a: q.option_a,
      option_b: q.option_b,
      option_c: q.option_c,
      option_d: q.option_d,
      correct_option: q.correct_option,
      explanation: q.explanation,
      subject: q.subject,
      status: q.status,
      integrity_score: q.integrity_score,
      question_hash: q.question_hash,
      stem_hash: q.stem_hash,
      options_hash: q.options_hash,
      duplicate_group_id: q.duplicate_group_id,
      integrity_flags: q.integrity_flags,
    }));
  },

  /**
   * Load only hash projections for duplicate detection (minimal memory).
   */
  async getQuestionHashProjections(datasetId: string): Promise<Array<{ id: string; stem_hash: string; options_hash: string }>> {
    const db = await getDB();
    const all = await db.getAllFromIndex('questions', 'by-dataset', datasetId);
    return all
      .filter(q => q.stem_hash && q.options_hash)
      .map(q => ({ id: q.id, stem_hash: q.stem_hash!, options_hash: q.options_hash! }));
  },

  /** Load only question id + stem text (lightweight cursor scan) */
  async getQuestionStemsOnly(datasetId: string): Promise<Array<{ id: string; question: string }>> {
    const db = await getDB();
    const results: Array<{ id: string; question: string }> = [];
    const tx = db.transaction('questions', 'readonly');
    const index = tx.objectStore('questions').index('by-dataset');
    let cursor = await index.openCursor(datasetId);
    while (cursor) {
      results.push({ id: cursor.value.id, question: cursor.value.question });
      cursor = await cursor.continue();
    }
    return results;
  },

  /** Batch-fetch full questions by IDs in a single transaction */
  async getQuestionsByIds(ids: string[]): Promise<Question[]> {
    const db = await getDB();
    const tx = db.transaction('questions', 'readonly');
    const store = tx.objectStore('questions');
    const results: Question[] = [];
    for (const id of ids) {
      const q = await store.get(id);
      if (q) results.push(q);
    }
    await tx.done;
    return results;
  },

  // ── Import Logs ──
  async addImportLog(log: ImportLog): Promise<void> {
    const db = await getDB();
    await db.add('importLogs', log);
  },

  async getImportLogs(datasetId: string): Promise<ImportLog[]> {
    const db = await getDB();
    const logs = await db.getAllFromIndex('importLogs', 'by-dataset', datasetId);
    return logs.sort((a, b) => b.timestamp.localeCompare(a.timestamp));
  },

  // ── Activity Logs ──
  async logActivity(datasetId: string, actionType: ActionType, entityId: string, description: string): Promise<void> {
    const db = await getDB();
    const log: ActivityLog = {
      id: uuid(),
      dataset_id: datasetId,
      action_type: actionType,
      entity_id: entityId,
      description,
      timestamp: new Date().toISOString(),
    };
    await db.add('activityLogs', log);
  },

  async getActivityLogs(datasetId: string, limit = 20): Promise<ActivityLog[]> {
    const db = await getDB();
    const logs = await db.getAllFromIndex('activityLogs', 'by-dataset', datasetId);
    return logs.sort((a, b) => b.timestamp.localeCompare(a.timestamp)).slice(0, limit);
  },

  // ── Exams ──
  async createExam(exam: Exam): Promise<void> {
    const db = await getDB();
    await db.add('exams', exam);
  },

  async getExam(id: string): Promise<Exam | undefined> {
    const db = await getDB();
    return db.get('exams', id);
  },

  async getExams(datasetId: string): Promise<Exam[]> {
    const db = await getDB();
    const all = await db.getAllFromIndex('exams', 'by-dataset', datasetId);
    return all.sort((a, b) => b.created_at.localeCompare(a.created_at));
  },

  async deleteExam(id: string): Promise<void> {
    const db = await getDB();
    await db.delete('exams', id);
  },

  // ── Exam Results ──
  async saveExamResult(result: ExamResult): Promise<void> {
    const db = await getDB();
    await db.add('examResults', result);
  },

  async getExamResult(id: string): Promise<ExamResult | undefined> {
    const db = await getDB();
    return db.get('examResults', id);
  },

  async getExamResults(datasetId: string): Promise<ExamResult[]> {
    const db = await getDB();
    const all = await db.getAllFromIndex('examResults', 'by-dataset', datasetId);
    return all.sort((a, b) => b.completed_at.localeCompare(a.completed_at));
  },

  async getExamResultByExam(examId: string): Promise<ExamResult | undefined> {
    const db = await getDB();
    const all = await db.getAllFromIndex('examResults', 'by-exam', examId);
    return all[0];
  },

  /** Batch update exam_usage_count and last_used_in_exam for used questions */
  async incrementExamUsage(questionIds: string[]): Promise<void> {
    const db = await getDB();
    const tx = db.transaction('questions', 'readwrite');
    const now = new Date().toISOString();
    for (const id of questionIds) {
      const q = await tx.store.get(id);
      if (q) {
        q.exam_usage_count = (q.exam_usage_count || 0) + 1;
        q.last_used_in_exam = now;
        await tx.store.put(q);
      }
    }
    await tx.done;
  },

  // ── Database Info ──
  async getDBSize(): Promise<string> {
    try {
      const estimate = await navigator.storage.estimate();
      const usedMB = ((estimate.usage || 0) / (1024 * 1024)).toFixed(2);
      return `${usedMB} MB`;
    } catch {
      return 'Unknown';
    }
  },

  // ── Content Artifacts ──
  async createArtifact(artifact: ContentArtifact): Promise<void> {
    const db = await getDB();
    await db.add('contentArtifacts', artifact);
  },

  async getArtifact(id: string): Promise<ContentArtifact | undefined> {
    const db = await getDB();
    return db.get('contentArtifacts', id);
  },

  async getArtifacts(datasetId?: string): Promise<ContentArtifact[]> {
    const db = await getDB();
    if (datasetId) {
      const all = await db.getAllFromIndex('contentArtifacts', 'by-dataset', datasetId);
      return all.sort((a, b) => b.updated_at.localeCompare(a.updated_at));
    }
    const all = await db.getAll('contentArtifacts');
    return all.sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  },

  async getArtifactsUpdatedInRange(startIso: string, endIso: string, datasetId?: string): Promise<ContentArtifact[]> {
    const db = await getDB();

    if (datasetId) {
      const tx = db.transaction('contentArtifacts', 'readonly');
      const index = tx.objectStore('contentArtifacts').index('by-dataset');
      const results: ContentArtifact[] = [];
      let cursor = await index.openCursor(datasetId);
      while (cursor) {
        const updatedAt = cursor.value.updated_at;
        if (updatedAt >= startIso && updatedAt <= endIso) results.push(cursor.value);
        cursor = await cursor.continue();
      }
      return results;
    }

    return db.getAllFromIndex('contentArtifacts', 'by-updated', IDBKeyRange.bound(startIso, endIso));
  },

  async updateArtifact(id: string, updates: Partial<ContentArtifact>): Promise<void> {
    const db = await getDB();
    const art = await db.get('contentArtifacts', id);
    if (art) {
      Object.assign(art, updates, { updated_at: new Date().toISOString() });
      await db.put('contentArtifacts', art);
    }
  },

  async deleteArtifact(id: string): Promise<void> {
    const db = await getDB();
    const tx = db.transaction(['contentArtifacts', 'contentArtifactVersions'], 'readwrite');
    await tx.objectStore('contentArtifacts').delete(id);
    const vIndex = tx.objectStore('contentArtifactVersions').index('by-artifact');
    let cursor = await vIndex.openCursor(id);
    while (cursor) { await cursor.delete(); cursor = await cursor.continue(); }
    await tx.done;
  },

  /** Atomic save: update content + create version snapshot in one transaction */
  async saveArtifactWithVersion(id: string, newContent: string, createdBy: 'manual' | 'ai'): Promise<void> {
    const db = await getDB();
    const tx = db.transaction(['contentArtifacts', 'contentArtifactVersions'], 'readwrite');
    const art = await tx.objectStore('contentArtifacts').get(id);
    if (!art) { await tx.done; return; }

    const newVersion = art.current_version + 1;
    art.content_markdown = newContent;
    art.current_version = newVersion;
    art.updated_at = new Date().toISOString();
    await tx.objectStore('contentArtifacts').put(art);

    const version: ContentArtifactVersion = {
      id: uuid(),
      content_artifact_id: id,
      version_number: newVersion,
      content_snapshot: newContent,
      created_at: new Date().toISOString(),
      created_by: createdBy,
    };
    await tx.objectStore('contentArtifactVersions').add(version);
    await tx.done;
  },

  // ── Content Artifact Versions ──
  async getArtifactVersions(artifactId: string): Promise<ContentArtifactVersion[]> {
    const db = await getDB();
    const all = await db.getAllFromIndex('contentArtifactVersions', 'by-artifact', artifactId);
    return all.sort((a, b) => b.version_number - a.version_number);
  },

  async getArtifactVersion(artifactId: string, versionNumber: number): Promise<ContentArtifactVersion | undefined> {
    const db = await getDB();
    return db.getFromIndex('contentArtifactVersions', 'by-artifact-version', [artifactId, versionNumber]);
  },

  // ── AI Provider Instances ──
  async createProviderInstance(instance: AIProviderInstance): Promise<void> {
    const db = await getDB();
    await db.add('aiProviderInstances', instance);
  },

  async getProviderInstances(): Promise<AIProviderInstance[]> {
    const db = await getDB();
    const all = await db.getAll('aiProviderInstances');

    // Auto-inject built-in Vertex AI provider
    if (!all.some(p => p.id === 'builtin-vertex')) {
      const builtIn: AIProviderInstance = {
        id: 'builtin-vertex',
        platform: 'vertex',
        model_name: 'gemini-2.5-flash',
        priority: 999, // Lowest priority — user providers always take precedence
        rotation_mode: 'failover',
        active: false,
        experimental: false,
        consecutive_failures: 0
      };
      await db.add('aiProviderInstances', builtIn);
      all.push(builtIn);
    } else {
      // Migration: fix existing builtin-vertex that was incorrectly set to priority 1
      const existing = all.find(p => p.id === 'builtin-vertex');
      if (existing && (existing.priority === 1 || existing.consecutive_failures >= 5)) {
        existing.priority = 999;
        existing.consecutive_failures = 0; // Reset circuit breaker so it doesn't block other providers
        await db.put('aiProviderInstances', existing);
      }
    }

    return all.sort((a, b) => a.priority - b.priority);
  },

  async updateProviderInstance(id: string, updates: Partial<AIProviderInstance>): Promise<void> {
    const db = await getDB();
    const inst = await db.get('aiProviderInstances', id);
    if (inst) {
      Object.assign(inst, updates);
      await db.put('aiProviderInstances', inst);
    }
  },

  async deleteProviderInstance(id: string): Promise<void> {
    const db = await getDB();
    const tx = db.transaction(['aiProviderInstances', 'aiProviderKeys'], 'readwrite');
    await tx.objectStore('aiProviderInstances').delete(id);
    const kIndex = tx.objectStore('aiProviderKeys').index('by-provider-instance');
    let cursor = await kIndex.openCursor(id);
    while (cursor) { await cursor.delete(); cursor = await cursor.continue(); }
    await tx.done;
  },

  // ── AI Provider Keys ──
  async createProviderKey(key: AIProviderKey): Promise<void> {
    const db = await getDB();
    await db.add('aiProviderKeys', key);
  },

  async getProviderKeys(instanceId: string): Promise<AIProviderKey[]> {
    const db = await getDB();
    return db.getAllFromIndex('aiProviderKeys', 'by-provider-instance', instanceId);
  },

  async updateProviderKey(id: string, updates: Partial<AIProviderKey>): Promise<void> {
    const db = await getDB();
    const key = await db.get('aiProviderKeys', id);
    if (key) {
      Object.assign(key, updates);
      await db.put('aiProviderKeys', key);
    }
  },

  async deleteProviderKey(id: string): Promise<void> {
    const db = await getDB();
    await db.delete('aiProviderKeys', id);
  },

  // ── AI Jobs ──
  async createAIJob(job: AIJob): Promise<void> {
    const db = await getDB();
    await db.add('aiJobs', job);
  },

  async getAIJobs(limit = 50): Promise<AIJob[]> {
    const db = await getDB();
    const all = await db.getAll('aiJobs');
    return all.sort((a, b) => b.created_at.localeCompare(a.created_at)).slice(0, limit);
  },

  async getRoutingLog(limit = 25): Promise<AIJob[]> {
    const db = await getDB();
    const all = await db.getAll('aiJobs');
    return all
      .sort((a, b) => b.created_at.localeCompare(a.created_at))
      .slice(0, limit)
      .map(job => ({
        ...job,
        routing_tier_used: job.routing_tier_used,
        provider_score_at_execution: job.provider_score_at_execution,
        autonomy_mode: job.autonomy_mode,
      }));
  },

  async updateAIJob(id: string, updates: Partial<AIJob>): Promise<void> {
    const db = await getDB();
    const job = await db.get('aiJobs', id);
    if (job) {
      Object.assign(job, updates);
      await db.put('aiJobs', job);
    }
  },


  // ── Background Tasks ──
  async createBackgroundTask(task: BackgroundTask): Promise<void> {
    const db = await getDB();
    await db.add('backgroundTasks', task);
  },

  async updateBackgroundTask(id: string, updates: Partial<BackgroundTask>): Promise<void> {
    const db = await getDB();
    const task = await db.get('backgroundTasks', id);
    if (task) {
      Object.assign(task, updates, { updated_at: new Date().toISOString() });
      await db.put('backgroundTasks', task);
    }
  },

  async getBackgroundTasks(limit = 100): Promise<BackgroundTask[]> {
    const db = await getDB();
    const all = await db.getAll('backgroundTasks');
    return all.sort((a, b) => b.created_at.localeCompare(a.created_at)).slice(0, limit);
  },

  async deleteBackgroundTask(id: string): Promise<void> {
    const db = await getDB();
    await db.delete('backgroundTasks', id);
  },
  // ── App Settings ──
  async getSetting(key: string): Promise<any> {
    const db = await getDB();
    const setting = await db.get('appSettings', key);
    return setting?.value;
  },

  async setSetting(key: string, value: any): Promise<void> {
    const db = await getDB();
    await db.put('appSettings', { key, value });
  },

  // ── AI Job Feedback ──
  async createAIJobFeedback(feedback: AIJobFeedback): Promise<void> {
    const db = await getDB();
    await db.add('aiJobFeedback', feedback);

    const { ProviderScoreService } = await import('./ProviderScoreService');
    await ProviderScoreService.recomputeProviderScore(feedback.provider_instance_id);
  },

  async getAIJobFeedbackByProvider(providerId: string): Promise<AIJobFeedback[]> {
    const db = await getDB();
    return db.getAllFromIndex('aiJobFeedback', 'by-provider', providerId);
  },

  async getAllAIJobFeedback(limit?: number): Promise<AIJobFeedback[]> {
    const db = await getDB();
    const all = await db.getAll('aiJobFeedback');
    const sorted = all.sort((a, b) => b.created_at - a.created_at);
    return limit ? sorted.slice(0, limit) : sorted;
  },


  // (Duplicate background task methods removed — see lines 772-795 above)

  // ── Snapshot & Sync Methods ──
  async getSnapshots(datasetId: string): Promise<DatasetSnapshot[]> {
    // Snapshots stored via appSettings as a lightweight approach
    const key = `snapshots_${datasetId}`;
    const stored = await this.getSetting(key);
    return Array.isArray(stored) ? stored : [];
  },

  async createDatasetSnapshot(datasetId: string, createdBy: string): Promise<DatasetSnapshot> {
    const questions = await this.getQuestions(datasetId);
    const snapshotData = JSON.stringify({ questions });
    const existing = await this.getSnapshots(datasetId);
    const snapshot: DatasetSnapshot = {
      id: uuid(),
      dataset_id: datasetId,
      version_number: existing.length + 1,
      question_count: questions.length,
      snapshot_data: snapshotData,
      created_by: createdBy,
      created_at: Date.now(),
    };
    await this.setSetting(`snapshots_${datasetId}`, [...existing, snapshot]);
    return snapshot;
  },

  async isInstitutionalModeEnabled(): Promise<boolean> {
    const val = await this.getSetting('institutional_mode');
    return !!val;
  },

  async exportFullBackup(): Promise<{ filename: string; snapshot: Record<string, unknown> }> {
    const db = await getDB();
    const datasets = await db.getAll('datasets');
    const questions = await db.getAll('questions');
    const importLogs = await db.getAll('importLogs');
    const activityLogs = await db.getAll('activityLogs');
    const aiJobs = await db.getAll('aiJobs');
    const providers = await db.getAll('aiProviderInstances');
    const keys = await db.getAll('aiProviderKeys');
    const artifacts = await db.getAll('contentArtifacts');
    const snapshot = { version: 1, exported_at: new Date().toISOString(), datasets, questions, importLogs, activityLogs, aiJobs, providers, keys, artifacts };
    const filename = `mcqsmind-backup-${new Date().toISOString().split('T')[0]}.json`;
    return { filename, snapshot };
  },

  async importFullBackup(snapshot: Record<string, unknown>): Promise<void> {
    const db = await getDB();
    const data = snapshot as any;
    if (data.datasets) for (const d of data.datasets) await db.put('datasets', d);
    if (data.questions) for (const q of data.questions) await db.put('questions', q);
    if (data.importLogs) for (const l of data.importLogs) await db.put('importLogs', l);
    if (data.activityLogs) for (const a of data.activityLogs) await db.put('activityLogs', a);
    if (data.aiJobs) for (const j of data.aiJobs) await db.put('aiJobs', j);
    if (data.providers) for (const p of data.providers) await db.put('aiProviderInstances', p);
    if (data.keys) for (const k of data.keys) await db.put('aiProviderKeys', k);
    if (data.artifacts) for (const a of data.artifacts) await db.put('contentArtifacts', a);
  },

  async ensureDeviceIdentity(): Promise<{ id: string }> {
    let deviceId = await this.getSetting('device_id');
    if (!deviceId) {
      deviceId = uuid();
      await this.setSetting('device_id', deviceId);
    }
    return { id: deviceId };
  },

  async getDevicePublicKey(): Promise<CryptoKey | null> {
    const stored = await this.getSetting('device_public_key');
    if (!stored) return null;
    return crypto.subtle.importKey('jwk', stored, { name: 'RSA-OAEP', hash: 'SHA-256' }, true, ['encrypt']);
  },

  async getDevicePrivateKey(): Promise<CryptoKey | null> {
    const stored = await this.getSetting('device_private_key');
    if (!stored) return null;
    return crypto.subtle.importKey('jwk', stored, { name: 'RSA-OAEP', hash: 'SHA-256' }, true, ['decrypt']);
  },

  async setSyncMetadata(meta: Record<string, unknown>): Promise<void> {
    await this.setSetting('sync_metadata', meta);
  },

  async getQuestionsCreatedSince(iso: string): Promise<Question[]> {
    const db = await getDB();
    const all = await db.getAll('questions');
    return all.filter(q => q.created_at >= iso);
  },

  async getArtifactsCreatedSince(iso: string): Promise<ContentArtifact[]> {
    const db = await getDB();
    const all = await db.getAll('contentArtifacts');
    return all.filter(a => a.created_at >= iso);
  },

  async getAIJobsCreatedSince(iso: string): Promise<AIJob[]> {
    const jobs = await this.getAIJobs(5000);
    return jobs.filter(j => j.created_at >= iso);
  },

};
