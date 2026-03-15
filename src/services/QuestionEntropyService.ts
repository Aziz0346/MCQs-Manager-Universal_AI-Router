/**
 * QuestionEntropyService — Cognitive diversity engine for MCQ datasets.
 *
 * Classifies questions into cognitive types, measures Shannon entropy,
 * and recommends generation mixes to rebalance datasets.
 */

export type QuestionType = 'definition' | 'mechanism' | 'comparison' | 'application' | 'scenario';

export const QUESTION_TYPES: QuestionType[] = ['definition', 'mechanism', 'comparison', 'application', 'scenario'];

/** Target distribution for a well-balanced dataset */
export const TARGET_DISTRIBUTION: Record<QuestionType, number> = {
  definition: 0.30,
  mechanism: 0.20,
  comparison: 0.15,
  application: 0.20,
  scenario: 0.15,
};

// ── Keyword heuristics for classification ──

const TYPE_PATTERNS: Record<QuestionType, RegExp[]> = {
  definition: [
    /\bwhat is\b/i,
    /\bdefine\b/i,
    /\bdefinition of\b/i,
    /\bis known as\b/i,
    /\bis called\b/i,
    /\brefers to\b/i,
    /\bterm\b.*\bmeans?\b/i,
    /\bwhich of the following (is|describes|refers)\b/i,
    /\bidentify\b/i,
    /\bnamed?\b.*\bfor\b/i,
  ],
  mechanism: [
    /\bhow does\b/i,
    /\bhow is\b/i,
    /\bwhy does\b/i,
    /\bwhy is\b/i,
    /\bmechanism\b/i,
    /\bprocess of\b/i,
    /\bfunction of\b/i,
    /\brole of\b/i,
    /\bresponsible for\b/i,
    /\bexplain\b.*\bprocess\b/i,
    /\bcaused? by\b/i,
  ],
  comparison: [
    /\bdifference between\b/i,
    /\bdiffer from\b/i,
    /\bcompare\b/i,
    /\bcomparison\b/i,
    /\bsimilar(ity|ities)?\b/i,
    /\bunlike\b/i,
    /\bin contrast\b/i,
    /\bwhereas\b/i,
    /\bdistinguish\b/i,
    /\bversus\b|vs\.?\b/i,
  ],
  application: [
    /\bapply\b/i,
    /\bapplication of\b/i,
    /\bused (for|in|to)\b/i,
    /\bexample of\b/i,
    /\bwhich.*\bwould\b.*\buse\b/i,
    /\bcalculate\b/i,
    /\bsolve\b/i,
    /\bdetermine\b/i,
    /\bfind the\b/i,
    /\bcompute\b/i,
  ],
  scenario: [
    /\bif\b.*\bthen\b/i,
    /\bgiven that\b/i,
    /\bscenario\b/i,
    /\bconsider\b/i,
    /\bsuppose\b/i,
    /\bimagine\b/i,
    /\bwhat would happen\b/i,
    /\bwhat happens when\b/i,
    /\bin a situation\b/i,
    /\ba patient\b/i,
    /\ba student\b/i,
    /\ba researcher\b/i,
  ],
};

/**
 * Classify a single question stem into a cognitive type using keyword heuristics.
 */
export function classifyQuestion(questionText: string): QuestionType {
  const text = questionText.toLowerCase();

  // Score each type
  let bestType: QuestionType = 'definition';
  let bestScore = 0;

  for (const type of QUESTION_TYPES) {
    const patterns = TYPE_PATTERNS[type];
    let score = 0;
    for (const pattern of patterns) {
      if (pattern.test(text)) score++;
    }
    if (score > bestScore) {
      bestScore = score;
      bestType = type;
    }
  }

  return bestType;
}

export interface QuestionTypeDistribution {
  counts: Record<QuestionType, number>;
  ratios: Record<QuestionType, number>;
  total: number;
}

/**
 * Calculate the current distribution of question types in a dataset.
 */
export function calculateCurrentDistribution(
  questions: Array<{ question: string; question_type?: string }>
): QuestionTypeDistribution {
  const counts: Record<QuestionType, number> = {
    definition: 0, mechanism: 0, comparison: 0, application: 0, scenario: 0,
  };

  for (const q of questions) {
    const type = (q.question_type as QuestionType) || classifyQuestion(q.question || '');
    if (counts[type] !== undefined) {
      counts[type]++;
    } else {
      counts.definition++;
    }
  }

  const total = questions.length || 1;
  const ratios = {} as Record<QuestionType, number>;
  for (const t of QUESTION_TYPES) {
    ratios[t] = counts[t] / total;
  }

  return { counts, ratios, total: questions.length };
}

/**
 * Recommend how many of each type to generate to rebalance toward target distribution.
 */
