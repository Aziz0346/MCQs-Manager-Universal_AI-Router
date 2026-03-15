/**
 * TaxonomyMapper — Two-layer topic classification.
 * Layer 1: Keyword/phrase matching against taxonomy entries (deterministic).
 * Layer 2: HuggingFace BART zero-shot classification fallback when confidence < 0.6.
 */

import { AIRouterService } from './AIRouterService';

export interface TaxonomyEntry {
  subject: string;
  category?: string;
  topic: string;
  keywords?: string[];
}

export interface TopicClassificationResult {
  topic: string; // Comma-separated if multiple
  topics: string[]; // List of all matches
  subject?: string;
  category?: string;
  confidence: number;
  classification_method: 'taxonomy_match' | 'ml_classification';
}

/** Normalize text for matching */
function normalize(text: string): string {
  return text.toLowerCase().replace(/[^\w\s]/g, ' ').replace(/\s+/g, ' ').trim();
}

/** Tokenize into words */
function tokenize(text: string): string[] {
  return normalize(text).split(' ').filter(w => w.length > 2);
}

/**
 * Layer 1 — Keyword/phrase scoring against taxonomy entries.
 * Uses TF-like scoring: longer phrase matches score higher.
 */
function scoreKeywordMatch(
  classificationText: string,
  entry: TaxonomyEntry,
): number {
  const normalizedText = normalize(classificationText);
  const textTokens = new Set(tokenize(classificationText));
  let score = 0;

  // Score from topic name
  const topicNorm = normalize(entry.topic);
  const topicTokens = tokenize(entry.topic);

  // Full phrase match → highest score
  if (normalizedText.includes(topicNorm)) {
    score += 0.5 + (topicTokens.length * 0.1); // Multi-word phrases score higher
  } else {
    // Individual token matches
    const matchedTokens = topicTokens.filter(t => textTokens.has(t));
    score += (matchedTokens.length / Math.max(topicTokens.length, 1)) * 0.35;
  }

  // Score from category name
  if (entry.category) {
    const catNorm = normalize(entry.category);
    const catTokens = tokenize(entry.category);
    if (normalizedText.includes(catNorm)) {
      score += 0.15;
    } else {
      const matchedCat = catTokens.filter(t => textTokens.has(t));
      score += (matchedCat.length / Math.max(catTokens.length, 1)) * 0.1;
    }
  }

  // Score from custom keywords
  if (entry.keywords && entry.keywords.length > 0) {
    let kwMatches = 0;
    for (const kw of entry.keywords) {
      if (normalizedText.includes(normalize(kw))) {
        kwMatches++;
      }
    }
    score += (kwMatches / entry.keywords.length) * 0.3;
  }

  return Math.min(score, 1.0);
}

/**
 * Main classification function.
 * Layer 1: keyword matching. If best confidence >= 0.6 → return.
 * Layer 2: HF BART zero-shot fallback.
 */
/**
 * Batched classification function.
 * Stage 1: Fast local keyword matching for the whole batch.
 * Stage 2: Batch the remaining "fallback" questions into a single AI call.
 */
