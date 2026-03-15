import { TaskQueueService } from './TaskQueueService';
import { StorageService } from './StorageService';
import {
  calculateCurrentDistribution,
  getTopicEntropyScore,
  type QuestionType,
} from './QuestionEntropyService';

export interface DatasetIntelligenceReport {
  healthScore: number;
  duplicateRatio: number;
  integrityDensity: number;
  avgExplanationLength: number;
  avgQuestionLength: number;
  difficultyVariance: number;
  qualityWarnings: string[];
  strengthIndicators: string[];
  questionTypeDistribution?: Record<QuestionType, number>;
  topicEntropyScore?: number;
}

export interface DatasetIntelligenceOptions {
  onProgress?: (percent: number) => void | Promise<void>;
  chunkSize?: number;
}

const LARGE_DATASET_CHUNK_THRESHOLD = 25_000;
const DEFAULT_CHUNK_SIZE = 3_000;

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function wordCount(text: string): number {
  return text.split(/\s+/).filter(Boolean).length;
}

export async function analyzeDataset(
  datasetId: string,
  options?: DatasetIntelligenceOptions
): Promise<DatasetIntelligenceReport> {
  const total = await StorageService.getDatasetQuestionCount(datasetId);

  if (total === 0) {
    return {
      healthScore: 100,
      duplicateRatio: 0,
      integrityDensity: 0,
      avgExplanationLength: 0,
      avgQuestionLength: 0,
      difficultyVariance: 1,
      qualityWarnings: [],
      strengthIndicators: ['No questions yet — start importing!'],
    };
  }

  let withDup = 0;
  let totalFlags = 0;
  let totalExplanationWords = 0;
  let totalQuestionWords = 0;
  let allComplete = true;
  const diffCounts: Record<string, number> = { easy: 0, medium: 0, hard: 0 };

  const useChunking = total > LARGE_DATASET_CHUNK_THRESHOLD;

  if (useChunking) {
    const requestedChunk = options?.chunkSize ?? DEFAULT_CHUNK_SIZE;
    const chunkSize = clamp(Math.round(requestedChunk), 2_000, 5_000);

    await StorageService.processQuestionsInBatches(datasetId, chunkSize, async (batch, processed) => {
      for (const q of batch) {
        if (q.duplicate_group_id) withDup++;
        totalFlags += q.integrity_flags?.length || 0;
        totalExplanationWords += wordCount(q.explanation || '');
        totalQuestionWords += wordCount(q.question || '');
        if (diffCounts[q.difficulty] !== undefined) diffCounts[q.difficulty]++;
        if (q.status !== 'complete') allComplete = false;
      }
      await options?.onProgress?.(Math.round((processed / total) * 100));
    });
  } else {
    const questions = await StorageService.getQuestions(datasetId);
    for (const q of questions) {
      if (q.duplicate_group_id) withDup++;
      totalFlags += q.integrity_flags?.length || 0;
      totalExplanationWords += wordCount(q.explanation || '');
      totalQuestionWords += wordCount(q.question || '');
      if (diffCounts[q.difficulty] !== undefined) diffCounts[q.difficulty]++;
      if (q.status !== 'complete') allComplete = false;
    }
    await options?.onProgress?.(100);
  }

  const duplicateRatio = withDup / total;
  const integrityDensity = totalFlags / total;
  const avgExplanationLength = totalExplanationWords / total;
  const avgQuestionLength = totalQuestionWords / total;

  // Difficulty variance (1 = perfectly balanced across easy/medium/hard)
  const ideal = 1 / 3;
  const diffDeviation = Object.values(diffCounts).reduce((s, c) => s + Math.abs(c / total - ideal), 0);
  const difficultyVariance = clamp(1 - diffDeviation / 1.333, 0, 1);

  let integrityFactor: number;
  if (integrityDensity <= 0.5) integrityFactor = 1;
  else if (integrityDensity <= 1.5) integrityFactor = 1 - (integrityDensity - 0.5) * 0.5;
  else integrityFactor = clamp(0.5 - (integrityDensity - 1.5) * 0.33, 0, 0.5);

  const qualityWarnings: string[] = [];
  if (duplicateRatio > 0.1) qualityWarnings.push(`High duplicate ratio (${Math.round(duplicateRatio * 100)}%)`);
  if (avgExplanationLength < 15) qualityWarnings.push(`Short explanations (avg ${Math.round(avgExplanationLength)} words)`);
  const maxDiffPct = Math.max(...Object.values(diffCounts)) / total;
  if (maxDiffPct > 0.8) {
    const dominant = Object.entries(diffCounts).sort((a, b) => b[1] - a[1])[0][0];
    qualityWarnings.push(`Difficulty imbalance: ${Math.round(maxDiffPct * 100)}% ${dominant}`);
  }
  if (integrityDensity > 1.5) qualityWarnings.push(`High integrity flag density (${integrityDensity.toFixed(1)} avg)`);

  const strengthIndicators: string[] = [];
  if (duplicateRatio < 0.03) strengthIndicators.push('Very low duplicates');
  if (avgExplanationLength > 40) strengthIndicators.push('Detailed explanations');
  if (difficultyVariance > 0.7) strengthIndicators.push('Well-balanced difficulty');
  if (allComplete) strengthIndicators.push('100% complete');

  // Health score
  const healthScore = clamp(
    Math.round(
      (1 - duplicateRatio) * 25 +
      integrityFactor * 25 +
      clamp(avgExplanationLength / 50, 0, 1) * 25 +
      difficultyVariance * 25
    ),
    0,
    100
  );

  // Entropy analysis
  let questionTypeDistribution: Record<QuestionType, number> | undefined;
  let topicEntropyScore: number | undefined;

  try {
    const allQuestions = useChunking
      ? await StorageService.getQuestions(datasetId)
      : (await StorageService.getQuestions(datasetId));
    const dist = calculateCurrentDistribution(allQuestions);
    questionTypeDistribution = dist.ratios;
    topicEntropyScore = getTopicEntropyScore(allQuestions);
  } catch {
    // Non-critical — entropy metrics are optional
  }

  return {
    healthScore,
    duplicateRatio,
    integrityDensity,
    avgExplanationLength,
    avgQuestionLength,
    difficultyVariance,
    qualityWarnings,
    strengthIndicators,
    questionTypeDistribution,
    topicEntropyScore,
  };
}


export async function analyzeDatasetWithQueue(datasetId: string): Promise<DatasetIntelligenceReport> {
  const total = await StorageService.getDatasetQuestionCount(datasetId);
  if (total < LARGE_DATASET_CHUNK_THRESHOLD) return analyzeDataset(datasetId);

  const task = await TaskQueueService.enqueueTask('dataset_intelligence', { datasetId });
  return TaskQueueService.waitForTask<DatasetIntelligenceReport>(task.id);
}