export function recommendGenerationMix(
  currentDist: QuestionTypeDistribution,
  targetCount: number
): Record<QuestionType, number> {
  const mix: Record<QuestionType, number> = {
    definition: 0, mechanism: 0, comparison: 0, application: 0, scenario: 0,
  };

  // Calculate deficit for each type
  const deficits: Array<{ type: QuestionType; deficit: number }> = [];
  for (const type of QUESTION_TYPES) {
    const targetRatio = TARGET_DISTRIBUTION[type];
    const futureTotal = currentDist.total + targetCount;
    const idealCount = futureTotal * targetRatio;
    const deficit = Math.max(0, idealCount - currentDist.counts[type]);
    deficits.push({ type, deficit });
  }

  // Distribute targetCount proportionally to deficits
  const totalDeficit = deficits.reduce((s, d) => s + d.deficit, 0) || 1;
  let assigned = 0;
  for (const d of deficits) {
    const share = Math.round((d.deficit / totalDeficit) * targetCount);
    mix[d.type] = share;
    assigned += share;
  }

  // Fix rounding
  if (assigned !== targetCount) {
    const largest = deficits.sort((a, b) => b.deficit - a.deficit)[0];
    mix[largest.type] += targetCount - assigned;
  }

  return mix;
}

/**
 * Weighted random selection biased toward underrepresented types.
 */
export function assignQuestionType(
  currentDist?: QuestionTypeDistribution
): QuestionType {
  if (!currentDist || currentDist.total === 0) {
    // Pure weighted random from target distribution
    return weightedRandom(TARGET_DISTRIBUTION);
  }

  // Weight = target / (current + epsilon) to boost underrepresented types
  const weights: Record<QuestionType, number> = {} as any;
  for (const type of QUESTION_TYPES) {
    const currentRatio = currentDist.ratios[type] || 0;
    const targetRatio = TARGET_DISTRIBUTION[type];
    weights[type] = targetRatio / (currentRatio + 0.01);
  }

  return weightedRandom(weights);
}

function weightedRandom(weights: Record<QuestionType, number>): QuestionType {
  const entries = QUESTION_TYPES.map(t => ({ type: t, weight: weights[t] || 0 }));
  const totalWeight = entries.reduce((s, e) => s + e.weight, 0);
  let r = Math.random() * totalWeight;

  for (const entry of entries) {
    r -= entry.weight;
    if (r <= 0) return entry.type;
  }

  return entries[entries.length - 1].type;
}

/**
 * Calculate Shannon entropy for question type diversity (0-1 scale).
 * 1 = perfectly uniform, 0 = all one type.
 */
export function getTopicEntropyScore(
  questions: Array<{ question: string; question_type?: string }>
): number {
  if (questions.length === 0) return 0;

  const dist = calculateCurrentDistribution(questions);
  const maxEntropy = Math.log2(QUESTION_TYPES.length); // log2(5) ≈ 2.322

  let entropy = 0;
  for (const type of QUESTION_TYPES) {
    const p = dist.ratios[type];
    if (p > 0) {
      entropy -= p * Math.log2(p);
    }
  }

  return maxEntropy > 0 ? entropy / maxEntropy : 0;
}

export interface LowEntropyTopic {
  topic: string;
  entropyScore: number;
  dominantType: QuestionType;
  dominantPercent: number;
  questionCount: number;
}

/**
 * Detect topics where >70% of questions are one type.
 */
export function detectLowEntropyTopics(
  questions: Array<{ question: string; topic?: string; question_type?: string }>
): LowEntropyTopic[] {
  // Group by topic
  const byTopic = new Map<string, typeof questions>();
  for (const q of questions) {
    const topic = q.topic || 'Uncategorized';
    if (!byTopic.has(topic)) byTopic.set(topic, []);
    byTopic.get(topic)!.push(q);
  }

  const results: LowEntropyTopic[] = [];

  for (const [topic, topicQs] of byTopic) {
    if (topicQs.length < 5) continue; // Skip tiny topics

    const dist = calculateCurrentDistribution(topicQs);
    const entropyScore = getTopicEntropyScore(topicQs);

    // Find dominant type
    let dominantType: QuestionType = 'definition';
    let maxRatio = 0;
    for (const type of QUESTION_TYPES) {
      if (dist.ratios[type] > maxRatio) {
        maxRatio = dist.ratios[type];
        dominantType = type;
      }
    }

    if (maxRatio > 0.70) {
      results.push({
        topic,
        entropyScore,
        dominantType,
        dominantPercent: Math.round(maxRatio * 100),
        questionCount: topicQs.length,
      });
    }
  }

  return results.sort((a, b) => a.entropyScore - b.entropyScore);
}

/**
 * Get the target distribution (read-only accessor).
 */
export function getTargetDistribution(): Record<QuestionType, number> {
  return { ...TARGET_DISTRIBUTION };
}

/** Question type descriptions for prompts */
export const QUESTION_TYPE_DESCRIPTIONS: Record<QuestionType, string> = {
  definition: 'tests knowledge of meaning or identification',
  mechanism: 'asks why or how a process occurs',
  comparison: 'asks differences or similarities between concepts',
  application: 'applies concept to a new situation',
  scenario: 'presents a real-world or hypothetical situation requiring reasoning',
};
