/**
 * ExtractionOrchestrator – Industrial-grade extraction pipeline for PDF, DOCX, and images.
 * Routes files to the correct extraction engine, manages fallback logic,
 * validates AI output, and produces an ExtractionReport.
 */

import { extractTextFromDocx, extractTextFromPdf, extractTextFromScannedPdf } from './DocumentExtractor';
import { AIRouterService } from './AIRouterService';
import { StorageService } from './StorageService';
import type { Question } from '@/lib/types';

// ── Types ──

export type ExtractionPhase = 'reading' | 'detecting' | 'extracting' | 'structuring' | 'validating' | 'saving';

export type ExtractionMethod = 'mammoth' | 'pdfjs-text' | 'pdfjs-vision-ai' | 'image-vision-ai';

export interface ExtractionReport {
  extractionMethod: ExtractionMethod;
  pagesProcessed: number;
  aiUsed: boolean;
  confidenceScore: number;
  warnings: string[];
  tokenEstimate: number | null;
  questionsExtracted: number;
}

export type FileCategory = 'docx' | 'pdf' | 'image' | 'unsupported';

export interface ExtractionCallbacks {
  onPhase: (phase: ExtractionPhase) => void;
  onProgress: (pct: number) => void;
  onPhaseDetail?: (detail: string) => void;
  cancelRef: React.MutableRefObject<boolean>;
  abortSignal?: AbortSignal;
}

export interface ExtractionResult {
  /** If text-based extraction succeeded, raw text for processContent */
  text?: string;
  /** If AI-based extraction succeeded, pre-parsed questions */
  questions?: Partial<Question>[];
  report: ExtractionReport;
  engine: string;
}

// ── Helpers ──

function detectFileType(file: File): FileCategory {
  const ext = file.name.split('.').pop()?.toLowerCase() || '';
  if (ext === 'docx') return 'docx';
  if (ext === 'pdf') return 'pdf';
  if (['jpg', 'jpeg', 'png', 'webp'].includes(ext)) return 'image';
  return 'unsupported';
}

const MCQ_EXTRACTION_PROMPT = `Extract ALL multiple-choice questions from these exam page images.

FIRST: Identify any paper/exam metadata visible at the top of pages (exam title, year, subject, paper number). Include this as "paper_info" on every MCQ.

For each question return a JSON array of objects with these exact keys:
- analysis_reasoning: your step-by-step reasoning for determining the correct answer
- question: the full question stem (paraphrased for clarity)
- option_a, option_b, option_c, option_d: the four answer options
- correct_option: strictly "A", "B", "C", or "D"
- explanation: a detailed explanation paragraph for the correct answer
- subject: the subject area this question belongs to (e.g., "Anatomy", "Physics")
- topics: an array of 1-3 relevant topics for this question (e.g., ["Cell Biology", "Mitosis"])
- category: a high-level category for grouping (e.g., "Basic Sciences", "Clinical Medicine")
- paper_info: source paper metadata if found (e.g., "MBBS 2024 Final Year - Paper II"), or empty string

Return ONLY a valid JSON array. No markdown, no commentary.`;

/** Validate a single MCQ entry against the required schema */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function validateMCQEntry(entry: any): { valid: boolean; warnings: string[] } {
  const warnings: string[] = [];
  const required = ['question', 'option_a', 'option_b', 'option_c', 'option_d', 'correct_option'];

  for (const key of required) {
    if (!entry[key] || (typeof entry[key] === 'string' && entry[key].trim().length === 0)) {
      return { valid: false, warnings: [`Missing required field: ${key}`] };
    }
  }

  // Anomaly detection
  const co = String(entry.correct_option).toUpperCase().trim();
  if (!['A', 'B', 'C', 'D'].includes(co)) {
    warnings.push(`Invalid correct_option "${entry.correct_option}" — must be A/B/C/D`);
  }

  const opts = [entry.option_a, entry.option_b, entry.option_c, entry.option_d].map((o: string) => String(o).trim().toLowerCase());
  const unique = new Set(opts);
  if (unique.size < 4) {
    warnings.push('Duplicate or identical options detected');
  }
  if (opts.some(o => o.length < 2)) {
    warnings.push('Suspiciously short option detected');
  }

  return { valid: true, warnings };
}

