## Problems Identified

### 1. Build Error in ExportCenter.tsx (line 179)

The CSV export path returns `parts.join('\n')` (a plain string), but the function signature requires `{ content: string; removedDuplicates: number }`. Fix: wrap the return value.

### 2. GeminiHandler Downgrades Valid Models

The last diff incorrectly mapped `gemini-2.5-flash` → `gemini-2.0-flash` and `gemini-2.5-pro` → `gemini-2.0-pro`. Gemini 2.5 models are valid and current. This forces all your API keys to hit the older 2.0 endpoint, which has stricter rate limits. Fix: remove these incorrect mappings; only map the truly deprecated 1.5 models to 2.5.

### 3. Lovable AI Edge Function Uses Invalid Model Names

The `lovable-ai` edge function uses `google/gemini-2.0-flash-001` and `google/gemini-2.0-flash-lite-001`, which are not valid models on the Lovable AI Gateway. Fix: change to `google/gemini-2.5-flash` and `google/gemini-2.5-flash-lite`.

### 4. API Key Exhaustion (Root Cause of Failures)

- **Groq 400**: Likely an invalid model name or expired free-tier key.
- **Gemini 429**: All ~12 of your API keys are rate-limited because traffic is concentrated on `gemini-2.0-flash` (due to the bad mapping).
- **OpenRouter 402**: Your OpenRouter account has no credits remaining.

Fixing items 2 and 3 will restore proper model routing and reduce rate-limit pressure. The app should also prefer the Lovable AI gateway (which has its own quota) over direct API keys when the toggle is enabled.

fix rotation apis when one expires it should automatically rotate to next api and go on, if all exausts then it should wait for refereshing of apis

moreover, fix vertex api too. 

## Plan

1. **Fix ExportCenter build error** — wrap CSV return on line 179 with `{ content: ..., removedDuplicates }`.
2. **Fix GeminiHandler model mapping** — only map `1.5-flash` → `2.5-flash` and `1.5-pro` → `2.5-pro`. Remove the incorrect 2.5→2.0 downgrades.
3. **Fix lovable-ai edge function models** — use `google/gemini-2.5-flash` (heavy) and `google/gemini-2.5-flash-lite` (light).