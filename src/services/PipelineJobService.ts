/**
 * High-Throughput MCQ Processing Pipeline Engine
 * 
 * Features:
 * - Separate IndexedDB stores for jobs, batches, and MCQs
 * - Token-budget dynamic batching (~6000 tokens target)
 * - Atomic batch claim locking via IDB transactions
 * - 4 concurrent async worker lanes
 * - Exponential backoff retry (2s, 5s, 10s) with 3 max retries
 * - 429 rate-limit detection with jittered cooldown
 * - Pause/Resume/Cancel per job
 * - EventTarget-based progress events
 * - Auto-resume on page refresh
 */

import { getDB } from '@/lib/db';
import { AIRouterService } from '@/services/AIRouterService';
import { safeParseJSONArray, estimateTokens } from '@/lib/jsonRecovery';
import { v4 as uuid } from 'uuid';
import { StorageService } from '@/services/StorageService';
import { categorizeBatch, parseTaxonomyString, type TaxonomyEntry } from '@/services/MCQCategorizationService';
import type { Question } from '@/lib/types';
import type {
  PipelineTaskType, PipelineJobStatus, PipelineBatchStatus,
  PipelineJob, PipelineBatch, PipelineMCQ, PipelineJobSource
} from '@/lib/pipelineTypes';

export type { PipelineTaskType, PipelineJobStatus, PipelineBatchStatus, PipelineJob, PipelineBatch, PipelineMCQ, PipelineJobSource };

// ── Constants ──

const TARGET_TOKENS = 6000;
const MAX_BATCH_MCQS = 20;
const MIN_BATCH_MCQS = 3;
const MAX_WORKERS = 4;
const MAX_RETRIES = 3;
const BACKOFF_DELAYS = [2000, 5000, 10000];
const DEFAULT_COOLDOWN_MS = 30_000;
const MAX_REQUESTS_PER_MIN = 18;

// ── Rate Limiter ──

class RateLimiter {
  private timestamps: number[] = [];
  private maxPerMin: number;

  constructor(maxPerMin: number) {
    this.maxPerMin = maxPerMin;
  }

  async acquire(): Promise<void> {
    const now = Date.now();
    this.timestamps = this.timestamps.filter(t => now - t < 60_000);
    if (this.timestamps.length >= this.maxPerMin) {
      const oldest = this.timestamps[0];
      const waitMs = 60_000 - (now - oldest) + 100;
      await new Promise(r => setTimeout(r, waitMs));
    }
    this.timestamps.push(Date.now());
  }
}

// ── Event Emitter ──

export type PipelineEventType = 'progress' | 'batch-complete' | 'job-complete' | 'error' | 'job-updated';

export interface PipelineEvent {
  type: PipelineEventType;
  jobId: string;
  data?: any;
}

class PipelineEventBus extends EventTarget {
  emit(event: PipelineEvent) {
    this.dispatchEvent(new CustomEvent(event.type, { detail: event }));
  }

  on(type: PipelineEventType, handler: (e: PipelineEvent) => void) {
    const listener = (e: Event) => handler((e as CustomEvent).detail);
    this.addEventListener(type, listener);
    return () => this.removeEventListener(type, listener);
  }
}

export const pipelineEvents = new PipelineEventBus();

// ── Worker Manager ──

class WorkerManager {
  private running = false;
  private jobId: string;
  private pausedUntil = 0;
  private rateLimiter = new RateLimiter(MAX_REQUESTS_PER_MIN);
  private activeLanes = 0;
  private abortController = new AbortController();

  constructor(jobId: string) {
    this.jobId = jobId;
  }

  async start() {
    this.running = true;
    this.abortController = new AbortController();

    // Update job status
    const db = await getDB();
    const job = await db.get('pipeline_jobs', this.jobId);
    if (!job) return;
    job.status = 'processing';
    job.started_at = job.started_at || new Date().toISOString();
    await db.put('pipeline_jobs', job);
    pipelineEvents.emit({ type: 'job-updated', jobId: this.jobId });

    // Launch worker lanes
    const lanes = Array.from({ length: MAX_WORKERS }, (_, i) => this.workerLane(i));
    await Promise.all(lanes);

    // All lanes done — finalize
    await this.finalizeJob();
  }

  stop() {
    this.running = false;
    this.abortController.abort();
  }

