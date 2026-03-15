/**
 * ExamSourceMonitor — Detects changes on exam organization websites.
 * Uses content-block SHA-256 hashing to reduce false positives.
 */
import { getDB } from '@/lib/db';
import type { ExamSource, ExamEvent } from '@/lib/types';
import { ExamSourceRegistry } from './ExamSourceRegistry';
import { v4 as uuid } from 'uuid';
import { supabase } from '@/integrations/supabase/client';

async function sha256(text: string): Promise<string> {
  const encoded = new TextEncoder().encode(text);
  const hashBuffer = await crypto.subtle.digest('SHA-256', encoded);
  return Array.from(new Uint8Array(hashBuffer)).map(b => b.toString(16).padStart(2, '0')).join('');
}

async function sha256Binary(buffer: ArrayBuffer): Promise<string> {
  const hashBuffer = await crypto.subtle.digest('SHA-256', buffer);
  return Array.from(new Uint8Array(hashBuffer)).map(b => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Extract only meaningful content blocks from HTML to reduce hash noise.
 */
function extractContentBlocks(html: string): string {
  const parser = new DOMParser();
  const doc = parser.parseFromString(html, 'text/html');

  // Remove noise elements
  const noiseTags = ['script', 'style', 'nav', 'footer', 'header', 'iframe', 'noscript'];
  noiseTags.forEach(tag => {
    doc.querySelectorAll(tag).forEach(el => el.remove());
  });

  // Extract content from meaningful tags
  const contentSelectors = ['article', 'main', '.content', '.announcement', 'table', '.post', '.entry'];
  const contentParts: string[] = [];

  for (const selector of contentSelectors) {
    doc.querySelectorAll(selector).forEach(el => {
      contentParts.push(el.textContent?.trim() || '');
    });
  }

  // Fallback to body if no content blocks found
  if (contentParts.filter(Boolean).length === 0) {
    contentParts.push(doc.body?.textContent?.trim() || '');
  }

  return contentParts.filter(Boolean).join('\n');
}

/**
 * Parse HTML for links and announcements.
 */
function extractLinksAndTitles(html: string, baseUrl: string): Array<{ title: string; url: string; type: string }> {
  const parser = new DOMParser();
  const doc = parser.parseFromString(html, 'text/html');
  const results: Array<{ title: string; url: string; type: string }> = [];

  doc.querySelectorAll('a[href]').forEach(a => {
    const href = a.getAttribute('href') || '';
    const text = a.textContent?.trim() || '';
    if (!text || text.length < 5) return;

    const fullUrl = href.startsWith('http') ? href : new URL(href, baseUrl).href;
    const lowerText = text.toLowerCase();
    const lowerHref = href.toLowerCase();

    if (lowerHref.endsWith('.pdf') || lowerText.includes('past paper') || lowerText.includes('answer key')) {
      results.push({ title: text, url: fullUrl, type: 'past_paper' });
    } else if (lowerText.includes('syllabus') || lowerText.includes('course outline')) {
      results.push({ title: text, url: fullUrl, type: 'syllabus' });
    } else if (lowerText.includes('advertisement') || lowerText.includes('vacancy') || lowerText.includes('recruitment')) {
      results.push({ title: text, url: fullUrl, type: 'advertisement' });
    } else if (lowerText.includes('schedule') || lowerText.includes('date sheet') || lowerText.includes('test date')) {
      results.push({ title: text, url: fullUrl, type: 'exam_schedule' });
    }
  });

  return results;
}

async function withRetry<T>(
  fn: () => Promise<T>,
  retries = 3,
  delay = 1000
): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (retries <= 0) throw err;
    await new Promise(resolve => setTimeout(resolve, delay));
    return withRetry(fn, retries - 1, delay * 2);
  }
}

async function fetchPageViaProxy(url: string, allowedDomains: string[]): Promise<string> {
  return withRetry(async () => {
    const { data, error } = await supabase.functions.invoke('exam-page-fetch', {
      body: { url, allowed_domains: allowedDomains },
    });
    if (error) throw new Error(`Proxy fetch failed: ${error.message}`);
    return data?.text || '';
  });
}

