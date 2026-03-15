import { getHandler } from './providers/registry';
import { StorageService } from './StorageService';
import { supabase } from '@/integrations/supabase/client';
import type { AIProviderInstance, AIProviderKey, AIJob, AITaskType, AIJobFeedback, RoutingTierUsed, AIAutonomyMode, AIRiskTolerance } from '@/lib/types';
import type { AIProviderOptions } from './providers/types';
import { v4 as uuid } from 'uuid';

export interface AIResult { success: true; text: string; tokens_used: number; results?: string[]; }
export interface AIError { success: false; error: string; providersFailed?: string[]; isQuotaExceeded?: boolean; }
export type AIOutcome = AIResult | AIError;

const MAX_CONSECUTIVE_FAILURES = 5;
const FORMAT_FAILURE_SCORE_PENALTY = 0.03;
const CIRCUIT_WINDOW_MS = 5 * 60_000;
const CIRCUIT_OPEN_MS = 5 * 60_000;
const CIRCUIT_FAILURE_THRESHOLD = 5;

/** Minimum milliseconds between requests to the same provider (free-tier safe: 5 RPM → 12s) */
const PROVIDER_MIN_SPACING_MS: Record<string, number> = {
  google: 12_000,
  vertex: 750, // 80 RPM for premium tier (paid credits)
  groq: 3_000,
  openrouter: 2_000,
  huggingface: 2_000,
  self_hosted: 0,
};

/** In-memory adaptive score adjustment cache: providerId → additive score delta */
const providerScoreAdjustments = new Map<string, number>();
const providerCooldown = new Map<string, number>();
const keyCooldown = new Map<string, number>();
const providerCircuitState = new Map<string, { failureCount: number; windowStart: number; openUntil?: number }>();
/** Tracks the last request timestamp per provider platform for rate spacing */
const lastRequestTimestamp = new Map<string, number>();

/** Wait until enough time has passed since the last request to this provider */
async function enforceRateSpacing(platform: string): Promise<void> {
  const minSpacing = PROVIDER_MIN_SPACING_MS[platform] ?? 2_000;
  if (minSpacing <= 0) return;
  const lastTs = lastRequestTimestamp.get(platform) ?? 0;
  const elapsed = Date.now() - lastTs;
  if (elapsed < minSpacing) {
    const waitMs = minSpacing - elapsed;
    console.log(`[AIService] Rate spacer: waiting ${Math.round(waitMs / 1000)}s before next ${platform} request`);
    await new Promise(r => setTimeout(r, waitMs));
  }
  lastRequestTimestamp.set(platform, Date.now());
}

/** Parse Google's retryDelay from 429 response body (e.g. "38s" → 38000ms) */
function parseGoogleRetryDelay(body: string): number | null {
  try {
    const data = JSON.parse(body);
    const details = data?.error?.details;
    if (Array.isArray(details)) {
      for (const d of details) {
        if (d?.retryDelay) {
          const match = String(d.retryDelay).match(/(\d+)/);
          if (match) return parseInt(match[1], 10) * 1000;
        }
      }
    }
  } catch { /* ignore */ }
  return null;
}

// ── Task-Aware Tiered Routing ──
type AITaskCategory = 'light_text' | 'long_form' | 'structured_json';

const TASK_ROUTING_MAP: Record<AITaskType, AITaskCategory> = {
  expand: 'long_form', rewrite_academic: 'long_form', simplify: 'light_text', to_notes: 'long_form',
  to_blog: 'long_form', generate_mcqs: 'structured_json', improve_clarity: 'light_text',
  refine_selection: 'light_text', rewrite_full: 'long_form',
  paraphrase_stem: 'light_text', generate_explanation: 'light_text',
  improve_options: 'light_text', improve_mcq: 'long_form', formatting: 'light_text',
  summarize: 'long_form', fix_grammar: 'light_text', extract_keywords: 'light_text',
  extract_mcqs_from_image: 'structured_json',
  fix_everything: 'structured_json',
  auto_categorize: 'structured_json',
  quick_classify: 'light_text',
  harvest_mcqs: 'structured_json',
  mcq_paraphrase: 'structured_json',
  mcq_improve: 'structured_json',
  difficulty_classify: 'light_text',
  concept_extract: 'structured_json',
  semantic_embedding: 'light_text',
  duplicate_detection: 'light_text',
  topic_tag: 'light_text',
};

function getProviderTier(p: AIProviderInstance): RoutingTierUsed {
  if (p.platform === 'self_hosted') return 'speed'; // self-hosted treated as speed tier
  if (p.platform === 'groq') return 'speed';
  if (p.platform === 'vertex') return 'paid';
  if (p.platform === 'google' && p.experimental) return 'free_brain';
  if (p.platform === 'google' && !p.experimental) return 'paid';
  if (p.platform === 'openrouter') return 'extended_brain';
  if (p.platform === 'huggingface') return 'speed';
  return 'extended_brain';
}

