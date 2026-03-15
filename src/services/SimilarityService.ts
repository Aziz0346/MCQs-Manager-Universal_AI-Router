import { TaskQueueService } from './TaskQueueService';
/**
 * SimilarityService — Internal structural similarity detection
 */

import { toast } from '@/hooks/use-toast';
import { StorageService } from './StorageService';

export interface SimilarityTarget {
  id: string;
  title: string;
  text: string;
  type: 'artifact' | 'question';
}

export interface SimilarityResult {
  matchType: 'artifact' | 'question';
  matchId: string;
  matchTitle: string;
  similarity: number;
  overlappingSegments: string[];
}

const shingleCache = new Map<string, Set<string>>();
export function clearShingleCache(): void { shingleCache.clear(); }

export function normalizeText(text: string): string {
  return text
    .toLowerCase()
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/\*{1,3}([^*]+)\*{1,3}/g, '$1')
    .replace(/_{1,3}([^_]+)_{1,3}/g, '$1')
    .replace(/`{1,3}[^`]*`{1,3}/g, '')
    .replace(/^>\s*/gm, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^[\s]*[-*+]\s+/gm, '')
    .replace(/^[\s]*\d+\.\s+/gm, '')
    .replace(/[^\w\s]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function computeShingles(text: string, n: number): Set<string> {
  const tokens = normalizeText(text).split(' ').filter(Boolean);
  const shingles = new Set<string>();
  for (let i = 0; i <= tokens.length - n; i++) shingles.add(tokens.slice(i, i + n).join(' '));
  return shingles;
}

function getAdaptiveN(wordCount: number): number {
  if (wordCount < 200) return 3;
  if (wordCount > 1000) return 7;
  return 5;
}

export function jaccardSimilarity(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 && b.size === 0) return 0;
  let intersection = 0;
  const smaller = a.size <= b.size ? a : b;
  const larger = a.size <= b.size ? b : a;
  for (const item of smaller) if (larger.has(item)) intersection++;
  const union = a.size + b.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

export type SimilarityMode = 'strict' | 'default' | 'exploratory';

export interface SimilarityOptions {
  threshold?: number;
  mode?: SimilarityMode;
  /** Enable scans above 10k comparison targets */
  deepScanMode?: boolean;
  /** Progress callback (0-100) */
  onProgress?: (percent: number) => void | Promise<void>;
}

const DEFAULT_MAX_SIMILARITY_TARGETS = 10_000;

function resolveThreshold(options?: SimilarityOptions): number {
  if (options?.threshold !== undefined) return options.threshold;
  switch (options?.mode) {
    case 'strict': return 0.80;
    case 'exploratory': return 0.60;
    default: return 0.70;
  }
}

export async function findSimilarContent(
  sourceContent: string,
  targets: SimilarityTarget[],
  optionsOrProgress?: SimilarityOptions | ((percent: number) => void),
  legacyThreshold?: number
): Promise<SimilarityResult[]> {
  let onProgress: ((percent: number) => void) | undefined;
  let threshold: number;
  let mode: SimilarityMode | undefined;

  if (typeof optionsOrProgress === 'function') {
    onProgress = optionsOrProgress;
    threshold = legacyThreshold ?? 0.70;
  } else {
    onProgress = optionsOrProgress?.onProgress;
    threshold = resolveThreshold(optionsOrProgress);

    if (targets.length > DEFAULT_MAX_SIMILARITY_TARGETS && !optionsOrProgress?.deepScanMode) {
      throw new Error(
        `Similarity scan target limit exceeded (${targets.length.toLocaleString()} > ${DEFAULT_MAX_SIMILARITY_TARGETS.toLocaleString()}). ` +
        'Enable deepScanMode: true to allow large scans.'
      );
    }
  }

  if (targets.length > DEFAULT_MAX_SIMILARITY_TARGETS && typeof optionsOrProgress === 'function') {
    throw new Error(
      `Similarity scan target limit exceeded (${targets.length.toLocaleString()} > ${DEFAULT_MAX_SIMILARITY_TARGETS.toLocaleString()}). ` +
      'Pass deepScanMode: true via SimilarityOptions to allow large scans.'
    );
  }

  if (targets.length > 10000 && !(typeof optionsOrProgress === 'object' && optionsOrProgress?.deepScanMode)) {
    throw new Error('Deep Scan Mode required for similarity scans above 10,000 targets.');
  }

  const sourceNormalized = normalizeText(sourceContent);
  const sourceWords = sourceNormalized.split(' ').filter(Boolean);
  const n = getAdaptiveN(sourceWords.length);
  const sourceShingles = computeShingles(sourceContent, n);
  if (sourceShingles.size === 0) return [];

  const sourceFirst3 = new Set(sourceWords.slice(0, 3));
  const candidates: SimilarityTarget[] = [];
  for (const target of targets) {
    const targetWords = normalizeText(target.text).split(' ').filter(Boolean);
    if (sourceWords.length < 30 && targetWords.length > 500) continue;
    const maxLen = Math.max(sourceWords.length, targetWords.length);
    if (maxLen > 0 && Math.abs(sourceWords.length - targetWords.length) / maxLen > 0.4) continue;
    if (!targetWords.slice(0, 3).some(w => sourceFirst3.has(w))) continue;
    candidates.push(target);
  }

  const results: SimilarityResult[] = [];
  const BATCH_SIZE = 50;
  for (let i = 0; i < candidates.length; i++) {
    const target = candidates[i];
    let targetShingles = shingleCache.get(target.id);
    if (!targetShingles) {
      targetShingles = computeShingles(target.text, n);
      shingleCache.set(target.id, targetShingles);
    }

    const similarity = jaccardSimilarity(sourceShingles, targetShingles);
    if (similarity >= threshold) {
      const overlapping: string[] = [];
      for (const shingle of sourceShingles) {
        if (targetShingles.has(shingle)) {
          overlapping.push(shingle);
          if (overlapping.length >= 5) break;
        }
      }
      results.push({ matchType: target.type, matchId: target.id, matchTitle: target.title, similarity, overlappingSegments: overlapping });
    }

    if ((i + 1) % BATCH_SIZE === 0) {
      await onProgress?.(Math.round(((i + 1) / candidates.length) * 100));
      await new Promise(r => setTimeout(r, 0));
    }
  }

  await onProgress?.(100);

  // Sort descending by similarity
  results.sort((a, b) => b.similarity - a.similarity);
  return results;
}


const LARGE_SCAN_THRESHOLD = 400;

export async function findSimilarContentWithQueue(
  sourceContent: string,
  targets: SimilarityTarget[],
  optionsOrProgress?: SimilarityOptions | ((percent: number) => void),
  legacyThreshold?: number
): Promise<SimilarityResult[]> {
  if (targets.length < LARGE_SCAN_THRESHOLD) {
    return findSimilarContent(sourceContent, targets, optionsOrProgress as any, legacyThreshold);
  }

  let threshold: number | undefined;
  let deepScanMode = false;
  if (typeof optionsOrProgress !== 'function') {
    threshold = optionsOrProgress?.threshold;
    deepScanMode = Boolean(optionsOrProgress?.deepScanMode);
  }

  if (targets.length > DEFAULT_MAX_SIMILARITY_TARGETS && !deepScanMode) {
    throw new Error(
      `Similarity scan target limit exceeded (${targets.length.toLocaleString()} > ${DEFAULT_MAX_SIMILARITY_TARGETS.toLocaleString()}). ` +
      'Enable deepScanMode: true to allow large scans.'
    );
  }

  const task = await TaskQueueService.enqueueTask('similarity_scan', {
    sourceContent,
    targets,
    threshold: threshold ?? legacyThreshold,
    deepScanMode,
  });
  return TaskQueueService.waitForTask<SimilarityResult[]>(task.id);
}
