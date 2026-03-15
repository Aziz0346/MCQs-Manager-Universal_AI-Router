import { parseAiJson } from '@/lib/aiJsonRecovery';
import type { AITaskType } from '@/lib/types';
import { AIOutputValidator } from './AIOutputValidator';
import { AIUsageMonitor } from './AIUsageMonitor';
import { AITaskQueue } from './AITaskQueue';
import { GeminiProvider } from './providers/GeminiProvider';
import { GroqProvider } from './providers/GroqProvider';
import { CerebrasProvider } from './providers/CerebrasProvider';
import { CloudflareProvider } from './providers/CloudflareProvider';
import { KaggleProvider } from './providers/KaggleProvider';
import type { AIProviderOptions, AIProviderResult, IAIProvider } from './providers/types';

export interface AIRouterOptions extends AIProviderOptions {
  batchSize?: number;
  retryCount?: number;
}

/**
 * AIRouterService
 * 
 * Centralized entry point for all AI tasks.
 * Routes requests dynamically across multiple providers for fault tolerance and cost optimization.
 */
class AIRouterServiceClass {
  private providers: Map<string, IAIProvider> = new Map();

  constructor() {
    this.providers.set('gemini', new GeminiProvider());
    this.providers.set('groq', new GroqProvider());
    this.providers.set('cerebras', new CerebrasProvider());
    this.providers.set('cloudflare', new CloudflareProvider());
    this.providers.set('kaggle', new KaggleProvider());
  }

  /**
   * High-level entry point for MCQ processing with explicit failover chain.
   * Based on the official 2026 Dynamic Alias Failover strategy.
   */
  async processMCQ(payload: any, isBulkJob: boolean = false, attempt = 0): Promise<any> {
    const MODEL_CHAIN = [
      'models/gemini-3.1-flash-lite-preview', // Primary: Fastest
      'models/gemini-2.5-flash-lite',         // Fallback 1: Unlimited RPD
      'kaggle-llama-3-gpu'                    // Fallback 2: Free Local GPU
    ];

    // 1. BULK OVERRIDE: If you are doing a massive import, skip Gemini entirely to save credits.
    if (isBulkJob && attempt === 0) {
      console.log(`[ROUTER] Bulk job detected. Routing directly to Kaggle GPU.`);
      return await this.executeAITask('generate_mcqs', payload, { model: 'kaggle-llama-3-gpu' });
    }

    if (attempt >= MODEL_CHAIN.length) {
      throw new Error(`All AI providers exhausted or fatal error occurred.`);
    }

    const currentModel = MODEL_CHAIN[attempt];

    try {
      console.log(`[ROUTER] Processing with model: ${currentModel}`);
      
      const taskType: AITaskType = payload?._is_batch ? 'generate_mcqs' : 'mcq_paraphrase';
      
      // Map explicit tags to implementation platforms
      const options: AIRouterOptions = { model: currentModel };
      
      return await this.executeAITask(taskType, payload, options);

    } catch (error: any) {
      // 2. FAILOVER LOGIC: Catch 404 (Not Found), 429 (Rate Limit), or 503 (Server Down)
      // We parse the status from the error message if provider doesn't attach it directly
      const statusMatch = error.message?.match(/(\d{3})/);
      const status = error.status || (statusMatch ? parseInt(statusMatch[1]) : null);
      
      const isRecoverableError = status === 429 || status === 404 || status >= 500;
      
      if (isRecoverableError && attempt < MODEL_CHAIN.length - 1) {
        const nextModel = MODEL_CHAIN[attempt + 1];
        console.warn(`[FAILOVER] ${currentModel} failed (Status: ${status}). Switching to ${nextModel}...`);
        
        // Recursively try the next model in the chain
        return this.processMCQ(payload, isBulkJob, attempt + 1);
      }
      
      console.error(`[ROUTER] Fatal error on ${currentModel}: ${error.message}`);
      throw error; 
    }
  }

