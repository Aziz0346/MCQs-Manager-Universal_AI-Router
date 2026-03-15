import type { AIProviderHandler, AIRequestOptions, AIResponsePayload, AIProviderError } from './types';

export class GroqHandler implements AIProviderHandler {
  platform = 'groq' as const;

  private static readonly MODEL_MAP: Record<string, string> = {
    'llama-3.1-70b-versatile': 'llama-3.3-70b-versatile',
    'llama-3.1-8b-instant': 'llama-3.3-70b-versatile',
  };

  formatRequest(prompt: string, model: string, apiKey: string, options?: AIRequestOptions) {
    model = GroqHandler.MODEL_MAP[model] ?? model;
    const messages: any[] = [];
    let sysPrompt = options?.system_prompt?.trim() || '';
    if (options?.force_json_mode && !sysPrompt.toLowerCase().includes('json')) {
      sysPrompt += (sysPrompt ? '\n\n' : '') + 'Please return the response in JSON format.';
    }
    
    if (sysPrompt) {
      messages.push({ role: 'system', content: sysPrompt });
    }
    messages.push({ role: 'user', content: prompt });

    const requestBody: Record<string, unknown> = {
      model,
      messages,
      temperature: options?.force_json_mode ? 0.3 : (options?.temperature ?? 0.7),
      max_tokens: options?.max_tokens ?? 4096,
      ...(options?.force_json_mode ? { response_format: { type: 'json_object' } } : {}),
    };

    const isDev = typeof window !== 'undefined' && window.location.hostname === 'localhost';

    if (isDev) {
      // Dev: Vite proxy handles CORS
      return {
        url: '/groq-api',
        init: {
          method: 'POST' as const,
          headers: {
            'Content-Type': 'application/json',
            'x-groq-api-key': apiKey,
          },
          body: JSON.stringify(requestBody),
        },
      };
    }

    // Production: route through Supabase edge function
    const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
    const supabaseAnonKey = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY;

    return {
      url: `${supabaseUrl}/functions/v1/groq-proxy`,
      init: {
        method: 'POST' as const,
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${supabaseAnonKey}`,
          'apikey': supabaseAnonKey,
          'x-groq-api-key': apiKey,
        },
        body: JSON.stringify(requestBody),
      },
    };
  }

  async parseResponse(response: Response): Promise<AIResponsePayload> {
    const data = await response.json();
    return {
      text: data?.choices?.[0]?.message?.content ?? '',
      tokens_used: data?.usage?.total_tokens,
    };
  }

  estimateTokens(text: string): number {
    return Math.ceil(text.split(/\s+/).length * 1.3);
  }

  normalizeError(status: number, body: string): AIProviderError {
    if (status === 429) return { type: 'rate_limit', message: 'Groq rate limit exceeded' };
    if (status === 401) return { type: 'auth', message: 'Groq authentication failed' };
    if (status === 400) {
      const lower = body.toLowerCase();
      if (lower.includes('invalid') || lower.includes('content'))
        return { type: 'user_error', message: `Groq rejected input: ${body.slice(0, 200)}` };
    }
    return { type: 'fatal', message: `Groq error ${status}: ${body.slice(0, 200)}` };
  }
}
