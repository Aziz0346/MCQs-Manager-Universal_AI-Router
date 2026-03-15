import type { DatasetIntelligenceReport } from './DatasetIntelligenceService';

export type OptimizationAction = 'deduplicate' | 'improve_explanations' | 'rebalance_difficulty';
export type OptimizationPriority = 'high' | 'medium';

export interface OptimizationSuggestion {
  action: OptimizationAction;
  priority: OptimizationPriority;
  reason: string;
}

/**
 * Suggest-only optimizer recommendations derived from dataset intelligence.
 * No automatic execution is performed here.
 */
export function getOptimizationSuggestions(report: DatasetIntelligenceReport): OptimizationSuggestion[] {
  const suggestions: OptimizationSuggestion[] = [];

  if (report.duplicateRatio > 0.15) {
    suggestions.push({
      action: 'deduplicate',
      priority: 'high',
      reason: `Duplicate ratio is ${Math.round(report.duplicateRatio * 100)}%, above 15%.`,
    });
  }

  if (report.avgExplanationLength < 20) {
    suggestions.push({
      action: 'improve_explanations',
      priority: 'medium',
      reason: `Average explanation length is ${Math.round(report.avgExplanationLength)} words, below 20.`,
    });
  }

  if (report.difficultyVariance < 0.4) {
    suggestions.push({
      action: 'rebalance_difficulty',
      priority: 'medium',
      reason: `Difficulty balance score is ${Math.round(report.difficultyVariance * 100)}%, below 40%.`,
    });
  }

  return suggestions;
}
