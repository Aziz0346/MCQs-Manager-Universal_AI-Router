/**
 * PastPaperRadar — Detect and process past paper documents.
 * Uses binary file hashing for deduplication.
 */
import type { ExamSource, ExamEvent, Question } from '@/lib/types';
import { getDB } from '@/lib/db';
import { ExamSourceMonitor } from './ExamSourceMonitor';
import { parseMCQsFromText } from './PastPaperParser';
import { checkDuplicates } from './SimilarityGuard';
import { extractTextFromPdf } from './DocumentExtractor';
import { supabase } from '@/integrations/supabase/client';
import { v4 as uuid } from 'uuid';

export interface PastPaperResult {
  imported: number;
  duplicates: number;
  totalDetected: number;
  errors: string[];
}

export class PastPaperRadar {
  /**
   * Detect PDF links on a source's past paper page.
   */
  static async detectPastPapers(source: ExamSource): Promise<ExamEvent[]> {
    if (!source.past_papers_url) return [];

    try {
      const { data, error } = await supabase.functions.invoke('exam-page-fetch', {
        body: { url: source.past_papers_url, allowed_domains: source.allowed_domains },
      });
      if (error || !data?.text) return [];

      const html = data.text;
      const parser = new DOMParser();
      const doc = parser.parseFromString(html, 'text/html');
      const events: ExamEvent[] = [];
      const db = await getDB();

      doc.querySelectorAll('a[href]').forEach(a => {
        const href = a.getAttribute('href') || '';
        const text = a.textContent?.trim() || '';
        if (!href.toLowerCase().endsWith('.pdf')) return;

        const fullUrl = href.startsWith('http') ? href : new URL(href, source.base_url).href;
        events.push({
          id: uuid(),
          source_id: source.id,
          title: text || 'Past Paper PDF',
          organization: source.name,
          event_type: 'past_paper',
          document_url: fullUrl,
          processed: false,
          created_at: new Date().toISOString(),
        });
      });

      // Dedup by URL-based content_hash (binary dedup happens in processPastPaper)
      const allExisting = await db.getAll('examEvents');
      const existingHashes = new Set(allExisting.map(e => e.content_hash).filter(Boolean));
      const stored: ExamEvent[] = [];

      for (const event of events) {
        const hash = await ExamSourceMonitor.hashBinary(
          new TextEncoder().encode(event.document_url || '').buffer as ArrayBuffer
        );
        event.content_hash = hash;
        if (!existingHashes.has(hash)) {
          existingHashes.add(hash);
          await db.put('examEvents', event);
          stored.push(event);
        }
      }

      return stored;
    } catch (err) {
      console.warn('[PastPaperRadar] Detection failed:', err);
      return [];
    }
  }

  /**
   * Process a past paper event: download PDF, extract MCQs, dedup, insert.
   */
  static async processPastPaper(
    event: ExamEvent,
    datasetId: string
  ): Promise<PastPaperResult> {
    const result: PastPaperResult = { imported: 0, duplicates: 0, totalDetected: 0, errors: [] };

    if (!event.document_url) {
      result.errors.push('No document URL');
      return result;
    }

    try {
      // Fetch PDF via proxy
      const { data, error } = await supabase.functions.invoke('exam-page-fetch', {
        body: {
          url: event.document_url,
          allowed_domains: [new URL(event.document_url).hostname],
          return_binary: true,
        },
      });

      if (error || !data) {
        result.errors.push(`Fetch failed: ${error?.message || 'No data'}`);
        return result;
      }

      // Hash raw binary for deduplication
      let arrayBuffer: ArrayBuffer;
      if (data.base64) {
        const binary = atob(data.base64);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
        arrayBuffer = bytes.buffer as ArrayBuffer;
      } else {
        result.errors.push('No binary data returned');
        return result;
      }

      const fileHash = await ExamSourceMonitor.hashBinary(arrayBuffer);

      // Check if already processed
      const db = await getDB();
      const allEvents = await db.getAll('examEvents');
      if (allEvents.some(e => e.document_hash === fileHash && e.processed)) {
        result.errors.push('Document already processed (hash match)');
        return result;
      }

      // Extract text
      const extraction = await extractTextFromPdf(arrayBuffer);
      const text = extraction.text;

      if (!text || text.trim().length < 50) {
        result.errors.push('Insufficient text extracted from PDF');
        return result;
      }

      // Parse MCQs
      const mcqs = parseMCQsFromText(text, {
        source_id: event.source_id,
        organization: event.organization,
        document_url: event.document_url,
      });

      result.totalDetected = mcqs.length;

      if (mcqs.length === 0) {
        result.errors.push('No MCQ patterns detected in document');
        return result;
      }

      // Set dataset_id
      for (const q of mcqs) {
        q.dataset_id = datasetId;
      }

      // Dedup via SimilarityGuard
      const dupCheck = await checkDuplicates(mcqs, datasetId);
      result.duplicates = dupCheck.rejected.length;

      // Insert accepted questions
      if (dupCheck.accepted.length > 0) {
        const { StorageService } = await import('./StorageService');
        const toInsert = dupCheck.accepted.map(q => ({ ...q, dataset_id: datasetId } as Question));
        await StorageService.addQuestions(toInsert);
        result.imported = dupCheck.accepted.length;
      }

      // Mark event as processed with document hash
      event.document_hash = fileHash;
      await ExamSourceMonitor.markProcessed(event.id);
      const updatedEvent = await db.get('examEvents', event.id);
      if (updatedEvent) {
        updatedEvent.document_hash = fileHash;
        await db.put('examEvents', updatedEvent);
      }
    } catch (err) {
      result.errors.push(`Processing error: ${err instanceof Error ? err.message : String(err)}`);
    }

    return result;
  }
}
