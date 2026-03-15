import { v4 as uuid } from 'uuid';
import type { BackgroundTask, BackgroundTaskType } from '@/lib/types';
import { StorageService } from './StorageService';

type Listener = (tasks: BackgroundTask[]) => void;
type TaskHandler = (ctx: {
  task: BackgroundTask;
  isCancelled: () => Promise<boolean>;
  setProgress: (progress: number) => Promise<void>;
}) => Promise<unknown>;

const listeners = new Set<Listener>();
const handlers = new Map<BackgroundTaskType, TaskHandler>();

let workerStarted = false;
let processing = false;


async function waitForTaskInternal<T = unknown>(taskId: string, timeoutMs: number = 60000): Promise<T> {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const interval = setInterval(async () => {
      if (Date.now() - start > timeoutMs) {
        clearInterval(interval);
        reject(new Error(`Task wait timed out after ${timeoutMs}ms`));
        return;
      }
      const tasks = await StorageService.getBackgroundTasks();
      const task = tasks.find(t => t.id === taskId);
      if (!task) return;
      if (task.status === 'completed') {
        clearInterval(interval);
        resolve(task.result as T);
      }
      if (task.status === 'failed') {
        clearInterval(interval);
        reject(new Error(task.error_message || 'Task failed'));
      }
      if (task.status === 'cancelled') {
        clearInterval(interval);
        reject(new Error('Task cancelled'));
      }
    }, 150);
  });
}

async function notifySubscribers(): Promise<void> {
  const tasks = await StorageService.getBackgroundTasks();
  for (const listener of listeners) listener(tasks);
}

async function runNextTask(): Promise<boolean> {
  if (processing) return false;
  processing = true;

  try {
    const tasks = await StorageService.getBackgroundTasks();
    const next = tasks
      .filter(t => t.status === 'queued')
      .sort((a, b) => a.created_at.localeCompare(b.created_at))[0];

    if (!next) return false;

    const handler = handlers.get(next.type);
    if (!handler) {
      await StorageService.updateBackgroundTask(next.id, {
        status: 'failed',
        error_message: `No handler registered for task type: ${next.type}`,
        completed_at: new Date().toISOString(),
      });
      await notifySubscribers();
      return true;
    }

    let task = next;
    await StorageService.updateBackgroundTask(task.id, {
      status: 'running',
      started_at: new Date().toISOString(),
      progress: 0,
      attempts: task.attempts + 1,
      error_message: undefined,
    });
    await notifySubscribers();

    const isCancelled = async () => {
      const current = (await StorageService.getBackgroundTasks()).find(t => t.id === task.id);
      return Boolean(current?.cancel_requested);
    };

    const setProgress = async (progress: number) => {
      const clamped = Math.max(0, Math.min(100, progress));
      await StorageService.updateBackgroundTask(task.id, { progress: clamped });
      await notifySubscribers();
    };

    if (await isCancelled()) {
      await StorageService.updateBackgroundTask(task.id, {
        status: 'cancelled',
        completed_at: new Date().toISOString(),
      });
      await notifySubscribers();
      return;
    }

    try {
      const result = await handler({ task, isCancelled, setProgress });
      if (await isCancelled()) {
        await StorageService.updateBackgroundTask(task.id, {
          status: 'cancelled',
          completed_at: new Date().toISOString(),
          progress: task.progress,
        });
      } else {
        await StorageService.updateBackgroundTask(task.id, {
          status: 'completed',
          result,
          progress: 100,
          completed_at: new Date().toISOString(),
        });
      }
      await notifySubscribers();
    } catch (error) {
      const refreshed = (await StorageService.getBackgroundTasks()).find(t => t.id === task.id);
      const attempts = refreshed?.attempts ?? task.attempts + 1;
      const maxAttempts = refreshed?.max_attempts ?? task.max_attempts;

      if (attempts < maxAttempts) {
        await StorageService.updateBackgroundTask(task.id, {
          status: 'queued',
          error_message: error instanceof Error ? error.message : 'Task failed',
        });
      } else {
        await StorageService.updateBackgroundTask(task.id, {
          status: 'failed',
          error_message: error instanceof Error ? error.message : 'Task failed',
          completed_at: new Date().toISOString(),
        });
      }
      await notifySubscribers();
    }
    return true;
  } finally {
    processing = false;
  }
}

let currentPollInterval = 100;
const MIN_POLL = 100;
const MAX_POLL = 5000;

async function processLoop(): Promise<void> {
  while (workerStarted) {
    const didWork = await runNextTask();
    if (didWork) {
      // Task was processed — reset to fast polling
      currentPollInterval = MIN_POLL;
    } else {
      // No work — exponential backoff
      currentPollInterval = Math.min(currentPollInterval * 2, MAX_POLL);
    }
    await new Promise(resolve => setTimeout(resolve, currentPollInterval));
  }
}

function resetPollInterval(): void {
  currentPollInterval = MIN_POLL;
}

