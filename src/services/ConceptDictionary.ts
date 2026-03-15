/**
 * ConceptDictionary — Two-layer concept tag extraction.
 * Layer 1: Dictionary-based multi-word phrase matching (deterministic, fast).
 * Layer 2: AI fallback when < 2 dictionary matches.
 */

import { AIRouterService } from './AIRouterService';

/** Built-in concept terms (~200) across major subjects */
const BUILTIN_CONCEPTS: string[] = [
  // Biology
  'photosynthesis', 'mitosis', 'meiosis', 'cell division', 'DNA replication',
  'protein synthesis', 'transcription', 'translation', 'gene expression',
  'genetic mutation', 'natural selection', 'evolution', 'adaptation',
  'ecosystem', 'food chain', 'food web', 'biodiversity', 'ecology',
  'cell membrane', 'cell wall', 'nucleus', 'mitochondria', 'ribosome',
  'endoplasmic reticulum', 'golgi apparatus', 'lysosome', 'chloroplast',
  'osmosis', 'diffusion', 'active transport', 'passive transport',
  'blood circulation', 'cardiovascular system', 'respiratory system',
  'digestive system', 'nervous system', 'endocrine system', 'immune system',
  'excretory system', 'reproductive system', 'skeletal system', 'muscular system',
  'dialysis', 'renal failure', 'kidney', 'nephron', 'glomerulus',
  'homeostasis', 'feedback mechanism', 'hormone regulation',
  'vaccination', 'antibody', 'antigen', 'pathogen', 'immunity',
  'fermentation', 'aerobic respiration', 'anaerobic respiration',
  'krebs cycle', 'electron transport chain', 'glycolysis',
  'mendelian genetics', 'dominant allele', 'recessive allele', 'genotype', 'phenotype',
  'dihybrid cross', 'monohybrid cross', 'punnett square',
  'sex-linked inheritance', 'autosomal', 'codominance', 'incomplete dominance',
  'biotechnology', 'genetic engineering', 'cloning', 'stem cells',
  'taxonomy', 'binomial nomenclature', 'classification',
  'virus', 'bacteria', 'fungi', 'protozoa', 'algae',

  // Chemistry
  'periodic table', 'atomic structure', 'electron configuration',
  'chemical bonding', 'ionic bond', 'covalent bond', 'metallic bond',
  'electronegativity', 'ionization energy', 'electron affinity',
  'oxidation', 'reduction', 'redox reaction', 'electrochemistry',
  'acid base reaction', 'pH scale', 'buffer solution', 'titration',
  'molar mass', 'stoichiometry', 'limiting reagent', 'percent yield',
  'gas laws', 'ideal gas', 'kinetic molecular theory',
  'chemical equilibrium', 'le chatelier principle', 'equilibrium constant',
  'reaction rate', 'activation energy', 'catalyst', 'enzyme kinetics',
  'thermodynamics', 'enthalpy', 'entropy', 'gibbs free energy',
  'organic chemistry', 'hydrocarbon', 'functional group',
  'alkane', 'alkene', 'alkyne', 'alcohol', 'aldehyde', 'ketone',
  'carboxylic acid', 'ester', 'amine', 'amide',
  'polymerization', 'isomerism', 'stereochemistry',
  'nuclear chemistry', 'radioactive decay', 'half life', 'fission', 'fusion',
  'solution', 'solubility', 'concentration', 'molarity', 'dilution',
  'colligative properties', 'boiling point elevation', 'freezing point depression',

  // Physics
  'newton laws', 'force', 'acceleration', 'velocity', 'displacement',
  'momentum', 'impulse', 'conservation of momentum',
  'work', 'energy', 'power', 'kinetic energy', 'potential energy',
  'conservation of energy', 'mechanical advantage',
  'gravity', 'gravitational force', 'free fall', 'projectile motion',
  'circular motion', 'centripetal force', 'angular velocity',
  'simple harmonic motion', 'pendulum', 'wave motion',
  'sound wave', 'electromagnetic wave', 'frequency', 'wavelength', 'amplitude',
  'reflection', 'refraction', 'diffraction', 'interference',
  'electric charge', 'electric field', 'electric potential',
  'ohm law', 'resistance', 'capacitance', 'inductance',
  'magnetic field', 'electromagnetic induction', 'faraday law',
  'direct current', 'alternating current', 'transformer',
  'thermodynamics', 'heat transfer', 'conduction', 'convection', 'radiation',
  'specific heat capacity', 'latent heat', 'thermal expansion',
  'optics', 'lens', 'mirror', 'focal length', 'magnification',
  'photoelectric effect', 'quantum mechanics', 'wave particle duality',
  'special relativity', 'nuclear physics', 'radioactivity',

  // Computer Science
  'algorithm', 'data structure', 'binary search', 'sorting algorithm',
  'linked list', 'stack', 'queue', 'tree', 'graph', 'hash table',
  'time complexity', 'space complexity', 'big o notation',
  'recursion', 'dynamic programming', 'greedy algorithm',
  'object oriented programming', 'inheritance', 'polymorphism', 'encapsulation',
  'database', 'SQL', 'normalization', 'primary key', 'foreign key',
  'network protocol', 'TCP IP', 'HTTP', 'DNS', 'routing',
  'operating system', 'process management', 'memory management',
  'file system', 'virtual memory', 'deadlock',
  'machine learning', 'neural network', 'deep learning',
  'encryption', 'authentication', 'cybersecurity',
  'compiler', 'interpreter', 'assembly language',
  'boolean algebra', 'logic gate', 'flip flop', 'register',

  // Mathematics
  'quadratic equation', 'polynomial', 'linear equation', 'simultaneous equations',
  'logarithm', 'exponential function', 'trigonometry',
  'differentiation', 'integration', 'calculus', 'derivative', 'integral',
  'limit', 'continuity', 'convergence', 'divergence',
  'matrix', 'determinant', 'eigenvalue', 'eigenvector',
  'probability', 'statistics', 'standard deviation', 'mean', 'median', 'mode',
  'set theory', 'permutation', 'combination',
  'geometry', 'coordinate geometry', 'vectors', 'complex numbers',
];

