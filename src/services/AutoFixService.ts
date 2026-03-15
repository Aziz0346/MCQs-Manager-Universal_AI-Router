import type { Question, IntegrityFlag } from '@/lib/types';
import { computeStemHash, computeOptionsHash } from './ValidationService';
import { ValidationService } from './ValidationService';

interface AutoFixResult {
  fixed: Question;
  changes: string[];
}

/**
 * Auto-fix simple issues on a single question.
 * Returns the fixed question and a list of what changed.
 * Does NOT persist — caller must save.
 */
export function autoFixQuestion(q: Question): AutoFixResult {
  const changes: string[] = [];
  const fixed = { ...q };

  // 1. Normalize correct_option to uppercase
  if (fixed.correct_option && /^[a-d]$/i.test(fixed.correct_option.trim())) {
    const upper = fixed.correct_option.trim().toUpperCase();
    if (fixed.correct_option !== upper) {
      fixed.correct_option = upper;
      changes.push('Normalized correct_option to uppercase');
    }
  }

  // 2. Trim whitespace on stem, options, explanation
  const trimField = (field: keyof Question, label: string) => {
    const val = fixed[field];
    if (typeof val === 'string' && val !== val.trim()) {
      (fixed as any)[field] = val.trim();
      changes.push(`Trimmed whitespace from ${label}`);
    }
  };
  trimField('question', 'question stem');
  trimField('option_a', 'Option A');
  trimField('option_b', 'Option B');
  trimField('option_c', 'Option C');
  trimField('option_d', 'Option D');
  trimField('explanation', 'explanation');

  // 3. Strip option letter prefixes (e.g., "A) text" → "text", "A. text" → "text")
  const stripPrefix = (field: 'option_a' | 'option_b' | 'option_c' | 'option_d', letter: string) => {
    const val = fixed[field];
    if (!val) return;
    const pattern = new RegExp(`^\\s*${letter}[\\)\\.]\\s*`, 'i');
    if (pattern.test(val)) {
      fixed[field] = val.replace(pattern, '').trim();
      changes.push(`Stripped letter prefix from Option ${letter}`);
    }
  };
  stripPrefix('option_a', 'A');
  stripPrefix('option_b', 'B');
  stripPrefix('option_c', 'C');
  stripPrefix('option_d', 'D');

  // 4. Recompute hashes if stem or options changed
  if (changes.length > 0) {
    fixed.stem_hash = fixed.question ? computeStemHash(fixed.question) : '';
    fixed.options_hash = computeOptionsHash(
      fixed.option_a || '', fixed.option_b || '', fixed.option_c || '', fixed.option_d || ''
    );

    // Recompute integrity
    const { score, status, flags } = ValidationService.calculateIntegrity(fixed, []);
    fixed.integrity_score = score;
    fixed.status = status;
    fixed.integrity_flags = flags;
    fixed.needs_recalc = false;
  }

  return { fixed, changes };
}

/**
 * Check if a question has auto-fixable issues.
 */
export function hasAutoFixableIssues(q: Question): boolean {
  // Lowercase correct_option
  if (q.correct_option && /^[a-d]$/.test(q.correct_option.trim())) return true;

  // Whitespace in fields
  const fields = [q.question, q.option_a, q.option_b, q.option_c, q.option_d, q.explanation];
  for (const f of fields) {
    if (typeof f === 'string' && f !== f.trim()) return true;
  }

  // Option letter prefixes
  const prefixTests = [
    { val: q.option_a, letter: 'A' },
    { val: q.option_b, letter: 'B' },
    { val: q.option_c, letter: 'C' },
    { val: q.option_d, letter: 'D' },
  ];
  for (const { val, letter } of prefixTests) {
    if (val && new RegExp(`^\\s*${letter}[\\)\\.]\\s*`, 'i').test(val)) return true;
  }

  return false;
}

/**
 * Batch auto-fix with chunked processing and progress callback.
 */
export async function autoFixBatch(
  questions: Question[],
  batchSize: number = 300,
  onProgress?: (processed: number, total: number, totalChanges: number) => void
): Promise<{ fixedQuestions: { id: string; changes: Partial<Question> }[]; totalChanges: number }> {
  const fixedQuestions: { id: string; changes: Partial<Question> }[] = [];
  let totalChanges = 0;

  for (let i = 0; i < questions.length; i += batchSize) {
    const end = Math.min(i + batchSize, questions.length);
    for (let j = i; j < end; j++) {
      const { fixed, changes } = autoFixQuestion(questions[j]);
      if (changes.length > 0) {
        fixedQuestions.push({ id: fixed.id, changes: fixed });
        totalChanges += changes.length;
      }
    }
    onProgress?.(end, questions.length, totalChanges);
    await new Promise(r => setTimeout(r, 0));
  }

  return { fixedQuestions, totalChanges };
}
