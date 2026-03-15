import { TaskQueueService } from './TaskQueueService';
import { AIRouterService } from './AIRouterService';
import type { Question, AITaskType } from '@/lib/types';
import type { AIRequestOptions } from './providers/types';

export interface TransformSuccess { success: true; content: string; tokens_used: number; }
export interface TransformMCQSuccess { success: true; questions: Partial<Question>[]; tokens_used: number; }
export interface TransformRawFailure { success: false; rawOutput?: string; error: string; }

export type TransformResult = TransformSuccess | TransformRawFailure;
export type TransformMCQResult = TransformMCQSuccess | TransformRawFailure;

function formatQuestionsForPrompt(questions: Partial<Question>[]): string {
  return questions.map((q, i) => `Q${i + 1}: ${q.question}\nA) ${q.option_a}\nB) ${q.option_b}\nC) ${q.option_c}\nD) ${q.option_d}\nCorrect: ${q.correct_option}\nExplanation: ${q.explanation || 'N/A'}`).join('\n\n');
}

const MCQ_JSON_PROMPT = `Return ONLY a JSON array. Each element must have exactly these keys:\n{ "analysis_reasoning": "...", "question": "...", "option_a": "...", "option_b": "...", "option_c": "...", "option_d": "...", "correct_option": "A|B|C|D", "explanation": "..." }\nDo not include any text before or after the JSON array.`;

export function autoChunkContent(text: string, maxTokens: number): string[] {
  const paras = text.split(/\n\s*\n/).map(p => p.trim()).filter(Boolean);
  if (!paras.length) return [text];

  const chunks: string[] = [];
  let current = '';

  for (const para of paras) {
    const candidate = current ? `${current}\n\n${para}` : para;
    if (AIRouterService.estimateTokens(candidate) <= maxTokens) {
      current = candidate;
    } else {
      if (current) chunks.push(current);
      if (AIRouterService.estimateTokens(para) <= maxTokens) {
        current = para;
      } else {
        const words = para.split(/\s+/);
        let rolling = '';
        for (const w of words) {
          const next = rolling ? `${rolling} ${w}` : w;
          if (AIRouterService.estimateTokens(next) <= maxTokens) rolling = next;
          else {
            if (rolling) chunks.push(rolling);
            rolling = w;
          }
        }
        if (rolling) current = rolling;
      }
    }
  }

  if (current) chunks.push(current);
  return chunks;
}