  /**
   * Executes a specific AI task with intelligent routing and failover.
   */
  async executeAITask<T = unknown>(
    taskType: AITaskType,
    payload: unknown,
    options: AIRouterOptions = {}
  ): Promise<T> {
    // If a model is explicitly requested (from processMCQ or settings), prioritize it
    const requestedPlatform = options.model?.includes('kaggle') ? 'kaggle' : (options.model?.includes('gemini') ? 'gemini' : undefined);
    const providerChain = requestedPlatform ? [requestedPlatform, ...this._getProviderChain(taskType, payload, options).filter(p => p !== requestedPlatform)] : this._getProviderChain(taskType, payload, options);
    
    let lastError: Error | null = null;

    for (const providerName of providerChain) {
      const provider = this.providers.get(providerName);
      if (!provider) continue;

      try {
        const systemPrompt = this._getSystemPrompt(taskType, payload);
        const result: AIProviderResult = await provider.execute(taskType, payload, {
          ...options,
          system_prompt: systemPrompt,
          force_json_mode: true,
          response_json_schema: this._getResponseSchema(taskType)
        });

        // Track performance
        AIUsageMonitor.track(result);

        if (!result.success) {
          throw new Error(result.error || `${providerName} execution failed`);
        }

        const parsed = parseAiJson<T>(result.text);
        const isBatch = !!(payload && typeof payload === 'object' && (payload as any)._is_batch);
        
        // Quality Gate
        this._validateOutput(taskType, parsed, isBatch);

        return parsed;

      } catch (e: any) {
        lastError = e instanceof Error ? e : new Error(String(e));
        console.warn(`[AIRouter] ${providerName} failed for ${taskType}. Chain: ${providerChain.join('->')}. Error: ${lastError.message}`);
        
        // If it's a critical error (like auth), we might want to skip the rest of the chain
        if (lastError.message?.includes('API key not found') || lastError.message?.includes('401') || lastError.message?.includes('403')) {
          console.error(`[AIRouter] Critical error on ${providerName}, moving to next if available.`);
        }
      }
    }

    throw lastError || new Error(`All providers failed for ${taskType}`);
  }

  /**
   * Enqueues a batch of items for background processing
   */
  async executeBatch(taskType: AITaskType, payloads: any[], priority: number = 0): Promise<string[]> {
    const taskIds: string[] = [];
    for (const payload of payloads) {
      const taskId = await AITaskQueue.enqueue(taskType, payload, priority);
      taskIds.push(taskId);
    }
    return taskIds;
  }

  /**
   * Determines the provider execution chain based on task, load, and priority.
   */
  private _getProviderChain(taskType: AITaskType, payload: any, options: AIRouterOptions): string[] {
    // 1. Check for bulk processing (> 500 MCQs in a single request or explicit batch)
    const isBulk = options.batch || (payload?._is_batch && payload.batch_items?.length > 50);
    if (isBulk) {
      return ['kaggle', 'gemini', 'cloudflare'];
    }

    // 2. Task-specific chains
    switch (taskType) {
      case 'extract_mcqs_from_image':
        // High quality needed
        return ['gemini', 'kaggle'];
      
      case 'mcq_improve':
      case 'generate_explanation':
        // Speed and cost prioritized
        return ['gemini', 'cloudflare', 'kaggle'];

      case 'auto_categorize':
      case 'difficulty_classify':
      case 'concept_extract':
        // Light tasks
        return ['cloudflare', 'gemini'];

      case 'semantic_embedding':
        return ['gemini']; // Currently only Gemini supports our target embedding model

      default:
        return ['gemini', 'kaggle'];
    }
  }

