/**
 * DifficultyEstimator — Heuristic difficulty scoring for MCQs.
 * 
 * Signals:
 * 1. Question length
 * 2. Option complexity (avg length)
 * 3. Scientific/technical term density
 * 4. Negation words
 * 5. Comparison/cause-effect patterns (cognitive load)
 * 6. Multi-step logic detection
 * 7. Distractor similarity (Levenshtein between options)
 * 8. Tag abstraction level
 */

import type { Difficulty } from '@/lib/types';

/** Common scientific/technical terms that indicate higher complexity */
const TECHNICAL_TERMS = new Set([
  'mechanism', 'pathway', 'synthesis', 'catalysis', 'equilibrium',
  'derivative', 'integral', 'coefficient', 'hypothesis', 'correlation',
  'morphology', 'physiology', 'pathogenesis', 'etiology', 'prognosis',
  'homeostasis', 'metabolism', 'anabolism', 'catabolism',
  'electromagnetic', 'thermodynamic', 'stoichiometric', 'electrochemical',
  'polymorphism', 'heterozygous', 'homozygous', 'phenotypic', 'genotypic',
  'antagonist', 'agonist', 'substrate', 'inhibitor', 'catalyst',
  'algorithm', 'asymptotic', 'recursive', 'deterministic', 'stochastic',
  'differential', 'logarithmic', 'exponential', 'polynomial',
  'semiconductor', 'superconductor', 'amplitude', 'wavelength',
]);

/** Negation patterns that increase complexity */
const NEGATION_PATTERNS = [
  /\bnot\b/i, /\bexcept\b/i, /\bincorrect\b/i, /\bfalse\b/i,
  /\bnone of\b/i, /\bunlike\b/i, /\bcannot\b/i, /\bnever\b/i,
  /\bwithout\b/i, /\bno\b/i,
];

/** Comparison/reasoning patterns */
const COMPARISON_PATTERNS = [
  /\bwhich of the following\b/i,
  /\bcompare\b/i, /\bcompared to\b/i, /\bdifference between\b/i,
  /\bdistinguish\b/i, /\bcontrast\b/i, /\bsimilar\b/i,
];

/** Cause-effect patterns */
const CAUSE_EFFECT_PATTERNS = [
  /\bbecause\b/i, /\bresults? in\b/i, /\bcaused? by\b/i,
  /\bdue to\b/i, /\bleads? to\b/i, /\bconsequence\b/i,
  /\btherefore\b/i, /\bhence\b/i, /\bif\s.*then\b/i,
];

/** Multi-step logic patterns */
const MULTI_STEP_PATTERNS = [
  /\bfirst\b.*\bthen\b/i, /\bstep\b/i, /\bsequence\b/i,
  /\border\b/i, /\bprocess\b/i, /\bprocedure\b/i,
  /\bcalculate\b/i, /\bderive\b/i, /\bsolve\b/i,
  /\bdetermine\b/i, /\bevaluate\b/i,
];

/** Abstract concept terms that boost difficulty when found in tags */
const ABSTRACT_CONCEPTS = new Set([
  'mechanism', 'theory', 'principle', 'law', 'model',
  'hypothesis', 'framework', 'paradigm', 'synthesis', 'analysis',
  'regulation', 'modulation', 'interaction', 'integration',
]);

/**
 * Simplified Levenshtein distance for distractor similarity.
 * Returns normalized similarity (0-1, where 1 = identical).
 */
function normalizedSimilarity(a: string, b: string): number {
  const la = a.toLowerCase().trim();
  const lb = b.toLowerCase().trim();
  if (la === lb) return 1;

  const maxLen = Math.max(la.length, lb.length);
  if (maxLen === 0) return 1;

  // Use token overlap for efficiency (faster than full Levenshtein)
  const tokensA = new Set(la.split(/\s+/));
  const tokensB = new Set(lb.split(/\s+/));
  const union = new Set([...tokensA, ...tokensB]);
  let intersection = 0;
  for (const t of tokensA) {
    if (tokensB.has(t)) intersection++;
  }

  return union.size > 0 ? intersection / union.size : 0;
}

