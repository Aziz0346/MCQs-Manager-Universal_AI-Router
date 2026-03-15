import type { AIProviderHandler, AIRequestOptions, AIResponsePayload, AIProviderError } from './types';

/**
 * VertexHandler — "Premium Tier" provider.
 * 
 * Uses the same Google Generative Language API as GeminiHandler (API-key auth),
 * but is treated as a separate routing tier ("paid") so Premium Overdrive mode
 * exclusively routes through these keys, keeping free-tier keys untouched.
 * 
 * If no API key is provided (keyless / service-account mode), it falls back
 * to the vertex-proxy Supabase Edge Function which uses a GCP service account.
 * 
 * Higher default maxOutputTokens (8192 vs 4096) for premium quality.
 */
export class VertexHandler implements AIProviderHandler {
  platform = 'vertex' as const;

  /**
   * Translates internal aliases to official Gemini model IDs
   */
  _resolveModel(model: string): string {
    const m = model.toLowerCase();
    
    // Ensure accurate prefix for direct REST calls
    if (!m.startsWith('models/')) {
      const baseModel = m.replace('gemini-', '');
      return `models/gemini-${baseModel}`;
    }
    
    return m;
  }

  formatRequest(prompt: string, model: string, apiKey: string, options?: AIRequestOptions) {
    const actualModel = this._resolveModel(model);

    const parts: { text?: string; inlineData?: { data: string; mimeType: string } }[] = [{ text: prompt }];

    // Add images if present
    if (options?.images && options.images.length > 0) {
      for (const b64 of options.images) {
        const b64Data = b64.includes(',') ? b64.split(',')[1] : b64;
        parts.push({
          inlineData: { data: b64Data, mimeType: 'image/jpeg' }
        });
      }
    }

    const body: Record<string, unknown> = {
      contents: [{ role: 'user', parts }],
      generationConfig: {
        temperature: options?.force_json_mode ? 0.2 : (options?.temperature ?? 0.7),
        maxOutputTokens: options?.max_tokens ?? 8192,
      },
    };

    if (options?.system_prompt) {
      body.systemInstruction = { parts: [{ text: options.system_prompt }] };
    }

    if (options?.force_json_mode && options?.response_json_schema) {
      const config = body.generationConfig as Record<string, unknown>;
      config.responseMimeType = 'application/json';
      config.responseSchema = options.response_json_schema;
    }

    // If we have an API key, call Google Generative Language API directly (like GeminiHandler)
    if (apiKey && apiKey.trim().length > 0) {
      const url = `https://generativelanguage.googleapis.com/v1beta/${actualModel}:generateContent?key=${apiKey}`;
      return {
        url,
        init: {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        },
      };
    }

    // Keyless mode: forward through vertex-proxy edge function (service account auth)
    const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
    const functionUrl = `${supabaseUrl}/functions/v1/vertex-proxy`;
    const supabaseAnonKey = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY;

    const proxyBody = {
      model: actualModel,
      payload: body,
      location: options?.gcp_location || 'us-central1',
    };

    return {
      url: functionUrl,
      init: {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${supabaseAnonKey}`,
          'apikey': supabaseAnonKey,
        },
        body: JSON.stringify(proxyBody),
      },
    };
  }

  async parseResponse(response: Response): Promise<AIResponsePayload> {
    const data = await response.json();
    let text = data?.candidates?.[0]?.content?.parts?.[0]?.text ?? '';
    const tokens_used = data?.usageMetadata?.totalTokenCount;
    
    // Strip markdown code fences that models sometimes wrap JSON in
    text = text.trim();
    if (text.startsWith('```json')) {
      text = text.slice(7);
    } else if (text.startsWith('```')) {
      text = text.slice(3);
    }
    if (text.endsWith('```')) {
      text = text.slice(0, -3);
    }
    text = text.trim();
    
    return { text, tokens_used };
  }

  estimateTokens(text: string): number {
    return Math.ceil(text.split(/\s+/).length * 1.3);
  }

  /** Build a proxy-fallback request (used when direct API key gets rate-limited) */
  formatProxyFallback(prompt: string, model: string, options?: AIRequestOptions) {
    const actualModel = this._resolveModel(model);

    const parts: { text?: string; inlineData?: { data: string; mimeType: string } }[] = [{ text: prompt }];
    if (options?.images && options.images.length > 0) {
      for (const b64 of options.images) {
        const b64Data = b64.includes(',') ? b64.split(',')[1] : b64;
        parts.push({ inlineData: { data: b64Data, mimeType: 'image/jpeg' } });
      }
    }

    const body: Record<string, unknown> = {
      contents: [{ role: 'user', parts }],
      generationConfig: {
        temperature: options?.force_json_mode ? 0.2 : (options?.temperature ?? 0.7),
        maxOutputTokens: options?.max_tokens ?? 8192,
      },
    };
    if (options?.system_prompt) {
      body.systemInstruction = { parts: [{ text: options.system_prompt }] };
    }
    if (options?.force_json_mode && options?.response_json_schema) {
      const config = body.generationConfig as Record<string, unknown>;
      config.responseMimeType = 'application/json';
      config.responseSchema = options.response_json_schema;
    }

    const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
    const functionUrl = `${supabaseUrl}/functions/v1/vertex-proxy`;
    const supabaseAnonKey = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY;

    return {
      url: functionUrl,
      init: {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${supabaseAnonKey}`,
          'apikey': supabaseAnonKey,
        },
        body: JSON.stringify({
          model: actualModel,
          payload: body,
          location: options?.gcp_location || 'us-central1',
        }),
      },
    };
  }

  normalizeError(status: number, body: string): AIProviderError {
    if (status === 429) return { type: 'rate_limit', message: 'Premium tier rate limit exceeded' };
    if (status === 401 || status === 403) return { type: 'auth', message: 'Premium tier authentication failed. Check your API key or service account.' };
    if (status === 400) {
      const lower = body.toLowerCase();
      if (lower.includes('invalid') || lower.includes('filter') || lower.includes('blocked'))
        return { type: 'user_error', message: `Premium tier rejected input: ${body.slice(0, 200)}` };
    }
    if (status === 404) return { type: 'fatal', message: 'Model not found. Check the model name.' };
    return { type: 'fatal', message: `Premium tier error ${status}: ${body.slice(0, 200)}` };
  }
}
