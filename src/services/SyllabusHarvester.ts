/**
 * SyllabusHarvester — Extract topic hierarchy from syllabus documents
 * and merge into taxonomy.
 */
import type { TaxonomyTopic } from '@/lib/types';
import { getDB } from '@/lib/db';
import { v4 as uuid } from 'uuid';

/**
 * Parse syllabus text into taxonomy topics.
 * Supports: headings, numbered lists, comma/semicolon-separated inline lists.
 */
export function parseSyllabusText(
  text: string,
  subject: string
): Omit<TaxonomyTopic, 'id' | 'current_mcq_count'>[] {
  const lines = text.split('\n').map(l => l.trim()).filter(Boolean);
  const topics: Omit<TaxonomyTopic, 'id' | 'current_mcq_count'>[] = [];

  let currentCategory = 'General';

  for (const line of lines) {
    // Detect category headings: lines that are short, uppercase, or end with ':'
    const isHeading =
      line.endsWith(':') ||
      (line.length < 60 && /^[A-Z\s]+$/.test(line)) ||
      /^#{1,3}\s/.test(line) ||
      /^(Section|Part|Unit|Module|Chapter)\s/i.test(line);

    if (isHeading) {
      currentCategory = line
        .replace(/^#{1,3}\s/, '')
        .replace(/:$/, '')
        .replace(/^(Section|Part|Unit|Module|Chapter)\s+\d+[\s:.–-]*/i, '')
        .trim();
      if (currentCategory.length === 0) currentCategory = 'General';
      continue;
    }

    // Detect numbered/bulleted list items
    const listMatch = line.match(/^[\d]+[.)]\s*(.+)$/) ||
      line.match(/^[-•*]\s*(.+)$/) ||
      line.match(/^[a-z][.)]\s*(.+)$/i);

    if (listMatch) {
      const topicText = listMatch[1].trim();
      if (topicText.length > 2) {
        topics.push(makeTopicEntry(subject, currentCategory, topicText));
      }
      continue;
    }

    // Detect comma/semicolon-separated inline lists
    if (line.includes(',') || line.includes(';')) {
      // Check if line looks like an inline list (3+ items)
      const separator = line.includes(';') ? ';' : ',';
      const items = line.split(separator).map(s => s.trim()).filter(s => s.length > 2);
      if (items.length >= 3) {
        for (const item of items) {
          // Remove leading "and", "or" etc.
          const clean = item.replace(/^(and|or)\s+/i, '').trim();
          if (clean.length > 2) {
            topics.push(makeTopicEntry(subject, currentCategory, clean));
          }
        }
        continue;
      }
    }

    // Treat longer lines as potential topics
    if (line.length > 5 && line.length < 120) {
      topics.push(makeTopicEntry(subject, currentCategory, line));
    }
  }

  return topics;
}

function makeTopicEntry(
  subject: string,
  category: string,
  topic: string
): Omit<TaxonomyTopic, 'id' | 'current_mcq_count'> {
  return {
    subject,
    category,
    topic,
    target_mcq_count: 10,
    priority: 'medium',
    status: 'active',
    keywords: extractKeywords(topic),
  };
}

function extractKeywords(text: string): string[] {
  const stopwords = new Set([
    'the', 'a', 'an', 'of', 'in', 'to', 'for', 'and', 'or', 'is', 'are',
    'with', 'on', 'at', 'by', 'from', 'its', 'their', 'this', 'that', 'be',
  ]);
  return text
    .toLowerCase()
    .split(/\s+/)
    .filter(w => w.length > 2 && !stopwords.has(w))
    .slice(0, 5);
}

/**
 * Merge new topics into existing taxonomy, skipping duplicates.
 */
export async function mergeIntoTaxonomy(
  newTopics: Omit<TaxonomyTopic, 'id' | 'current_mcq_count'>[]
): Promise<{ added: number; skipped: number }> {
  const db = await getDB();
  const existing = await db.get('appSettings', 'taxonomy_topics');
  const currentTopics: TaxonomyTopic[] = existing?.value || [];

  let added = 0;
  let skipped = 0;

  for (const newTopic of newTopics) {
    const duplicate = currentTopics.some(
      t =>
        t.subject.toLowerCase() === newTopic.subject.toLowerCase() &&
        t.topic.toLowerCase() === newTopic.topic.toLowerCase()
    );

    if (duplicate) {
      skipped++;
      continue;
    }

    currentTopics.push({
      ...newTopic,
      id: uuid(),
      current_mcq_count: 0,
    });
    added++;
  }

  await db.put('appSettings', { key: 'taxonomy_topics', value: currentTopics });
  return { added, skipped };
}

/**
 * Full harvest pipeline: extract text → parse → merge into taxonomy.
 */
export async function harvestSyllabusFromText(
  text: string,
  subject: string
): Promise<{ topics: TaxonomyTopic[]; added: number; skipped: number }> {
  const parsed = parseSyllabusText(text, subject);
  const result = await mergeIntoTaxonomy(parsed);

  const db2 = await getDB();
  const updated = await db2.get('appSettings', 'taxonomy_topics');
  const allTopics: TaxonomyTopic[] = updated?.value || [];

  return {
    topics: allTopics,
    added: result.added,
    skipped: result.skipped,
  };
}
