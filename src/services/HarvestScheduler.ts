/**
 * HarvestScheduler — Orchestrates the full Knowledge Harvester pipeline.
 * 
 * Topic → Concept Extraction → Concept Scoring → Concept Similarity Pre-check
 * → MCQ Generation → Duplicate Guard → Categorization → Database Insert → Coverage Update
 */

import type { Question, TaxonomyTopic, HarvestLog } from '@/lib/types';
import { v4 as uuid } from 'uuid';
import { TopicHarvesterService } from './TopicHarvesterService';
import { extractConcepts, scoreConcepts } from './ConceptExtractionService';
import { generateFromConcepts } from './MCQGenerationService';
import { filterSimilarConcepts, checkDuplicates } from './SimilarityGuard';
import { categorizeQuestion } from './MCQCategorizationService';
import { parseTaxonomyString, type TaxonomyEntry } from './TaxonomyMapper';
import { StorageService } from './StorageService';

export interface HarvestOptions {
  targetCount: number;
  topics?: TaxonomyTopic[];
  content: string;
  taxonomyConfig?: string;
  customDictionary?: string[];
}

export interface HarvestResult {
  generated: number;
  accepted: number;
  rejected: number;
  duplicatesRejected: number;
  qualityRejected: number;
  topicsCovered: string[];
  tokensUsed: number;
  logs: HarvestLog[];
}

export type HarvestLogEntry = {
  timestamp: string;
  step: string;
  message: string;
  type: 'info' | 'success' | 'warning' | 'error';
};

// Rate limiting
const RATE_TIMESTAMPS: number[] = [];
const MAX_CONCURRENT = 5;
const MAX_PER_MINUTE = 30;
let activeReqs = 0;

async function acquireSlot(): Promise<void> {
  while (activeReqs >= MAX_CONCURRENT) {
    await new Promise(r => setTimeout(r, 200));
  }
  const now = Date.now();
  while (RATE_TIMESTAMPS.length > 0 && RATE_TIMESTAMPS[0] < now - 60000) {
    RATE_TIMESTAMPS.shift();
  }
  if (RATE_TIMESTAMPS.length >= MAX_PER_MINUTE) {
    const waitMs = RATE_TIMESTAMPS[0] + 60000 - now + 100;
    await new Promise(r => setTimeout(r, waitMs));
  }
  activeReqs++;
  RATE_TIMESTAMPS.push(Date.now());
}

function releaseSlot(): void {
  activeReqs = Math.max(0, activeReqs - 1);
}