/**
 * Count pattern matches in text.
 */
function countPatternMatches(text: string, patterns: RegExp[]): number {
  return patterns.filter(p => p.test(text)).length;
}

export interface DifficultyEstimation {
  difficulty: Difficulty;
  score: number; // 0-100 raw difficulty score
  signals: Record<string, number>;
}

/**
 * Estimate difficulty of an MCQ using heuristic scoring.
 * Higher score = harder question.
 */
export function estimateDifficulty(
  questionStem: string,
  options: string[],
  explanation?: string,
  tags?: string[],
): DifficultyEstimation {
  const fullText = [questionStem, ...options, explanation || ''].join(' ');
  const signals: Record<string, number> = {};

  // 1. Question length (longer = potentially harder)
  const stemWords = questionStem.split(/\s+/).filter(Boolean).length;
  signals.stem_length = Math.min(stemWords / 40, 1) * 15; // max 15 points

  // 2. Option complexity (avg word count per option)
  const avgOptionWords = options.reduce((sum, o) => sum + o.split(/\s+/).filter(Boolean).length, 0) / Math.max(options.length, 1);
  signals.option_complexity = Math.min(avgOptionWords / 15, 1) * 10; // max 10 points

  // 3. Technical term density
  const words = fullText.toLowerCase().split(/\s+/);
  const techCount = words.filter(w => TECHNICAL_TERMS.has(w)).length;
  signals.tech_density = Math.min(techCount / 5, 1) * 15; // max 15 points

  // 4. Negation words
  const negations = countPatternMatches(questionStem, NEGATION_PATTERNS);
  signals.negation = Math.min(negations, 3) * 5; // max 15 points

  // 5. Comparison patterns (cognitive load)
  const comparisons = countPatternMatches(fullText, COMPARISON_PATTERNS);
  signals.comparison = Math.min(comparisons, 2) * 8; // max 16 points

  // 6. Cause-effect reasoning
  const causeEffect = countPatternMatches(fullText, CAUSE_EFFECT_PATTERNS);
  signals.cause_effect = Math.min(causeEffect, 2) * 7; // max 14 points

  // 7. Multi-step logic
  const multiStep = countPatternMatches(fullText, MULTI_STEP_PATTERNS);
  signals.multi_step = Math.min(multiStep, 3) * 5; // max 15 points

  // 8. Distractor similarity (similar options = harder to distinguish)
  let maxSimilarity = 0;
  for (let i = 0; i < options.length; i++) {
    for (let j = i + 1; j < options.length; j++) {
      const sim = normalizedSimilarity(options[i], options[j]);
      maxSimilarity = Math.max(maxSimilarity, sim);
    }
  }
  signals.distractor_similarity = maxSimilarity * 10; // max 10 points

  // 9. Tag abstraction level (if tags available)
  if (tags && tags.length > 0) {
    const abstractCount = tags.filter(t =>
      t.split(/\s+/).some(w => ABSTRACT_CONCEPTS.has(w.toLowerCase()))
    ).length;
    signals.tag_abstraction = Math.min(abstractCount, 2) * 5; // max 10 points
  } else {
    signals.tag_abstraction = 0;
  }

  // Total score
  const totalScore = Object.values(signals).reduce((sum, v) => sum + v, 0);
  // Normalize to 0-100 range (max possible ~120, but typical max ~80)
  const normalizedScore = Math.min(totalScore, 100);

  // Classify difficulty
  let difficulty: Difficulty;
  if (normalizedScore < 25) {
    difficulty = 'easy';
  } else if (normalizedScore < 55) {
    difficulty = 'medium';
  } else {
    difficulty = 'hard';
  }

  return { difficulty, score: Math.round(normalizedScore), signals };
}