/** Get tier preference order for a task category */
function getTierOrder(
  category: AITaskCategory,
  autonomyLevel: AIAutonomyMode,
  riskTolerance: AIRiskTolerance
): RoutingTierUsed[] {
  if (autonomyLevel === 'autonomous' && riskTolerance === 'aggressive') {
    switch (category) {
      case 'light_text':
      case 'structured_json':
        return ['speed', 'paid', 'free_brain', 'extended_brain'];
      case 'long_form':
        return ['free_brain', 'paid', 'extended_brain', 'speed'];
    }
  }

  // Define routing orders per category
  switch (category) {
    case 'light_text':
      // 1. Speed Layer, 2. Free Brain, 3. Extended Brain, 4. Paid
      return ['speed', 'free_brain', 'extended_brain', 'paid'];
    case 'long_form':
      // 1. Free Brain, 2. Extended Brain, 3. Paid, 4. Speed
      return ['free_brain', 'extended_brain', 'paid', 'speed'];
    case 'structured_json':
      // 1. Extended Brain, 2. Paid, 3. Free Brain, 4. Speed
      return ['extended_brain', 'paid', 'free_brain', 'speed'];
  }
}

/** Prompt hardening: prepend category-specific guidance */
function getPromptHardening(category: AITaskCategory): string {
  if (category === 'long_form') return 'FORMATTING GUIDANCE: Use clear headings and structured sections. Avoid repetition.\n\n';
  if (category === 'light_text') return 'BREVITY CONSTRAINT: Keep output concise and focused.\n\n';
  return '';
}

function applyPaidFallbackPolicy(
  providers: AIProviderInstance[],
  autonomyLevel: AIAutonomyMode,
  riskTolerance: AIRiskTolerance,
  paidModeEnabled: boolean
): AIProviderInstance[] {
  const nonPaid = providers.filter((provider) => getProviderTier(provider) !== 'paid');
  const paid = providers.filter((provider) => getProviderTier(provider) === 'paid');

  if (!paidModeEnabled) return nonPaid;

  if (riskTolerance === 'conservative') return nonPaid;
  if (riskTolerance === 'balanced') return [...nonPaid, ...paid];

  if (autonomyLevel === 'autonomous') return [...paid, ...nonPaid];
  if (nonPaid.length <= 1) return [...paid, ...nonPaid];
  return [nonPaid[0], ...paid, ...nonPaid.slice(1)];
}

/** Compute adaptive provider score from historical feedback and job data */
function computeProviderScore(
  providerId: string,
  feedbackList: AIJobFeedback[],
  jobs: AIJob[]
): number {
  const providerJobs = jobs.filter(j => j.provider_instance_id === providerId);
  const providerFeedback = feedbackList.filter(f => f.provider_instance_id === providerId);

  const totalJobs = providerJobs.length;
  if (totalJobs === 0) {
    return 0.5 + (providerScoreAdjustments.get(providerId) ?? 0);
  }

  const completed = providerJobs.filter(j => j.status === 'completed').length;
  const failed = providerJobs.filter(j => j.status === 'failed').length;
  const successRate = completed / totalJobs;
  const errorRate = failed / totalJobs;

  const avgRating = providerFeedback.length > 0
    ? providerFeedback.reduce((s, f) => s + f.rating, 0) / providerFeedback.length
    : 3.0;

  const totalTokens = providerJobs.reduce((s, j) => s + (j.tokens_used || 0), 0);
  const avgTokensPerReq = completed > 0 ? totalTokens / completed : 0;
  const avgTokensNorm = Math.min(avgTokensPerReq / 5000, 1);

  const rawScore = (successRate * 0.4) + ((avgRating / 5) * 0.3) - (errorRate * 0.2) - (avgTokensNorm * 0.1);

  // Cold start protection: blend with neutral baseline when < 10 jobs
  const adjustment = providerScoreAdjustments.get(providerId) ?? 0;
  if (totalJobs < 10) {
    const weight = totalJobs / 10;
    return (weight * rawScore + (1 - weight) * 0.5) + adjustment;
  }

  return rawScore + adjustment;
}

function applyProviderScorePenalty(providerId: string, decrement: number): void {
  const current = providerScoreAdjustments.get(providerId) ?? 0;
  providerScoreAdjustments.set(providerId, current - decrement);
}

function validateMCQSchema(payload: unknown): payload is Array<Record<string, unknown>> {
  if (!Array.isArray(payload)) return false;
  const requiredKeys = ['analysis_reasoning', 'question', 'option_a', 'option_b', 'option_c', 'option_d', 'correct_option', 'explanation'];
  return payload.every((item) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return false;
    return requiredKeys.every((key) => key in item);
  });
}