/** Validate full AI output array */
function validateMCQOutput(parsed: unknown): { valid: Partial<Question>[]; rejected: number; warnings: string[] } {
  const warnings: string[] = [];
  const valid: Partial<Question>[] = [];
  let rejected = 0;

  if (!Array.isArray(parsed)) {
    return { valid: [], rejected: 0, warnings: ['AI output is not an array'] };
  }

  for (let i = 0; i < parsed.length; i++) {
    const entry = parsed[i];
    const check = validateMCQEntry(entry);
    if (!check.valid) {
      rejected++;
      warnings.push(`Q${i + 1} rejected: ${check.warnings.join(', ')}`);
      continue;
    }
    warnings.push(...check.warnings.map(w => `Q${i + 1}: ${w}`));

    valid.push({
      question: String(entry.question).trim(),
      option_a: String(entry.option_a).trim(),
      option_b: String(entry.option_b).trim(),
      option_c: String(entry.option_c).trim(),
      option_d: String(entry.option_d).trim(),
      correct_option: String(entry.correct_option).toUpperCase().trim(),
      explanation: entry.explanation ? String(entry.explanation).trim() : '',
      subject: entry.subject ? String(entry.subject).trim() : '',
      topic: Array.isArray(entry.topics) && entry.topics.length > 0 ? String(entry.topics[0]).trim() : '',
      topics: Array.isArray(entry.topics) ? entry.topics.map((t: unknown) => String(t).trim()) : [],
      category: entry.category ? String(entry.category).trim() : '',
      paper_info: entry.paper_info ? String(entry.paper_info).trim() : '',
      source_subject: entry.subject ? String(entry.subject).trim() : '',
    });
  }

  if (rejected > 0) {
    warnings.unshift(`${rejected} question(s) rejected during validation`);
  }

  return { valid, rejected, warnings };
}

/** Parse AI response text into JSON array */
function parseAIResponseJSON(text: string): unknown {
  // Try direct parse
  try {
    return JSON.parse(text);
  } catch { /* continue */ }

  // Try extracting from markdown code blocks
  const codeBlockMatch = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (codeBlockMatch) {
    try {
      return JSON.parse(codeBlockMatch[1].trim());
    } catch { /* continue */ }
  }

  // Try finding array brackets
  const arrayMatch = text.match(/\[[\s\S]*\]/);
  if (arrayMatch) {
    try {
      return JSON.parse(arrayMatch[0]);
    } catch { /* continue */ }
  }

  throw new Error('Could not parse AI response as JSON');
}

/** Convert image file to base64 data URL */
async function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

// ── Main Orchestrator ──