export class ExamSourceMonitor {
  /**
   * Check a single source for changes.
   */
  static async checkSource(source: ExamSource): Promise<ExamEvent[]> {
    const events: ExamEvent[] = [];
    try {
      const urlsToCheck = [
        source.advertisements_url,
        source.syllabus_url,
        source.past_papers_url,
      ].filter(Boolean) as string[];

      if (urlsToCheck.length === 0 && source.base_url) {
        urlsToCheck.push(source.base_url);
      }

      const updatedHashes: Record<string, string> = { ...(source.page_hashes || {}) };

      const pageResults = await Promise.all(urlsToCheck.map(async (url) => {
        try {
          const html = await fetchPageViaProxy(url, source.allowed_domains);
          const contentText = extractContentBlocks(html);
          const newHash = await sha256(contentText);
          const oldHash = updatedHashes[url];

          if (oldHash && oldHash === newHash) return null;

          return { url, html, newHash };
        } catch (err) {
          console.warn(`[ExamSourceMonitor] Failed to check ${url}:`, err);
          return null;
        }
      }));

      const db = await getDB();
      const allExisting = await db.getAll('examEvents');
      const existingHashes = new Set(allExisting.map(e => e.content_hash).filter(Boolean));

      for (const res of pageResults) {
        if (!res) continue;
        const { url, html, newHash } = res;
        updatedHashes[url] = newHash;

        const items = extractLinksAndTitles(html, source.base_url);
        for (const item of items) {
          const contentHash = await sha256(item.title + item.url);
          if (existingHashes.has(contentHash)) continue;

          const event: ExamEvent = {
            id: uuid(),
            source_id: source.id,
            title: item.title,
            organization: source.name,
            event_type: item.type as ExamEvent['event_type'],
            document_url: item.url,
            content_hash: contentHash,
            processed: false,
            created_at: new Date().toISOString(),
          };
          await db.put('examEvents', event);
          events.push(event);
        }
      }

      await ExamSourceRegistry.update({
        ...source,
        page_hashes: updatedHashes,
        last_checked_at: new Date().toISOString(),
        last_status: 'ok',
        last_error: undefined,
      });

      return events;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      await ExamSourceRegistry.update({
        ...source,
        last_checked_at: new Date().toISOString(),
        last_status: 'error',
        last_error: msg,
      });
      throw err;
    }
  }

  /**
   * Check all registered sources with concurrency limit.
   */
  static async checkAllSources(
    onProgress?: (sourceName: string, index: number, total: number) => void
  ): Promise<{ events: ExamEvent[]; errors: { source: string; error: string }[] }> {
    const sources = await ExamSourceRegistry.getAll();
    const allEvents: ExamEvent[] = [];
    const errors: { source: string; error: string }[] = [];
    const CONCURRENCY_LIMIT = 3;

    for (let i = 0; i < sources.length; i += CONCURRENCY_LIMIT) {
      const chunk = sources.slice(i, i + CONCURRENCY_LIMIT);
      const results = await Promise.all(chunk.map(async (source, chunkIdx) => {
        const globalIdx = i + chunkIdx;
        onProgress?.(source.name, globalIdx, sources.length);
        try {
          return await this.checkSource(source);
        } catch (err) {
          errors.push({ 
            source: source.name, 
            error: err instanceof Error ? err.message : String(err) 
          });
          return [];
        }
      }));
      results.forEach(evts => allEvents.push(...evts));
    }

    return { events: allEvents, errors };
  }

  /**
   * Generate radar search queries for a source.
   */
  static generateRadarQueries(source: ExamSource): string[] {
    const name = source.name;
    const year = new Date().getFullYear();
    return [
      `${name} past paper pdf`,
      `${name} past paper ${year}`,
      `${name} answer key ${year}`,
      `${name} test paper today`,
      `${name} syllabus ${year}`,
      `${name} recruitment advertisement ${year}`,
    ];
  }

  /**
   * Get all stored events.
   */
  static async getAllEvents(): Promise<ExamEvent[]> {
    const db = await getDB();
    return db.getAll('examEvents');
  }

  /**
   * Get pending (unprocessed) events.
   */
  static async getPendingEvents(): Promise<ExamEvent[]> {
    const all = await this.getAllEvents();
    return all.filter(e => !e.processed);
  }

  /**
   * Mark an event as processed.
   */
  static async markProcessed(eventId: string): Promise<void> {
    const db = await getDB();
    const event = await db.get('examEvents', eventId);
    if (event) {
      event.processed = true;
      event.processed_at = new Date().toISOString();
      await db.put('examEvents', event);
    }
  }

  /**
   * Hash raw binary data (for past papers).
   */
  static async hashBinary(buffer: ArrayBuffer): Promise<string> {
    return sha256Binary(buffer);
  }

  /**
   * Get event counts by type.
   */
  static async getEventCounts(): Promise<Record<string, number>> {
    const all = await this.getAllEvents();
    const counts: Record<string, number> = {
      advertisement: 0,
      syllabus: 0,
      exam_schedule: 0,
      past_paper: 0,
      answer_key: 0,
      total: all.length,
      pending: 0,
    };
    for (const e of all) {
      counts[e.event_type] = (counts[e.event_type] || 0) + 1;
      if (!e.processed) counts.pending++;
    }
    return counts;
  }
}