export const TaskQueueService = {
  registerHandler(type: BackgroundTaskType, handler: TaskHandler): void {
    handlers.set(type, handler);
  },

  async enqueueTask(type: BackgroundTaskType, payload: Record<string, unknown>): Promise<BackgroundTask> {
    const now = new Date().toISOString();
    const task: BackgroundTask = {
      id: uuid(),
      type,
      status: 'queued',
      payload,
      progress: 0,
      attempts: 0,
      max_attempts: 3,
      cancel_requested: false,
      created_at: now,
      updated_at: now,
    };

    await StorageService.createBackgroundTask(task);
    resetPollInterval(); // Wake up the loop immediately
    await notifySubscribers();
    return task;
  },

  startWorker(): void {
    if (workerStarted) return;
    workerStarted = true;
    void processLoop();
  },

  async cancelTask(id: string): Promise<void> {
    await StorageService.updateBackgroundTask(id, { cancel_requested: true });
    await notifySubscribers();
  },

  async getTasks(): Promise<BackgroundTask[]> {
    return StorageService.getBackgroundTasks();
  },

  async waitForTask<T = unknown>(taskId: string): Promise<T> {
    return waitForTaskInternal<T>(taskId);
  },

  subscribe(listener: Listener): () => void {
    listeners.add(listener);
    void notifySubscribers();
    return () => {
      listeners.delete(listener);
    };
  },
};


TaskQueueService.registerHandler('similarity_scan', async ({ task, isCancelled, setProgress }) => {
  const { findSimilarContent } = await import('./SimilarityService');
  const source = String(task.payload.sourceContent || '');
  const targets = (task.payload.targets as Array<{ id: string; title: string; text: string; type: 'artifact' | 'question' }>) || [];
  const results = await findSimilarContent(source, targets, {
    threshold: typeof task.payload.threshold === 'number' ? task.payload.threshold : undefined,
    deepScanMode: Boolean(task.payload.deepScanMode),
    onProgress: async (pct) => {
      if (await isCancelled()) throw new Error('Task cancelled');
      await setProgress(pct);
    },
  });
  await setProgress(100);
  return results;
});

TaskQueueService.registerHandler('dataset_intelligence', async ({ task, isCancelled, setProgress }) => {
  const { analyzeDataset } = await import('./DatasetIntelligenceService');
  if (await isCancelled()) throw new Error('Task cancelled');
  await setProgress(5);
  const report = await analyzeDataset(String(task.payload.datasetId || ''), {
    onProgress: async (pct) => {
      if (await isCancelled()) throw new Error('Task cancelled');
      await setProgress(pct);
    },
  });
  if (await isCancelled()) throw new Error('Task cancelled');
  await setProgress(100);
  return report;
});

TaskQueueService.registerHandler('bulk_ai_transform', async ({ task, isCancelled, setProgress }) => {
  const { TransformService } = await import('./TransformService');
  const mode = String(task.payload.mode || '');
  if (await isCancelled()) throw new Error('Task cancelled');
  await setProgress(25);
  let result: unknown;
  if (mode === 'mcqs_to_notes') result = await TransformService.mcqsToNotes((task.payload.questions as any[]) || []);
  else if (mode === 'mcqs_to_blog') result = await TransformService.mcqsToBlog((task.payload.questions as any[]) || []);
  else if (mode === 'notes_to_blog') result = await TransformService.notesToBlog(String(task.payload.markdown || ''));
  else if (mode === 'blog_to_notes') result = await TransformService.blogToNotes(String(task.payload.markdown || ''));
  else throw new Error(`Unsupported bulk transform mode: ${mode}`);
  if (await isCancelled()) throw new Error('Task cancelled');
  await setProgress(100);
  return result;
});

TaskQueueService.registerHandler('budget_forecast', async ({ task, isCancelled, setProgress }) => {
  if (await isCancelled()) throw new Error('Task cancelled');
  const aiJobs = (task.payload.aiJobs as Array<{ created_at: string; tokens_used?: number }>) || [];
  const providerKeys = (task.payload.providerKeys as Array<{ id: string; api_key: string; tokens_used: number; monthly_budget_limit?: number }>) || [];
  await setProgress(20);

  const now = Date.now();
  const sevenDaysAgo = now - 7 * 24 * 60 * 60 * 1000;
  const recentByTime = aiJobs.filter(j => new Date(j.created_at).getTime() > sevenDaysAgo);
  const recentByCount = aiJobs.slice(0, 20);
  const recentJobs = recentByTime.length < recentByCount.length ? recentByTime : recentByCount;

  const totalTokensRecent = recentJobs.reduce((s, j) => s + (j.tokens_used || 0), 0);
  const oldestRecent = recentJobs[recentJobs.length - 1];
  const daySpan = oldestRecent ? Math.max(1, (now - new Date(oldestRecent.created_at).getTime()) / (24 * 60 * 60 * 1000)) : 1;
  const avgDailyTokens = Math.round(totalTokensRecent / daySpan);

  if (await isCancelled()) throw new Error('Task cancelled');
  await setProgress(70);

  const keyForecasts = providerKeys
    .filter(k => k.monthly_budget_limit && k.monthly_budget_limit > 0)
    .map(k => {
      const remaining = (k.monthly_budget_limit! - k.tokens_used);
      const daysLeft = avgDailyTokens > 0 ? Math.round(remaining / avgDailyTokens) : 999;
      return { keyId: k.id, daysLeft: Math.max(0, daysLeft), remaining, budget: k.monthly_budget_limit! };
    });

  await setProgress(100);
  return { avgDailyTokens, keyForecasts };
});

TaskQueueService.startWorker();