export const ExtractionOrchestrator = {

  /** Check if any AI provider is configured */
  async hasAIProvider(): Promise<boolean> {
    const providers = await StorageService.getProviderInstances();
    const active = providers.filter(p => p.active && p.consecutive_failures < 5);
    if (active.length === 0) return false;
    for (const p of active) {
      const keys = await StorageService.getProviderKeys(p.id);
      if (keys.some(k => k.active)) return true;
    }
    return false;
  },

  /** Main entry point */
  async orchestrateExtraction(
    file: File,
    datasetId: string,
    callbacks: ExtractionCallbacks,
  ): Promise<ExtractionResult> {
    const { onPhase, onProgress, onPhaseDetail, cancelRef } = callbacks;
    const warnings: string[] = [];
    const tokenEstimate: number | null = null;

    // Phase: reading
    onPhase('reading');
    onProgress(5);
    const fileType = detectFileType(file);

    if (fileType === 'unsupported') {
      throw new Error(`Unsupported file type: ${file.name}`);
    }

    // Safeguards
    const sizeMB = file.size / (1024 * 1024);
    if (fileType === 'image' && sizeMB > 10) {
      warnings.push(`Large image file (${sizeMB.toFixed(1)}MB) — processing may be slow`);
    }
    if (fileType === 'pdf' && sizeMB > 50) {
      warnings.push(`Large PDF file (${sizeMB.toFixed(1)}MB) — processing may take a while`);
    }

    // Phase: detecting
    onPhase('detecting');
    onProgress(10);

    const arrayBuffer = await file.arrayBuffer();

    // Clone the buffer so pdfjs doesn't detach the original (needed for scanned fallback)
    const getBuffer = (clone = false) => clone ? arrayBuffer.slice(0) : arrayBuffer;

    // ── DOCX ──
    if (fileType === 'docx') {
      onPhase('extracting');
      onPhaseDetail?.('Extracting text from Word document...');
      onProgress(30);

      try {
        const result = await extractTextFromDocx(arrayBuffer);
        onPhase('validating');
        onProgress(80);

        const report: ExtractionReport = {
          extractionMethod: 'mammoth',
          pagesProcessed: 1,
          aiUsed: false,
          confidenceScore: 90,
          warnings,
          tokenEstimate: null,
          questionsExtracted: 0, // will be determined by processContent
        };

        return { text: result.text, report, engine: 'mammoth' };
      } catch (err) {
        throw new Error(`DOCX extraction failed (mammoth): ${err instanceof Error ? err.message : err}`);
      }
    }

    // ── PDF (two-stage) ──
    if (fileType === 'pdf') {
      onPhase('extracting');
      onPhaseDetail?.('Extracting selectable text from PDF...');
      onProgress(20);

      try {
        // Stage 1: selectable text
        const textResult = await extractTextFromPdf(getBuffer(true));
        const trimmed = textResult.text.trim();

        // If the entire PDF has less than 250 characters of text, it's highly likely to be
        // a scanned PDF with stray OCR artifacts, watermarks, or page numbers.
        // A single real MCQ is typically 150+ characters alone.
        if (trimmed.length > 250) {
          // Has meaningful selectable text
          onPhase('validating');
          onProgress(80);

          const report: ExtractionReport = {
            extractionMethod: 'pdfjs-text',
            pagesProcessed: 0, // unknown from text extraction
            aiUsed: false,
            confidenceScore: 85,
            warnings: [...warnings, ...(textResult.warning ? [textResult.warning] : [])],
            tokenEstimate: null,
            questionsExtracted: 0,
          };

          return { text: trimmed, report, engine: 'pdfjs-dist' };
        }

        // Stage 2: scanned PDF fallback
        warnings.push('No selectable text found — falling back to AI vision extraction');
        onPhaseDetail?.('Scanned PDF detected. Rendering pages as images...');

        if (!(await this.hasAIProvider())) {
          throw new Error('Scanned PDF import requires an AI provider. Configure one in Settings.');
        }

        const scannedResult = await extractTextFromScannedPdf(getBuffer(true), (pct) => {
          onProgress(20 + pct * 0.3); // 20-50%
          onPhaseDetail?.(`Rendering page images... ${Math.round(pct)}%`);
        });

        if (cancelRef.current) throw new Error('Import cancelled');

        if (scannedResult.base64Images.length > 20) {
          warnings.push(`PDF has ${scannedResult.base64Images.length} pages — this will use significant AI tokens`);
        }

        // Send to AI
        return await this._extractViaAI(
          scannedResult.base64Images,
          'pdfjs-vision-ai',
          scannedResult.base64Images.length,
          warnings,
          callbacks,
          50, // progress offset
        );

      } catch (err) {
        if (err instanceof Error && (err.message.includes('AI provider') || err.message.includes('cancelled'))) {
          throw err;
        }
        throw new Error(`PDF extraction failed: ${err instanceof Error ? err.message : err}`);
      }
    }

    // ── Image files ──
    if (fileType === 'image') {
      onPhase('extracting');
      onPhaseDetail?.('Preparing image for AI extraction...');
      onProgress(20);

      if (!(await this.hasAIProvider())) {
        throw new Error('Image import requires an AI provider. Configure one in Settings.');
      }

      const base64 = await fileToBase64(file);

      return await this._extractViaAI(
        [base64],
        'image-vision-ai',
        1,
        warnings,
        callbacks,
        30,
      );
    }

    throw new Error('Unexpected file type');
  },

  /** Internal: send images to AI and validate response */
  async _extractViaAI(
    base64Images: string[],
    method: 'pdfjs-vision-ai' | 'image-vision-ai',
    pageCount: number,
    warnings: string[],
    callbacks: ExtractionCallbacks,
    progressOffset: number,
  ): Promise<ExtractionResult> {
    const { onPhase, onProgress, onPhaseDetail, cancelRef } = callbacks;

    onPhase('structuring');
    onPhaseDetail?.(`Sending ${pageCount} page(s) to AI for MCQ extraction...`);
    onProgress(progressOffset);

    // Build prompt with embedded images
    const imageDescriptions = base64Images.map((_, i) => `[Page ${i + 1} image attached]`).join('\n');
    const prompt = `${MCQ_EXTRACTION_PROMPT}\n\nPages to process:\n${imageDescriptions}`;

    // Estimate tokens (rough: ~1000 tokens per image + prompt)
    const tokenEstimate = base64Images.length * 1000 + AIRouterService.estimateTokens(prompt);

    // Call AI via Router
    let parsed: Question[] | string | null;
    try {
      parsed = await AIRouterService.executeAITask<Question[]>(
        'extract_mcqs_from_image',
        prompt,
        {
          allowHighTokenRequest: true,
          images: base64Images,
          max_tokens: 16384,
          signal: callbacks.abortSignal,
        },
      );
    } catch (err: unknown) {
      if (cancelRef.current) throw new Error('Import cancelled');
      const errorMsg = err instanceof Error ? err.message : String(err);
      throw new Error(`AI extraction failed: ${errorMsg}`);
    }

    onPhase('validating');
    onPhaseDetail?.('Validating extracted questions...');
    onProgress(progressOffset + 30);

    const validation = validateMCQOutput(parsed);
    warnings.push(...validation.warnings);

    if (validation.valid.length === 0) {
      throw new Error('AI returned no valid MCQ questions. Try a clearer document.');
    }

    const confidenceScore = Math.round(
      (validation.valid.length / (validation.valid.length + validation.rejected)) * 100
    );

    // Cleanup base64 from memory
    base64Images.length = 0;

    const report: ExtractionReport = {
      extractionMethod: method,
      pagesProcessed: pageCount,
      aiUsed: true,
      confidenceScore,
      warnings,
      tokenEstimate,
      questionsExtracted: validation.valid.length,
    };

    onProgress(90);

    return { questions: validation.valid, report, engine: method };
  },
};
