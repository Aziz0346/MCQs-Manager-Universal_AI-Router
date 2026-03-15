import type { AITaskType } from '@/lib/types';
import type { IAIProvider, AIProviderName, AIProviderOptions, AIProviderResult } from './types';

export abstract class BaseProvider implements IAIProvider {
  abstract name: AIProviderName;

  abstract execute(
    taskType: AITaskType,
    payload: any,
    options?: AIProviderOptions
  ): Promise<AIProviderResult>;

  estimateTokens(text: string): number {
    if (!text) return 0;
    // Standard rule: tokens ≈ textLength / 3.5 (roughly for English)
    return Math.ceil(text.length / 3.5);
  }

  protected async trackPerformance<T>(
    model: string,
    action: () => Promise<{ text: string; tokens_used: number }>
  ): Promise<AIProviderResult> {
    const startTime = Date.now();
    try {
      const { text, tokens_used } = await action();
      return {
        success: true,
        text,
        tokens_used,
        provider: this.name,
        model,
        latencyMs: Date.now() - startTime
      };
    } catch (error: any) {
      return {
        success: false,
        text: '',
        tokens_used: 0,
        error: error.message || 'Unknown error',
        provider: this.name,
        model,
        latencyMs: Date.now() - startTime
      };
    }
  }

  protected getPrompt(taskType: AITaskType, payload: any): string {
    if (payload?._is_batch) {
      return `Process the following ${payload.batch_items.length} items for ${taskType}:\n\n${JSON.stringify(payload.batch_items)}`;
    }
    if (typeof payload === 'string') return payload;
    return JSON.stringify(payload);
  }
}
