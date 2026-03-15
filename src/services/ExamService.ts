import type { Question, QuestionSummary, ExamConfig, Exam, ExamResult } from '@/lib/types';
import { v4 as uuid } from 'uuid';

/**
 * Generate exam question IDs from summaries based on config filters.
 * Works on lightweight summaries — never loads full question data.
 */
export function generateExamQuestionIds(
  config: ExamConfig,
  summaries: QuestionSummary[]
): string[] {
  let candidates = summaries.filter(s => s.dataset_id === config.dataset_id);

  // Filter by subject
  if (config.subjects.length > 0) {
    candidates = candidates.filter(s => config.subjects.includes(s.subject));
  }

  // Filter by difficulty
  if (config.difficulties.length > 0) {
    candidates = candidates.filter(s => config.difficulties.includes(s.difficulty));
  }

  // Filter by source file
  if (config.source_files.length > 0) {
    candidates = candidates.filter(s => config.source_files.includes(s.source_file));
  }

  // Exclude duplicates
  if (config.exclude_duplicates) {
    candidates = candidates.filter(s => !s.duplicate_group_id);
  }

  // Only include complete questions
  candidates = candidates.filter(s => s.status === 'complete');

  // Shuffle using Fisher-Yates
  const shuffled = [...candidates];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }

  return shuffled.slice(0, config.question_count).map(s => s.id);
}

/**
 * Shuffle options on a question using Fisher-Yates, preserving correct answer mapping.
 */
export function shuffleQuestionOptions(q: Question): Question {
  const opts = [
    { key: 'A', val: q.option_a },
    { key: 'B', val: q.option_b },
    { key: 'C', val: q.option_c },
    { key: 'D', val: q.option_d },
  ];
  const correctKey = q.correct_option; // Track by original key, not value

  for (let i = opts.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [opts[i], opts[j]] = [opts[j], opts[i]];
  }

  const newCorrect = ['A', 'B', 'C', 'D'][opts.findIndex(o => o.key === correctKey)] || q.correct_option;

  return {
    ...q,
    option_a: opts[0].val,
    option_b: opts[1].val,
    option_c: opts[2].val,
    option_d: opts[3].val,
    correct_option: newCorrect,
  };
}

/**
 * Score a completed exam.
 */
export function scoreExam(
  exam: Exam,
  answers: Record<string, string>,
  questions: Question[]
): Omit<ExamResult, 'id' | 'started_at' | 'completed_at'> {
  let correct = 0;
  let incorrect = 0;
  let unanswered = 0;
  let negativeMarks = 0;

  const qMap = new Map(questions.map(q => [q.id, q]));

  for (const qId of exam.question_ids) {
    const q = qMap.get(qId);
    if (!q) continue;

    const answer = answers[qId];
    if (!answer) {
      unanswered++;
    } else if (answer === q.correct_option) {
      correct++;
    } else {
      incorrect++;
      if (exam.negative_marking) {
        negativeMarks += 0.25; // Standard 1/4 negative marking
      }
    }
  }

  const totalQuestions = exam.question_ids.length;
  const score = Math.max(0, correct - negativeMarks);
  const accuracy = totalQuestions > 0 ? Math.round((correct / totalQuestions) * 100) : 0;

  return {
    exam_id: exam.id,
    dataset_id: exam.dataset_id,
    answers,
    score,
    correct_count: correct,
    incorrect_count: incorrect,
    unanswered_count: unanswered,
    accuracy_pct: accuracy,
    negative_marks: negativeMarks,
  };
}

/**
 * Create an exam object from config and selected question IDs.
 */
export function createExamFromConfig(
  name: string,
  config: ExamConfig,
  questionIds: string[]
): Exam {
  return {
    id: uuid(),
    name,
    dataset_id: config.dataset_id,
    created_at: new Date().toISOString(),
    config_snapshot: config,
    question_ids: questionIds,
    timer_minutes: config.timer_minutes,
    negative_marking: config.negative_marking,
  };
}
