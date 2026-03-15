import type { AITaskType } from '@/lib/types';
import { BaseProvider } from './BaseProvider';
import type { AIProviderName, AIProviderOptions, AIProviderResult } from './types';
import { StorageService } from '../StorageService';

export class CerebrasProvider extends BaseProvider {
  name: AIProviderName = 'cerebras';

  async execute(
    task_type: AITaskType,
    payload: unknown,
    options?: AIProviderOptions
  ): Promise<AIProviderResult> {
    const model = options?.model || 'llama-3.3-70b';
    
    return this.trackPerformance(model, async () => {
      const key = await this.getApiKey();
      if (!key) throw new Error('Cerebras API key not found');

      const body = {
        model,
        messages: [] as { role: string; content: string }[],
        temperature: options?.temperature ?? 0.7,
        max_tokens: options?.max_tokens ?? 4096,
        response_format: options?.force_json_mode ? { type: 'json_object' } : undefined,
      };

      if (options?.system_prompt) {
        body.messages.push({ role: 'system', content: options.system_prompt });
      }
      body.messages.push({ role: 'user', content: this.getPrompt(task_type, payload) });

      const response = await fetch('https://api.cerebras.ai/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${key}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
        signal: options?.signal,
      });

      if (!response.ok) {
        const errorData = await response.json().catch(() => ({}));
        throw new Error(errorData?.error?.message || `Cerebras API error: ${response.status}`);
      }

      const data = await response.json();
      return {
        text: data.choices[0].message.content,
        tokens_used: data.usage?.total_tokens ?? 0,
      };
    });
  }

  private async getApiKey(): Promise<string | null> {
    const instances = await StorageService.getProviderInstances();
    const instance = instances.find(p => p.platform === 'cerebras' && p.active);
    if (!instance) return null;
    
    const keys = await StorageService.getProviderKeys(instance.id);
    const activeKey = keys.find(k => k.active);
    return activeKey?.api_key || null;
  }
}
