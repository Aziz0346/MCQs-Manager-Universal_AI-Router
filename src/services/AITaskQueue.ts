import { getDB } from '@/lib/db';
import { v4 as uuid } from 'uuid';
import { AIRouterService } from './AIRouterService';
import { AIUsageMonitor } from './AIUsageMonitor';

export type AITaskStatus = 'queued' | 'running' | 'completed' | 'failed' | 'retrying';

export interface AITaskEntry {
  id: string;
  type: string;
  payload: any;
  priority: number;
  status: AITaskStatus;
  attempts: number;
  maxAttempts: number;
  created_at: string;
  started_at?: string;
  completed_at?: string;
  error?: string;
  result?: any;
}

const MAX_WORKERS = 4;
const RETRY_ATTEMPTS = 3;
const COOLDOWN_429_MS = 30000;

let activeWorkers = 0;
let isPaused = false;
let pauseUntil = 0;

/**
 * AITaskQueue
 * 
 * Manages background AI task execution with persistence and rate limiting.
 */
export const AITaskQueue = {
  /**
   * Adds a task to the persistent queue
   */
  async enqueue(type: string, payload: any, priority: number = 0): Promise<string> {
    const task: AITaskEntry = {
      id: uuid(),
      type,
      payload,
      priority,
      status: 'queued',
      attempts: 0,
      maxAttempts: RETRY_ATTEMPTS,
      created_at: new Date().toISOString(),
    };

    const db = await getDB();
    await db.add('ai_task_queue', task);
    
    // Trigger worker processing
    this.processNext();
    
    return task.id;
  },

  /**
   * Starts processing the queue with parallel workers
   */
  async processNext() {
    if (activeWorkers >= MAX_WORKERS) return;
    if (Date.now() < pauseUntil) {
      setTimeout(() => this.processNext(), 1000);
      return;
    }

    const db = await getDB();
    const tx = db.transaction('ai_task_queue', 'readwrite');
    const store = tx.objectStore('ai_task_queue');
    const index = store.index('by-status');
    
    // Get next queued task
    const cursor = await index.openCursor('queued');
    if (!cursor) return;

    const task = cursor.value as AITaskEntry;
    
    // Optimistic lock
    task.status = 'running';
    task.started_at = new Date().toISOString();
    await cursor.update(task);
    await tx.done;

    activeWorkers++;
    this._runTask(task).finally(() => {
      activeWorkers--;
      this.processNext();
    });

    // If we have more capacity, start another worker
    if (activeWorkers < MAX_WORKERS) {
      this.processNext();
    }
  },

  /**
   * Internal worker execution logic
   */
  async _runTask(task: AITaskEntry) {
    const startTime = Date.now();
    try {
      const result = await AIRouterService.executeAITask(task.type as any, task.payload);
      
      const db = await getDB();
      await db.put('ai_task_queue', {
        ...task,
        status: 'completed',
        completed_at: new Date().toISOString(),
        result
      });

      // Record successful usage
      await AIUsageMonitor.recordUsage({
        model: (AIRouterService as any)._resolveModel(task.type),
        taskType: task.type,
        tokensUsed: 0, // Router should ideally return this, adding placeholder
        latencyMs: Date.now() - startTime,
        success: true
      });

    } catch (e: any) {
      console.error(`[AITaskQueue] Task ${task.id} failed:`, e);
      
      const isRateLimit = e.message?.includes('429') || e.message?.includes('quota');
      if (isRateLimit) {
        const backoff = e.message?.includes('quota') ? 60000 : COOLDOWN_429_MS;
        pauseUntil = Date.now() + backoff;
        console.warn(`[AITaskQueue] Rate limit hit. Pausing queue for ${backoff/1000}s`);
      }

      const db = await getDB();
      const attempts = task.attempts + 1;
      
      if (attempts < task.maxAttempts) {
        await db.put('ai_task_queue', {
          ...task,
          status: 'queued', // Put back to queue for retry
          attempts,
          error: e.message
        });
      } else {
        await db.put('ai_task_queue', {
          ...task,
          status: 'failed',
          attempts,
          completed_at: new Date().toISOString(),
          error: e.message
        });
      }

      // Record failed usage
      await AIUsageMonitor.recordUsage({
        model: (AIRouterService as any)._resolveModel(task.type),
        taskType: task.type,
        tokensUsed: 0,
        latencyMs: Date.now() - startTime,
        success: false,
        error: e.message
      });
    }
  },

  /**
   * Resume processing on application load
   */
  async resume() {
    const db = await getDB();
    // Reset 'running' tasks to 'queued' if they were stuck from a crash
    const tx = db.transaction('ai_task_queue', 'readwrite');
    const store = tx.objectStore('ai_task_queue');
    const index = store.index('by-status');
    let cursor = await index.openCursor('running');
    while (cursor) {
      const task = cursor.value;
      task.status = 'queued';
      await cursor.update(task);
      cursor = await cursor.continue();
    }
    await tx.done;
    
    this.processNext();
  }
};