  private async workerLane(laneId: number) {
    while (this.running) {
      // Check abort
      if (this.abortController.signal.aborted) break;

      // Check cooldown
      const now = Date.now();
      if (now < this.pausedUntil) {
        const waitMs = this.pausedUntil - now;
        console.log(`[Pipeline Worker ${laneId}] Cooldown: waiting ${Math.round(waitMs / 1000)}s`);
        await new Promise(r => setTimeout(r, waitMs));
        continue;
      }

      // Claim next batch atomically
      const batch = await this.claimNextBatch();
      if (!batch) break; // No more batches

      this.activeLanes++;

      try {
        // Rate limit
        await this.rateLimiter.acquire();

        // Process batch
        await this.processBatch(batch, laneId);
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        console.error(`[Pipeline Worker ${laneId}] Error:`, errMsg);

        // Check for 429
        if (errMsg.includes('429') || errMsg.toLowerCase().includes('rate limit')) {
          const jitter = Math.random() * 5000;
          this.pausedUntil = Date.now() + DEFAULT_COOLDOWN_MS + jitter;
          console.log(`[Pipeline] 429 detected — all workers paused for ${Math.round((DEFAULT_COOLDOWN_MS + jitter) / 1000)}s`);
        }

        await this.handleBatchFailure(batch, errMsg);
      } finally {
        this.activeLanes--;
      }
    }
  }

  private async claimNextBatch(): Promise<PipelineBatch | null> {
    const db = await getDB();
    const tx = db.transaction('pipeline_batches', 'readwrite');
    const index = tx.store.index('by-job-status');
    const cursor = await index.openCursor([this.jobId, 'queued']);

    if (!cursor) {
      await tx.done;
      return null;
    }

    const batch = { ...cursor.value };
    batch.status = 'processing';
    await cursor.update(batch);
    await tx.done;
    return batch;
  }

  private async processBatch(batch: PipelineBatch, laneId: number) {
    const db = await getDB();

    // Load MCQs for this batch
    const mcqs: PipelineMCQ[] = [];
    for (const mcqId of batch.mcq_ids) {
      const mcq = await db.get('pipeline_mcqs', mcqId);
      if (mcq) mcqs.push(mcq);
    }

    if (mcqs.length === 0) {
      batch.status = 'completed';
      await db.put('pipeline_batches', batch);
      return;
    }

    // Load job for task type
    const job = await db.get('pipeline_jobs', this.jobId);
    if (!job) return;

    // Handle categorize task locally (no AI call)
    if (job.task_type === 'categorize') {
      await this.processCategorize(batch, mcqs, db);
      return;
    }

    // Build prompt
    const { prompt, systemPrompt, taskType } = this.buildPrompt(job.task_type, mcqs);

    // Call AI via the specialized Router
    const result = await AIRouterService.executeAITask(taskType, prompt, {
      system_prompt: systemPrompt,
      force_json_mode: true,
    }).then(res => ({ success: true as const, text: JSON.stringify(res), tokens_used: 0 })) // Wrap back for legacy parsing
      .catch(err => ({ success: false as const, error: err.message }));

    if (!result.success) {
      throw new Error(result.error);
    }

    // Parse response
    const parsed = safeParseJSONArray(result.text);

    // Validate and write results
    let successCount = 0;
    let failCount = 0;

    for (const item of parsed) {
      const idx = parseInt(String(item.id));
      if (isNaN(idx) || idx < 0 || idx >= mcqs.length) continue;

      const mcq = mcqs[idx];
      const valid = this.validateResult(item, job.task_type);

      if (valid) {
        mcq.output = item;
        mcq.status = 'completed';
        successCount++;
      } else {
        mcq.status = 'failed';
        failCount++;
      }
      await db.put('pipeline_mcqs', mcq);
    }

    // Mark unmatched MCQs as failed
    for (let i = 0; i < mcqs.length; i++) {
      if (mcqs[i].status === 'pending') {
        mcqs[i].status = 'failed';
        failCount++;
        await db.put('pipeline_mcqs', mcqs[i]);
      }
    }

    // Update batch
    batch.status = 'completed';
    await db.put('pipeline_batches', batch);

    // Update job progress
    await this.updateJobProgress(successCount, failCount);

    pipelineEvents.emit({
      type: 'batch-complete',
      jobId: this.jobId,
      data: { batchIndex: batch.batch_index, succeeded: successCount, failed: failCount, laneId },
    });
  }