function registerProviderFailure(providerId: string) {
  const failureNow = Date.now();
  const currentState = providerCircuitState.get(providerId);
  const isInWindow = !!currentState && (failureNow - currentState.windowStart) <= CIRCUIT_WINDOW_MS;
  const failureCount = isInWindow && currentState ? currentState.failureCount + 1 : 1;

  providerCircuitState.set(providerId, {
    failureCount,
    windowStart: isInWindow && currentState ? currentState.windowStart : failureNow,
    openUntil: failureCount >= CIRCUIT_FAILURE_THRESHOLD ? failureNow + CIRCUIT_OPEN_MS : currentState?.openUntil,
  });
}

export const AIService = {
  estimateTokens(text: string | string[]): number {
    if (Array.isArray(text)) {
      return text.reduce((sum, s) => sum + Math.ceil(s.split(/\s+/).filter(Boolean).length * 1.3), 0);
    }
    return Math.ceil(text.split(/\s+/).filter(Boolean).length * 1.3);
  },

  async executeAITask(
    taskType: AITaskType,
    prompt: string | string[],
    options?: AIRequestOptions & { allowHighTokenRequest?: boolean; batchSubject?: string; isPremiumMode?: boolean }
  ): Promise<AIOutcome> {
    // ── Lovable AI Mode: Route through Lovable Cloud unless Premium Mode is active ──
    const lovableAIEnabled = await StorageService.getSetting('lovable_ai_enabled');
    const isLovableTask = lovableAIEnabled && !options?.isPremiumMode && typeof prompt === 'string';
    
    if (isLovableTask) {
      const res = await this._executeLovableAI(taskType, prompt, options);
      if (res.success || !res.isQuotaExceeded) return res;
      // If quota exceeded, we fall back to other providers below
      console.log('Lovable AI quota exceeded, falling back to local providers...');
    }

    const promptTokens = this.estimateTokens(prompt);
    if (promptTokens > 20_000 && !options?.allowHighTokenRequest) {
      return {
        success: false,
        error: `This request is estimated at ${promptTokens.toLocaleString()} tokens, which exceeds the 20,000-token safety limit. Confirm and retry with allowHighTokenRequest: true.`,
      };
    }

    const [experimentalMode, paidModeEnabled, autonomyMode, riskTolerance, allProviders, taskOverrides] = await Promise.all([
      StorageService.getSetting('experimental_mode'),
      StorageService.getSetting('paid_mode_enabled'),
      StorageService.getSetting('ai_autonomy_level'),
      StorageService.getSetting('risk_tolerance'),
      StorageService.getProviderInstances(),
      StorageService.getSetting('ai_task_overrides') as Promise<Record<string, string> | undefined>,
    ]);

    const activeAutonomy: AIAutonomyMode = (autonomyMode as AIAutonomyMode) || 'assisted';
    const activeRisk: AIRiskTolerance = (riskTolerance as AIRiskTolerance) || 'balanced';

    // Determine task category with prompt-length override
    let category = TASK_ROUTING_MAP[taskType];
    if (prompt.length < 2000 && category !== 'structured_json') category = 'light_text';
    if (prompt.length > 10000) category = 'long_form';

    const tierOrder = getTierOrder(category, activeAutonomy, activeRisk);

    const now = Date.now();
    const eligible = allProviders.filter(p => {
      if (!p.active) return false;
      const circuit = providerCircuitState.get(p.id);
      if (circuit?.openUntil && now < circuit.openUntil) return false;
      const cooldownExpiry = providerCooldown.get(p.id);
      if (cooldownExpiry && now < cooldownExpiry) return false;
      return tierOrder.includes(getProviderTier(p));
    });

    // Load feedback + recent jobs for adaptive scoring
    const [allFeedback, recentJobs] = await Promise.all([
      StorageService.getAllAIJobFeedback(500),
      StorageService.getAIJobs(200),
    ]);

    // Precompute adaptive score snapshot
    const providerScoreSnapshot = new Map<string, number>(
      eligible.map(provider => [provider.id, computeProviderScore(provider.id, allFeedback, recentJobs)])
    );

    // Sort: tier first, then adaptive score, then experimental, then priority
    eligible.sort((a, b) => {
      const aTier = tierOrder.indexOf(getProviderTier(a));
      const bTier = tierOrder.indexOf(getProviderTier(b));
      if (aTier !== bTier) return aTier - bTier;

      const aScore = providerScoreSnapshot.get(a.id) ?? 0.5;
      const bScore = providerScoreSnapshot.get(b.id) ?? 0.5;
      if (Math.abs(aScore - bScore) > 0.05) return bScore - aScore;

      if (experimentalMode && a.experimental !== b.experimental) return a.experimental ? -1 : 1;
      return a.priority - b.priority;
    });

    // Check for explicit task override or Premium Mode
    let overrideProvider: AIProviderInstance | undefined = undefined;
    if (options?.isPremiumMode) {
      const p = allProviders.find(x => x.platform === 'vertex' && x.active && x.consecutive_failures < MAX_CONSECUTIVE_FAILURES);
      if (p) overrideProvider = p;
    } else if (taskOverrides?.[taskType]) {
      const pId = taskOverrides[taskType];
      const p = allProviders.find(x => x.id === pId);
      if (p && p.active && p.consecutive_failures < MAX_CONSECUTIVE_FAILURES) {
        // Enforce paid toggle even for overrides to guarantee "no consumption" when disabled
        if (paidModeEnabled || getProviderTier(p) !== 'paid') {
          const circuit = providerCircuitState.get(p.id);
          const cooldownExpiry = providerCooldown.get(p.id);
          const now = Date.now();
          if (!(circuit?.openUntil && now < circuit.openUntil) && !(cooldownExpiry && now < cooldownExpiry)) {
            overrideProvider = p;
          }
        }
      }
    }

    let policyEligible = applyPaidFallbackPolicy(eligible, activeAutonomy, activeRisk, !!paidModeEnabled);

    if (options?.isPremiumMode) {
      // In premium mode, we ONLY want to use Vertex AI. No fallbacks to free tiers.
      policyEligible = overrideProvider ? [overrideProvider] : [];
    } else if (overrideProvider) {
      // Put the override at the very front of the eligible list
      policyEligible = [overrideProvider, ...policyEligible.filter(x => x.id !== overrideProvider!.id)];
    }

    // Task-specific provider filtering:
    // quick_classify → ONLY HuggingFace (zero-shot classification)
    if (taskType === 'quick_classify') {
      const hfProviders = policyEligible.filter(p => p.platform === 'huggingface');
      if (hfProviders.length > 0) {
        policyEligible = hfProviders;
      } else {
        // No HuggingFace provider available — fail fast with actionable error
        return { 
          success: false, 
          error: 'Quick Classify requires a HuggingFace provider. Please add and activate a HuggingFace provider in Settings → AI Providers.' 
        };
      }
    } else {
      // For ALL OTHER tasks, EXCLUDE HuggingFace (it only supports classification)
      policyEligible = policyEligible.filter(p => p.platform !== 'huggingface');
    }

    if (policyEligible.length === 0) {
      return { success: false, error: 'No active AI providers configured, or all eligible providers are disabled by current policies (e.g., Paid Mode disabled).' };
    }

    // JSON strictness + prompt hardening (provider-aware for MCQ tasks)
    let effectivePrompt = prompt;

    // Shared MCQ system prompt for all providers
    const batchContext = options?.batchSubject ? `\nThe questions in this batch are primarily about: "${options.batchSubject}". Maintain context based on this subject.` : '';
    const mcqSystemPrompt = 'You are an expert academic examiner. Extract multiple-choice questions from the provided input. Paraphrase every question stem to make it unique and clear. Extract exactly four options. DO NOT shuffle the order of options A, B, C, D; keep them exactly as they appear in the source. Determine the correct answer. Generate a concise explanation paragraph (3-5 sentences, max 80 words) for the correct answer that briefly addresses why key distractors are wrong. No bullet points, no option-by-option breakdown. NEVER include references, sources, or citations. NEVER output conversational text, introductions, or conclusions.' + batchContext;

    const compactJsonTasks = ['fix_everything', 'improve_mcq', 'paraphrase_stem', 'formatting', 'auto_categorize', 'improve_options'];
    const isJsonTask = taskType === 'generate_mcqs' || taskType === 'extract_mcqs_from_image' || compactJsonTasks.includes(taskType);

    // Gemini-specific MCQ options: native JSON mode + responseSchema
    const geminiMcqOptions: AIRequestOptions = {
      system_prompt: mcqSystemPrompt,
      force_json_mode: true,
      response_json_schema: {
        type: 'ARRAY',
        items: {
          type: 'OBJECT',
          properties: {
            analysis_reasoning: { type: 'STRING', description: 'Step-by-step logical analysis determining the correct answer before generating the question.' },
            question: { type: 'STRING', description: 'The paraphrased question stem' },
            option_a: { type: 'STRING' },
            option_b: { type: 'STRING' },
            option_c: { type: 'STRING' },
            option_d: { type: 'STRING' },
            correct_option: { type: 'STRING', description: "Strictly 'A', 'B', 'C', or 'D'" },
            explanation: { type: 'STRING', description: 'A concise explanation paragraph (3-5 sentences, max 80 words). No bullet points, no sources.' },
            subject: { type: 'STRING', description: 'The subject area (e.g., Anatomy, Physics)' },
            topics: { type: 'ARRAY', items: { type: 'STRING' }, description: 'Array of 1-3 relevant topics' },
            category: { type: 'STRING', description: 'High-level category for grouping' },
            difficulty: { type: 'STRING', description: "One of 'easy', 'medium', or 'hard'" },
            tags: { type: 'ARRAY', items: { type: 'STRING' }, description: 'Array of 2-5 keyword tags for searchability' },
            paper_info: { type: 'STRING', description: 'Source paper metadata if applicable' },
          },
          required: ['analysis_reasoning', 'question', 'option_a', 'option_b', 'option_c', 'option_d', 'correct_option', 'explanation', 'subject', 'topics', 'category', 'difficulty', 'tags'],
        },
      },
    };

    // Groq/OpenRouter MCQ options: system prompt + native JSON mode (no responseSchema)
    const nonGeminiMcqOptions: AIRequestOptions = {
      system_prompt: mcqSystemPrompt + '\n\nReturn ONLY a valid JSON array. Every object MUST include: analysis_reasoning, question, option_a, option_b, option_c, option_d, correct_option, explanation, subject (string), topics (array of 1-3 strings), category (string), difficulty ("easy"|"medium"|"hard"), tags (array of 2-5 keyword strings). Start with [ and end with ].',
      force_json_mode: true,
    };

    if (taskType !== 'generate_mcqs') {
      const hardening = getPromptHardening(category);
      if (hardening) effectivePrompt = hardening + prompt;
    }

    // Pre-check: filter out providers where ALL keys are over budget
    const budgetEligible: AIProviderInstance[] = [];
    for (const provider of policyEligible) {
      const keys = await StorageService.getProviderKeys(provider.id);
      const activeKeys = keys.filter(k => k.active && k.api_key && k.api_key.trim().length > 0);
      
      // Vertex/service-account providers can be keyless; others MUST have an active key
      const isKeylessSupported = provider.platform === 'vertex' || provider.platform === 'google' || provider.platform === 'kaggle';
      const hasUsableKey = activeKeys.some(k =>
        !k.monthly_budget_limit || k.tokens_used < k.monthly_budget_limit
      );
      
      if (hasUsableKey || (isKeylessSupported && activeKeys.length === 0)) {
        budgetEligible.push(provider);
      }
    }

    if (budgetEligible.length === 0) {
      return { success: false, error: 'No available AI provider within budget limits' };
    }

    const providersFailed: string[] = [];
    for (const provider of budgetEligible) {
      const persistedKeys = (await StorageService.getProviderKeys(provider.id)).filter(k => k.active);
      const persistedKeyIds = new Set(persistedKeys.map(k => k.id));

      // Vertex/service-account providers can be keyless; run them with a synthetic runtime key.
      const runtimeKeys: AIProviderKey[] = persistedKeys.length > 0
        ? persistedKeys
        : [{
            id: `keyless-${provider.id}`,
            provider_instance_id: provider.id,
            api_key: '',
            tokens_used: 0,
            error_count: 0,
            active: true,
          }];

      const sortedKeys = provider.rotation_mode === 'round_robin'
        ? [...runtimeKeys].sort((a, b) => (a.last_used_at ?? '').localeCompare(b.last_used_at ?? ''))
        : [...runtimeKeys];

      let allKeysRateLimited = true;
      const nowMs = Date.now();
      for (const key of sortedKeys) {
        const usesPersistedKey = persistedKeyIds.has(key.id);
        const keyCooldownId = usesPersistedKey ? key.id : provider.id;

        if (key.monthly_budget_limit && key.tokens_used >= key.monthly_budget_limit) continue;
        const kc = keyCooldown.get(keyCooldownId);
        if (kc && nowMs < kc) continue;

        const job: AIJob = {
          id: uuid(),
          provider_instance_id: provider.id,
          task_type: taskType,
          tokens_estimated: this.estimateTokens(effectivePrompt),
          routing_tier_used: getProviderTier(provider),
          provider_score_at_execution: providerScoreSnapshot.get(provider.id) ?? 0.5,
          autonomy_mode: activeAutonomy,
          status: 'running',
          created_at: new Date().toISOString(),
        };
        await StorageService.createAIJob(job);

        try {
          const handler = getHandler(provider.platform);
          // Provider-aware prompt construction for MCQ tasks
          let reqPrompt: string | string[];
          let reqOptions: AIRequestOptions | undefined;

          if (taskType === 'generate_mcqs' || taskType === 'extract_mcqs_from_image') {
            if (typeof prompt !== 'string') throw new Error('Array prompts not supported for this provider');
            reqPrompt = taskType === 'extract_mcqs_from_image'
              ? prompt
              : `Process the following assessment data:\n\n${prompt}`;
            
            if (provider.platform === 'google' || provider.platform === 'vertex') {
              reqOptions = { ...options, ...geminiMcqOptions };
            } else if (provider.platform === 'groq' || provider.platform === 'openrouter') {
              reqOptions = { ...options, ...nonGeminiMcqOptions };
            } else {
              reqPrompt = `SYSTEM INSTRUCTION: Return ONLY a valid JSON array enclosed in \`\`\`json blocks. Do not include markdown, commentary, or any text outside the array. Every object in the array MUST include these keys: analysis_reasoning, question, option_a, option_b, option_c, option_d, correct_option, explanation.\n\n${prompt}`;
              reqOptions = options;
            }
          } else {
            reqPrompt = prompt;
            reqOptions = { ...options };
            if (isJsonTask && typeof reqPrompt === 'string') {
              reqOptions.force_json_mode = true;
            }
          }

          const finalOptions = {
            ...reqOptions,
            gcp_project_id: provider.gcp_project_id,
            gcp_location: provider.gcp_location,
            taskType: taskType, // Pass taskType to handlers
          };
          const { url, init } = handler.formatRequest(
            reqPrompt, 
            finalOptions.modelOverride ?? provider.model_name, 
            key.api_key, 
            finalOptions
          );
          
          // Enforce rate spacing to prevent 429s on free-tier APIs
          await enforceRateSpacing(provider.platform);
          const response = await fetch(url, { ...init, signal: finalOptions.signal });

          if (!response.ok) {
            const body = await response.text();
            console.error(`[AIService] Provider ${provider.platform} failed with status ${response.status}`, body);
            const normalized = handler.normalizeError(response.status, body);
            
            // Handle transient errors (503) or Rate Limits (429) with retries
            const isTransient = response.status === 503 || (normalized.type === 'rate_limit' && !body.toLowerCase().includes('quota'));
            const attemptCount = (options as any)?._retryAttempt ?? 0;
            
            if (isTransient && attemptCount < 3) {
              let backoffMs = Math.min(1000 * Math.pow(2, attemptCount), 5000);
              
              if (provider.platform === 'huggingface' && response.status === 503) {
                try {
                  const errorData = JSON.parse(body);
                  if (errorData.estimated_time) {
                    const estimatedMs = Math.ceil(errorData.estimated_time * 1000);
                    // Match estimated time, minimum 5 seconds, max 30 seconds
                    backoffMs = Math.min(Math.max(estimatedMs, 5000), 30000);
                    console.warn(`[AIService] HuggingFace model is loading. Estimated time: ${errorData.estimated_time}s. Waiting ${backoffMs}ms...`);
                  }
                } catch (parseErr) {
                  // Ignore if body is not valid JSON
                }
              }

              console.warn(`[AIService] Transient error (${response.status}) on ${provider.platform}. Retrying in ${backoffMs}ms...`);
              await new Promise(r => setTimeout(r, backoffMs));
              // Note: We don't mark as failed yet, we just retry the same key/provider
              return this.executeAITask(taskType, prompt, { ...options, _retryAttempt: attemptCount + 1 } as any);
            }

            await StorageService.updateAIJob(job.id, { 
              status: 'failed', 
              error_message: normalized.message, 
              completed_at: new Date().toISOString() 
            });

            if (normalized.type === 'rate_limit') {
              if (usesPersistedKey) {
                await StorageService.updateProviderKey(key.id, { error_count: key.error_count + 1 });
              }
              
              // Parse Google's retry delay if available
              const googleRetryMs = parseGoogleRetryDelay(body);
              
              // Differentiate between Quota and temporary Rate Limit
              const isQuotaExceeded = body.toLowerCase().includes('quota') || body.toLowerCase().includes('exceeded your current quota');
              const isDailyQuota = body.toLowerCase().includes('per day') || body.toLowerCase().includes('daily');
              
              if (isDailyQuota) {
                // True daily quota exhaustion — long cooldown
                console.warn(`[AIService] Daily quota exceeded for ${provider.platform} key. Cooldown 12h.`);
                keyCooldown.set(keyCooldownId, Date.now() + 12 * 60 * 60 * 1000);
              } else if (isQuotaExceeded && googleRetryMs) {
                // Per-minute quota with Google's suggested retry delay
                console.warn(`[AIService] Quota hit for ${provider.platform} key. Google says retry in ${googleRetryMs / 1000}s.`);
                keyCooldown.set(keyCooldownId, Date.now() + googleRetryMs + 2000); // add 2s buffer
              } else if (isQuotaExceeded) {
                // Quota exceeded but no retry delay — use 90s cooldown (not 12h!)
                console.warn(`[AIService] Quota exceeded for ${provider.platform} key. Cooldown 90s.`);
                keyCooldown.set(keyCooldownId, Date.now() + 90_000);
              } else {
                // Standard rate limit cooldown (1 minute)
                console.warn(`[AIService] Rate limit hit for ${provider.platform} key. Cooldown 1m.`);
                keyCooldown.set(keyCooldownId, Date.now() + 60_000);
              }

              // ── Hybrid Vertex fallback: try proxy when direct key is rate-limited ──
              if ((provider.platform === 'vertex' || provider.platform === 'google') && key.api_key && key.api_key.length > 0) {
                try {
                  const { VertexHandler } = await import('./providers/VertexHandler');
                  const vertexHandler = new VertexHandler();
                  console.log(`[AIService] Attempting vertex-proxy fallback for ${provider.platform}...`);
                  const proxyReq = vertexHandler.formatProxyFallback(
                    typeof reqPrompt === 'string' ? reqPrompt : reqPrompt[0],
                    provider.model_name,
                    finalOptions
                  );
                  const proxyRes = await fetch(proxyReq.url, { ...proxyReq.init, signal: finalOptions.signal });
                  if (proxyRes.ok) {
                    const parsed = await vertexHandler.parseResponse(proxyRes);
                    const tokensUsed = parsed.tokens_used ?? Math.ceil(parsed.text.length / 4);
                    await StorageService.updateAIJob(job.id, {
                      status: 'completed',
                      tokens_used: tokensUsed,
                      completed_at: new Date().toISOString(),
                    });
                    console.log(`[AIService] Vertex proxy fallback succeeded!`);
                    return { success: true, text: parsed.text, tokens_used: tokensUsed, results: parsed.results };
                  } else {
                    console.warn(`[AIService] Vertex proxy fallback also failed (${proxyRes.status})`);
                  }
                } catch (proxyErr) {
                  console.warn(`[AIService] Vertex proxy fallback error:`, proxyErr);
                }
              }

              // Failover to next key or next provider
              continue; 
            }

            allKeysRateLimited = false;
            registerProviderFailure(provider.id);
            await StorageService.updateProviderInstance(provider.id, {
              consecutive_failures: provider.consecutive_failures + 1,
            });
            providersFailed.push(`${provider.platform}/${provider.model_name}`);
            break;
          }

          // Success path
          allKeysRateLimited = false;
          providerCircuitState.delete(provider.id);
          const parsed = await handler.parseResponse(response);

          // MCQ schema validation
          if (taskType === 'generate_mcqs' || taskType === 'extract_mcqs_from_image') {
            try {
              const strictParsed = JSON.parse(parsed.text);
              if (!validateMCQSchema(strictParsed)) {
                throw new Error('format failure: Expected JSON array of MCQ objects with required keys');
              }
            } catch (error) {
              const baseMessage = error instanceof Error ? error.message : 'Invalid JSON response';
              const formatError = baseMessage.startsWith('format failure:')
                ? baseMessage
                : `format failure: ${baseMessage}`;

              const failedUpdates: Promise<unknown>[] = [
                StorageService.updateAIJob(job.id, {
                  status: 'failed',
                  error_message: formatError,
                  completed_at: new Date().toISOString(),
                }),
              ];

              if (usesPersistedKey) {
                failedUpdates.push(StorageService.updateProviderKey(key.id, {
                  error_count: key.error_count + 1,
                }));
              }

              await Promise.all(failedUpdates);
              applyProviderScorePenalty(provider.id, FORMAT_FAILURE_SCORE_PENALTY);
              continue;
            }
          }

          const tokensUsed = parsed.tokens_used ?? Math.ceil(parsed.text.length / 4);

          const successUpdates: Promise<unknown>[] = [
            StorageService.updateProviderInstance(provider.id, { consecutive_failures: 0 }),
            StorageService.updateAIJob(job.id, {
              status: 'completed',
              tokens_used: tokensUsed,
              completed_at: new Date().toISOString(),
            }),
          ];

          if (usesPersistedKey) {
            successUpdates.push(StorageService.updateProviderKey(key.id, {
              tokens_used: key.tokens_used + tokensUsed,
              last_used_at: new Date().toISOString(),
              error_count: 0 // Reset error count on successful request
            }));
          }

          await Promise.all(successUpdates);
          return { success: true, text: parsed.text, tokens_used: tokensUsed, results: parsed.results };
        } catch (err) {
          allKeysRateLimited = false;
          console.error(`[AIService] Provider ${provider.platform} threw an error:`, err);
          
          let errorMsg = err instanceof Error ? err.message : 'Network error';
          
          // Enhanced diagnosis for common environment issues
          if (err instanceof TypeError && err.message === 'Failed to fetch') {
            errorMsg = `Connection failed. If you are in the browser, this might be a CORS block. Use the Electron App or a proxy for direct ${provider.platform} calls.`;
          }

          registerProviderFailure(provider.id);
          await StorageService.updateProviderInstance(provider.id, {
            consecutive_failures: provider.consecutive_failures + 1,
          });
          await StorageService.updateAIJob(job.id, {
            status: 'failed',
            error_message: errorMsg,
            completed_at: new Date().toISOString(),
          });
          providersFailed.push(`${provider.platform}/${provider.model_name}`);
          break;
        }
      }

      if (allKeysRateLimited && runtimeKeys.length > 0) {
        providerCooldown.set(provider.id, Date.now() + 60_000);
        providersFailed.push(`${provider.platform}/${provider.model_name} (rate-limit cooldown)`);
      }
    }

    // ── Auto-wait & retry if ALL providers were rate-limited (non-recursive, max 2 retries) ──
    const retryCount = (options as any)?._retryCount ?? 0;
    const MAX_RATE_LIMIT_RETRIES = 2;
    const allRateLimited = providersFailed.length > 0 && providersFailed.every(f => f.includes('rate-limit'));
    if (allRateLimited && budgetEligible.length > 0 && retryCount < MAX_RATE_LIMIT_RETRIES) {
      const now2 = Date.now();
      let minWait = 60_000;
      for (const p of budgetEligible) {
        const cd = providerCooldown.get(p.id);
        if (cd) minWait = Math.min(minWait, Math.max(cd - now2, 5_000));
      }
      console.log(`[AIService] All providers rate-limited. Waiting ${Math.round(minWait / 1000)}s before retry (attempt ${retryCount + 1}/${MAX_RATE_LIMIT_RETRIES})...`);
      await new Promise(resolve => setTimeout(resolve, minWait));
      for (const p of budgetEligible) providerCooldown.delete(p.id);
      return this.executeAITask(taskType, prompt, { ...options, _retryCount: retryCount + 1 } as any);
    }

    const isAnyQuotaExceeded = providersFailed.some(f => f.toLowerCase().includes('quota'));
    return { success: false, error: 'All providers exhausted', providersFailed, isQuotaExceeded: isAnyQuotaExceeded };
  },

  /** Execute AI task through Lovable Cloud AI gateway */
  async _executeLovableAI(
    taskType: AITaskType,
    prompt: string,
    options?: AIRequestOptions & { allowHighTokenRequest?: boolean; batchSubject?: string }
  ): Promise<AIOutcome> {
    try {
      const jsonTasks: AITaskType[] = [
        'generate_mcqs', 'extract_mcqs_from_image', 'improve_mcq',
        'improve_options', 'paraphrase_stem', 'formatting', 'auto_categorize', 'fix_everything'
      ];
      const forceJson = jsonTasks.includes(taskType);

      let lastError: Error | string | null = null;
      let text = '';
      let tokensUsed = 0;
      let success = false;
      const MAX_RETRIES = 2; // Reduced from 4 to 2 to prevent long ui hangs (~4s max wait)

      for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
        try {
          const { data, error } = await supabase.functions.invoke('lovable-ai', {
            body: {
              task_type: taskType,
              prompt,
              system_prompt: options?.system_prompt,
              force_json: forceJson,
            },
          });

          if (error) {
            lastError = error.message || 'Lovable AI request failed';
          } else if (data?.error) {
            lastError = data.error;
          } else {
            text = data?.text || '';
            tokensUsed = data?.tokens_used || Math.ceil(text.length / 4);
            success = true;
            break; // Success! Exit the retry loop.
          }
        } catch (e) {
          lastError = e instanceof Error ? e.message : 'Unknown Lovable AI error';
        }

        // Apply exponential backoff if not the last attempt
        if (attempt < MAX_RETRIES) {
          const backoffMs = Math.min(2000 * Math.pow(2, attempt - 1), 15000); // 2s, 4s, 8s
          await new Promise(resolve => setTimeout(resolve, backoffMs));
        }
      }

      if (!success) {
        // Check if the error is a quota/payment issue (402 or 429)
        const isQuota = String(lastError).includes('402') || String(lastError).includes('quota') || String(lastError).includes('429');
        return { success: false, error: String(lastError), isQuotaExceeded: isQuota };
      }

      // Log the job locally for health dashboard tracking
      const job: AIJob = {
        id: uuid(),
        provider_instance_id: 'lovable-ai',
        task_type: taskType,
        tokens_estimated: this.estimateTokens(prompt),
        tokens_used: tokensUsed,
        routing_tier_used: 'speed',
        provider_score_at_execution: 1.0,
        autonomy_mode: 'autonomous',
        status: 'completed',
        created_at: new Date().toISOString(),
        completed_at: new Date().toISOString(),
      };
      await StorageService.createAIJob(job);

      return { success: true, text, tokens_used: tokensUsed };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unknown Lovable AI error';
      return { success: false, error: msg };
    }
  },
};
