/**
 * MCQQualityValidator — Post-generation quality gate.
 *
 * Wraps ValidationService integrity scoring with production-specific checks:
 * - Explanation must be >20 words
 * - All 4 options must be distinct (normalized)
 * - Correct answer must reference a non-empty option
 * - Quality score 0–100
 */

import type { Question } from '@/lib/types';

function wordCount(text: string): number {
  return (text || '').split(/\s+/).filter(Boolean).length;
}

function normalize(text: string): string {
  return (text || '').toLowerCase().replace(/[^\w\s]/g, '').replace(/\s+/g, ' ').trim();
}

export interface QualityResult {
  questionId: string;
  score: number; // 0–100
  issues: string[];
  shouldRewrite: boolean;
}

const REWRITE_THRESHOLD = 60;

export const MCQQualityValidator = {
  /**
   * Validate a batch of MCQs and return quality results.
   */
  validateBatch(mcqs: Question[]): QualityResult[] {
    return mcqs.map(mcq => this.validate(mcq));
  },

  /**
   * Validate a single MCQ.
   */
  validate(mcq: Question): QualityResult {
    const issues: string[] = [];
    let score = 100;

    // 1. Must have a non-empty stem
    if (!mcq.question || mcq.question.trim().length < 10) {
      issues.push('Question stem too short or empty');
      score -= 30;
    }

    // 2. Must have 4 non-empty options
    const options = [mcq.option_a, mcq.option_b, mcq.option_c, mcq.option_d];
    const emptyOptions = options.filter(o => !o || o.trim().length === 0).length;
    if (emptyOptions > 0) {
      issues.push(`${emptyOptions} empty option(s)`);
      score -= emptyOptions * 10;
    }

    // 3. Options must be distinct (normalized)
    const normalizedOpts = options.map(normalize).filter(Boolean);
    const uniqueOpts = new Set(normalizedOpts);
    if (uniqueOpts.size < normalizedOpts.length) {
      const dupeCount = normalizedOpts.length - uniqueOpts.size;
      issues.push(`${dupeCount} duplicate option(s)`);
      score -= dupeCount * 10;
    }

    // 4. Correct answer must reference a valid option
    const validAnswers = ['a', 'b', 'c', 'd'];
    if (!validAnswers.includes((mcq.correct_option || '').toLowerCase())) {
      issues.push('Invalid correct_option value');
      score -= 20;
    } else {
      const answerKey = `option_${mcq.correct_option.toLowerCase()}` as keyof Question;
      const answerText = mcq[answerKey] as string;
      if (!answerText || answerText.trim().length === 0) {
        issues.push('Correct answer references an empty option');
        score -= 15;
      }
    }

    // 5. Explanation quality
    const explanation = mcq.explanation || '';
    const placeholders = ['none', 'n/a', 'null', 'undefined', 'no explanation'];
    if (!explanation.trim() || placeholders.includes(explanation.trim().toLowerCase())) {
      issues.push('Missing explanation');
      score -= 15;
    } else if (wordCount(explanation) < 20) {
      issues.push(`Explanation too short (${wordCount(explanation)} words, need 20+)`);
      score -= 10;
    }

    // 6. Integrity score from existing data
    if (mcq.integrity_score < 70) {
      issues.push(`Low integrity score: ${mcq.integrity_score}`);
      score -= Math.round((70 - mcq.integrity_score) / 3);
    }

    score = Math.max(0, Math.min(100, score));

    return {
      questionId: mcq.id,
      score,
      issues,
      shouldRewrite: score < REWRITE_THRESHOLD,
    };
  },

  /**
   * Check if a question should be queued for rewrite.
   */
  shouldRewrite(mcq: Question): boolean {
    return this.validate(mcq).shouldRewrite;
  },

  /**
   * Get average quality score for a batch.
   */
  getAverageScore(results: QualityResult[]): number {
    if (results.length === 0) return 100;
    return Math.round(results.reduce((s, r) => s + r.score, 0) / results.length);
  },
};
