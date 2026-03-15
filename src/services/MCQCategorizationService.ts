/**
 * MCQCategorizationService — Unified intelligent categorization pipeline.
 * 
 * Pipeline order: Topic → Tags → Difficulty
 * (Tags inform difficulty estimation)
 * 
 * Features:
 * - Two-layer topic classification (taxonomy → ML fallback)
 * - Two-layer tag extraction (concept dictionary → AI fallback)
 * - Heuristic difficulty estimation with cognitive-load signals
 * - Rate-limited queue for batch processing
 * - Classification method tracking for auditability
 */

import type { Question, Difficulty } from '@/lib/types';
import { mapQuestionToTopic, parseTaxonomyString, type TaxonomyEntry } from './TaxonomyMapper';
import { extractConceptTags } from './ConceptDictionary';
import { estimateDifficulty } from './DifficultyEstimator';

export interface CategorizationResult {
  questionId: string;
  subject: string;
  topic: string; // Comma-separated
  topics: string[]; // List
  category?: string; // High-level primary category
  categories?: string[]; // Multiple categories if applicable
  tags: string[];
  difficulty: Difficulty;
  confidence: number;
  classification_method: 'taxonomy_match' | 'ml_classification' | 'manual';
}

/**
 * Assemble classification text from all MCQ fields.
 * Uses stem + options + explanation for maximum signal.
 */
function assembleClassificationText(q: Question): string {
  return [
    q.question,
    q.option_a, q.option_b, q.option_c, q.option_d,
    q.explanation,
  ].filter(Boolean).join(' ');
}

// ── Rate Limiting ──
const REQUEST_TIMESTAMPS: number[] = [];
const MAX_CONCURRENT = 10;
const MAX_PER_MINUTE = 200;
let activeRequests = 0;

async function acquireRateSlot(): Promise<void> {
  // Wait for concurrent slot
  while (activeRequests >= MAX_CONCURRENT) {
    await new Promise(r => setTimeout(r, 200));
  }

  // Check rate limit
  const now = Date.now();
  // Remove timestamps older than 1 minute
  while (REQUEST_TIMESTAMPS.length > 0 && REQUEST_TIMESTAMPS[0] < now - 60000) {
    REQUEST_TIMESTAMPS.shift();
  }

  // Wait if at rate limit
  if (REQUEST_TIMESTAMPS.length >= MAX_PER_MINUTE) {
    const waitMs = REQUEST_TIMESTAMPS[0] + 60000 - now + 100;
    await new Promise(r => setTimeout(r, waitMs));
  }

  activeRequests++;
  REQUEST_TIMESTAMPS.push(Date.now());
}

function releaseRateSlot(): void {
  activeRequests = Math.max(0, activeRequests - 1);
}

/**
 * Categorize a single question through the full pipeline.
 */
export async function categorizeQuestion(
  question: Question,
  taxonomy: TaxonomyEntry[],
  customDictionary: string[] = [],
): Promise<CategorizationResult> {
  const classificationText = assembleClassificationText(question);

  // Step 1: Topic Classification
  let topic = 'uncategorized';
  let subject = question.subject || '';
  let category = question.category || '';
  let confidence = 0;
  let classification_method: CategorizationResult['classification_method'] = 'taxonomy_match';

  if (taxonomy.length > 0) {
    try {
      await acquireRateSlot();
      const topicResult = await mapQuestionToTopic(
        classificationText,
        question.subject,
        taxonomy,
      );
      topic = topicResult.topic;
      category = topicResult.category || category;
      confidence = topicResult.confidence;
      classification_method = topicResult.classification_method;
      // Pick up subject from taxonomy match if available
      if (topicResult.subject) {
        subject = topicResult.subject;
      }
    } catch (err) {
      console.warn('MCQCategorization: Topic classification failed', err);
    } finally {
      releaseRateSlot();
    }
  }

  // Step 2: Concept Tag Extraction
  let tags: string[] = [...(question.tags || [])];
  try {
    const conceptTags = await extractConceptTags(classificationText, customDictionary);
    // Merge: existing tags + new concept tags (deduplicated)
    for (const tag of conceptTags) {
      const normalized = tag.toLowerCase().trim();
      if (!tags.some(t => t.toLowerCase().trim() === normalized)) {
        tags.push(tag);
      }
    }
    // Cap at 8 tags total
    tags = tags.slice(0, 8);
  } catch (err) {
    console.warn('MCQCategorization: Tag extraction failed', err);
  }

  // Step 3: Difficulty Estimation (uses tags for abstraction-level signal)
  let difficulty: Difficulty = question.difficulty || 'medium';
  try {
    const options = [
      question.option_a || '',
      question.option_b || '',
      question.option_c || '',
      question.option_d || '',
    ];
    const estimation = estimateDifficulty(
      question.question || '',
      options,
      question.explanation,
      tags,
    );
    difficulty = estimation.difficulty;
  } catch (err) {
    console.warn('MCQCategorization: Difficulty estimation failed', err);
  }

  return {
    questionId: question.id,
    subject: subject || '',
    topic,
    topics: [topic],
    category,
    categories: category ? [category] : [],
    tags,
    difficulty,
    confidence,
    classification_method,
  };
}