export const TransformService = {
  async mcqsToNotes(questions: Partial<Question>[], options?: AIRequestOptions): Promise<TransformResult> {
    const prompt = `Convert the following MCQs into structured study notes. Organize by topic, include key concepts, and weave the correct answers and explanations directly into the text.

IMPORTANT FORMATTING RULES:
1. DO NOT include any introductory or concluding meta-sentences (e.g. "This document provides...", "Here are the notes..."). Start directly with the content.
2. DO NOT include question references like "(Q1)" or "(Q4, Q7)". Integrate the facts seamlessly.

MCQs:
${formatQuestionsForPrompt(questions)}`;
    return executeTextTransform(prompt, options);
  },

  async mcqsToBlog(questions: Partial<Question>[], options?: AIRequestOptions): Promise<TransformResult> {
    const prompt = `Convert the following MCQs into an engaging blog post. Write in narrative form, weave the knowledge into readable prose, and include the key insights from the questions. 
    
IMPORTANT FORMATTING RULES:
1. DO NOT include question references like "(Q1)" or "(Q4, Q7)". 
2. DO NOT include meta-commentary.

MCQs:
${formatQuestionsForPrompt(questions)}`;
    return executeTextTransform(prompt, options);
  },

  async notesToMCQs(markdown: string, options?: AIRequestOptions & { targetCount?: number }): Promise<TransformMCQResult> {
    const countInstruction = options?.targetCount ? `Generate EXACTLY ${options.targetCount} multiple-choice questions` : 'Generate multiple-choice questions';
    const prompt = `Based on these study notes, ${countInstruction} that test the key concepts.\n\n${MCQ_JSON_PROMPT}\n\nNotes:\n${markdown}`;
    return executeMCQTransform(prompt, options);
  },

  async blogToMCQs(markdown: string, options?: AIRequestOptions & { targetCount?: number }): Promise<TransformMCQResult> {
    const countInstruction = options?.targetCount ? `Generate EXACTLY ${options.targetCount} multiple-choice questions` : 'Generate multiple-choice questions';
    const prompt = `Based on this blog post, ${countInstruction} that test the key concepts.\n\n${MCQ_JSON_PROMPT}\n\nBlog:\n${markdown}`;
    return executeMCQTransform(prompt, options);
  },

  async notesToBlog(markdown: string, options?: AIRequestOptions): Promise<TransformResult> {
    const prompt = `Convert these study notes into an engaging, well-structured blog post. Maintain accuracy while making it readable and narrative.\n\nNotes:\n${markdown}`;
    return executeTextTransform(prompt, options);
  },

  async blogToNotes(markdown: string, options?: AIRequestOptions): Promise<TransformResult> {
    const prompt = `Convert this blog post into structured study notes. Extract key concepts, organize by topic, and use bullet points for clarity.\n\nBlog:\n${markdown}`;
    return executeTextTransform(prompt, options);
  },

  async expand(content: string, options?: AIRequestOptions): Promise<TransformResult> {
    const prompt = `Expand and elaborate on the following content:\n\n${content}`;
    return executeSpecificTransform('expand', prompt, options);
  },

  async rewriteAcademic(content: string, options?: AIRequestOptions): Promise<TransformResult> {
    const prompt = `Rewrite the following in formal academic style:\n\n${content}`;
    return executeSpecificTransform('rewrite_academic', prompt, options);
  },

  async simplify(content: string, options?: AIRequestOptions): Promise<TransformResult> {
    const prompt = `Simplify the following content for easier understanding:\n\n${content}`;
    return executeSpecificTransform('simplify', prompt, options);
  },

  async improveClarity(content: string, options?: AIRequestOptions): Promise<TransformResult> {
    const prompt = `Improve the clarity and readability of:\n\n${content}`;
    return executeSpecificTransform('improve_clarity', prompt, options);
  },

  async summarize(content: string, options?: AIRequestOptions): Promise<TransformResult> {
    const prompt = `Summarize the following content comprehensively, highlighting the main points:\n\n${content}`;
    return executeSpecificTransform('summarize', prompt, options);
  },

  async fixGrammar(content: string, options?: AIRequestOptions): Promise<TransformResult> {
    const prompt = `Fix grammatical errors and typos in the following text, preserving its original meaning:\n\n${content}`;
    return executeSpecificTransform('fix_grammar', prompt, options);
  },

  async extractKeywords(content: string, options?: AIRequestOptions): Promise<TransformResult> {
    const prompt = `Extract the most important keywords and concepts from the following text as a comma-separated list:\n\n${content}`;
    return executeSpecificTransform('extract_keywords', prompt, options);
  },

  estimateTokens(text: string): number {
    return AIRouterService.estimateTokens(text);
  },
};

async function executeTextTransform(prompt: string, options?: AIRequestOptions): Promise<TransformResult> {
  try {
    const content = await AIRouterService.executeAITask<string>('rewrite_full', prompt, options);
    return { success: true, content, tokens_used: 0 }; // AIRouterService handles recording usage
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    return { success: false, error: message };
  }
}

async function executeMCQTransform(prompt: string, options?: AIRequestOptions): Promise<TransformMCQResult> {
  try {
    const questions = await AIRouterService.executeAITask<Partial<Question>[]>('generate_mcqs', prompt, options);
    return { success: true, questions, tokens_used: 0 };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    return { success: false, error: message };
  }
}

async function executeSpecificTransform(taskType: AITaskType, prompt: string, options?: AIRequestOptions): Promise<TransformResult> {
  try {
    const content = await AIRouterService.executeAITask<string>(taskType, prompt, options);
    return { success: true, content, tokens_used: 0 };
  } catch (err: any) {
    return { success: false, error: err.message };
  }
}


export async function runBulkTransformWithQueue(
  mode: 'mcqs_to_notes' | 'mcqs_to_blog' | 'notes_to_blog' | 'blog_to_notes',
  input: { questions?: Partial<Question>[]; markdown?: string }
): Promise<TransformResult> {
  const size = input.questions?.length ?? input.markdown?.length ?? 0;
  if (size < 25) {
    if (mode === 'mcqs_to_notes') return TransformService.mcqsToNotes(input.questions || []);
    if (mode === 'mcqs_to_blog') return TransformService.mcqsToBlog(input.questions || []);
    if (mode === 'notes_to_blog') return TransformService.notesToBlog(input.markdown || '');
    return TransformService.blogToNotes(input.markdown || '');
  }

  const task = await TaskQueueService.enqueueTask('bulk_ai_transform', { mode, ...input });
  return TaskQueueService.waitForTask<TransformResult>(task.id);
}
