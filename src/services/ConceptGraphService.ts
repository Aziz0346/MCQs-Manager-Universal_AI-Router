/**
 * ConceptGraphService — Builds a knowledge graph of related concepts
 * from existing questions, taxonomy, and the built-in dictionary.
 *
 * Used by ProductionPlanner to generate smarter, relationship-aware MCQs.
 */

import { StorageService } from './StorageService';
import { getBuiltinConcepts } from './ConceptDictionary';
import type { TaxonomyTopic } from '@/lib/types';

export interface ConceptEdge {
  concept: string;
  weight: number; // co-occurrence frequency
}

export interface ConceptNode {
  concept: string;
  subject: string;
  frequency: number; // how many MCQs reference this concept
  related: ConceptEdge[];
}

export type ConceptGraph = Map<string, ConceptNode>;

const GRAPH_CACHE_KEY = 'concept_graph_cache';
const GRAPH_TTL_MS = 2 * 60 * 60 * 1000; // 2 hours

interface CachedGraph {
  builtAt: number;
  nodes: Array<[string, ConceptNode]>;
}

export const ConceptGraphService = {
  /**
   * Build or return cached concept graph for a dataset.
   */
  async buildGraph(datasetId: string): Promise<ConceptGraph> {
    // Check cache
    const cached = await StorageService.getSetting(GRAPH_CACHE_KEY) as CachedGraph | undefined;
    if (cached && Date.now() - cached.builtAt < GRAPH_TTL_MS) {
      return new Map(cached.nodes);
    }

    const graph: ConceptGraph = new Map();

    const builtinConcepts = getBuiltinConcepts();
    // Seed with built-in dictionary concepts
    for (const term of builtinConcepts) {
      const key = term.toLowerCase();
      if (!graph.has(key)) {
        graph.set(key, { concept: key, subject: '', frequency: 0, related: [] });
      }
    }

    // Scan questions — extract concept words from stems using dictionary matching
    const stems = await StorageService.getQuestionStemsOnly(datasetId);
    const builtinSet = new Set(builtinConcepts.map(c => c.toLowerCase()));
    const questionsData: Array<{ tags: string[]; subject: string }> = [];

    for (const stem of stems) {
      const text = (stem.question || '').toLowerCase();
      const matched: string[] = [];
      for (const concept of builtinSet) {
        if (text.includes(concept)) matched.push(concept);
      }
      if (matched.length > 0) {
        questionsData.push({ tags: matched, subject: '' });
      }
    }

    // Count frequencies and build co-occurrence
    const coOccurrence = new Map<string, Map<string, number>>();

    for (const q of questionsData) {
      for (const tag of q.tags) {
        const node = graph.get(tag) || { concept: tag, subject: q.subject, frequency: 0, related: [] };
        node.frequency++;
        if (!node.subject && q.subject) node.subject = q.subject;
        graph.set(tag, node);

        // Co-occurrence within same question
        if (!coOccurrence.has(tag)) coOccurrence.set(tag, new Map());
        const tagMap = coOccurrence.get(tag)!;
        for (const other of q.tags) {
          if (other !== tag) {
            tagMap.set(other, (tagMap.get(other) || 0) + 1);
          }
        }
      }
    }

    // Apply co-occurrence weights to edges
    for (const [concept, neighbors] of coOccurrence) {
      const node = graph.get(concept);
      if (!node) continue;
      node.related = Array.from(neighbors.entries())
        .map(([c, w]) => ({ concept: c, weight: w }))
        .sort((a, b) => b.weight - a.weight)
        .slice(0, 20); // keep top 20 related
    }

    // Cache
    const cacheData: CachedGraph = {
      builtAt: Date.now(),
      nodes: Array.from(graph.entries()),
    };
    await StorageService.setSetting(GRAPH_CACHE_KEY, cacheData);

    return graph;
  },

  /**
   * BFS traversal to find related concepts up to a given depth.
   */
  getRelatedConcepts(graph: ConceptGraph, concept: string, depth = 2): ConceptNode[] {
    const key = concept.toLowerCase();
    const visited = new Set<string>([key]);
    const result: ConceptNode[] = [];
    let frontier = [key];

    for (let d = 0; d < depth && frontier.length > 0; d++) {
      const next: string[] = [];
      for (const c of frontier) {
        const node = graph.get(c);
        if (!node) continue;
        for (const edge of node.related) {
          if (!visited.has(edge.concept)) {
            visited.add(edge.concept);
            next.push(edge.concept);
            const n = graph.get(edge.concept);
            if (n) result.push(n);
          }
        }
      }
      frontier = next;
    }

    return result.sort((a, b) => b.frequency - a.frequency);
  },

  /**
   * Group concepts into clusters based on connectivity.
   */
  getConceptClusters(graph: ConceptGraph): ConceptNode[][] {
    const visited = new Set<string>();
    const clusters: ConceptNode[][] = [];

    for (const [key, node] of graph) {
      if (visited.has(key) || node.frequency === 0) continue;
      // BFS cluster
      const cluster: ConceptNode[] = [];
      const queue = [key];
      while (queue.length > 0) {
        const current = queue.shift()!;
        if (visited.has(current)) continue;
        visited.add(current);
        const n = graph.get(current);
        if (n && n.frequency > 0) {
          cluster.push(n);
          for (const edge of n.related) {
            if (!visited.has(edge.concept) && edge.weight >= 2) {
              queue.push(edge.concept);
            }
          }
        }
      }
      if (cluster.length > 0) clusters.push(cluster);
    }

    return clusters.sort((a, b) => b.length - a.length);
  },

  /**
   * Find concepts in the dictionary/taxonomy that have zero or very few MCQs.
   */
  getUncoveredConcepts(graph: ConceptGraph, taxonomy?: TaxonomyTopic[]): ConceptNode[] {
    const uncovered: ConceptNode[] = [];

    const builtinConcepts = getBuiltinConcepts();
    // From dictionary terms
    for (const term of builtinConcepts) {
      const key = term.toLowerCase();
      const node = graph.get(key);
      if (!node || node.frequency < 3) {
        uncovered.push(node || { concept: key, subject: '', frequency: 0, related: [] });
      }
    }

    // From taxonomy keywords
    if (taxonomy) {
      for (const topic of taxonomy) {
        for (const kw of topic.keywords) {
          const key = kw.toLowerCase();
          const node = graph.get(key);
          if (!node || node.frequency < 3) {
            uncovered.push(node || { concept: key, subject: topic.subject, frequency: 0, related: [] });
          }
        }
      }
    }

    // Deduplicate
    const seen = new Set<string>();
    return uncovered.filter(n => {
      if (seen.has(n.concept)) return false;
      seen.add(n.concept);
      return true;
    }).sort((a, b) => a.frequency - b.frequency);
  },

  /**
   * Invalidate cached graph.
   */
  async invalidateCache(): Promise<void> {
    await StorageService.setSetting(GRAPH_CACHE_KEY, null);
  },
};
