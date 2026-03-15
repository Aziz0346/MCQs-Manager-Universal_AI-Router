import { describe, it, expect } from 'vitest';
import { ParserService } from '@/services/ParserService';

const DS_ID = 'test-dataset';

describe('ParserService — Markdown Parser', () => {
  it('parses inline stem correctly', () => {
    const md = `**Q1. What is Tawheed?**
A) Oneness of God
B) Prayer
C) Fasting
D) Charity
**Correct Answer:** A
**Explanation:** Tawheed means the oneness of Allah.`;
    const result = ParserService.parseMarkdown(md, DS_ID);
    expect(result.totalDetected).toBe(1);
    expect(result.questions[0].question).toBe('What is Tawheed?');
    expect(result.questions[0].correct_option).toBe('A');
    expect(result.questions[0].option_a).toBe('Oneness of God');
  });

  it('parses split single-line stem', () => {
    const md = `**Q1.**
What is the capital of France?
A) London
B) Paris
C) Berlin
D) Madrid
**Correct Answer:** B
**Explanation:** Paris is the capital of France.`;
    const result = ParserService.parseMarkdown(md, DS_ID);
    expect(result.totalDetected).toBe(1);
    expect(result.questions[0].question).toBe('What is the capital of France?');
  });

  it('parses split multi-line stem', () => {
    const md = `**Q1.**
What is the ruling on
combining prayers while traveling?
A) Permissible
B) Forbidden
C) Obligatory
D) Disliked
**Correct Answer:** A
**Explanation:** Scholars agree it is permissible based on hadith evidence.`;
    const result = ParserService.parseMarkdown(md, DS_ID);
    expect(result.totalDetected).toBe(1);
    expect(result.questions[0].question).toBe('What is the ruling on combining prayers while traveling?');
  });

  it('handles case-insensitive options (a/b/c/d)', () => {
    const md = `**Q1. What is 2+2?**
a) 3
b) 4
c) 5
d) 6
**Correct Answer:** b
**Explanation:** Basic arithmetic.`;
    const result = ParserService.parseMarkdown(md, DS_ID);
    expect(result.questions[0].option_a).toBe('3');
    expect(result.questions[0].option_b).toBe('4');
    expect(result.questions[0].correct_option).toBe('B');
  });

  it('handles missing explanation gracefully', () => {
    const md = `**Q1. What is the sun?**
A) A star
B) A planet
C) A moon
D) An asteroid
**Correct Answer:** A`;
    const result = ParserService.parseMarkdown(md, DS_ID);
    expect(result.totalDetected).toBe(1);
    expect(result.questions[0].explanation).toBe('');
  });

  it('rejects multi-correct answers', () => {
    const md = `**Q1. Select correct options?**
A) Option 1
B) Option 2
C) Option 3
D) Option 4
**Correct Answer:** A, C
**Explanation:** Both are correct.`;
    const result = ParserService.parseMarkdown(md, DS_ID);
    expect(result.totalDetected).toBe(1);
    expect(result.questions[0].correct_option).toBe('');
    const multiIssue = result.issues.find(i => i.message.includes('Multiple correct'));
    expect(multiIssue).toBeDefined();
    expect(multiIssue?.category).toBe('parse');
  });

  it('detects non-sequential options (missing B)', () => {
    const md = `**Q1. What is X?**
A) Alpha
C) Charlie
D) Delta
**Correct Answer:** A
**Explanation:** Alpha is correct.`;
    const result = ParserService.parseMarkdown(md, DS_ID);
    expect(result.totalDetected).toBe(1);
    expect(result.questions[0].option_b).toBe('');
    expect(result.questions[0].option_a).toBe('Alpha');
    expect(result.questions[0].option_c).toBe('Charlie');
  });

  it('warns on duplicate option letters', () => {
    const md = `**Q1. What is Y?**
A) First A
A) Second A
B) Bravo
C) Charlie
D) Delta
**Correct Answer:** A
**Explanation:** Something.`;
    const result = ParserService.parseMarkdown(md, DS_ID);
    const dupIssue = result.issues.find(i => i.message.includes('Duplicate option letter'));
    expect(dupIssue).toBeDefined();
  });

  it('ignores markdown noise (headings, separators)', () => {
    const md = `# Chapter 1
Some introductory text here.

---

**Q1. What is the answer?**
A) Yes
B) No
C) Maybe
D) Never
**Correct Answer:** A
**Explanation:** Yes is correct.`;
    const result = ParserService.parseMarkdown(md, DS_ID);
    expect(result.totalDetected).toBe(1);
    expect(result.questions[0].question).toBe('What is the answer?');
  });

  it('handles multi-line explanation', () => {
    const md = `**Q1. What is gravity?**
A) A force
B) A color
C) A sound
D) A taste
**Correct Answer:** A
**Explanation:** Gravity is the fundamental force
that attracts objects with mass toward each other.
It governs planetary motion.`;
    const result = ParserService.parseMarkdown(md, DS_ID);
    expect(result.questions[0].explanation).toContain('fundamental force');
    expect(result.questions[0].explanation).toContain('planetary motion');
  });

  it('parses multiple questions in sequence', () => {
    const md = `**Q1. First question?**
A) A1
B) B1
C) C1
D) D1
**Correct Answer:** A
**Explanation:** Explanation 1.

**Q2. Second question?**
A) A2
B) B2
C) C2
D) D2
**Correct Answer:** B
**Explanation:** Explanation 2.`;
    const result = ParserService.parseMarkdown(md, DS_ID);
    expect(result.totalDetected).toBe(2);
    expect(result.questions[0].question).toBe('First question?');
    expect(result.questions[1].question).toBe('Second question?');
    expect(result.questions[1].correct_option).toBe('B');
  });

  it('falls back to numbered text when no **Q patterns', () => {
    const txt = `1. What is water?
A) H2O
B) CO2
C) NaCl
D) O2
Answer: A
Explanation: Water is H2O.`;
    const result = ParserService.parseMarkdown(txt, DS_ID);
    expect(result.totalDetected).toBe(1);
  });

  it('fires zero-MCQ heuristic on content with question marks but no patterns', () => {
    const content = `What is this? Where is that? Who said this? Why is it? How does it work? When was it?`;
    const result = ParserService.parseMarkdown(content, DS_ID);
    expect(result.totalDetected).toBe(0);
    const zeroIssue = result.issues.find(i => i.message.includes('question marks'));
    expect(zeroIssue).toBeDefined();
  });

  it('pre-normalizes CRLF and NBSP', () => {
    const md = `**Q1. What is test?**\r\nA)\u00A0Option\u00A0A\r\nB) Option B\r\nC) Option C\r\nD) Option D\r\n**Correct Answer:** A\r\n**Explanation:** Test explanation.`;
    const result = ParserService.parse(md, DS_ID, 'test.md');
    expect(result.totalDetected).toBe(1);
    expect(result.questions[0].option_a).toBe('Option A');
  });

  it('all parse issues have category "parse"', () => {
    const md = `**Q1.**

A) Only A
**Correct Answer:** A, B`;
    const result = ParserService.parseMarkdown(md, DS_ID);
    for (const issue of result.issues) {
      expect(issue.category).toBe('parse');
    }
  });
});

describe('ParserService — JSON Parser', () => {
  it('parses standard JSON array', () => {
    const json = JSON.stringify([{
      question: 'What is 1+1?',
      option_a: '1', option_b: '2', option_c: '3', option_d: '4',
      correct_option: 'B', explanation: 'Basic math',
    }]);
    const result = ParserService.parse(json, DS_ID, 'test.json');
    expect(result.totalDetected).toBe(1);
    expect(result.questions[0].correct_option).toBe('B');
  });
});

describe('ParserService — Numbered Text Parser', () => {
  it('parses numbered blocks', () => {
    const txt = `1. What is the earth?
A) A planet
B) A star
C) A moon
D) A comet
Answer: A
Explanation: Earth is a planet.`;
    const result = ParserService.parseNumberedText(txt, DS_ID);
    expect(result.totalDetected).toBe(1);
    expect(result.questions[0].question).toContain('earth');
  });
});
