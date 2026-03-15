/**
 * ExamIntelligenceEngine — Predictive priority calculator for exam-driven MCQ generation.
 *
 * Scores taxonomy topics using a weighted formula:
 *   priority = syllabus_weight (0.3) + exam_proximity_weight (0.3)
 *            + dataset_gap_weight (0.25) + past_paper_frequency_weight (0.15)
 *
 * Generates actionable recommendations and enforces per-exam generation caps.
 */

import type { ExamEvent, TaxonomyTopic } from '@/lib/types';
import { ExamSourceMonitor } from './ExamSourceMonitor';
import { TopicHarvesterService } from './TopicHarvesterService';
import { StorageService } from './StorageService';

// ── Constants ──
const MAX_EXAM_GENERATION = 400;
const UPCOMING_WINDOW_DAYS = 90;

// ── Weights ──
const W_SYLLABUS = 0.30;
const W_PROXIMITY = 0.30;
const W_GAP = 0.25;
const W_PAST_PAPER = 0.15;

// ── Types ──

export interface ScoredTopic {
  topic: TaxonomyTopic;
  score: number;
  breakdown: {
    syllabusWeight: number;
    proximityWeight: number;
    gapWeight: number;
    pastPaperWeight: number;
  };
  examName?: string;
  daysUntilExam?: number;
}

export interface UpcomingExam {
  id: string;
  organization: string;
  examName: string;
  estimatedDate: string | null;
  daysAway: number | null;
  syllabusDetected: boolean;
  syllabusUrl?: string;
  subjects: string[];
  readiness: number; // 0-100
}

export interface HarvestRecommendation {
  id: string;
  topicName: string;
  subject: string;
  currentCount: number;
  targetCount: number;
  gap: number;
  reason: string;
  examName?: string;
  daysUntilExam?: number;
  priority: number;
}

// ── Date extraction helpers ──

const DATE_PATTERNS = [
  /(\d{1,2})\s*(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s*,?\s*(\d{4})/gi,
  /(\d{4})-(\d{2})-(\d{2})/g,
  /(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})/g,
];

const MONTH_MAP: Record<string, number> = {
  jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5,
  jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11,
};

