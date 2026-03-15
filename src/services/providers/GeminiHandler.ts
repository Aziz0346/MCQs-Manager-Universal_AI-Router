import type { AIProviderHandler, AIRequestOptions, AIResponsePayload, AIProviderError } from './types';

export class GeminiHandler implements AIProviderHandler {
  platform = 'google' as const;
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
    
    const url = `https://generativelanguage.googleapis.com/v1beta/${actualModel}:generateContent?key=${apiKey}`;
    const parts: { text?: string; inlineData?: { data: string; mimeType: string } }[] = [{ text: prompt }];
    
    // Add images if present
    if (options?.images && options.images.length > 0) {
      for (const b64 of options.images) {
        // Assume png/jpeg, strip data URL prefix if present
        const b64Data = b64.includes(',') ? b64.split(',')[1] : b64;
        parts.push({
          inlineData: { data: b64Data, mimeType: 'image/jpeg' }
        });
      }
    }

    // Use native systemInstruction field instead of concatenating into user content
    const body: Record<string, unknown> = {
      contents: [{ parts }],
      generationConfig: {
        temperature: options?.force_json_mode ? 0.2 : (options?.temperature ?? 0.7),
        maxOutputTokens: options?.max_tokens ?? 4096,
      },
    };

    // Separate system instruction into dedicated field
    if (options?.system_prompt) {
      body.systemInstruction = { parts: [{ text: options.system_prompt }] };
    }

    // Native JSON mode: enforce schema at API level
    if (options?.force_json_mode && options?.response_json_schema) {
      body.generationConfig.responseMimeType = 'application/json';
      body.generationConfig.responseSchema = options.response_json_schema;
    }

    return {
      url,
      init: {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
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

  normalizeError(status: number, body: string): AIProviderError {
    if (status === 429) return { type: 'rate_limit', message: 'Gemini rate limit exceeded' };
    if (status === 401 || status === 403) return { type: 'auth', message: 'Gemini authentication failed' };
    if (status === 400) {
      const lower = body.toLowerCase();
      if (lower.includes('invalid') || lower.includes('filter') || lower.includes('blocked'))
        return { type: 'user_error', message: `Gemini rejected input: ${body.slice(0, 200)}` };
    }
    return { type: 'fatal', message: `Gemini error ${status}: ${body.slice(0, 200)}` };
  }
}
