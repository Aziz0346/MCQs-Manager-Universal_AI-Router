/**
 * ContentHarvesterService — Bridges source monitoring and concept extraction.
 * 
 * Fetches web content via proxy, normalizes text, deduplicates via SHA-256 hashing,
 * and returns clean text ready for concept extraction.
 */

import { supabase } from '@/integrations/supabase/client';
import { getDB } from '@/lib/db';

export interface HarvestedContent {
  text: string;
  sourceUrl: string;
  contentHash: string;
  title?: string;
}

async function sha256(text: string): Promise<string> {
  const encoded = new TextEncoder().encode(text);
  const buf = await crypto.subtle.digest('SHA-256', encoded);
  return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');
}

function extractMeaningfulText(html: string): string {
  const parser = new DOMParser();
  const doc = parser.parseFromString(html, 'text/html');

  // Remove noise
  ['script', 'style', 'nav', 'footer', 'header', 'iframe', 'noscript', 'aside'].forEach(tag => {
    doc.querySelectorAll(tag).forEach(el => el.remove());
  });

  // Try content-specific selectors first
  const selectors = ['article', 'main', '.content', '.post-body', '.entry-content', '#content', 'table'];
  const parts: string[] = [];

  for (const sel of selectors) {
    doc.querySelectorAll(sel).forEach(el => {
      const t = el.textContent?.trim();
      if (t && t.length > 50) parts.push(t);
    });
  }

  // Fallback to body
  if (parts.length === 0) {
    const bodyText = doc.body?.textContent?.trim() || '';
    if (bodyText.length > 50) parts.push(bodyText);
  }

  return parts.join('\n\n');
}

function normalizeText(raw: string): string {
  return raw
    .replace(/\r\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]+/g, ' ')
    .replace(/^\s+$/gm, '')
    .trim();
}

export const ContentHarvesterService = {
  /**
   * Fetch a URL via the exam-page-fetch proxy, extract meaningful text.
   */
  async harvestFromUrl(url: string, allowedDomains?: string[]): Promise<HarvestedContent | null> {
    try {
      const domains = allowedDomains || [new URL(url).hostname];
      const { data, error } = await supabase.functions.invoke('exam-page-fetch', {
        body: { url, allowed_domains: domains },
      });

      if (error) {
        console.warn(`[ContentHarvester] Proxy error for ${url}:`, error.message);
        return null;
      }

      const html = data?.text || '';
      if (!html || html.length < 100) return null;

      const text = normalizeText(extractMeaningfulText(html));
      if (text.length < 50) return null;

      const contentHash = await sha256(text);

      // Check if already harvested
      const seen = await this.isContentSeen(contentHash);
      if (seen) {
        console.log(`[ContentHarvester] Skipping already-seen content: ${url}`);
        return null;
      }

      return { text, sourceUrl: url, contentHash };
    } catch (err) {
      console.warn(`[ContentHarvester] Failed to harvest ${url}:`, err);
      return null;
    }
  },

  /**
   * Process raw text (from documents or paste).
   */
  async harvestFromText(rawText: string, sourceUrl: string = 'manual'): Promise<HarvestedContent | null> {
    const text = normalizeText(rawText);
    if (text.length < 50) return null;

    const contentHash = await sha256(text);
    const seen = await this.isContentSeen(contentHash);
    if (seen) return null;

    return { text, sourceUrl, contentHash };
  },

  /**
   * Check if content hash has been seen before.
   */
  async isContentSeen(hash: string): Promise<boolean> {
    try {
      const db = await getDB();
      const entry = await db.get('harvest_content', hash);
      return !!entry;
    } catch {
      return false;
    }
  },

  /**
   * Record that content has been harvested.
   */
  async markContentSeen(hash: string, sourceUrl: string, conceptsExtracted: number): Promise<void> {
    try {
      const db = await getDB();
      await db.put('harvest_content', {
        hash,
        source_url: sourceUrl,
        harvested_at: new Date().toISOString(),
        concepts_extracted: conceptsExtracted,
      });
    } catch (err) {
      console.warn('[ContentHarvester] Failed to record content hash:', err);
    }
  },

  /**
   * Get harvest history stats.
   */
  async getStats(): Promise<{ totalHarvested: number; todayHarvested: number }> {
    try {
      const db = await getDB();
      const all = await db.getAll('harvest_content');
      const todayStart = new Date();
      todayStart.setHours(0, 0, 0, 0);
      const today = all.filter(e => new Date(e.harvested_at) >= todayStart);
      return { totalHarvested: all.length, todayHarvested: today.length };
    } catch {
      return { totalHarvested: 0, todayHarvested: 0 };
    }
  },
};
