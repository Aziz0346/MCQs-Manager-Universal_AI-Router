/**
 * SimilarityGuard — Two-pass duplicate protection for harvested MCQs.
 * 
 * Pass 1 (pre-generation): Check concept seeds against existing questions (threshold 0.8)
 * Pass 2 (post-generation): Check generated MCQs against database (threshold 0.85)
 */

import type { Question } from '@/lib/types';
import { normalizeText, computeShingles, jaccardSimilarity } from './SimilarityService';
import { StorageService } from './StorageService';

const CONCEPT_SIMILARITY_THRESHOLD = 0.8;
const MCQ_SIMILARITY_THRESHOLD = 0.85;
const SHINGLE_N = 3;

export interface DuplicateCheckResult {
  accepted: Partial<Question>[];
  rejected: Array<{ question: Partial<Question>; reason: string; similarity: number }>;
}

/**
 * Pre-generation check: filter out concept seeds that are too similar to existing questions.
 */
export async function filterSimilarConcepts(
  concepts: string[],
  datasetId: string,
): Promise<{ usable: string[]; skipped: string[] }> {
  const stems = await StorageService.getQuestionStemsOnly(datasetId);
  if (stems.length === 0) return { usable: concepts, skipped: [] };

  // Build shingles for existing questions
  const existingShingles = stems.map(s => ({
    id: s.id,
    shingles: computeShingles(s.question, SHINGLE_N),
  }));

  const usable: string[] = [];
  const skipped: string[] = [];

  for (const concept of concepts) {
    const conceptShingles = computeShingles(concept, SHINGLE_N);
    if (conceptShingles.size === 0) {
      usable.push(concept);
      continue;
    }

    let tooSimilar = false;
    for (const existing of existingShingles) {
      if (existing.shingles.size === 0) continue;
      const sim = jaccardSimilarity(conceptShingles, existing.shingles);
      if (sim >= CONCEPT_SIMILARITY_THRESHOLD) {
        tooSimilar = true;
        break;
      }
    }

    if (tooSimilar) {
      skipped.push(concept);
    } else {
      usable.push(concept);
    }
  }

  return { usable, skipped };
}

/**
 * Post-generation check: reject MCQs that are too similar to existing questions.
 */
export async function checkDuplicates(
  newQuestions: Partial<Question>[],
  datasetId: string,
): Promise<DuplicateCheckResult> {
  const stems = await StorageService.getQuestionStemsOnly(datasetId);
  const existingShingles = stems.map(s => ({
    id: s.id,
    shingles: computeShingles(s.question, SHINGLE_N),
  }));

  // Also check among the new batch itself
  const accepted: Partial<Question>[] = [];
  const rejected: DuplicateCheckResult['rejected'] = [];
  const acceptedShingles: Set<string>[] = [];

  for (const q of newQuestions) {
    if (!q.question) {
      rejected.push({ question: q, reason: 'Empty question stem', similarity: 0 });
      continue;
    }

    const qShingles = computeShingles(q.question, SHINGLE_N);
    if (qShingles.size === 0) {
      accepted.push(q);
      acceptedShingles.push(qShingles);
      continue;
    }

    let maxSim = 0;
    let isDuplicate = false;

    // Check against existing DB questions
    for (const existing of existingShingles) {
      if (existing.shingles.size === 0) continue;
      const sim = jaccardSimilarity(qShingles, existing.shingles);
      if (sim > maxSim) maxSim = sim;
      if (sim >= MCQ_SIMILARITY_THRESHOLD) {
        isDuplicate = true;
        break;
      }
    }

    // Check against already-accepted new questions in this batch
    if (!isDuplicate) {
      for (const accShin of acceptedShingles) {
        if (accShin.size === 0) continue;
        const sim = jaccardSimilarity(qShingles, accShin);
        if (sim > maxSim) maxSim = sim;
        if (sim >= MCQ_SIMILARITY_THRESHOLD) {
          isDuplicate = true;
          break;
        }
      }
    }

    if (isDuplicate) {
      rejected.push({ question: q, reason: `Duplicate (similarity: ${(maxSim * 100).toFixed(0)}%)`, similarity: maxSim });
    } else {
      accepted.push(q);
      acceptedShingles.push(qShingles);
    }
  }

  return { accepted, rejected };
}
