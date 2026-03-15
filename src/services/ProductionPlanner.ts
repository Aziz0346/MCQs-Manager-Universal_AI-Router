/**
 * ProductionPlanner — Converts dataset analysis into concrete production tasks.
 *
 * Analyzes the dataset using DatasetIntelligenceService and TopicHarvesterService,
 * then produces a prioritized list of improvement/generation tasks.
 * Now includes entropy-aware planning for cognitive diversity.
 */

import { analyzeDataset, type DatasetIntelligenceReport } from './DatasetIntelligenceService';
import { TopicHarvesterService } from './TopicHarvesterService';
import { StorageService } from './StorageService';
import { detectLowEntropyTopics } from './QuestionEntropyService';
import type { TaxonomyTopic } from '@/lib/types';

export type ProductionTaskType =
  | 'generate_mcqs'
  | 'add_explanations'
  | 'rewrite_weak'
  | 'paraphrase_legacy'
  | 'fill_topic_gaps';

export type ProductionPriority = 'critical' | 'high' | 'medium' | 'low';

export interface ProductionTask {
  id: string;
  type: ProductionTaskType;
  targetCount: number;
  priority: ProductionPriority;
  reason: string;
  topicFilter?: string; // optional topic to scope the task
  subject?: string;
}

export interface ProductionPlan {
  createdAt: string;
  datasetId: string;
  tasks: ProductionTask[];
  datasetReport: DatasetIntelligenceReport;
  totalQuestionsInDataset: number;
}

// Daily caps per task type
export const DAILY_CAPS: Record<ProductionTaskType, number> = {
  generate_mcqs: 400,
  add_explanations: 500,
  rewrite_weak: 300,
  paraphrase_legacy: 200,
  fill_topic_gaps: 400,
};

const MAX_PER_EXAM_GENERATION = 400;

let idCounter = 0;
function taskId(): string {
  return `pt_${Date.now()}_${++idCounter}`;
}

export const ProductionPlanner = {
  /**
   * Create a full production plan for a dataset.
   */
  async createPlan(datasetId: string): Promise<ProductionPlan> {
    const report = await analyzeDataset(datasetId);
    const totalQuestions = await StorageService.getDatasetQuestionCount(datasetId);
    const tasks: ProductionTask[] = [];

    // 1. Missing explanations → add_explanations
    const missingExplanationRatio = 1 - report.integrityDensity;
    if (missingExplanationRatio > 0.1 && totalQuestions > 0) {
      const count = Math.min(
        Math.ceil(totalQuestions * missingExplanationRatio),
        DAILY_CAPS.add_explanations
      );
      tasks.push({
        id: taskId(),
        type: 'add_explanations',
        targetCount: count,
        priority: missingExplanationRatio > 0.5 ? 'critical' : missingExplanationRatio > 0.3 ? 'high' : 'medium',
        reason: `${Math.round(missingExplanationRatio * 100)}% of MCQs missing or have weak explanations`,
      });
    }

    // 2. Duplicate clusters → flag (info only, dedup handled elsewhere)
    if (report.duplicateRatio > 0.05) {
      // Not a production task — just informational
    }

    // 3. Low difficulty variance → rewrite_weak
    if (report.difficultyVariance < 0.5 && totalQuestions > 50) {
      tasks.push({
        id: taskId(),
        type: 'rewrite_weak',
        targetCount: Math.min(Math.ceil(totalQuestions * 0.1), DAILY_CAPS.rewrite_weak),
        priority: 'medium',
        reason: `Low difficulty balance (${Math.round(report.difficultyVariance * 100)}%) — rewrite to improve variety`,
      });
    }

    // 4. Short explanations → rewrite_weak
    if (report.avgExplanationLength < 20 && totalQuestions > 20) {
      tasks.push({
        id: taskId(),
        type: 'rewrite_weak',
        targetCount: Math.min(Math.ceil(totalQuestions * 0.15), DAILY_CAPS.rewrite_weak),
        priority: 'high',
        reason: `Average explanation only ${Math.round(report.avgExplanationLength)} words — needs improvement`,
      });
    }

    // 5. Topic coverage gaps → fill_topic_gaps / generate_mcqs
    const taxonomy = (await StorageService.getSetting('taxonomy_topics')) as TaxonomyTopic[] | undefined;
    if (taxonomy && taxonomy.length > 0) {
      const updated = await TopicHarvesterService.countCurrentMCQs(datasetId, taxonomy);
      const undercovered = TopicHarvesterService.getUndercoveredTopics(updated);

      for (const topic of undercovered.slice(0, 10)) {
        const gap = topic.target_mcq_count - topic.current_mcq_count;
        const count = Math.min(gap, MAX_PER_EXAM_GENERATION);
        if (count > 5) {
          tasks.push({
            id: taskId(),
            type: 'fill_topic_gaps',
            targetCount: count,
            priority: topic.priority === 'high' ? 'high' : 'medium',
            reason: `${topic.topic} coverage: ${topic.current_mcq_count}/${topic.target_mcq_count}`,
            topicFilter: topic.topic,
            subject: topic.subject,
          });
        }
      }
    }

    // 6. Legacy questions (no source_type) → paraphrase_legacy
    if (totalQuestions > 200) {
      tasks.push({
        id: taskId(),
        type: 'paraphrase_legacy',
        targetCount: Math.min(Math.ceil(totalQuestions * 0.05), DAILY_CAPS.paraphrase_legacy),
        priority: 'low',
        reason: 'Paraphrase older MCQs to increase dataset diversity',
      });
    }

    // 7. Entropy-aware: detect low-diversity topics and schedule corrective generation
    try {
      const questions = await StorageService.getQuestions(datasetId);
      const lowEntropyTopics = detectLowEntropyTopics(questions);
      for (const let_ of lowEntropyTopics.slice(0, 5)) {
        tasks.push({
          id: taskId(),
          type: 'generate_mcqs',
          targetCount: Math.min(20, DAILY_CAPS.generate_mcqs),
          priority: let_.dominantPercent > 85 ? 'high' : 'medium',
          reason: `Low cognitive diversity in "${let_.topic}" — ${let_.dominantPercent}% ${let_.dominantType} questions (entropy: ${let_.entropyScore.toFixed(2)})`,
          topicFilter: let_.topic,
        });
      }
    } catch (err) {
      console.warn('ProductionPlanner: entropy analysis failed', err);
    }

    // Sort by priority
    const priorityOrder: Record<ProductionPriority, number> = { critical: 0, high: 1, medium: 2, low: 3 };
    tasks.sort((a, b) => priorityOrder[a.priority] - priorityOrder[b.priority]);

    return {
      createdAt: new Date().toISOString(),
      datasetId,
      tasks,
      datasetReport: report,
      totalQuestionsInDataset: totalQuestions,
    };
  },

  /**
   * Get the daily remaining budget for a task type, considering what's already been produced today.
   */
  getDailyRemaining(taskType: ProductionTaskType, producedToday: number): number {
    return Math.max(0, DAILY_CAPS[taskType] - producedToday);
  },
};
