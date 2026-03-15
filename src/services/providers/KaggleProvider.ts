import type { AITaskType } from '@/lib/types';
import { BaseProvider } from './BaseProvider';
import type { AIProviderName, AIProviderOptions, AIProviderResult } from './types';
import { StorageService } from '../StorageService';

export class KaggleProvider extends BaseProvider {
  name: AIProviderName = 'kaggle';

  async execute(
    task_type: AITaskType,
    payload: unknown,
    options?: AIProviderOptions
  ): Promise<AIProviderResult> {
    const model = options?.model || 'kaggle-llama-3-gpu';
    
    return this.trackPerformance(model, async () => {
      let tunnelUrl = await this.getTunnelUrl();
      if (!tunnelUrl) throw new Error('Kaggle tunnel URL not configured');

      // Enforce absolute URL to prevent hitting the local Vite proxy
      if (!tunnelUrl.startsWith('http')) {
        tunnelUrl = `https://${tunnelUrl}`;
      }

      const key = await this.getApiKey();
      
      // Determine if we use the custom /process-mcq endpoint or standard OpenAI-like completions
      const isCustomEndpoint = tunnelUrl.includes('/process-mcq');
      const url = isCustomEndpoint ? tunnelUrl : `${tunnelUrl}/v1/chat/completions`;

      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'ngrok-skip-browser-warning': 'true',
      };
      if (key) {
        headers['Authorization'] = `Bearer ${key}`;
      }

      const body = isCustomEndpoint 
        ? { question: typeof payload === 'string' ? payload : JSON.stringify(payload) }
        : {
            model,
            messages: [{ role: 'user', content: this.getPrompt(task_type, payload) }],
            temperature: options?.temperature ?? 0.5,
            max_tokens: options?.max_tokens ?? 4096,
          };

      const response = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: options?.signal,
      });

      if (!response.ok) {
        const body = await response.text();
        const error = new Error(`Kaggle API error ${response.status}: ${body.slice(0, 200)}`);
        (error as unknown as { status: number }).status = response.status;
        throw error;
      }

      let data;
      const responseText = await response.text();
      try {
        data = JSON.parse(responseText);
      } catch (parseError) {
        throw new Error(`Kaggle API returned HTML or invalid JSON (Status: ${response.status}). Expected JSON. Response: ${responseText.slice(0, 150).replace(/\n/g, ' ')}`);
      }
      
      // Handle both custom and standard response formats
      const text = isCustomEndpoint ? data.result : data.choices[0].message.content;
      const tokens = isCustomEndpoint ? Math.ceil(text.length / 4) : (data.usage?.total_tokens ?? 0);

      return {
        text,
        tokens_used: tokens,
      };
    });
  }

  private async getTunnelUrl(): Promise<string | null> {
    const instances = await StorageService.getProviderInstances();
    const instance = instances.find(p => p.platform === 'kaggle' && p.active);
    return (instance?.config?.['tunnelUrl'] as string) || null;
  }

  private async getApiKey(): Promise<string | null> {
    const instances = await StorageService.getProviderInstances();
    const instance = instances.find(p => p.platform === 'kaggle' && p.active);
    if (!instance) return null;
    
    const keys = await StorageService.getProviderKeys(instance.id);
    const activeKey = keys.find(k => k.active);
    return activeKey?.api_key || null;
  }
}