export async function runHarvest(
  datasetId: string,
  options: HarvestOptions,
  onProgress?: (percent: number) => void,
  onLog?: (entry: HarvestLogEntry) => void,
  abortSignal?: AbortSignal,
): Promise<HarvestResult> {
  const log = (step: string, message: string, type: HarvestLogEntry['type'] = 'info') => {
    onLog?.({ timestamp: new Date().toISOString(), step, message, type });
  };

  const result: HarvestResult = {
    generated: 0,
    accepted: 0,
    rejected: 0,
    duplicatesRejected: 0,
    qualityRejected: 0,
    topicsCovered: [],
    tokensUsed: 0,
    logs: [],
  };

  // Check daily limit
  const dailyLimit = ((await StorageService.getSetting('daily_generation_limit')) as number) || 60;
  const todayLogs = ((await StorageService.getSetting('harvest_logs')) as HarvestLog[]) || [];
  const todayStart = new Date();
  todayStart.setHours(0, 0, 0, 0);
  const todayGenerated = todayLogs
    .filter(l => new Date(l.timestamp) >= todayStart)
    .reduce((sum, l) => sum + l.accepted_count, 0);

  const remainingBudget = Math.max(0, dailyLimit - todayGenerated);
  if (remainingBudget <= 0) {
    log('limit', 'Daily generation limit reached. Try again tomorrow.', 'warning');
    return result;
  }

  const effectiveTarget = Math.min(options.targetCount, remainingBudget);
  log('init', `Starting harvest: target ${effectiveTarget} MCQs (daily budget: ${remainingBudget} remaining)`);

  // Determine topics
  let topics = options.topics || [];
  if (topics.length === 0) {
    const allTopics = ((await StorageService.getSetting('taxonomy_topics')) as TaxonomyTopic[]) || [];
    if (allTopics.length > 0) {
      const updated = await TopicHarvesterService.countCurrentMCQs(datasetId, allTopics);
      topics = TopicHarvesterService.getUndercoveredTopics(updated);
    }
  }

  // Fallback: no taxonomy configured — use content-based generation
  if (topics.length === 0) {
    log('topics', 'No taxonomy topics configured. Using content-based generation.', 'info');
    topics = [{
      id: 'content-based-' + uuid(),
      subject: 'General',
      topic: 'Content-Based',
      category: 'General',
      target_mcq_count: effectiveTarget,
      current_mcq_count: 0,
      priority: 'high' as const,
      status: 'active' as const,
      keywords: [],
    }];
  }

  log('topics', `Found ${topics.length} under-covered topics. Starting with: ${topics[0].topic}`);
  onProgress?.(5);

  // Extract concepts from content
  if (abortSignal?.aborted) return result;
  log('extract', 'Extracting concept seeds from content...');

  const customDict = options.customDictionary || [];
  const rawConcepts = extractConcepts(options.content, customDict);
  log('extract', `Extracted ${rawConcepts.length} raw concept seeds`, 'success');
  onProgress?.(15);

  if (rawConcepts.length === 0) {
    log('extract', 'No concepts extracted. Provide more educational content.', 'warning');
    return result;
  }

  // Score concepts
  const activeTopic = topics[0];
  const existingTags = await getExistingTags(datasetId);
  const scored = scoreConcepts(rawConcepts, activeTopic, existingTags, customDict);
  log('score', `Scored concepts: top ${scored.length} seeds selected (best: "${scored[0]?.concept}" @ ${(scored[0]?.score * 100).toFixed(0)}%)`);
  onProgress?.(25);

  // Concept similarity pre-check
  if (abortSignal?.aborted) return result;
  log('similarity', 'Running concept similarity pre-check...');
  const conceptTexts = scored.map(s => s.concept);
  const { usable, skipped } = await filterSimilarConcepts(conceptTexts, datasetId);
  if (skipped.length > 0) {
    log('similarity', `Skipped ${skipped.length} concepts (too similar to existing questions)`, 'warning');
  }
  log('similarity', `${usable.length} unique concepts ready for generation`, 'success');
  onProgress?.(35);

  if (usable.length === 0) {
    log('similarity', 'All concepts already covered in database.', 'warning');
    return result;
  }

  // Generate MCQs
  if (abortSignal?.aborted) return result;
  log('generate', `Generating MCQs from ${usable.length} concepts...`);

  try {
    await acquireSlot();
    const genResult = await generateFromConcepts(
      usable,
      activeTopic.subject,
      activeTopic.topic,
      effectiveTarget,
    );
    result.generated = genResult.questions.length;
    result.tokensUsed = genResult.tokensUsed;
    log('generate', `Generated ${genResult.questions.length} MCQs (${genResult.tokensUsed} tokens)`, 'success');
    onProgress?.(55);

    // Duplicate guard
    if (abortSignal?.aborted) { releaseSlot(); return result; }
    log('duplicates', 'Running duplicate detection...');
    const dupResult = await checkDuplicates(genResult.questions, datasetId);
    result.duplicatesRejected = dupResult.rejected.length;
    result.rejected += dupResult.rejected.length;

    for (const rej of dupResult.rejected) {
      log('duplicates', `Rejected: "${rej.question.question?.slice(0, 60)}..." — ${rej.reason}`, 'warning');
    }
    log('duplicates', `${dupResult.accepted.length} passed duplicate check`, 'success');
    onProgress?.(70);

    // Categorize accepted MCQs
    if (abortSignal?.aborted) { releaseSlot(); return result; }
    log('categorize', 'Running auto-categorization pipeline...');
    const taxonomy: TaxonomyEntry[] = options.taxonomyConfig
      ? parseTaxonomyString(options.taxonomyConfig)
      : [];

    const finalQuestions: Question[] = [];
    for (const q of dupResult.accepted) {
      try {
        const fullQ = {
          ...q,
          dataset_id: datasetId,
          topics: [],
          paper_info: '',
          source_subject: '',
          raw_block_text: '',
          source_line_start: 0,
          source_line_end: 0,
          parser_version: 'harvester-1.0',
        } as Question;

        const catResult = await categorizeQuestion(fullQ, taxonomy, customDict);
        fullQ.topic = catResult.topic !== 'uncategorized' ? catResult.topic : activeTopic.topic;
        fullQ.category = catResult.category || activeTopic.category;
        fullQ.tags = catResult.tags;
        fullQ.difficulty = catResult.difficulty;
        fullQ.categorization_confidence = catResult.confidence;
        fullQ.classification_method = 'concept_generation';
        fullQ.subject = activeTopic.subject;

        finalQuestions.push(fullQ);
      } catch (err) {
        result.qualityRejected++;
        result.rejected++;
      }
    }

    onProgress?.(85);

    // Insert into database
    if (abortSignal?.aborted) { releaseSlot(); return result; }
    if (finalQuestions.length > 0) {
      log('save', `Saving ${finalQuestions.length} MCQs to database...`);
      await StorageService.addQuestions(finalQuestions);
      result.accepted = finalQuestions.length;
      result.topicsCovered.push(activeTopic.topic);
      log('save', `${finalQuestions.length} MCQs saved successfully`, 'success');

      // Update taxonomy coverage
      const allTopics = ((await StorageService.getSetting('taxonomy_topics')) as TaxonomyTopic[]) || [];
      const updatedTopics = allTopics.map(t => {
        if (t.id === activeTopic.id) {
          const newCount = t.current_mcq_count + finalQuestions.length;
          return {
            ...t,
            current_mcq_count: newCount,
            status: newCount >= t.target_mcq_count ? 'complete' as const : t.status,
          };
        }
        return t;
      });
      await StorageService.setSetting('taxonomy_topics', updatedTopics);
    }

    releaseSlot();
  } catch (err) {
    releaseSlot();
    log('generate', `Generation failed: ${err instanceof Error ? err.message : 'Unknown error'}`, 'error');
  }

  // Log harvest run
  const harvestLog: HarvestLog = {
    id: uuid(),
    dataset_id: datasetId,
    topic_id: activeTopic.id,
    concept_count: usable.length,
    generated_count: result.generated,
    accepted_count: result.accepted,
    duplicates_rejected: result.duplicatesRejected,
    quality_rejected: result.qualityRejected,
    ai_tokens_used: result.tokensUsed,
    timestamp: new Date().toISOString(),
  };
  result.logs.push(harvestLog);

  const existingLogs = ((await StorageService.getSetting('harvest_logs')) as HarvestLog[]) || [];
  existingLogs.push(harvestLog);
  await StorageService.setSetting('harvest_logs', existingLogs.slice(-100)); // Keep last 100

  onProgress?.(100);
  log('complete', `Harvest complete: ${result.accepted} MCQs added, ${result.rejected} rejected`, 'success');

  return result;
}

