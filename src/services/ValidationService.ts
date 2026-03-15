import type { Question, QuestionStatus, IntegrityIssue, IntegrityFlag } from '@/lib/types';
import { VALIDATION_VERSION } from './ParserService';
import { v4 as uuid } from 'uuid';

/**
 * Enhanced normalization pipeline:
 * lowercase → trim → remove markdown → remove numeric prefixes → remove bullets
 * → remove quotes → strip non-alphanumeric (except spaces) → collapse whitespace → trim
 */
function normalizeForComparison(text: string | null | undefined): string {
  const t = String(text || '').trim();
  if (!t) return '';
  
  return t
    .toLowerCase()
    .trim()
    .replace(/\*{1,3}/g, '')
    .replace(/_{1,3}/g, '')
    .replace(/#{1,6}\s*/g, '')
    .replace(/`/g, '')
    .replace(/^\s*\d+[.)]\s*/, '')
    .replace(/^[-*+]\s+/, '')
    .replace(/^["']|["']$/g, '')
    .replace(/[^\w\s]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * djb2 hash for fast deterministic hashing.
 */
function djb2Hash(str: string): number {
  let hash = 5381;
  for (let i = 0; i < str.length; i++) {
    hash = ((hash << 5) + hash) + str.charCodeAt(i);
    hash = hash & hash;
  }
  return hash;
}

/**
 * Collision-hardened hash: djb2 hex + underscore + string length.
 */
function hardenedHash(str: string): string {
  const h = djb2Hash(str);
  return `${(h >>> 0).toString(16)}_${str.length}`;
}

/**
 * Compute collision-hardened stem hash from normalized question text.
 */
export function computeStemHash(question: string): string {
  const normalized = normalizeForComparison(question);
  return hardenedHash(normalized);
}

/**
 * Compute collision-hardened options hash.
 * Options are kept in original A-B-C-D order (NOT sorted) to preserve order significance.
 */
export function computeOptionsHash(a: string, b: string, c: string, d: string): string {
  const normalized = [a, b, c, d].map(o => normalizeForComparison(o || '')).join('|');
  return hardenedHash(normalized);
}

/**
 * Compute a content hash from all scoring-relevant fields.
 * Used for incremental recalculation — skip questions whose hash hasn't changed.
 */
export function computeQuestionHash(q: Partial<Question>): string {
  const parts = [
    q.question || '',
    q.option_a || '',
    q.option_b || '',
    q.option_c || '',
    q.option_d || '',
    q.correct_option || '',
    q.explanation || '',
  ].join('|');
  const h = djb2Hash(parts);
  return (h >>> 0).toString(16);
}

export const ValidationService = {
  /**
   * Calculate integrity score for a single question.
   * Returns the score, status, issues, and typed flags.
   */
  calculateIntegrity(question: Partial<Question>, allQuestions: Partial<Question>[] = []): {
    score: number;
    status: QuestionStatus;
    issues: IntegrityIssue[];
    flags: IntegrityFlag[];
  } {
    let score = 100;
    const issues: IntegrityIssue[] = [];

    // Empty stem check
    if (!question.question || String(question.question).trim().length === 0) {
      score -= 25;
      issues.push({ type: 'empty_stem', label: 'Empty question stem', deduction: 25 });
    }

    // Missing correct answer
    if (!question.correct_option || String(question.correct_option).trim().length === 0) {
      score -= 20;
      issues.push({ type: 'missing_answer', label: 'Missing correct answer', deduction: 20 });
    }

    // Missing explanation (treat placeholder strings as missing)
    const explText = String(question.explanation || '').trim();
    const explanationPlaceholders = ['none', 'n/a', 'na', '-', 'null', 'no explanation', 'nil', ''];
    const isExplanationMissing = !explText || explanationPlaceholders.includes(explText.toLowerCase());
    if (isExplanationMissing) {
      score -= 15;
      issues.push({ type: 'missing_explanation', label: 'Missing explanation', deduction: 15 });
    }

    // Missing options check
    const optionLabels = ['A', 'B', 'C', 'D'] as const;
    const optionFields = [question.option_a, question.option_b, question.option_c, question.option_d];
    const missingOptions = optionLabels.filter((_, i) => !optionFields[i] || String(optionFields[i]).trim().length === 0);
    if (missingOptions.length > 0) {
      const deduction = missingOptions.length >= 3 ? 20 : missingOptions.length * 5;
      score -= deduction;
      issues.push({
        type: 'missing_options',
        label: `Missing option${missingOptions.length > 1 ? 's' : ''}: ${missingOptions.join(', ')}`,
        deduction,
      });
    }

    // Duplicate options check
    const filledOptions = optionFields
      .filter(Boolean)
      .map(o => normalizeForComparison(o!));
    const uniqueOptions = new Set(filledOptions);
    if (filledOptions.length > 0 && uniqueOptions.size < filledOptions.length) {
      score -= 10;
      issues.push({ type: 'duplicate_options', label: 'Duplicate options found', deduction: 10 });
    }

    // Invalid answer mapping
    if (question.correct_option && String(question.correct_option).trim()) {
      const raw = String(question.correct_option).trim().toUpperCase();
      // First check: is the correct_option a valid single letter A-D?
      const validLetter = /^[ABCD]$/.test(raw);
      if (!validLetter) {
        score -= 20;
        issues.push({
          type: 'invalid_answer_mapping',
          label: `Correct answer "${String(question.correct_option).trim()}" is not a valid option letter (A, B, C, or D)`,
          deduction: 20,
        });
      } else {
        const letter = raw;
        const optionMap: Record<string, string | undefined> = {
          A: question.option_a,
          B: question.option_b,
          C: question.option_c,
          D: question.option_d,
        };
        const referencedOption = optionMap[letter];
        if (referencedOption !== undefined && (!referencedOption || String(referencedOption).trim().length === 0)) {
          score -= 20;
          issues.push({
            type: 'invalid_answer_mapping',
            label: `Correct answer (${letter}) references empty option`,
            deduction: 20,
          });
        }
      }
    }

    // Short explanation (skip if already flagged as missing/placeholder)
    if (!isExplanationMissing && explText.length > 0 && explText.length < 10) {
      score -= 5;
      issues.push({ type: 'short_explanation', label: 'Explanation too short (< 10 chars)', deduction: 5 });
    }

    // Exact duplicate question check (legacy — used during import when allQuestions provided)
    if (question.question && allQuestions.length > 0) {
      const normalized = normalizeForComparison(question.question);
      const isDuplicate = allQuestions.some(
        q => q.id !== question.id && q.question && normalizeForComparison(q.question) === normalized
      );
      if (isDuplicate) {
        score -= 20;
        issues.push({ type: 'duplicate_question', label: 'Exact duplicate question', deduction: 20 });
      }
    }

    score = Math.max(0, score);

    // Status floor enforcement
    const nonEmptyOptionCount = optionFields.filter(o => o && String(o).trim().length > 0).length;
    const hasStem = question.question && String(question.question).trim().length > 0;
    const hasAnswer = question.correct_option && String(question.correct_option).trim().length > 0;

    let status: QuestionStatus;
    if (!hasStem || !hasAnswer || nonEmptyOptionCount < 2) {
      status = 'incomplete';
    } else if (score >= 90) {
      status = 'complete';
    } else if (score >= 70) {
      status = 'flagged';
    } else {
      status = 'incomplete';
    }

    // Extract typed flags from issues
    const flags: IntegrityFlag[] = issues.map(i => i.type as IntegrityFlag);

    return { score, status, issues, flags };
  },

  /**
   * Run duplicate detection across a full set of questions (legacy).
   * Uses djb2 hash for O(n) grouping.
   */
  detectDuplicates(questions: Partial<Question>[]): Set<string> {
    const duplicateIds = new Set<string>();
    const hashMap = new Map<number, { norm: string; ids: string[] }[]>();

    for (const q of questions) {
      if (!q.question || !q.id) continue;
      const norm = normalizeForComparison(q.question);
      const hash = djb2Hash(norm);
      const bucket = hashMap.get(hash) || [];
      
      let found = false;
      for (const entry of bucket) {
        if (entry.norm === norm) {
          entry.ids.push(q.id);
          found = true;
          break;
        }
      }
      if (!found) {
        bucket.push({ norm, ids: [q.id] });
      }
      hashMap.set(hash, bucket);
    }

    for (const [, bucket] of hashMap) {
      for (const entry of bucket) {
        if (entry.ids.length > 1) {
          entry.ids.forEach(id => duplicateIds.add(id));
        }
      }
    }

    return duplicateIds;
  },

  /**
   * Advanced exact duplicate detection using precomputed hashes.
   * Groups by stem_hash, then compares options_hash.
   * O(n) complexity. Works on lightweight projections.
   * Returns Map<questionId, { groupId, type }>.
   */
  detectExactDuplicatesHashed(
    questions: Array<{ id: string; stem_hash: string; options_hash: string }>
  ): Map<string, { groupId: string; type: 'exact' }> {
    const result = new Map<string, { groupId: string; type: 'exact' }>();

    // Group by stem_hash
    const stemGroups = new Map<string, Array<{ id: string; options_hash: string }>>();
    for (const q of questions) {
      if (!q.stem_hash) continue;
      const group = stemGroups.get(q.stem_hash) || [];
      group.push({ id: q.id, options_hash: q.options_hash });
      stemGroups.set(q.stem_hash, group);
    }

    // Within each stem group, sub-group by options_hash
    for (const [, group] of stemGroups) {
      if (group.length < 2) continue;

      const optGroups = new Map<string, string[]>();
      for (const item of group) {
        const ids = optGroups.get(item.options_hash) || [];
        ids.push(item.id);
        optGroups.set(item.options_hash, ids);
      }

      for (const [, ids] of optGroups) {
        if (ids.length < 2) continue;
        const groupId = uuid();
        for (const id of ids) {
          result.set(id, { groupId, type: 'exact' });
        }
      }
    }

    return result;
  },

  /**
   * Near-duplicate detection with pre-filtering.
   * Only compares within same subject AND similar stem length (±30%).
   * Uses Jaccard similarity on word tokens.
   * Chunked with yields for large datasets.
   */
  async detectNearDuplicates(
    questions: Array<{ id: string; question: string; subject: string }>,
    threshold: number = 0.85,
    onProgress?: (pct: number) => void
  ): Promise<Map<string, { score: number; matchId: string }>> {
    const result = new Map<string, { score: number; matchId: string }>();

    // Group by subject
    const subjectGroups = new Map<string, Array<{ id: string; tokens: Set<string>; length: number }>>();
    for (const q of questions) {
      if (!q.question) continue;
      const norm = normalizeForComparison(q.question);
      const tokens = new Set(norm.split(' ').filter(t => t.length > 0));
      const group = subjectGroups.get(q.subject || '') || [];
      group.push({ id: q.id, tokens, length: norm.length });
      subjectGroups.set(q.subject || '', group);
    }

    let totalComparisons = 0;
    let completedComparisons = 0;
    for (const [, group] of subjectGroups) {
      totalComparisons += (group.length * (group.length - 1)) / 2;
    }

    let yieldCounter = 0;

    for (const [, group] of subjectGroups) {
      for (let i = 0; i < group.length; i++) {
        for (let j = i + 1; j < group.length; j++) {
          completedComparisons++;
          yieldCounter++;

          const a = group[i];
          const b = group[j];

          // Pre-filter: stem length similarity within 30%
          const maxLen = Math.max(a.length, b.length);
          const minLen = Math.min(a.length, b.length);
          if (maxLen > 0 && minLen / maxLen < 0.7) continue;

          // Pre-filter: require at least 2 shared tokens
          let sharedCount = 0;
          for (const token of a.tokens) {
            if (b.tokens.has(token)) {
              sharedCount++;
              if (sharedCount >= 2) break;
            }
          }
          if (sharedCount < 2) continue;

          // Jaccard similarity
          let intersection = 0;
          for (const token of a.tokens) {
            if (b.tokens.has(token)) intersection++;
          }
          const union = a.tokens.size + b.tokens.size - intersection;
          const similarity = union > 0 ? intersection / union : 0;

          if (similarity >= threshold && similarity < 1.0) {
            // Only store highest scoring match per question
            const existingA = result.get(a.id);
            if (!existingA || existingA.score < similarity) {
              result.set(a.id, { score: similarity, matchId: b.id });
            }
            const existingB = result.get(b.id);
            if (!existingB || existingB.score < similarity) {
              result.set(b.id, { score: similarity, matchId: a.id });
            }
          }

          // Yield every 5000 comparisons
          if (yieldCounter >= 5000) {
            yieldCounter = 0;
            if (onProgress && totalComparisons > 0) {
              onProgress(Math.round((completedComparisons / totalComparisons) * 100));
            }
            await new Promise(r => setTimeout(r, 0));
          }
        }
      }
    }

    return result;
  },

  /**
   * Score all questions in a batch, running duplicate detection first.
   */
  scoreAll(questions: Partial<Question>[]): Partial<Question>[] {
    return questions.map(q => {
      const { score, status } = this.calculateIntegrity(q, questions);
      return {
        ...q,
        integrity_score: score,
        status,
      };
    });
  },

  /**
   * Current validation version.
   */
  getValidationVersion(): string {
    return VALIDATION_VERSION;
  },
};