  private async handleBatchFailure(batch: PipelineBatch, error: string) {
    const db = await getDB();
    batch.retries++;
    batch.error = error;

    if (batch.retries < MAX_RETRIES) {
      // Re-queue with backoff
      batch.status = 'queued';
      await db.put('pipeline_batches', batch);
      const delay = BACKOFF_DELAYS[batch.retries - 1] || 10000;
      console.log(`[Pipeline] Batch ${batch.batch_index} retry ${batch.retries}/${MAX_RETRIES} after ${delay}ms`);
      await new Promise(r => setTimeout(r, delay));
    } else {
      // Permanent failure
      batch.status = 'failed';
      await db.put('pipeline_batches', batch);

      // Update job
      const job = await db.get('pipeline_jobs', this.jobId);
      if (job) {
        job.failed_batch_ids.push(batch.id);
        job.failed_mcqs += batch.mcq_ids.length;
        job.error_log.push(`Batch ${batch.batch_index}: ${error}`);
        await db.put('pipeline_jobs', job);
      }

      pipelineEvents.emit({
        type: 'error',
        jobId: this.jobId,
        data: { batchIndex: batch.batch_index, error, retries: batch.retries },
      });
    }
  }

  private async updateJobProgress(succeeded: number, failed: number) {
    const db = await getDB();
    const job = await db.get('pipeline_jobs', this.jobId);
    if (!job) return;

    job.processed_mcqs += succeeded;
    job.failed_mcqs += failed;
    job.completed_batches++;

    // Calculate speed
    const elapsed = (Date.now() - new Date(job.started_at!).getTime()) / 1000;
    job.speed_mcqs_per_min = elapsed > 0 ? Math.round((job.processed_mcqs / elapsed) * 60) : 0;

    // ETA
    const remaining = job.total_mcqs - job.processed_mcqs - job.failed_mcqs;
    job.eta_seconds = job.speed_mcqs_per_min > 0
      ? Math.round((remaining / job.speed_mcqs_per_min) * 60)
      : 0;

    await db.put('pipeline_jobs', job);
    pipelineEvents.emit({
      type: 'progress',
      jobId: this.jobId,
      data: { ...job },
    });
  }

  private async finalizeJob() {
    const db = await getDB();
    const job = await db.get('pipeline_jobs', this.jobId);
    if (!job) return;

    // Check for remaining queued/processing batches
    const allBatches = await db.getAllFromIndex('pipeline_batches', 'by-job', this.jobId);
    const pendingBatches = allBatches.filter(b => b.status === 'queued' || b.status === 'processing');

    if (pendingBatches.length === 0) {
      const failedBatches = allBatches.filter(b => b.status === 'failed');
      job.status = failedBatches.length > 0 && job.processed_mcqs === 0 ? 'failed' : 'completed';
      job.completed_at = new Date().toISOString();
      await db.put('pipeline_jobs', job);
      pipelineEvents.emit({ type: 'job-complete', jobId: this.jobId, data: { ...job } });
    }

    pipelineEvents.emit({ type: 'job-updated', jobId: this.jobId });
  }

