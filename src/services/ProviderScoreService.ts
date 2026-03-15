import type { AIJob, AIJobFeedback } from '@/lib/types';
import { StorageService } from './StorageService';

const ROLLING_WINDOW_SIZE = 100;
const JOB_SCAN_LIMIT = 1000;
const FEEDBACK_SCAN_LIMIT = 1000;

const providerScoreCache = new Map<string, number>();

function computeScoreFromHistory(providerJobs: AIJob[], providerFeedback: AIJobFeedback[]): number {
  const totalJobs = providerJobs.length;
  if (totalJobs === 0) return 0.5; // neutral baseline for cold start

  const completed = providerJobs.filter(j => j.status === 'completed').length;
  const failed = providerJobs.filter(j => j.status === 'failed').length;
  const successRate = completed / totalJobs;
  const errorRate = failed / totalJobs;

  const avgRating = providerFeedback.length > 0
    ? providerFeedback.reduce((sum, f) => sum + f.rating, 0) / providerFeedback.length
    : 3.0;

  const totalTokens = providerJobs.reduce((sum, j) => sum + (j.tokens_used || 0), 0);
  const avgTokensPerReq = completed > 0 ? totalTokens / completed : 0;
  const avgTokensNorm = Math.min(avgTokensPerReq / 5000, 1);

  const rawScore = (successRate * 0.4) + ((avgRating / 5) * 0.3) - (errorRate * 0.2) - (avgTokensNorm * 0.1);

  if (totalJobs < 10) {
    const weight = totalJobs / 10;
    return weight * rawScore + (1 - weight) * 0.5;
  }

  return rawScore;
}

function getRecentProviderJobs(providerId: string, jobs: AIJob[]): AIJob[] {
  return jobs
    .filter(job => job.provider_instance_id === providerId)
    .sort((a, b) => b.created_at.localeCompare(a.created_at))
    .slice(0, ROLLING_WINDOW_SIZE);
}

function getRecentProviderFeedback(providerId: string, feedbackList: AIJobFeedback[]): AIJobFeedback[] {
  return feedbackList
    .filter(feedback => feedback.provider_instance_id === providerId)
    .sort((a, b) => b.created_at - a.created_at)
    .slice(0, ROLLING_WINDOW_SIZE);
}

export const ProviderScoreService = {
  async getProviderScore(providerId: string): Promise<number> {
    const cached = providerScoreCache.get(providerId);
    if (cached != null) return cached;
    return this.recomputeProviderScore(providerId);
  },

  async recomputeProviderScore(providerId: string): Promise<number> {
    const [jobs, feedbackList] = await Promise.all([
      StorageService.getAIJobs(JOB_SCAN_LIMIT),
      StorageService.getAllAIJobFeedback(FEEDBACK_SCAN_LIMIT),
    ]);

    const recentProviderJobs = getRecentProviderJobs(providerId, jobs);
    const recentProviderFeedback = getRecentProviderFeedback(providerId, feedbackList);
    const score = computeScoreFromHistory(recentProviderJobs, recentProviderFeedback);

    providerScoreCache.set(providerId, score);
    return score;
  },

  async warmProviderScores(): Promise<void> {
    const providers = await StorageService.getProviderInstances();
    await Promise.all(providers.map(provider => this.recomputeProviderScore(provider.id)));
  },

  clearCache(): void {
    providerScoreCache.clear();
  },
};