export async function mapBatchToTopics(
  questions: Array<{ id: string; text: string; subject?: string }>,
  taxonomy: TaxonomyEntry[],
): Promise<Record<string, TopicClassificationResult>> {
  const finalResults: Record<string, TopicClassificationResult> = {};
  const fallbackQuestions: Array<{ id: string; text: string; subject?: string }> = [];

  // Stage 1: Local Keyword Matching
  for (const q of questions) {
    const relevantEntries = q.subject
      ? taxonomy.filter(e => normalize(e.subject) === normalize(q.subject!) || !e.subject)
      : taxonomy;

    const entriesToCheck = relevantEntries.length > 0 ? relevantEntries : taxonomy;
    const matches: Array<{ entry: TaxonomyEntry; score: number }> = [];

    for (const entry of entriesToCheck) {
      const score = scoreKeywordMatch(q.text, entry);
      if (score >= 0.4) {
        matches.push({ entry, score });
      }
    }

    // Sort by score descending
    matches.sort((a, b) => b.score - a.score);

    if (matches.length > 0 && matches[0].score >= 0.6) {
      // Primary match is strong enough
      // Take all matches >= 0.6 OR top 3 if they are close to best
      const threshold = Math.max(0.6, matches[0].score * 0.8);
      const topMatches = matches.filter(m => m.score >= threshold).slice(0, 3);
      
      finalResults[q.id] = {
        topic: topMatches.map(m => m.entry.topic).join(', '),
        topics: topMatches.map(m => m.entry.topic),
        subject: topMatches[0].entry.subject,
        category: topMatches[0].entry.category,
        confidence: topMatches[0].score,
        classification_method: 'taxonomy_match',
      };
    } else {
      fallbackQuestions.push(q);
    }
  }

  // Stage 2: Batched ML Fallback
  if (fallbackQuestions.length > 0) {
    const CLASSIFY_CHUNK_SIZE = 20;
    const candidateLabels = [...new Set(taxonomy.map(e => e.topic))].slice(0, 50);

    if (candidateLabels.length > 0) {
      for (let i = 0; i < fallbackQuestions.length; i += CLASSIFY_CHUNK_SIZE) {
        const chunk = fallbackQuestions.slice(i, i + CLASSIFY_CHUNK_SIZE);
        try {
          const texts = chunk.map(q => q.text);
          const results = await AIRouterService.executeAITask<string[]>('quick_classify', {
            texts,
            candidate_labels: candidateLabels,
          });

          if (results && Array.isArray(results)) {
            results.forEach((bestLabels, idx) => {
              const q = chunk[idx];
              // Ensure we handle both string and string[] from AI (though schema says string[])
              const labels = Array.isArray(bestLabels) ? bestLabels : [bestLabels];
              const matchedEntry = taxonomy.find(e => e.topic === labels[0]);
              
              finalResults[q.id] = {
                topic: labels.join(', '),
                topics: labels,
                subject: matchedEntry?.subject,
                category: matchedEntry?.category,
                confidence: 0.7,
                classification_method: 'ml_classification',
              };
            });
          }
        } catch (err) {
          console.warn(`TaxonomyMapper: ML fallback failed for chunk starting at ${i}`, err);
        }
      }
    }
  }

  // Final Pass: Ensure everything has at least a low-confidence fallback
  for (const q of questions) {
    if (!finalResults[q.id]) {
      // Re-run the local match to get the best low-score entry
      const relevantEntries = q.subject
        ? taxonomy.filter(e => normalize(e.subject) === normalize(q.subject!) || !e.subject)
        : taxonomy;
      const entriesToCheck = relevantEntries.length > 0 ? relevantEntries : taxonomy;
      
      let bestScore = 0;
      let bestEntry: TaxonomyEntry | null = null;
      for (const entry of entriesToCheck) {
        const score = scoreKeywordMatch(q.text, entry);
        if (score > bestScore) {
          bestScore = score;
          bestEntry = entry;
        }
      }

      finalResults[q.id] = {
        topic: bestEntry?.topic || 'uncategorized',
        topics: bestEntry ? [bestEntry.topic] : [],
        subject: bestEntry?.subject,
        category: bestEntry?.category,
        confidence: bestScore,
        classification_method: 'taxonomy_match',
      };
    }
  }

  return finalResults;
}

export async function mapQuestionToTopic(
  classificationText: string,
  subject: string,
  taxonomy: TaxonomyEntry[],
): Promise<TopicClassificationResult> {
  const result = await mapBatchToTopics(
    [{ id: 'single', text: classificationText, subject }],
    taxonomy
  );
  return result['single'];
}

/**
 * Parse taxonomy string into structured entries.
 * Format: "Subject > Category > Topic" (one per line)
 * Also supports: "Subject > Topic" and plain "Topic"
 */
export function parseTaxonomyString(taxonomyText: string): TaxonomyEntry[] {
  const entries: TaxonomyEntry[] = [];
  const lines = taxonomyText.split('\n').map(l => l.trim()).filter(Boolean);

  for (const line of lines) {
    const parts = line.split('>').map(p => p.trim()).filter(Boolean);

    if (parts.length >= 3) {
      entries.push({ subject: parts[0], category: parts[1], topic: parts[2] });
    } else if (parts.length === 2) {
      entries.push({ subject: parts[0], category: '', topic: parts[1] });
    } else if (parts.length === 1) {
      entries.push({ subject: '', category: '', topic: parts[0] });
    }
  }

  return entries;
}
