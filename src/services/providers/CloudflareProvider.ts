import type { AITaskType } from '@/lib/types';
import { BaseProvider } from './BaseProvider';
import type { AIProviderName, AIProviderOptions, AIProviderResult } from './types';
import { StorageService } from '../StorageService';

export class CloudflareProvider extends BaseProvider {
  name: AIProviderName = 'cloudflare';

  async execute(
    task_type: AITaskType,
    payload: unknown,
    options?: AIProviderOptions
  ): Promise<AIProviderResult> {
    const model = options?.model || '@cf/meta/llama-3.1-8b-instruct';
    
    return this.trackPerformance(model, async () => {
      const key = await this.getApiKey();
      const accountId = await this.getAccountId();
      if (!key || !accountId) throw new Error('Cloudflare credentials not found');

      const body = {
        messages: [] as { role: string; content: string }[],
        max_tokens: options?.max_tokens ?? 2048,
      };

      if (options?.system_prompt) {
        body.messages.push({ role: 'system', content: options.system_prompt });
      }
      body.messages.push({ role: 'user', content: this.getPrompt(task_type, payload) });

      const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/${model}`, {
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
        throw new Error(errorData?.errors?.[0]?.message || `Cloudflare API error: ${response.status}`);
      }

      const data = await response.json();
      return {
        text: data.result.response || data.result.answer || '',
        tokens_used: 0, // Cloudflare doesn't always return token counts clearly in simple run API
      };
    });
  }

  private async getApiKey(): Promise<string | null> {
    const instances = await StorageService.getProviderInstances();
    const instance = instances.find(p => p.platform === 'cloudflare' && p.active);
    if (!instance) return null;
    
    const keys = await StorageService.getProviderKeys(instance.id);
    const activeKey = keys.find(k => k.active);
    return activeKey?.api_key || null;
  }

  private async getAccountId(): Promise<string | null> {
    const instances = await StorageService.getProviderInstances();
    const instance = instances.find(p => p.platform === 'cloudflare' && p.active);
    return (instance?.config?.['accountId'] as string) || null;
  }
}
