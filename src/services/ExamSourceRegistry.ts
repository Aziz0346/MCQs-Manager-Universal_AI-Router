/**
 * ExamSourceRegistry — CRUD for monitored exam organizations.
 */
import { getDB } from '@/lib/db';
import type { ExamSource } from '@/lib/types';
import { v4 as uuid } from 'uuid';

const PRESETS: Omit<ExamSource, 'id'>[] = [
  {
    name: 'FPSC',
    base_url: 'https://fpsc.gov.pk',
    advertisements_url: 'https://fpsc.gov.pk/icms/user/page/1/sub_pages',
    syllabus_url: 'https://fpsc.gov.pk/icms/user/page/7',
    past_papers_url: 'https://fpsc.gov.pk',
    parser_type: 'fpsc',
    check_interval_hours: 24,
    allowed_domains: ['fpsc.gov.pk'],
  },
  {
    name: 'PPSC',
    base_url: 'https://ppsc.gop.pk',
    advertisements_url: 'https://ppsc.gop.pk/advertisements',
    past_papers_url: 'https://ppsc.gop.pk',
    parser_type: 'ppsc',
    check_interval_hours: 24,
    allowed_domains: ['ppsc.gop.pk'],
  },
  {
    name: 'KPPSC',
    base_url: 'https://kppsc.gov.pk',
    advertisements_url: 'https://kppsc.gov.pk',
    parser_type: 'generic',
    check_interval_hours: 48,
    allowed_domains: ['kppsc.gov.pk'],
  },
  {
    name: 'BPSC',
    base_url: 'https://bpsc.gob.pk',
    advertisements_url: 'https://bpsc.gob.pk',
    parser_type: 'generic',
    check_interval_hours: 48,
    allowed_domains: ['bpsc.gob.pk'],
  },
  {
    name: 'NTS',
    base_url: 'https://nts.org.pk',
    advertisements_url: 'https://nts.org.pk/Tests.php',
    past_papers_url: 'https://nts.org.pk',
    parser_type: 'nts',
    check_interval_hours: 24,
    allowed_domains: ['nts.org.pk'],
  },
  {
    name: 'HEC',
    base_url: 'https://hec.gov.pk',
    advertisements_url: 'https://hec.gov.pk',
    parser_type: 'generic',
    check_interval_hours: 72,
    allowed_domains: ['hec.gov.pk'],
  },
  {
    name: 'AJKPSC',
    base_url: 'http://www.ajkpsc.gov.pk',
    advertisements_url: 'http://www.ajkpsc.gov.pk/advertisements',
    past_papers_url: 'http://www.ajkpsc.gov.pk/syllabus',
    parser_type: 'generic',
    check_interval_hours: 24,
    allowed_domains: ['ajkpsc.gov.pk'],
  },
];

export class ExamSourceRegistry {
  static getPresets(): Omit<ExamSource, 'id'>[] {
    return PRESETS;
  }

  static async getAll(): Promise<ExamSource[]> {
    const db = await getDB();
    return db.getAll('examSources');
  }

  static async getById(id: string): Promise<ExamSource | undefined> {
    const db = await getDB();
    return db.get('examSources', id);
  }

  static async add(source: Omit<ExamSource, 'id'>): Promise<ExamSource> {
    const db = await getDB();
    const entry: ExamSource = { ...source, id: uuid() };
    await db.put('examSources', entry);
    return entry;
  }

  static async update(source: ExamSource): Promise<void> {
    const db = await getDB();
    await db.put('examSources', source);
  }

  static async remove(id: string): Promise<void> {
    const db = await getDB();
    await db.delete('examSources', id);
  }

  static async addPreset(presetName: string): Promise<ExamSource | null> {
    const preset = PRESETS.find(p => p.name === presetName);
    if (!preset) return null;
    // Check if already exists
    const all = await this.getAll();
    if (all.some(s => s.name === presetName)) return all.find(s => s.name === presetName)!;
    return this.add(preset);
  }

  static async addAllPresets(): Promise<ExamSource[]> {
    const results: ExamSource[] = [];
    for (const preset of PRESETS) {
      const existing = await this.getAll();
      if (!existing.some(s => s.name === preset.name)) {
        results.push(await this.add(preset));
      }
    }
    return results;
  }
}