/**
 * Batch categorize questions with progress reporting and cancellation.
 * Processes topics in one large batch (Stage 1/2) and others in manageable chunks.
 */
export async function categorizeBatch(
  questions: Question[],
  taxonomy: TaxonomyEntry[],
  customDictionary: string[] = [],
  onProgress?: (completed: number, total: number, lastResult?: CategorizationResult) => void,
  abortSignal?: AbortSignal,
): Promise<CategorizationResult[]> {
  const total = questions.length;
  if (total === 0) return [];

  // Stage A: Batch classify all topics (most expensive step)
  const classificationInputs = questions.map(q => ({
    id: q.id,
    text: assembleClassificationText(q),
    subject: q.subject
  }));

  const topicMap = await import('./TaxonomyMapper').then(m => 
    m.mapBatchToTopics(classificationInputs, taxonomy)
  );

  const results: CategorizationResult[] = [];
  const CHUNK_SIZE = 20;

  // Stage B: Process chunks for tagging, difficulty, and assembly
  for (let i = 0; i < total; i += CHUNK_SIZE) {
    if (abortSignal?.aborted) break;

    const chunk = questions.slice(i, i + CHUNK_SIZE);
    
    // Process chunk in parallel for lightweight local tasks
    const chunkResults = await Promise.all(chunk.map(async (q) => {
      const topicResult = topicMap[q.id] || { 
        topic: 'uncategorized', 
        topics: ['uncategorized'],
        subject: '',
        category: '',
        confidence: 0, 
        classification_method: 'taxonomy_match' 
      };

      const classificationText = assembleClassificationText(q);
      
      // Local Tagging
      let tags: string[] = [...(q.tags || [])];
      try {
        const conceptTags = await extractConceptTags(classificationText, customDictionary);
        for (const tag of conceptTags) {
          const normalized = tag.toLowerCase().trim();
          if (!tags.some(t => t.toLowerCase().trim() === normalized)) {
            tags.push(tag);
          }
        }
        tags = tags.slice(0, 8);
      } catch (err) { /* ignore individual tag failures */ }

      // Local Difficulty Estimation
      let difficulty: Difficulty = q.difficulty || 'medium';
      try {
        const estimation = estimateDifficulty(
          q.question || '',
          [q.option_a || '', q.option_b || '', q.option_c || '', q.option_d || ''],
          q.explanation,
          tags,
        );
        difficulty = estimation.difficulty;
      } catch (err) { /* ignore individual difficulty failures */ }

      return {
        questionId: q.id,
        subject: topicResult.subject || q.subject || '',
        topic: topicResult.topic,
        topics: topicResult.topics || [topicResult.topic],
        category: topicResult.category || q.category || '',
        categories: topicResult.category ? [topicResult.category] : [],
        tags,
        difficulty,
        confidence: topicResult.confidence,
        classification_method: topicResult.classification_method,
      } as CategorizationResult;
    }));

    results.push(...chunkResults);
    
    // Report progress for the chunk (report last item as representative)
    onProgress?.(results.length, total, chunkResults[chunkResults.length - 1]);
  }

  return results;
}

/** Re-export for convenience */
export { parseTaxonomyString } from './TaxonomyMapper';
export type { TaxonomyEntry } from './TaxonomyMapper';
