import type { AITaskType } from '@/lib/types';

export type AIProviderName = 'gemini' | 'groq' | 'cerebras' | 'cloudflare' | 'kaggle';

export interface AIProviderOptions {
  model?: string;
  system_prompt?: string;
  temperature?: number;
  top_p?: number;
  max_tokens?: number;
  force_json_mode?: boolean;
  response_json_schema?: any;
  signal?: AbortSignal;
  priority?: boolean;
  batch?: boolean;
}

export interface AIProviderResult {
  success: boolean;
  text: string;
  tokens_used: number;
  error?: string;
  provider: AIProviderName;
  model: string;
  latencyMs: number;
}

export interface IAIProvider {
  name: AIProviderName;
  execute(taskType: AITaskType, payload: any, options?: AIProviderOptions): Promise<AIProviderResult>;
  estimateTokens(text: string): number;
}
