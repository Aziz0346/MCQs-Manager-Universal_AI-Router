/**
 * TopicHarvesterService — Identifies under-covered taxonomy topics
 * and generates search queries for knowledge harvesting.
 */

import type { TaxonomyTopic, Question } from '@/lib/types';
import { StorageService } from './StorageService';

const GENERATION_BUFFER = 1.2;

export const TopicHarvesterService = {
  /**
   * Return topics where coverage < 1.0, sorted by priority then lowest coverage.
   */
  getUndercoveredTopics(taxonomy: TaxonomyTopic[]): TaxonomyTopic[] {
    return taxonomy
      .filter(t => t.status === 'active' && t.current_mcq_count < t.target_mcq_count)
      .sort((a, b) => {
        const priorityOrder = { high: 0, medium: 1, low: 2 };
        const pDiff = priorityOrder[a.priority] - priorityOrder[b.priority];
        if (pDiff !== 0) return pDiff;
        const aCov = a.target_mcq_count > 0 ? a.current_mcq_count / a.target_mcq_count : 1;
        const bCov = b.target_mcq_count > 0 ? b.current_mcq_count / b.target_mcq_count : 1;
        return aCov - bCov;
      });
  },

  /**
   * Generate 3-4 search queries from a topic for content retrieval.
   */
  generateSearchQueries(topic: TaxonomyTopic): string[] {
    const queries: string[] = [];
    const base = `${topic.topic} ${topic.category}`.trim();
    queries.push(base);
    queries.push(`${topic.topic} ${topic.subject} explanation`);
    if (topic.keywords.length > 0) {
      queries.push(`${topic.keywords.slice(0, 3).join(' ')} ${topic.subject}`);
    }
    queries.push(`${topic.topic} mechanism process`);
    return queries.slice(0, 4);
  },

  /**
   * Compute effective generation target with 1.2x buffer.
   */
  getEffectiveTarget(topic: TaxonomyTopic): number {
    return Math.ceil(topic.target_mcq_count * GENERATION_BUFFER);
  },

  /**
   * How many MCQs still needed for this topic (with buffer).
   */
  getMCQsNeeded(topic: TaxonomyTopic): number {
    const effective = this.getEffectiveTarget(topic);
    return Math.max(0, effective - topic.current_mcq_count);
  },

  /**
   * Scan questions in a dataset to compute current_mcq_count per topic.
   */
  async countCurrentMCQs(datasetId: string, taxonomy: TaxonomyTopic[]): Promise<TaxonomyTopic[]> {
    const questions = await StorageService.getQuestions(datasetId);
    const topicCounts = new Map<string, number>();

    for (const q of questions) {
      const key = `${(q.subject || '').toLowerCase()}|${(q.topic || '').toLowerCase()}`;
      topicCounts.set(key, (topicCounts.get(key) || 0) + 1);
    }

    return taxonomy.map(t => {
      const key = `${t.subject.toLowerCase()}|${t.topic.toLowerCase()}`;
      const count = topicCounts.get(key) || 0;
      return {
        ...t,
        current_mcq_count: count,
        status: count >= t.target_mcq_count ? 'complete' as const : t.status,
      };
    });
  },

  /**
   * Calculate coverage percentage for a topic.
   */
  getCoverage(topic: TaxonomyTopic): number {
    if (topic.target_mcq_count <= 0) return 1;
    return Math.min(1, topic.current_mcq_count / topic.target_mcq_count);
  },
};
