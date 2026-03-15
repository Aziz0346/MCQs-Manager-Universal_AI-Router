import type { AIPlatform } from '@/lib/types';
import type { AIProviderHandler, AIRequestOptions, AIResponsePayload, AIProviderError } from './types';

export class SelfHostedHandler implements AIProviderHandler {
  platform: AIPlatform = 'self_hosted';

  formatRequest(prompt: string, model: string, apiKey: string, options?: AIRequestOptions): { url: string; init: RequestInit } {
    // For self-hosted, the model field stores the base_url
    // The apiKey is the X-API-Key header value
    const baseUrl = model.replace(/\/+$/, '');
    // Map AI task types to cloud job task types
    const taskTypeMap: Record<string, string> = {
      generate_mcqs: 'mcq_generate',
      extract_mcqs_from_image: 'image_extract',
      paraphrase_stem: 'paraphrase',
      generate_explanation: 'generate_explanation',
    };
    const resolvedTask = taskTypeMap[options?.taskType ?? ''] ?? 'text_extract';

    const body: Record<string, unknown> = { prompt, task_type: resolvedTask };
    if (options?.images?.length) {
      body.task_type = 'image_extract';
      body.images = options.images;
    }

    return {
      url: `${baseUrl}/jobs`,
      init: {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-API-Key': apiKey,
        },
        body: JSON.stringify(body),
      },
    };
  }

  async parseResponse(response: Response): Promise<AIResponsePayload> {
    const data = await response.json();
    // The self-hosted server returns { job_id, status } for async jobs
    // or { text, tokens_used } for synchronous responses
    if (data.text) {
      return { text: data.text, tokens_used: data.tokens_used ?? 0 };
    }
    // Return job submission confirmation as text
    return { text: JSON.stringify(data), tokens_used: 0 };
  }

  estimateTokens(text: string): number {
    return Math.ceil(text.split(/\s+/).filter(Boolean).length * 1.3);
  }

  normalizeError(status: number, body: string): AIProviderError {
    if (status === 429) return { type: 'rate_limit', message: 'Self-hosted server rate limited' };
    if (status === 401 || status === 403) return { type: 'auth', message: 'Invalid API key for self-hosted server' };
    if (status >= 400 && status < 500) return { type: 'user_error', message: `Self-hosted error ${status}: ${body.slice(0, 200)}` };
    return { type: 'fatal', message: `Self-hosted server error ${status}: ${body.slice(0, 200)}` };
  }
}