  private buildPrompt(taskType: PipelineTaskType, mcqs: PipelineMCQ[]) {
    const mcqsFormatted = mcqs.map((m, idx) => {
      const q = m.input;
      return `ID:${idx}\nQ: ${q.question || ''}\nA) ${q.option_a || ''}\nB) ${q.option_b || ''}\nC) ${q.option_c || ''}\nD) ${q.option_d || ''}\nANS: ${q.correct_option || ''}\nExpl: ${q.explanation || 'None'}`;
    }).join('\n\n');

    const systemPrompt = 'You are a batch MCQ processing engine. Return ONLY a valid JSON array. Keep each explanation under 80 words. No extra whitespace or commentary.';

    let prompt: string;
    let aiTaskType: import('@/lib/types').AITaskType;

    switch (taskType) {
      case 'paraphrase':
        aiTaskType = 'paraphrase_stem';
        prompt = `Paraphrase these ${mcqs.length} MCQs. Rewrite the question while preserving meaning. Return JSON array with keys: id (integer index), question, option_a, option_b, option_c, option_d, correct_option (single letter A/B/C/D), explanation.\n\nMCQs:\n${mcqsFormatted}`;
        break;
      case 'improve':
        aiTaskType = 'improve_mcq';
        prompt = `Improve these ${mcqs.length} MCQs for clarity, grammar, and quality. Return JSON array with keys: id, question, option_a, option_b, option_c, option_d, correct_option (single letter A/B/C/D), explanation.\n\nMCQs:\n${mcqsFormatted}`;
        break;
      case 'generate_explanations':
        aiTaskType = 'generate_explanation';
        prompt = `Generate or improve explanations for these ${mcqs.length} MCQs. Write 3-5 sentences explaining why the correct answer is right. Return JSON array with keys: id, explanation.\n\nMCQs:\n${mcqsFormatted}`;
        break;
      case 'correct_options':
        aiTaskType = 'formatting';
        prompt = `Normalize and correct the options for these ${mcqs.length} MCQs. Fix grammar, capitalization, and formatting. Return JSON array with keys: id, option_a, option_b, option_c, option_d.\n\nMCQs:\n${mcqsFormatted}`;
        break;
      case 'exam_prep':
        aiTaskType = 'improve_mcq';
        prompt = `Prepare these ${mcqs.length} MCQs for exam use. Improve question clarity, ensure all options are plausible, and write clear explanations. Return JSON array with keys: id, question, option_a, option_b, option_c, option_d, correct_option (single letter A/B/C/D), explanation.\n\nMCQs:\n${mcqsFormatted}`;
        break;
      case 'categorize':
        // categorize is handled locally, not via AI prompt
        aiTaskType = 'formatting';
        prompt = '';
        break;
    }

    return { prompt, systemPrompt, taskType: aiTaskType };
  }

  private async processCategorize(batch: PipelineBatch, mcqs: PipelineMCQ[], db: IDBDatabase | any) {
    // Build Question-like objects from mcq.input for categorization
    const questions: Question[] = mcqs.map(m => ({
      id: m.id,
      dataset_id: '',
      question: String(m.input.question || ''),
      option_a: String(m.input.option_a || ''),
      option_b: String(m.input.option_b || ''),
      option_c: String(m.input.option_c || ''),
      option_d: String(m.input.option_d || ''),
      correct_option: String(m.input.correct_option || ''),
      explanation: String(m.input.explanation || ''),
      subject: String(m.input.subject || ''),
      topic: String(m.input.topic || ''),
      topics: Array.isArray(m.input.topics) ? m.input.topics.map(String) : [],
      category: String(m.input.category || ''),
      categories: Array.isArray(m.input.categories) ? m.input.categories.map(String) : [],
      paper_info: '',
      source_subject: '',
      difficulty: (m.input.difficulty as any) || 'medium',
      tags: Array.isArray(m.input.tags) ? m.input.tags.map(String) : [],
      status: 'complete' as const,
      integrity_score: 1,
      raw_block_text: '',
      source_line_start: 0,
      source_line_end: 0,
      parser_version: '1.0',
      source_file: '',
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    }));

    // Load taxonomy - prioritize job-specific taxonomy, then fallback to settings
    let taxonomy: TaxonomyEntry[] = [];
    try {
      const job = await db.get('pipeline_jobs', this.jobId);
      if (job?.taxonomy) {
        taxonomy = parseTaxonomyString(job.taxonomy);
      } else {
        const settings = await db.get('appSettings', 'taxonomy');
        if (settings?.value) taxonomy = parseTaxonomyString(String(settings.value));
      }
    } catch { /* no taxonomy configured */ }

    const results = await categorizeBatch(questions, taxonomy, []);

    let successCount = 0;
    for (const result of results) {
      const mcq = mcqs.find(m => m.id === result.questionId);
      if (mcq) {
        mcq.output = {
          subject: result.subject,
          topic: result.topic,
          topics: result.topics,
          category: result.category || '',
          categories: result.categories || [],
          tags: result.tags,
          difficulty: result.difficulty,
          categorization_confidence: result.confidence,
          classification_method: result.classification_method,
        };
        mcq.status = 'completed';
        await db.put('pipeline_mcqs', mcq);
        successCount++;
      }
    }

    batch.status = 'completed';
    await db.put('pipeline_batches', batch);
    await this.updateJobProgress(successCount, 0);

    pipelineEvents.emit({
      type: 'batch-complete',
      jobId: this.jobId,
      data: { batchIndex: batch.batch_index, succeeded: successCount, failed: 0 },
    });
  }