function extractDatesFromText(text: string): Date[] {
  const dates: Date[] = [];
  const t = text.toLowerCase();

  // Pattern 1: "15 March 2025" / "15 Mar, 2025"
  const p1 = /(\d{1,2})\s*(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s*,?\s*(\d{4})/gi;
  let m;
  while ((m = p1.exec(t)) !== null) {
    const d = new Date(parseInt(m[3]), MONTH_MAP[m[2].toLowerCase()], parseInt(m[1]));
    if (!isNaN(d.getTime())) dates.push(d);
  }

  // Pattern 2: "2025-03-15"
  const p2 = /(\d{4})-(\d{2})-(\d{2})/g;
  while ((m = p2.exec(t)) !== null) {
    const d = new Date(parseInt(m[1]), parseInt(m[2]) - 1, parseInt(m[3]));
    if (!isNaN(d.getTime())) dates.push(d);
  }

  return dates.filter(d => d.getTime() > Date.now() - 365 * 86400000);
}

function extractSubjects(text: string): string[] {
  const subjectPatterns = [
    /subjects?\s*[:–-]\s*([^\n]+)/gi,
    /syllabus\s*(?:for|of)\s*([^\n]+)/gi,
    /paper\s*(?:i+|[0-9]+)\s*[:–-]\s*([^\n]+)/gi,
  ];
  const subjects: string[] = [];
  for (const pat of subjectPatterns) {
    let m;
    while ((m = pat.exec(text)) !== null) {
      subjects.push(...m[1].split(/[,;]/).map(s => s.trim()).filter(Boolean));
    }
  }
  return [...new Set(subjects)];
}

// ── Main Service ──

export const ExamIntelligenceEngine = {
  /**
   * Extract upcoming exams from events (within 90-day window).
   */
  getUpcomingExams(events: ExamEvent[]): UpcomingExam[] {
    const examMap = new Map<string, UpcomingExam>();

    for (const event of events) {
      const key = `${event.organization}-${event.title}`.toLowerCase().replace(/\s+/g, '-');
      const existing = examMap.get(key);

      // Try to extract exam date
      const combinedText = `${event.title} ${event.exam_date || ''} ${event.advertisement_date || ''}`;
      const dates = extractDatesFromText(combinedText);
      const futureDate = dates.find(d => d.getTime() > Date.now());
      const estimatedDate = event.exam_date || (futureDate ? futureDate.toISOString().split('T')[0] : null);

      let daysAway: number | null = null;
      if (estimatedDate) {
        daysAway = Math.ceil((new Date(estimatedDate).getTime() - Date.now()) / 86400000);
      }

      const subjects = extractSubjects(`${event.title} ${event.organization}`);

      if (!existing) {
        examMap.set(key, {
          id: event.id,
          organization: event.organization,
          examName: event.title,
          estimatedDate,
          daysAway,
          syllabusDetected: event.event_type === 'syllabus',
          syllabusUrl: event.syllabus_url,
          subjects,
          readiness: 0,
        });
      } else {
        // Merge info
        if (event.event_type === 'syllabus') {
          existing.syllabusDetected = true;
          existing.syllabusUrl = event.syllabus_url || existing.syllabusUrl;
        }
        if (!existing.estimatedDate && estimatedDate) {
          existing.estimatedDate = estimatedDate;
          existing.daysAway = daysAway;
        }
        existing.subjects = [...new Set([...existing.subjects, ...subjects])];
      }
    }

    // Filter to upcoming window and sort by proximity
    return Array.from(examMap.values())
      .filter(e => e.daysAway === null || (e.daysAway > -7 && e.daysAway <= UPCOMING_WINDOW_DAYS))
      .sort((a, b) => (a.daysAway ?? 999) - (b.daysAway ?? 999));
  },

  /**
   * Score topics based on exam proximity + coverage gaps + syllabus + past papers.
   */
  calculateTopicPriorities(
    taxonomy: TaxonomyTopic[],
    events: ExamEvent[],
  ): ScoredTopic[] {
    const upcoming = this.getUpcomingExams(events);
    const pastPaperEvents = events.filter(e => e.event_type === 'past_paper');

    // Count past paper mentions per subject (approximation)
    const ppFrequency = new Map<string, number>();
    for (const pp of pastPaperEvents) {
      const key = pp.organization.toLowerCase();
      ppFrequency.set(key, (ppFrequency.get(key) || 0) + 1);
    }
    const maxPP = Math.max(1, ...ppFrequency.values());

    return taxonomy
      .filter(t => t.status === 'active')
      .map(topic => {
        // 1. Syllabus weight: does this topic appear in any upcoming exam's subjects?
        let syllabusWeight = 0;
        let matchedExam: UpcomingExam | undefined;
        for (const exam of upcoming) {
          const match = exam.subjects.some(s =>
            topic.subject.toLowerCase().includes(s.toLowerCase()) ||
            s.toLowerCase().includes(topic.subject.toLowerCase())
          );
          if (match || exam.syllabusDetected) {
            syllabusWeight = 1;
            matchedExam = exam;
            break;
          }
        }

        // 2. Proximity weight: closer exam = higher weight
        let proximityWeight = 0;
        if (matchedExam?.daysAway != null && matchedExam.daysAway > 0) {
          proximityWeight = Math.max(0, 1 - matchedExam.daysAway / UPCOMING_WINDOW_DAYS);
        }

        // 3. Dataset gap weight: how much of the target is unfilled?
        const coverage = TopicHarvesterService.getCoverage(topic);
        const gapWeight = 1 - coverage;

        // 4. Past paper frequency weight
        const orgKey = matchedExam?.organization?.toLowerCase() || '';
        const ppCount = ppFrequency.get(orgKey) || 0;
        const pastPaperWeight = ppCount / maxPP;

        const score =
          W_SYLLABUS * syllabusWeight +
          W_PROXIMITY * proximityWeight +
          W_GAP * gapWeight +
          W_PAST_PAPER * pastPaperWeight;

        return {
          topic,
          score,
          breakdown: { syllabusWeight, proximityWeight, gapWeight, pastPaperWeight },
          examName: matchedExam?.examName,
          daysUntilExam: matchedExam?.daysAway ?? undefined,
        };
      })
      .sort((a, b) => b.score - a.score);
  },

  /**
   * Get per-topic readiness for a specific exam.
   */
  getExamReadiness(
    taxonomy: TaxonomyTopic[],
    examName: string,
    events: ExamEvent[],
  ): { topic: string; subject: string; coverage: number; current: number; target: number }[] {
    const upcoming = this.getUpcomingExams(events);
    const exam = upcoming.find(e => e.examName.toLowerCase().includes(examName.toLowerCase()));

    return taxonomy
      .filter(t => {
        if (!exam) return t.status === 'active';
        return t.status === 'active' && (
          exam.subjects.some(s =>
            t.subject.toLowerCase().includes(s.toLowerCase()) ||
            s.toLowerCase().includes(t.subject.toLowerCase())
          ) || exam.subjects.length === 0
        );
      })
      .map(t => ({
        topic: t.topic,
        subject: t.subject,
        coverage: Math.round(TopicHarvesterService.getCoverage(t) * 100),
        current: t.current_mcq_count,
        target: t.target_mcq_count,
      }))
      .sort((a, b) => a.coverage - b.coverage);
  },

  /**
   * Generate actionable harvest recommendations with per-exam caps.
   */
  async getRecommendations(
    datasetId: string,
  ): Promise<HarvestRecommendation[]> {
    const [taxonomy, events] = await Promise.all([
      StorageService.getSetting('taxonomy_topics') as Promise<TaxonomyTopic[] | null>,
      ExamSourceMonitor.getAllEvents(),
    ]);

    if (!taxonomy || taxonomy.length === 0) return [];

    const updated = await TopicHarvesterService.countCurrentMCQs(datasetId, taxonomy);
    const scored = this.calculateTopicPriorities(updated, events);

    // Per-exam generation tracking
    const examBudgets = new Map<string, number>();

    const recommendations: HarvestRecommendation[] = [];

    for (const st of scored) {
      if (st.score < 0.05) continue;

      const gap = TopicHarvesterService.getMCQsNeeded(st.topic);
      if (gap <= 0) continue;

      // Enforce per-exam cap
      if (st.examName) {
        const used = examBudgets.get(st.examName) || 0;
        if (used >= MAX_EXAM_GENERATION) continue;
        const allowable = Math.min(gap, MAX_EXAM_GENERATION - used);
        examBudgets.set(st.examName, used + allowable);
      }

      let reason = '';
      if (st.daysUntilExam != null && st.daysUntilExam <= 60) {
        reason = `${st.examName} in ${st.daysUntilExam} days`;
      } else if (st.breakdown.gapWeight > 0.5) {
        reason = `Low coverage (${Math.round((1 - st.breakdown.gapWeight) * 100)}%)`;
      } else if (st.examName) {
        reason = `Upcoming: ${st.examName}`;
      } else {
        reason = 'Coverage gap';
      }

      recommendations.push({
        id: st.topic.id,
        topicName: st.topic.topic,
        subject: st.topic.subject,
        currentCount: st.topic.current_mcq_count,
        targetCount: st.topic.target_mcq_count,
        gap,
        reason,
        examName: st.examName,
        daysUntilExam: st.daysUntilExam,
        priority: st.score,
      });
    }

    return recommendations.slice(0, 20);
  },
};
