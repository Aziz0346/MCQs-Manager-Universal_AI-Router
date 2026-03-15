import type { AITaskType } from '@/lib/types';
import { BaseProvider } from './BaseProvider';
import type { AIProviderName, AIProviderOptions, AIProviderResult } from './types';
import { StorageService } from '../StorageService';
import { GeminiHandler } from './GeminiHandler';

export class GeminiProvider extends BaseProvider {
  name: AIProviderName = 'gemini';
  private handler = new GeminiHandler();

  async execute(
    taskType: AITaskType,
    payload: unknown,
    options?: AIProviderOptions
  ): Promise<AIProviderResult> {
    const model = options?.model || this.getDefaultModel(taskType);
    
    return this.trackPerformance(model, async () => {
      // 1. Get API Key
      const key = await this.getApiKey();
      if (!key && !options?.model?.includes('vertex')) {
        throw new Error('Gemini API key not found');
      }

      // 2. Format Request
      const prompt = this.getPrompt(taskType, payload);
      const { url, init } = this.handler.formatRequest(prompt, model, key || '', {
        ...options,
        system_prompt: options?.system_prompt,
      });

      // 3. Execute
      const response = await fetch(url, init);
      if (!response.ok) {
        const body = await response.text();
        const err = this.handler.normalizeError(response.status, body);
        const error = new Error(err.message);
        (error as unknown as { status: number }).status = response.status;
        throw error;
      }

      // 4. Parse
      const result = await this.handler.parseResponse(response);
      return result;
    });
  }

  private getDefaultModel(taskType: AITaskType): string {
    switch (taskType) {
      case 'generate_mcqs':
      case 'concept_extract':
        return 'gemini-3.1-flash-lite';
      case 'semantic_embedding':
        return 'gemini-embedding-2';
      default:
        return 'gemini-2.5-flash-lite';
    }
  }

  private async getApiKey(): Promise<string | null> {
    const instances = await StorageService.getProviderInstances();
    // Support both 'google' and 'gemini' naming conventions
    const gemini = instances.find(p => (p.platform === 'google' || p.platform === 'gemini') && p.active);
    if (!gemini) {
      console.warn('[GeminiProvider] No active Gemini/Google provider found in storage');
      return null;
    }
    
    const keys = await StorageService.getProviderKeys(gemini.id);
    const activeKey = keys.find(k => k.active);
    return activeKey?.api_key || null;
  }
}