  private validateResult(item: any, taskType: PipelineTaskType): boolean {
    if (!item || typeof item !== 'object') return false;

    if (taskType === 'generate_explanations') {
      return typeof item.explanation === 'string' && item.explanation.length > 15;
    }

    if (taskType === 'correct_options') {
      return ['option_a', 'option_b', 'option_c', 'option_d'].every(k => typeof item[k] === 'string' && item[k].length > 0);
    }

    // Full validation for paraphrase, improve, exam_prep
    const hasOptions = ['option_a', 'option_b', 'option_c', 'option_d'].every(
      k => typeof item[k] === 'string' && item[k].length > 0
    );
    const hasAnswer = typeof (item.correct_answer || item.correct_option) === 'string';
    return hasOptions && hasAnswer;
  }
}

// ── Active worker managers ──
const activeManagers = new Map<string, WorkerManager>();

// ── Public API ──

export const PipelineJobService = {
  /**
   * Create a new pipeline job from an uploaded JSON file
   */
  async createJob(
    fileName: string, 
    mcqData: unknown[], 
    taskType: PipelineTaskType, 
    source: 'local' | 'drive' = 'local', 
    driveFileId?: string,
    taxonomy?: string
  ): Promise<string> {
    const db = await getDB();
    const jobId = uuid();
    const now = new Date().toISOString();

    // Build dynamic batches based on token budget
    const batches: { mcqIds: string[]; tokenEstimate: number }[] = [];
    let currentBatch: { mcqIds: string[]; tokens: number } = { mcqIds: [], tokens: 0 };

    const mcqRecords: PipelineMCQ[] = [];

    for (const rawMcq of mcqData) {
      const mcqId = uuid();
      // Normalize input fields
      const normalized = PipelineJobService.normalizeInput(rawMcq as Record<string, unknown>);
      const mcqText = JSON.stringify(normalized);
      const tokens = estimateTokens(mcqText);

      // Flush if adding this MCQ would exceed budget or max size
      if (currentBatch.mcqIds.length > 0 &&
        (currentBatch.tokens + tokens > TARGET_TOKENS || currentBatch.mcqIds.length >= MAX_BATCH_MCQS)) {
        batches.push({ mcqIds: [...currentBatch.mcqIds], tokenEstimate: currentBatch.tokens });
        currentBatch = { mcqIds: [], tokens: 0 };
      }

      currentBatch.mcqIds.push(mcqId);
      currentBatch.tokens += tokens;

      mcqRecords.push({
        id: mcqId,
        job_id: jobId,
        batch_id: '', // Will be set below
        input: normalized,
        output: null,
        status: 'pending',
      });
    }

    // Flush remaining
    if (currentBatch.mcqIds.length > 0) {
      batches.push({ mcqIds: [...currentBatch.mcqIds], tokenEstimate: currentBatch.tokens });
    }

    // Create batch records and assign batch_ids to MCQs
    const batchRecords: PipelineBatch[] = batches.map((b, idx) => {
      const batchId = uuid();
      // Assign batch_id to MCQ records
      for (const mcqId of b.mcqIds) {
        const mcq = mcqRecords.find(m => m.id === mcqId);
        if (mcq) mcq.batch_id = batchId;
      }
      return {
        id: batchId,
        job_id: jobId,
        batch_index: idx,
        mcq_ids: b.mcqIds,
        status: 'queued' as PipelineBatchStatus,
        retries: 0,
        token_estimate: b.tokenEstimate,
      };
    });

    // Create job record
    const job: PipelineJob = {
      id: jobId,
      file_name: fileName,
      status: 'queued',
      task_type: taskType,
      total_mcqs: mcqData.length,
      processed_mcqs: 0,
      failed_mcqs: 0,
      total_batches: batchRecords.length,
      completed_batches: 0,
      failed_batch_ids: [],
      created_at: now,
      speed_mcqs_per_min: 0,
      eta_seconds: 0,
      error_log: [],
      source,
      drive_file_id: driveFileId,
      taxonomy,
    };

    // Write everything to IDB
    const tx = db.transaction(['pipeline_jobs', 'pipeline_batches', 'pipeline_mcqs'], 'readwrite');
    await tx.objectStore('pipeline_jobs').put(job);
    for (const batch of batchRecords) {
      await tx.objectStore('pipeline_batches').put(batch);
    }
    for (const mcq of mcqRecords) {
      await tx.objectStore('pipeline_mcqs').put(mcq);
    }
    await tx.done;

    pipelineEvents.emit({ type: 'job-updated', jobId });
    return jobId;
  },

  /**
   * Start processing a job
   */
  async startJob(jobId: string) {
    if (activeManagers.has(jobId)) return;
    const manager = new WorkerManager(jobId);
    activeManagers.set(jobId, manager);
    manager.start().finally(() => activeManagers.delete(jobId));
  },

  /**
   * Pause a running job
   */
  async pauseJob(jobId: string) {
    const manager = activeManagers.get(jobId);
    if (manager) manager.stop();
    activeManagers.delete(jobId);

    const db = await getDB();
    const job = await db.get('pipeline_jobs', jobId);
    if (job) {
      job.status = 'paused';
      await db.put('pipeline_jobs', job);
    }

    // Pause queued batches
    const batches = await db.getAllFromIndex('pipeline_batches', 'by-job', jobId);
    const tx = db.transaction('pipeline_batches', 'readwrite');
    for (const b of batches) {
      if (b.status === 'queued') {
        b.status = 'paused';
        await tx.store.put(b);
      }
    }
    await tx.done;
    pipelineEvents.emit({ type: 'job-updated', jobId });
  },

  /**
   * Resume a paused job
   */
  async resumeJob(jobId: string) {
    const db = await getDB();

    // Reset paused batches to queued
    const batches = await db.getAllFromIndex('pipeline_batches', 'by-job', jobId);
    const tx = db.transaction('pipeline_batches', 'readwrite');
    for (const b of batches) {
      if (b.status === 'paused') {
        b.status = 'queued';
        await tx.store.put(b);
      }
    }
    await tx.done;

    // Reset MCQs in paused batches to pending
    const job = await db.get('pipeline_jobs', jobId);
    if (job) {
      job.status = 'queued';
      await db.put('pipeline_jobs', job);
    }

    await this.startJob(jobId);
  },

  /**
   * Cancel a job
   */
  async cancelJob(jobId: string) {
    const manager = activeManagers.get(jobId);
    if (manager) manager.stop();
    activeManagers.delete(jobId);

    const db = await getDB();
    const job = await db.get('pipeline_jobs', jobId);
    if (job) {
      job.status = 'failed';
      job.completed_at = new Date().toISOString();
      job.error_log.push('Job cancelled by user');
      await db.put('pipeline_jobs', job);
    }
    pipelineEvents.emit({ type: 'job-updated', jobId });
  },

  /**
   * Retry failed batches in a job
   */
  async retryFailed(jobId: string) {
    const db = await getDB();
    const batches = await db.getAllFromIndex('pipeline_batches', 'by-job', jobId);
    const tx = db.transaction('pipeline_batches', 'readwrite');
    let resetCount = 0;
    for (const b of batches) {
      if (b.status === 'failed') {
        b.status = 'queued';
        b.retries = 0;
        b.error = undefined;
        await tx.store.put(b);
        resetCount++;
      }
    }
    await tx.done;

    if (resetCount > 0) {
      const job = await db.get('pipeline_jobs', jobId);
      if (job) {
        job.status = 'queued';
        job.failed_batch_ids = [];
        await db.put('pipeline_jobs', job);
      }
      await this.startJob(jobId);
    }
  },

  /**
   * Get all jobs
   */
  async getAllJobs(): Promise<PipelineJob[]> {
    const db = await getDB();
    const jobs = await db.getAll('pipeline_jobs');
    return jobs.sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
  },

  /**
   * Get a single job
   */
  async getJob(jobId: string): Promise<PipelineJob | undefined> {
    const db = await getDB();
    return db.get('pipeline_jobs', jobId);
  },

  /**
   * Get batches for a job
   */
  async getJobBatches(jobId: string): Promise<PipelineBatch[]> {
    const db = await getDB();
    return db.getAllFromIndex('pipeline_batches', 'by-job', jobId);
  },

  /**
   * Export completed job results as JSON
   */
  async exportJobResults(jobId: string): Promise<any[]> {
    const db = await getDB();
    const mcqs = await db.getAllFromIndex('pipeline_mcqs', 'by-job', jobId);

    return mcqs
      .filter(m => m.status === 'completed' && m.output)
      .map(m => {
        // Merge input with output for complete records
        const result = { ...m.input };
        if (m.output) {
          for (const [key, value] of Object.entries(m.output)) {
            if (key !== 'id' && value) result[key] = value;
          }
        }
        // Normalize: map correct_answer → correct_option and remove redundant fields
        if (result.correct_answer && !result.correct_option) {
          result.correct_option = result.correct_answer;
        }
        delete result.correct_answer;
        delete result.correctAnswer;
        delete result.correctOption;
        delete result.answer;
        delete result.options;
        delete result.solution;
        return result;
      });
  },

  /**
   * Get error report for a job
   */
  async getErrorReport(jobId: string): Promise<{ batch_index: number; error: string; mcq_count: number }[]> {
    const db = await getDB();
    const batches = await db.getAllFromIndex('pipeline_batches', 'by-job', jobId);
    return batches
      .filter(b => b.status === 'failed')
      .map(b => ({ batch_index: b.batch_index, error: b.error || 'Unknown', mcq_count: b.mcq_ids.length }));
  },

  /**
   * Delete a job and all associated data
   */
  async deleteJob(jobId: string) {
    // Stop if running
    const manager = activeManagers.get(jobId);
    if (manager) manager.stop();
    activeManagers.delete(jobId);

    const db = await getDB();
    const tx = db.transaction(['pipeline_jobs', 'pipeline_batches', 'pipeline_mcqs'], 'readwrite');

    await tx.objectStore('pipeline_jobs').delete(jobId);

    const batches = await tx.objectStore('pipeline_batches').index('by-job').getAll(jobId);
    for (const b of batches) await tx.objectStore('pipeline_batches').delete(b.id);

    const mcqs = await tx.objectStore('pipeline_mcqs').index('by-job').getAll(jobId);
    for (const m of mcqs) await tx.objectStore('pipeline_mcqs').delete(m.id);

    await tx.done;
    pipelineEvents.emit({ type: 'job-updated', jobId });
  },

  /**
   * Resume any active jobs on page load
   */
  async resumeActiveJobs() {
    const db = await getDB();
    const jobs = await db.getAll('pipeline_jobs');
    for (const job of jobs) {
      if (job.status === 'processing') {
        // Reset any 'processing' batches back to 'queued' (they were interrupted)
        const batches = await db.getAllFromIndex('pipeline_batches', 'by-job', job.id);
        const tx = db.transaction('pipeline_batches', 'readwrite');
        for (const b of batches) {
          if (b.status === 'processing') {
            b.status = 'queued';
            await tx.store.put(b);
          }
        }
        await tx.done;
        await this.startJob(job.id);
      }
    }
  },

  /**
   * Check if a job is currently running
   */
  isJobRunning(jobId: string): boolean {
    return activeManagers.has(jobId);
  },

  /**
   * Normalize raw MCQ input to canonical format
   */
  normalizeInput(raw: any): Record<string, any> {
    const normalized: Record<string, any> = { ...raw };

    // Map options[] array → option_a/b/c/d
    if (Array.isArray(raw.options) && raw.options.length >= 4) {
      if (!normalized.option_a) normalized.option_a = raw.options[0] || '';
      if (!normalized.option_b) normalized.option_b = raw.options[1] || '';
      if (!normalized.option_c) normalized.option_c = raw.options[2] || '';
      if (!normalized.option_d) normalized.option_d = raw.options[3] || '';
    }

    // Map correct_answer / answer → correct_option
    let rawAnswer = (
      raw.correct_option || raw.correctOption || raw.correct_answer ||
      raw.correctAnswer || raw.answer || raw.correct || ''
    ).toString().trim();

    if (/^[A-Da-d]$/.test(rawAnswer)) {
      normalized.correct_option = rawAnswer.toUpperCase();
    } else if (rawAnswer) {
      // Try text match against options
      const norm = rawAnswer.toLowerCase();
      const opts = [
        { l: 'A', v: normalized.option_a },
        { l: 'B', v: normalized.option_b },
        { l: 'C', v: normalized.option_c },
        { l: 'D', v: normalized.option_d },
      ];
      for (const opt of opts) {
        if (opt.v && opt.v.toString().toLowerCase().trim() === norm) {
          normalized.correct_option = opt.l;
          break;
        }
      }
      if (!normalized.correct_option) normalized.correct_option = rawAnswer.toUpperCase();
    }

    // Map solution → explanation
    if (!normalized.explanation && raw.solution) {
      normalized.explanation = raw.solution;
    }

    // Clean up redundant fields
    delete normalized.options;
    delete normalized.answer;
    delete normalized.correct_answer;
    delete normalized.correctAnswer;
    delete normalized.correctOption;
    delete normalized.correct;
    delete normalized.solution;

    return normalized;
  },

  /**
   * Export job results in canonical MCQsMind format
   */
  async exportCanonical(jobId: string, runCategorization: boolean = false): Promise<any[]> {
    const results = await this.exportJobResults(jobId);

    // Run taxonomy categorization if requested and fields are empty
    if (runCategorization) {
      const needsCategorization = results.filter(r => !r.subject && !r.topic);
      if (needsCategorization.length > 0) {
        const db = await getDB();
        let taxonomy: TaxonomyEntry[] = [];
        try {
          const settings = await db.get('appSettings', 'taxonomy');
          if (settings?.value) taxonomy = parseTaxonomyString(String(settings.value));
        } catch { /* no taxonomy */ }

        const questions: Question[] = needsCategorization.map(r => ({
          id: uuid(),
          dataset_id: '',
          question: r.question || '',
          option_a: r.option_a || '',
          option_b: r.option_b || '',
          option_c: r.option_c || '',
          option_d: r.option_d || '',
          correct_option: r.correct_option || '',
          explanation: r.explanation || '',
          subject: '', topic: '', topics: [], category: '',
          paper_info: '', source_subject: '',
          difficulty: r.difficulty || 'medium',
          tags: [], status: 'complete' as const,
          integrity_score: 1, raw_block_text: '',
          source_line_start: 0, source_line_end: 0,
          parser_version: '1.0', source_file: '',
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        }));

        const catResults = await categorizeBatch(questions, taxonomy, []);
        // Apply categorization results back
        for (const cr of catResults) {
          const q = questions.find(q => q.id === cr.questionId);
          const orig = q ? needsCategorization.find(r => r.question === q.question) : null;
          if (orig) {
            orig.subject = cr.subject;
            orig.topic = cr.topic;
            orig.tags = cr.tags;
            orig.difficulty = cr.difficulty;
          }
        }
      }
    }

    return results.map(r => ({
      question: r.question || '',
      option_a: r.option_a || '',
      option_b: r.option_b || '',
      option_c: r.option_c || '',
      option_d: r.option_d || '',
      correct_option: r.correct_option || '',
      explanation: r.explanation || '',
      subject: r.subject || '',
      topic: r.topic || '',
      difficulty: r.difficulty || 'medium',
      tags: r.tags || [],
    }));
  },

  /**
   * Send completed job results to the Question Bank
   */
  async sendToQuestionBank(jobId: string, datasetId: string): Promise<number> {
    const results = await this.exportJobResults(jobId);
    const now = new Date().toISOString();

    const questions: Question[] = results.map(r => ({
      id: uuid(),
      dataset_id: datasetId,
      question: r.question || '',
      option_a: r.option_a || '',
      option_b: r.option_b || '',
      option_c: r.option_c || '',
      option_d: r.option_d || '',
      correct_option: (r.correct_option || '').toUpperCase(),
      explanation: r.explanation || '',
      subject: r.subject || '',
      topic: r.topic || '',
      topics: r.topics || [],
      category: r.category || '',
      paper_info: r.paper_info || '',
      source_subject: r.subject || '',
      difficulty: r.difficulty || 'medium',
      tags: r.tags || [],
      status: (r.question && r.option_a && r.option_b && r.correct_option) ? 'complete' as const : 'incomplete' as const,
      integrity_score: 1,
      raw_block_text: '',
      source_line_start: 0,
      source_line_end: 0,
      parser_version: '1.0',
      source_file: `pipeline:${jobId}`,
      created_at: now,
      updated_at: now,
      source_type: 'import' as const,
      generation_method: 'pipeline_processor',
    }));

    await StorageService.addQuestions(questions);
    return questions.length;
  },
};
