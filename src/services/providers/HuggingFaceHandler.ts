import type { AIProviderHandler, AIRequestOptions, AIResponsePayload, AIProviderError } from './types';

/**
 * HuggingFace handler — bart-only (facebook/bart-large-mnli).
 * Only supports zero-shot classification (quick_classify).
 * All other task types fail fast with an explicit error.
 */
const BART_MODEL = 'facebook/bart-large-mnli';

export class HuggingFaceHandler implements AIProviderHandler {
  platform = 'huggingface' as const;

  formatRequest(prompt: string | string[], model: string, _apiKey: string, options?: AIRequestOptions) {
    const isClassification = options?.taskType === 'quick_classify';

    if (!isClassification) {
      // HuggingFace is classification-only; reject non-classify tasks
      throw new Error('HuggingFace provider only supports quick_classify tasks. Use a different provider for text generation.');
    }

    // Always use bart for classification
    model = BART_MODEL;

    const isDev = typeof window !== 'undefined' && window.location.hostname === 'localhost';

    if (isClassification) {
      // Zero-shot classification via classic inference API
      const hfBody = {
        inputs: Array.isArray(prompt) ? prompt : [prompt],
        parameters: {
          candidate_labels: options?.candidate_labels && options.candidate_labels.length > 0
            ? options.candidate_labels
            : ['general'],
        },
      };

      if (isDev) {
        const apiKey = _apiKey || import.meta.env.VITE_HUGGINGFACE_API_KEY || '';
        return {
          url: `/hf-api/models/${model}`,
          init: {
            method: 'POST' as const,
            headers: {
              'Content-Type': 'application/json',
              ...(apiKey ? { 'Authorization': `Bearer ${apiKey}` } : {})
            },
            body: JSON.stringify(hfBody),
          },
        };
      }

      const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
      const supabaseAnonKey = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY;
      return {
        url: `${supabaseUrl}/functions/v1/huggingface-proxy`,
        init: {
          method: 'POST' as const,
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${supabaseAnonKey}`,
            'apikey': supabaseAnonKey,
          },
          body: JSON.stringify({ model, body: hfBody }),
        },
      };
    }

    // Text generation removed — bart-only, classification-only handler.
    // This code path is unreachable due to the guard above.
    throw new Error('HuggingFace handler: unreachable code path');
  }

  async parseResponse(response: Response): Promise<AIResponsePayload> {
    const data = await response.json();

    // Classification result: array of {sequence, labels[], scores[]}
    if (Array.isArray(data) && data.length > 0 && data[0]?.labels) {
      return {
        text: data[0].labels[0] || '',
        results: data.map((r: any) => r.labels?.[0] || ''),
      };
    }

    // Single classification result (non-batched)
    if (data?.labels && Array.isArray(data.labels) && data.labels.length > 0) {
      return { text: data.labels[0], results: [data.labels[0]] };
    }

    // OpenAI-compatible chat completions response
    if (data?.choices && Array.isArray(data.choices) && data.choices.length > 0) {
      let text = data.choices[0]?.message?.content || '';
      text = extractJsonFromText(text);
      return { text };
    }

    // Legacy text generation result
    let text = '';
    if (Array.isArray(data) && data[0]?.generated_text) {
      text = data[0].generated_text;
    } else if (data?.generated_text) {
      text = data.generated_text;
    } else if (Array.isArray(data) && data[0]?.[0]?.generated_text) {
      text = data[0][0].generated_text;
    }

    text = extractJsonFromText(text);
    return { text };
  }

  estimateTokens(text: string): number {
    return Math.ceil(text.split(/\s+/).length * 1.3);
  }

  normalizeError(status: number, body: string): AIProviderError {
    if (status === 429) return { type: 'rate_limit', message: 'HuggingFace rate limit exceeded' };
    if (status === 401 || status === 403) return { type: 'auth', message: 'HuggingFace authentication failed' };

    let errMsg = body.slice(0, 200);
    try {
      const parsed = JSON.parse(body);
      if (parsed.error) {
        errMsg = typeof parsed.error === 'string' ? parsed.error : JSON.stringify(parsed.error);
        if (Array.isArray(parsed.error)) errMsg = parsed.error.join(', ');
      }
    } catch {
      // Ignored
    }

    if (status === 400 || status === 422) return { type: 'user_error', message: `HuggingFace rejected input: ${errMsg}` };
    if (status === 404) return { type: 'fatal', message: `HuggingFace model not found: ${errMsg}` };
    return { type: 'fatal', message: `HuggingFace error ${status}: ${errMsg}` };
  }
}

function extractJsonFromText(text: string): string {
  const jsonBlockMatch = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (jsonBlockMatch?.[1]) {
    return jsonBlockMatch[1].trim();
  }
  const firstBrace = text.search(/[{[]/);
  const lastBrace = Math.max(text.lastIndexOf('}'), text.lastIndexOf(']'));
  if (firstBrace !== -1 && lastBrace !== -1 && lastBrace > firstBrace) {
    return text.slice(firstBrace, lastBrace + 1);
  }
  return text;
}
