/**
 * MCQGenerationService — Generates original MCQs from concept seeds via AI.
 */

import type { Question } from '@/lib/types';
import { AIRouterService } from './AIRouterService';
import { v4 as uuid } from 'uuid';
import {
  assignQuestionType,
  QUESTION_TYPE_DESCRIPTIONS,
  type QuestionType,
  type QuestionTypeDistribution,
} from './QuestionEntropyService';

interface GenerationOptions {
  difficulty?: string;
  mcqsPerConcept?: number;
  questionType?: QuestionType;
  currentDistribution?: QuestionTypeDistribution;
}

/**
 * Generate MCQs from concept seeds using existing AI providers.
 */
export async function generateFromConcepts(
  concepts: string[],
  subject: string,
  topic: string,
  count: number,
  options: GenerationOptions = {},
): Promise<{ questions: Partial<Question>[]; tokensUsed: number }> {
  const mcqsPerConcept = options.mcqsPerConcept || 2;
  const effectiveCount = Math.min(count, concepts.length * mcqsPerConcept);

  // Determine cognitive question type
  const questionType = options.questionType || assignQuestionType(options.currentDistribution);

  try {
    const result = await AIRouterService.executeAITask<any[]>('generate_mcqs', prompt);
    const parsed = parseGeneratedMCQs(result, subject, topic, questionType);
    
    return {
      questions: parsed,
      tokensUsed: 0, // Recorded via AIRouter
    };
  } catch (err: any) {
    throw new Error(`MCQ generation failed: ${err.message}`);
  }
}

function buildPrompt(
  concepts: string[],
  subject: string,
  topic: string,
  count: number,
  difficulty?: string,
  questionType?: QuestionType,
): string {
  const conceptList = concepts.map((c, i) => `${i + 1}. ${c}`).join('\n');
  const difficultyGuide = difficulty ? `\nTarget difficulty: ${difficulty}` : '';

  const typeInstruction = questionType
    ? `\nQuestion type: ${questionType}
- ${questionType}: ${QUESTION_TYPE_DESCRIPTIONS[questionType]}

Ensure the question tests conceptual understanding and reasoning rather than simple recall.
Frame the question in a style that matches the "${questionType}" cognitive type.`
    : '';

  return `Generate ${count} high-quality multiple choice questions based on these concept seeds.

Subject: ${subject}
Topic: ${topic}${difficultyGuide}${typeInstruction}

Concept seeds:
${conceptList}

STRICT RULES:
• Each question must test a single, clear concept
• Exactly 4 options (A, B, C, D)
• Exactly ONE correct answer
• All distractors must be plausible but clearly wrong
• NEVER use "All of the above" or "None of the above"
• Each explanation MUST justify why the correct answer is right
• Generate ORIGINAL wording — do not copy from any source
• Output ONLY a valid JSON array

JSON format per item:
{
  "question": "...",
  "option_a": "...",
  "option_b": "...",
  "option_c": "...",
  "option_d": "...",
  "correct_option": "A|B|C|D",
  "explanation": "...",
  "concept_seed": "the concept this question tests"
}

Output:`;
}

function parseGeneratedMCQs(
  parsed: any[],
  subject: string,
  topic: string,
  questionType?: QuestionType,
): Partial<Question>[] {
  const questions: Partial<Question>[] = [];

  for (const item of parsed) {
    if (!validateMCQItem(item)) continue;

    const now = new Date().toISOString();
    questions.push({
      id: uuid(),
      question: item.question.trim(),
      option_a: item.option_a.trim(),
      option_b: item.option_b.trim(),
      option_c: item.option_c.trim(),
      option_d: item.option_d.trim(),
      correct_option: item.correct_option.trim().toUpperCase().charAt(0).toLowerCase(),
      explanation: item.explanation?.trim() || '',
      subject,
      topic,
      category: '',
      tags: [],
      difficulty: 'medium',
      status: 'complete',
      integrity_score: 80,
      source_file: 'Knowledge Harvester',
      source_type: 'concept_generation',
      generation_method: 'ai_harvest',
      classification_method: 'concept_generation',
      question_type: questionType,
      created_at: now,
      updated_at: now,
    });
  }

  return questions;
}

function validateMCQItem(item: any): boolean {
  if (!item || typeof item !== 'object') return false;

  const required = ['question', 'option_a', 'option_b', 'option_c', 'option_d', 'correct_option'];
  for (const key of required) {
    if (!item[key] || typeof item[key] !== 'string' || item[key].trim().length === 0) return false;
  }

  // Check for duplicate options
  const opts = [item.option_a, item.option_b, item.option_c, item.option_d].map((o: string) => o.trim().toLowerCase());
  if (new Set(opts).size !== 4) return false;

  // Check correct_option is valid
  const valid = ['a', 'b', 'c', 'd'];
  if (!valid.includes(item.correct_option.trim().toLowerCase().charAt(0))) return false;

  // Reject empty stems
  if (item.question.trim().length < 10) return false;

  return true;
}
