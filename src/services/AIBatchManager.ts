import { AIRouterService } from './AIRouterService';
import { AITaskQueue } from './AITaskQueue';
import type { Question, AITaskType } from '@/lib/types';

/**
 * AIBatchManager
 * 
 * Handles dynamic batching of MCQ tasks to maximize token efficiency.
 * Target: 10-20 MCQs per request, ~6000 input tokens.
 */
export const AIBatchManager = {
  /**
   * Estimates tokens based on text length (approx 1 token per 3.5 chars)
   */
  estimateTokens(text: string): number {
    return Math.ceil(text.length / 3.5);
  },

  /**
   * Splits a large list of items into optimal batches
   */
  createBatches<T>(items: T[], targetTokens: number = 6000): T[][] {
    const batches: T[][] = [];
    let currentBatch: T[] = [];
    let currentTokens = 0;

    for (const item of items) {
      const itemStr = JSON.stringify(item);
      const itemTokens = this.estimateTokens(itemStr);

      if (currentTokens + itemTokens > targetTokens && currentBatch.length > 0) {
        batches.push(currentBatch);
        currentBatch = [];
        currentTokens = 0;
      }

      currentBatch.push(item);
      currentTokens += itemTokens;

      // Force split if batch gets too large count-wise (max 20)
      if (currentBatch.length >= 20) {
        batches.push(currentBatch);
        currentBatch = [];
        currentTokens = 0;
      }
    }

    if (currentBatch.length > 0) {
      batches.push(currentBatch);
    }

    return batches;
  },

  /**
   * Executes a task on a batch of items
   */
  async processBatch(taskType: AITaskType, items: any[]): Promise<any[]> {
    if (items.length === 0) return [];

    console.log(`[AIBatchManager] Processing ${items.length} items for ${taskType}`);
    
    // For batching, we wrap items in a payload that instructs the AI to process multiple
    const result = await AIRouterService.executeAITask<any[]>(taskType, {
      batch_items: items,
      _is_batch: true
    });

    return result;
  },

  /**
   * Enqueues batches into the AITaskQueue for asynchronous background processing.
   * fulfillment of "queue-based worker execution" requirement.
   */
  async enqueueBatch(
    taskType: AITaskType,
    questions: Question[],
    options?: {
      onQueue?: (taskId: string) => void;
      priority?: 'high' | 'normal' | 'low';
    }
  ): Promise<string[]> {
    const chunks = this.createBatches(questions);
    const taskIds: string[] = [];

    for (const chunk of chunks) {
      const taskId = await AITaskQueue.enqueue(taskType, chunk, options?.priority === 'high' ? 10 : 0);
      taskIds.push(taskId);
      options?.onQueue?.(taskId);
    }

    return taskIds;
  },
};