/**
 * Run a targeted harvest for exam-prioritized topics.
 * Enforces per-exam generation cap and tags MCQs with exam association.
 */
export async function runTargetedHarvest(
  datasetId: string,
  topics: { topic: TaxonomyTopic; examName?: string; gap: number }[],
  content: string,
  onProgress?: (percent: number) => void,
  onLog?: (entry: HarvestLogEntry) => void,
  abortSignal?: AbortSignal,
): Promise<HarvestResult> {
  const MAX_PER_EXAM = 400;
  const examBudget = new Map<string, number>();
  const combinedResult: HarvestResult = {
    generated: 0, accepted: 0, rejected: 0,
    duplicatesRejected: 0, qualityRejected: 0,
    topicsCovered: [], tokensUsed: 0, logs: [],
  };

  for (const entry of topics) {
    if (abortSignal?.aborted) break;

    // Per-exam cap
    if (entry.examName) {
      const used = examBudget.get(entry.examName) || 0;
      if (used >= MAX_PER_EXAM) {
        onLog?.({ timestamp: new Date().toISOString(), step: 'cap', message: `Exam cap reached for ${entry.examName}`, type: 'warning' });
        continue;
      }
      const allowed = Math.min(entry.gap, MAX_PER_EXAM - used);
      entry.gap = allowed;
    }

    const targetCount = Math.min(entry.gap, 50); // batch size
    const result = await runHarvest(datasetId, {
      targetCount,
      topics: [entry.topic],
      content,
    }, onProgress, (log) => {
      onLog?.({ ...log, message: `[${entry.examName || 'general'}] ${log.message}` });
    }, abortSignal);

    combinedResult.generated += result.generated;
    combinedResult.accepted += result.accepted;
    combinedResult.rejected += result.rejected;
    combinedResult.duplicatesRejected += result.duplicatesRejected;
    combinedResult.qualityRejected += result.qualityRejected;
    combinedResult.tokensUsed += result.tokensUsed;
    combinedResult.topicsCovered.push(...result.topicsCovered);
    combinedResult.logs.push(...result.logs);

    if (entry.examName) {
      examBudget.set(entry.examName, (examBudget.get(entry.examName) || 0) + result.accepted);
    }
  }

  return combinedResult;
}

async function getExistingTags(datasetId: string): Promise<string[]> {
  try {
    const db = await (await import('@/lib/db')).getDB();
    const questions = await db.getAllFromIndex('questions', 'by-dataset', datasetId);
    return questions.flatMap((q: any) => q.tags || []);
  } catch {
    return [];
  }
}
