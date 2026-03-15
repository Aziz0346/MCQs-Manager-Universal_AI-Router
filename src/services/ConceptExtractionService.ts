/**
 * ConceptExtractionService — Extracts and scores concept seeds from text.
 * Uses noun-phrase extraction + ConceptDictionary matching + concept scoring sieve.
 */

import type { TaxonomyTopic } from '@/lib/types';
import { matchConceptsFromDictionary } from './ConceptDictionary';

/** Stopwords to filter out generic terms */
const STOPWORDS = new Set([
  'the', 'a', 'an', 'is', 'are', 'was', 'were', 'be', 'been', 'being',
  'have', 'has', 'had', 'do', 'does', 'did', 'will', 'would', 'could',
  'should', 'may', 'might', 'shall', 'can', 'need', 'dare', 'ought',
  'used', 'to', 'of', 'in', 'for', 'on', 'with', 'at', 'by', 'from',
  'as', 'into', 'through', 'during', 'before', 'after', 'above', 'below',
  'between', 'out', 'off', 'over', 'under', 'again', 'further', 'then',
  'once', 'here', 'there', 'when', 'where', 'why', 'how', 'all', 'each',
  'every', 'both', 'few', 'more', 'most', 'other', 'some', 'such', 'no',
  'nor', 'not', 'only', 'own', 'same', 'so', 'than', 'too', 'very',
  'just', 'because', 'but', 'and', 'or', 'if', 'while', 'this', 'that',
  'these', 'those', 'it', 'its', 'what', 'which', 'who', 'whom',
  'question', 'answer', 'correct', 'option', 'following', 'choose',
  'select', 'given', 'statement', 'true', 'false', 'none', 'above',
]);

function normalize(text: string): string {
  return text.toLowerCase().replace(/[^\w\s]/g, ' ').replace(/\s+/g, ' ').trim();
}

export interface ScoredConcept {
  concept: string;
  score: number;
  signals: {
    specificity: number;
    taxonomyProximity: number;
    dictionaryMatch: number;
    datasetRarity: number;
  };
}

/**
 * Extract concept seeds from text using noun-phrase extraction + dictionary matching.
 */
export function extractConcepts(
  text: string,
  customDictionary: string[] = [],
  maxConcepts: number = 15,
): string[] {
  const normalized = normalize(text);
  const concepts = new Set<string>();

  // Layer 1: Dictionary matches (highest quality)
  const dictMatches = matchConceptsFromDictionary(text, customDictionary, maxConcepts);
  dictMatches.forEach(c => concepts.add(c.toLowerCase()));

  // Layer 2: Multi-word noun phrase extraction (2-3 word phrases)
  const words = normalized.split(' ').filter(w => w.length > 2 && !STOPWORDS.has(w));
  
  // Bigrams
  for (let i = 0; i < words.length - 1; i++) {
    if (!STOPWORDS.has(words[i]) && !STOPWORDS.has(words[i + 1])) {
      const phrase = `${words[i]} ${words[i + 1]}`;
      if (phrase.length > 5) concepts.add(phrase);
    }
  }

  // Trigrams
  for (let i = 0; i < words.length - 2; i++) {
    if (!STOPWORDS.has(words[i]) && !STOPWORDS.has(words[i + 2])) {
      const phrase = `${words[i]} ${words[i + 1]} ${words[i + 2]}`;
      if (phrase.length > 8) concepts.add(phrase);
    }
  }

  // Layer 3: Significant single words (length > 5, not stopwords)
  for (const word of words) {
    if (word.length > 6) concepts.add(word);
  }

  return Array.from(concepts).slice(0, maxConcepts);
}

/**
 * Score and rank concepts using the concept scoring sieve.
 * Returns only top concepts (default 5-8).
 */
export function scoreConcepts(
  concepts: string[],
  topic: TaxonomyTopic,
  existingTags: string[],
  customDictionary: string[] = [],
  topN: number = 8,
): ScoredConcept[] {
  const topicTokens = new Set(
    normalize(`${topic.topic} ${topic.category} ${topic.subject} ${topic.keywords.join(' ')}`)
      .split(' ')
      .filter(w => w.length > 2)
  );

  const dictSet = new Set([
    ...customDictionary.map(d => d.toLowerCase()),
  ]);

  // Count existing tag frequencies for rarity scoring
  const tagFreq = new Map<string, number>();
  for (const tag of existingTags) {
    const n = tag.toLowerCase();
    tagFreq.set(n, (tagFreq.get(n) || 0) + 1);
  }
  const maxFreq = Math.max(1, ...tagFreq.values());

  const scored: ScoredConcept[] = concepts.map(concept => {
    const tokens = concept.toLowerCase().split(' ');

    // Signal 1: Specificity — multi-word > single word
    const specificity = Math.min(1, (tokens.length - 1) * 0.4 + (concept.length > 10 ? 0.3 : 0));

    // Signal 2: Taxonomy proximity — shared tokens with topic
    const sharedTokens = tokens.filter(t => topicTokens.has(t)).length;
    const taxonomyProximity = tokens.length > 0 ? Math.min(1, sharedTokens / Math.min(tokens.length, 3)) : 0;

    // Signal 3: Dictionary match bonus
    const isDictMatch = dictSet.has(concept.toLowerCase()) ||
      matchConceptsFromDictionary(concept, [], 1).length > 0;
    const dictionaryMatch = isDictMatch ? 0.8 : 0;

    // Signal 4: Dataset rarity — penalize frequent concepts
    const freq = tagFreq.get(concept.toLowerCase()) || 0;
    const datasetRarity = 1 - (freq / maxFreq) * 0.6;

    const score = (specificity * 0.25) + (taxonomyProximity * 0.3) + (dictionaryMatch * 0.25) + (datasetRarity * 0.2);

    return { concept, score, signals: { specificity, taxonomyProximity, dictionaryMatch, datasetRarity } };
  });

  return scored
    .sort((a, b) => b.score - a.score)
    .slice(0, topN);
}