  private _getSystemPrompt(taskType: AITaskType, payload: any): string {
    switch (taskType) {
      case 'mcq_paraphrase':
        return 'You are an expert academic examiner. 1. Rephrase the MCQ stem and options to be professional. 2. DO NOT shuffle the order of options A, B, C, D; preserve the original sequence. 3. Paraphrase the explanation. 4. CRITICAL: Verify the correct answer from your internal knowledge (simulating multiple sources); if the original answer is wrong, FIX IT. 5. If explanation is missing, GENERATE a new one. Return ONLY JSON.';
      case 'mcq_improve':
        return 'Improve MCQ clarity and grammar. 1. Fix weak distractors. 2. DO NOT shuffle the order of options A, B, C, D. 3. Verify and correct the answer if it is wrong (using 2-source logic). 4. Ensure correct option format (A, B, C, or D). 5. Add explanation if missing. Return ONLY JSON.';
      case 'generate_explanation':
        return '1. Verify the correct answer; if it is wrong, FIX IT in the output. 2. Write a concise (20-80 words) technical breakdown for the answer. Return ONLY JSON with {explanation, correct_option} fields.';
      case 'auto_categorize':
        return 'Identify the most relevant Subject and Topic from the available taxonomy for this MCQ. Return JSON with {subject, topic, tags}.';
      case 'difficulty_classify':
        return 'Rate the difficulty as easy, medium, or hard. Return JSON with {difficulty, reasoning}.';
      case 'concept_extract':
        return 'Extract the core scientific or academic concepts mentioned in this question. Return JSON with {concepts: string[]}.';
      case 'generate_mcqs':
        return 'You are an expert academic examiner. Generate MCQs based on the context. 1. Verify the correct answer from your internal knowledge (simulating multiple sources). 2. Ensure exactly 4 options formatted as A, B, C, D. DO NOT shuffle or reorder the source data options. 3. Include a concise technical explanation (20-80 words). Return ONLY a valid JSON array of MCQ objects.';
      case 'extract_mcqs_from_image':
        return 'Extract all MCQs from the image. 1. Verify and correct the answer if it is wrong (using 2-source logic). 2. Ensure correct option format (A, B, C, D) and DO NOT shuffle their order. 3. Add explanation if missing. Return ONLY a valid JSON array.';
      default:
        return 'Specialized AI for MCQ tasks. Return ONLY valid JSON.';
    }
  }

  private _validateOutput(taskType: AITaskType, output: any, isBatch: boolean = false): void {
    const items = isBatch && Array.isArray(output) ? output : [output];
    
    for (const item of items) {
      if (['mcq_paraphrase', 'mcq_improve', 'generate_mcqs', 'extract_mcqs_from_image'].includes(taskType)) {
        const v = AIOutputValidator.validateMCQ(item);
        if (!v.valid) throw new Error(v.errors.join(' | '));
      }
      if (['auto_categorize', 'difficulty_classify'].includes(taskType)) {
        const v = AIOutputValidator.validateClassification(item);
        if (!v.valid) throw new Error(v.errors.join(' | '));
      }
    }
  }

  private _getResponseSchema(taskType: AITaskType): any {
    switch (taskType) {
      case 'generate_explanation':
        return {
          type: 'OBJECT',
          properties: {
            explanation: { type: 'STRING' },
            correct_option: { type: 'STRING', description: 'Verified correct option (A, B, C, or D)' }
          },
          required: ['explanation', 'correct_option']
        };
      case 'auto_categorize':
        return {
          type: 'OBJECT',
          properties: {
            subject: { type: 'STRING' },
            topic: { type: 'STRING' },
            tags: { type: 'ARRAY', items: { type: 'STRING' } }
          },
          required: ['subject', 'topic', 'tags']
        };
      case 'difficulty_classify':
        return {
          type: 'OBJECT',
          properties: {
            difficulty: { type: 'STRING' },
            reasoning: { type: 'STRING' }
          },
          required: ['difficulty', 'reasoning']
        };
      case 'concept_extract':
        return {
          type: 'OBJECT',
          properties: {
            concepts: { type: 'ARRAY', items: { type: 'STRING' } }
          },
          required: ['concepts']
        };
      case 'mcq_paraphrase':
      case 'mcq_improve':
        return {
          type: 'OBJECT',
          properties: {
            question: { type: 'STRING' },
            option_a: { type: 'STRING' },
            option_b: { type: 'STRING' },
            option_c: { type: 'STRING' },
            option_d: { type: 'STRING' },
            correct_option: { type: 'STRING' },
            explanation: { type: 'STRING', description: 'Rephrased explanation if original exists' }
          },
          required: ['question', 'option_a', 'option_b', 'option_c', 'option_d', 'correct_option']
        };
      case 'extract_mcqs_from_image':
      case 'generate_mcqs':
        return {
          type: 'ARRAY',
          items: {
            type: 'OBJECT',
            properties: {
              question: { type: 'STRING' },
              option_a: { type: 'STRING' },
              option_b: { type: 'STRING' },
              option_c: { type: 'STRING' },
              option_d: { type: 'STRING' },
              correct_option: { type: 'STRING' },
              explanation: { type: 'STRING' }
            },
            required: ['question', 'option_a', 'option_b', 'option_c', 'option_d', 'correct_option']
          }
        };
      default:
        return null;
    }
  }

  estimateTokens(text: string): number {
    if (!text) return 0;
    return Math.ceil(text.length / 3.5);
  }
}

export const AIRouterService = new AIRouterServiceClass();
