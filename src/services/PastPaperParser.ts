/**
 * PastPaperParser — Extract MCQ blocks from past paper text.
 * Supports multiple option format patterns for real-world PDF messiness.
 */
import type { Question } from '@/lib/types';
import { v4 as uuid } from 'uuid';

// Patterns for option markers: A), A., (A), [A], a), Option A, Choice A
const OPTION_PATTERNS = [
  /^([A-Da-d])\)\s*(.+)/,           // A) text
  /^([A-Da-d])\.\s*(.+)/,           // A. text
  /^\(([A-Da-d])\)\s*(.+)/,         // (A) text
  /^\[([A-Da-d])]\s*(.+)/,          // [A] text
  /^Option\s+([A-Da-d])[:.)\s]+(.+)/i,  // Option A: text
  /^Choice\s+([A-Da-d])[:.)\s]+(.+)/i,  // Choice A: text
];

// Pattern for question number: 1. or 1) or Q1. or Q.1 etc.
const QUESTION_NUM_PATTERN = /^(?:Q\.?\s*)?(\d+)[.)]\s*(.+)/i;

// Pattern for answer/correct option
const ANSWER_PATTERNS = [
  /^(?:Answer|Correct|Ans)[.:)\s]+\(?([A-Da-d])\)?/i,
  /^(?:Key)[.:)\s]+\(?([A-Da-d])\)?/i,
];

interface MCQBlock {
  questionText: string;
  options: Record<string, string>;
  correctOption?: string;
  lineStart: number;
  lineEnd: number;
}

function tryMatchOption(line: string): { letter: string; text: string } | null {
  for (const pattern of OPTION_PATTERNS) {
    const m = line.match(pattern);
    if (m) {
      return { letter: m[1].toUpperCase(), text: m[2].trim() };
    }
  }
  return null;
}

function tryMatchAnswer(line: string): string | null {
  for (const pattern of ANSWER_PATTERNS) {
    const m = line.match(pattern);
    if (m) return m[1].toUpperCase();
  }
  return null;
}

/**
 * Parse MCQs from extracted text.
 */
export function parseMCQsFromText(
  text: string,
  metadata?: { source_id?: string; organization?: string; document_url?: string }
): Partial<Question>[] {
  const lines = text.split('\n');
  const blocks: MCQBlock[] = [];
  let current: MCQBlock | null = null;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;

    // Check for question number
    const qMatch = line.match(QUESTION_NUM_PATTERN);
    if (qMatch) {
      if (current && Object.keys(current.options).length >= 2) {
        blocks.push(current);
      }
      current = {
        questionText: qMatch[2].trim(),
        options: {},
        lineStart: i,
        lineEnd: i,
      };
      continue;
    }

    // Check for inline options (e.g., "A) Option 1 B) Option 2")
    // This is common in messy PDF text
    let tempLine = line;
    let foundOption = false;
    
    // Attempt to extract multiple options from the same line
    while (true) {
      const optMatch = tryMatchOption(tempLine);
      if (optMatch && current) {
        current.options[optMatch.letter] = optMatch.text.split(/\s[A-D][).]\s/)[0].trim();
        current.lineEnd = i;
        foundOption = true;
        
        // Look for the next option in the same line
        const nextOptIndex = tempLine.search(/\s[A-D][).]\s/);
        if (nextOptIndex !== -1) {
          tempLine = tempLine.slice(nextOptIndex + 1);
          continue;
        }
      }
      break;
    }

    if (foundOption) continue;

    // Check for answer
    const ansMatch = tryMatchAnswer(line);
    if (ansMatch && current) {
      current.correctOption = ansMatch;
      current.lineEnd = i;
      continue;
    }

    // Continuation of question text (before first option)
    if (current && Object.keys(current.options).length === 0) {
      current.questionText += ' ' + line;
      current.lineEnd = i;
    }
  }

  if (current && Object.keys(current.options).length >= 2) {
    blocks.push(current);
  }

  // Quality heuristic: Filter out blocks that likely aren't MCQs
  const filtered = blocks.filter(b => {
    if (b.questionText.length < 10) return false;
    const optionTexts = Object.values(b.options);
    if (optionTexts.some(t => t.length > 500)) return false; // Too long for an option
    return true;
  });

  return filtered.map(block => ({
    id: uuid(),
    question: block.questionText.trim(),
    option_a: block.options['A'] || '',
    option_b: block.options['B'] || '',
    option_c: block.options['C'] || '',
    option_d: block.options['D'] || '',
    correct_option: block.correctOption || '',
    explanation: '',
    subject: '',
    topic: '',
    topics: [],
    category: '',
    tags: [],
    difficulty: 'medium' as const,
    status: 'incomplete' as const,
    integrity_score: block.correctOption ? 70 : 50, // Higher score with better parser
    parser_version: 'pastpaper-2.0-robust',
    source_type: 'import' as const,
    source_file: metadata?.document_url || '',
    generation_method: `past_paper:${metadata?.organization || 'unknown'}`,
    paper_info: metadata?.organization ? `${metadata.organization} Past Paper` : '',
    raw_block_text: '',
    source_line_start: block.lineStart,
    source_line_end: block.lineEnd,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  }));
}