/** Normalize for matching */
function normalize(text: string): string {
  return text.toLowerCase().replace(/[^\w\s]/g, ' ').replace(/\s+/g, ' ').trim();
}

/**
 * Match concepts from text using dictionary.
 * Uses longest-match-first strategy to prefer "renal failure" over "renal".
 */
export function matchConceptsFromDictionary(
  text: string,
  customDictionary: string[] = [],
  maxTags: number = 5,
): string[] {
  const allConcepts = [...BUILTIN_CONCEPTS, ...customDictionary];
  // Sort by length descending for longest-match-first
  const sorted = allConcepts
    .map(c => ({ original: c, normalized: normalize(c) }))
    .sort((a, b) => b.normalized.length - a.normalized.length);

  const normalizedText = normalize(text);
  const matched: string[] = [];
  const usedPositions = new Set<number>();

  for (const concept of sorted) {
    if (matched.length >= maxTags) break;

    const idx = normalizedText.indexOf(concept.normalized);
    if (idx === -1) continue;

    // Check if this position range overlaps with already matched concepts
    let overlaps = false;
    for (let p = idx; p < idx + concept.normalized.length; p++) {
      if (usedPositions.has(p)) { overlaps = true; break; }
    }
    if (overlaps) continue;

    // Mark positions as used
    for (let p = idx; p < idx + concept.normalized.length; p++) {
      usedPositions.add(p);
    }

    matched.push(concept.original);
  }

  return matched;
}

/**
 * Extract concept tags with AI fallback.
 * Layer 1: Dictionary match. If < 2 matches, use AI to generate tags.
 */
export async function extractConceptTags(
  text: string,
  customDictionary: string[] = [],
  maxTags: number = 5,
): Promise<string[]> {
  // Layer 1: Dictionary matching
  const dictionaryMatches = matchConceptsFromDictionary(text, customDictionary, maxTags);

  if (dictionaryMatches.length >= 2) {
    return dictionaryMatches.slice(0, maxTags);
  }

  // Layer 2: AI fallback — only when dictionary produces < 2 tags
  try {
    const prompt = `Extract 3-5 concept tags from this MCQ text.

Rules:
- Tags must represent scientific, conceptual, or domain-specific topics
- Avoid generic words like "question", "answer", "correct", "option"
- Output ONLY a JSON array of strings, nothing else

Text:
${text.slice(0, 1500)}

Output:`;

    const response = await AIRouterService.executeAITask<string[] | { concepts: string[] }>('concept_extract', prompt);
    
    // Result is expected to be { concepts: string[] } or string[]
    let aiTags: string[] = [];
    if (Array.isArray(response)) {
      aiTags = response;
    } else if (response && typeof response === 'object' && Array.isArray(response.concepts)) {
      aiTags = response.concepts;
    }

    if (aiTags.length > 0) {
      const sanitizedTags = aiTags
        .filter((t: unknown) => typeof t === 'string' && t.length > 1)
        .map((t: string) => t.toLowerCase().trim())
        .slice(0, maxTags);

      // Merge: dictionary matches + AI tags (deduplicated)
      const combined = [...dictionaryMatches];
      for (const tag of sanitizedTags) {
        if (!combined.some(c => normalize(c) === normalize(tag))) {
          combined.push(tag);
        }
      }
      return combined.slice(0, maxTags);
    }
  } catch (err) {
    console.warn('ConceptDictionary: AI fallback failed', err);
  }

  // Return whatever dictionary found (even if < 2)
  return dictionaryMatches;
}

/** Get the full built-in dictionary for display */
export function getBuiltinConcepts(): string[] {
  return [...BUILTIN_CONCEPTS];
}
