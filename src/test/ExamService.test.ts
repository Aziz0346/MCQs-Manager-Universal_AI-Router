import { describe, it, expect } from 'vitest';
import {
  shuffleQuestionOptions,
  scoreExam,
  generateExamQuestionIds,
} from '@/services/ExamService';
import type { Question, QuestionSummary, ExamConfig } from '@/lib/types';

const makeQuestion = (overrides: Partial<Question> = {}): Question => ({
  id: 'q1',
  dataset_id: 'ds1',
  question: 'What is 2+2?',
  option_a: 'True',
  option_b: 'True',
  option_c: 'False',
  option_d: 'True',
  correct_option: 'C',
  explanation: '',
  subject: 'Math',
  topic: '',
  topics: [],
  category: '',
  paper_info: '',
  source_subject: '',
  difficulty: 'easy',
  tags: [],
  status: 'complete',
  integrity_score: 100,
  raw_block_text: '',
  source_line_start: 0,
  source_line_end: 0,
  parser_version: '1',
  source_file: 'test.md',
  created_at: new Date().toISOString(),
  updated_at: new Date().toISOString(),
  ...overrides,
});

const makeConfig = (overrides: Partial<ExamConfig> = {}): ExamConfig => ({
  dataset_id: 'ds1',
  question_count: 10,
  subjects: [],
  difficulties: [],
  source_files: [],
  exclude_duplicates: false,
  shuffle_options: true,
  shuffle_questions: true,
  timer_minutes: 30,
  negative_marking: false,
  ...overrides,
});

describe('ExamService — shuffleQuestionOptions', () => {
  it('preserves correct answer with duplicate option text', () => {
    const q = makeQuestion(); // correct is C = "False"
    for (let i = 0; i < 50; i++) {
      const shuffled = shuffleQuestionOptions(q);
      const opts = [shuffled.option_a, shuffled.option_b, shuffled.option_c, shuffled.option_d];
      const correctIdx = ['A', 'B', 'C', 'D'].indexOf(shuffled.correct_option);
      expect(opts[correctIdx]).toBe('False');
    }
  });

  it('preserves correct answer when correct option also has duplicates', () => {
    const q = makeQuestion({ correct_option: 'A' }); // A = "True", B/D also "True"
    for (let i = 0; i < 50; i++) {
      const shuffled = shuffleQuestionOptions(q);
      const correctIdx = ['A', 'B', 'C', 'D'].indexOf(shuffled.correct_option);
      expect(correctIdx).toBeGreaterThanOrEqual(0);
      const opts = [shuffled.option_a, shuffled.option_b, shuffled.option_c, shuffled.option_d];
      expect(opts.filter(o => o === 'True').length).toBe(3);
      expect(opts.filter(o => o === 'False').length).toBe(1);
    }
  });

  it('all four options are always present after shuffle', () => {
    const q = makeQuestion({
      option_a: 'Alpha', option_b: 'Beta', option_c: 'Gamma', option_d: 'Delta',
      correct_option: 'B',
    });
    const shuffled = shuffleQuestionOptions(q);
    const opts = new Set([shuffled.option_a, shuffled.option_b, shuffled.option_c, shuffled.option_d]);
    expect(opts).toEqual(new Set(['Alpha', 'Beta', 'Gamma', 'Delta']));
  });
});

describe('ExamService — scoreExam', () => {
  it('scores correctly with duplicate-text options', () => {
    const q = makeQuestion();
    const shuffled = shuffleQuestionOptions(q);

    const exam = {
      id: 'exam1', name: 'Test', dataset_id: 'ds1',
      created_at: new Date().toISOString(),
      config_snapshot: makeConfig(),
      question_ids: [shuffled.id],
      timer_minutes: 10, negative_marking: true,
    };

    const correctResult = scoreExam(exam, { [shuffled.id]: shuffled.correct_option }, [shuffled]);
    expect(correctResult.correct_count).toBe(1);
    expect(correctResult.incorrect_count).toBe(0);

    const wrongAnswer = ['A', 'B', 'C', 'D'].find(k => k !== shuffled.correct_option)!;
    const wrongResult = scoreExam(exam, { [shuffled.id]: wrongAnswer }, [shuffled]);
    expect(wrongResult.incorrect_count).toBe(1);
    expect(wrongResult.negative_marks).toBe(0.25);

    const skipResult = scoreExam(exam, {}, [shuffled]);
    expect(skipResult.unanswered_count).toBe(1);
  });

  it('handles multi-question scoring with negative marking', () => {
    const questions = [
      makeQuestion({ id: 'q1', correct_option: 'A' }),
      makeQuestion({ id: 'q2', correct_option: 'C' }),
      makeQuestion({ id: 'q3', correct_option: 'B' }),
    ];
    const exam = {
      id: 'exam2', name: 'Multi', dataset_id: 'ds1',
      created_at: new Date().toISOString(),
      config_snapshot: makeConfig(),
      question_ids: ['q1', 'q2', 'q3'],
      timer_minutes: 30, negative_marking: true,
    };
    const result = scoreExam(exam, { q1: 'A', q2: 'C', q3: 'A' }, questions);
    expect(result.correct_count).toBe(2);
    expect(result.incorrect_count).toBe(1);
    expect(result.negative_marks).toBe(0.25);
    expect(result.score).toBe(1.75);
    expect(result.accuracy_pct).toBe(67);
  });
});

describe('ExamService — generateExamQuestionIds', () => {
  const makeSummary = (overrides: Partial<QuestionSummary> = {}): QuestionSummary => ({
    id: 'qs1', dataset_id: 'ds1', question: 'What...', subject: 'Math',
    topic: '', difficulty: 'easy', status: 'complete', integrity_score: 100,
    updated_at: '', created_at: '', source_file: 'a.md', correct_option: 'A', tags: [],
    ...overrides,
  });

  it('filters by dataset and subject', () => {
    const summaries = [
      makeSummary({ id: 's1', subject: 'Math' }),
      makeSummary({ id: 's2', subject: 'Science' }),
      makeSummary({ id: 's3', dataset_id: 'other' }),
    ];
    const ids = generateExamQuestionIds(makeConfig({ subjects: ['Math'] }), summaries);
    expect(ids).toEqual(['s1']);
  });

  it('excludes duplicates and incomplete', () => {
    const summaries = [
      makeSummary({ id: 's1', duplicate_group_id: 'dup1' }),
      makeSummary({ id: 's2', status: 'incomplete' }),
      makeSummary({ id: 's3' }),
    ];
    const ids = generateExamQuestionIds(makeConfig({ exclude_duplicates: true }), summaries);
    expect(ids).toEqual(['s3']);
  });
});
