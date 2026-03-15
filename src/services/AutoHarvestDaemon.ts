/**
 * AutoHarvestDaemon — Autonomous orchestration loop for continuous MCQ generation.
 * 
 * Cycle: ExamSourceMonitor → ContentHarvester → ConceptExtraction → HarvestScheduler
 * 
 * - Polls every 30 minutes (configurable)
 * - Daily generation cap (default 200)
 * - Backpressure: max 2 concurrent harvest jobs
 * - Emits events for UI subscription
 */

import { ExamSourceMonitor } from './ExamSourceMonitor';
import { ContentHarvesterService } from './ContentHarvesterService';
import { extractConcepts, scoreConcepts } from './ConceptExtractionService';
import { TopicHarvesterService } from './TopicHarvesterService';
import { runHarvest, type HarvestLogEntry } from './HarvestScheduler';
import { StorageService } from './StorageService';
import type { TaxonomyTopic, ExamEvent } from '@/lib/types';

const DEFAULT_INTERVAL_MS = 30 * 60 * 1000; // 30 minutes
const DEFAULT_DAILY_LIMIT = 200;
const MAX_CONCURRENT_HARVEST = 2;
const STATE_KEY = 'auto_harvest_daemon_state';

export type AutoDaemonStatus = 'running' | 'idle' | 'stopped';

export interface CycleHistoryEntry {
  id: string;
  startedAt: string;
  completedAt: string;
  sourcesScanned: number;
  eventsDetected: number;
  conceptsExtracted: number;
  mcqsGenerated: number;
  mcqsAccepted: number;
  errors: string[];
}

export interface AutoDaemonState {
  status: AutoDaemonStatus;
  lastCycleTime: number | null;
  dailyGenerated: number;
  dailyLimit: number;
  intervalMs: number;
  cycleHistory: CycleHistoryEntry[];
  isCycleActive: boolean;
}

class AutoHarvestDaemonInstance {
  private intervalId: ReturnType<typeof setInterval> | null = null;
  private isCycleActive = false;
  private abortController: AbortController | null = null;
  private listeners = new Set<() => void>();
  private logListeners = new Set<(entry: HarvestLogEntry) => void>();
  private dailyGenerated = 0;
  private dailyLimit = DEFAULT_DAILY_LIMIT;
  private intervalMs = DEFAULT_INTERVAL_MS;
  private lastCycleTime: number | null = null;
  private cycleHistory: CycleHistoryEntry[] = [];
  private activeHarvestJobs = 0;

  constructor() {
    this.loadState();
    this.resetDailyCountIfNeeded();
  }

  // ── Public API ──

  start() {
    if (this.intervalId) return;
    this.resetDailyCountIfNeeded();

    // Run first cycle after 5 seconds (let app settle)
    setTimeout(() => this.tick(), 5000);
    this.intervalId = setInterval(() => this.tick(), this.intervalMs);
    this.saveState();
    this.notify();
  }

  stop() {
    if (this.intervalId) {
      clearInterval(this.intervalId);
      this.intervalId = null;
    }
    if (this.abortController) {
      this.abortController.abort();
      this.abortController = null;
    }
    this.isCycleActive = false;
    this.saveState();
    this.notify();
  }

  isRunning(): boolean {
    return this.intervalId !== null;
  }

  getState(): AutoDaemonState {
    return {
      status: this.getStatus(),
      lastCycleTime: this.lastCycleTime,
      dailyGenerated: this.dailyGenerated,
      dailyLimit: this.dailyLimit,
      intervalMs: this.intervalMs,
      cycleHistory: this.cycleHistory.slice(-10),
      isCycleActive: this.isCycleActive,
    };
  }

  getStatus(): AutoDaemonStatus {
    if (this.intervalId) return 'running';
    return 'stopped';
  }

  setDailyLimit(limit: number) {
    this.dailyLimit = Math.max(10, Math.min(1000, limit));
    this.saveState();
    this.notify();
  }

  setInterval(ms: number) {
    this.intervalMs = Math.max(5 * 60 * 1000, ms); // Min 5 min
    if (this.intervalId) {
      clearInterval(this.intervalId);
      this.intervalId = setInterval(() => this.tick(), this.intervalMs);
    }
    this.saveState();
    this.notify();
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  subscribeToLogs(listener: (entry: HarvestLogEntry) => void): () => void {
    this.logListeners.add(listener);
    return () => this.logListeners.delete(listener);
  }

  // ── Cycle Logic ──

  private async tick() {
    if (this.isCycleActive) return;
    this.resetDailyCountIfNeeded();

    if (this.dailyGenerated >= this.dailyLimit) {
      this.emitLog('limit', 'Daily generation limit reached. Waiting for reset.', 'warning');
      return;
    }

    this.isCycleActive = true;
    this.abortController = new AbortController();
    this.notify();

    const cycleId = Date.now().toString(36);
    const cycleStart = new Date().toISOString();
    const errors: string[] = [];
    let sourcesScanned = 0;
    let eventsDetected = 0;
    let conceptsExtracted = 0;
    let mcqsGenerated = 0;
    let mcqsAccepted = 0;

    try {
      this.emitLog('cycle', `Starting autonomous harvest cycle #${cycleId}`, 'info');

      // Step 1: Scan all registered sources for new content
      this.emitLog('scan', 'Scanning registered exam sources...', 'info');
      const { events: newEvents, errors: scanErrors } = await ExamSourceMonitor.checkAllSources(
        (name, idx, total) => {
          this.emitLog('scan', `Checking ${name} (${idx + 1}/${total})...`, 'info');
        }
      );
      sourcesScanned = (await import('./ExamSourceRegistry')).ExamSourceRegistry.getAll
        ? (await (await import('./ExamSourceRegistry')).ExamSourceRegistry.getAll()).length
        : 0;
      eventsDetected = newEvents.length;

      for (const se of scanErrors) {
        errors.push(`${se.source}: ${se.error}`);
        this.emitLog('scan', `Error scanning ${se.source}: ${se.error}`, 'warning');
      }

      if (newEvents.length > 0) {
        this.emitLog('scan', `Detected ${newEvents.length} new events`, 'success');
      } else {
        this.emitLog('scan', 'No new events detected', 'info');
      }

      if (this.abortController?.signal.aborted) throw new Error('Aborted');

      // Step 2: Harvest content from new events
      const harvestedTexts: string[] = [];
      const processableEvents = newEvents.filter(
        e => e.event_type === 'past_paper' || e.event_type === 'syllabus'
      );

      for (const event of processableEvents.slice(0, 5)) { // Max 5 per cycle
        if (this.abortController?.signal.aborted) break;
        if (!event.document_url) continue;

        this.emitLog('harvest', `Harvesting: ${event.title}`, 'info');
        const harvested = await ContentHarvesterService.harvestFromUrl(event.document_url);

        if (harvested) {
          harvestedTexts.push(harvested.text);
          await ContentHarvesterService.markContentSeen(
            harvested.contentHash, harvested.sourceUrl, 0
          );
          this.emitLog('harvest', `Harvested ${harvested.text.length} chars from ${event.title}`, 'success');
        }
      }

      // Step 3: Also check pending unprocessed events
      const pendingEvents = await ExamSourceMonitor.getPendingEvents();
      const unprocessedDocEvents = pendingEvents.filter(
        e => !e.processed && e.document_url && 
        (e.event_type === 'past_paper' || e.event_type === 'syllabus')
      ).slice(0, 3);

      for (const event of unprocessedDocEvents) {
        if (this.abortController?.signal.aborted) break;
        if (!event.document_url) continue;

        const harvested = await ContentHarvesterService.harvestFromUrl(event.document_url);
        if (harvested) {
          harvestedTexts.push(harvested.text);
          await ContentHarvesterService.markContentSeen(
            harvested.contentHash, harvested.sourceUrl, 0
          );
          await ExamSourceMonitor.markProcessed(event.id);
        }
      }

      if (this.abortController?.signal.aborted) throw new Error('Aborted');

      // Step 4: Get active dataset
      const datasets = await StorageService.getDatasets();
      const activeDataset = datasets[0]; // Use first dataset
      if (!activeDataset) {
        this.emitLog('cycle', 'No dataset available. Skipping generation.', 'warning');
        throw new Error('No dataset');
      }

      // Step 5: Get undercovered topics
      const savedTopics = (await StorageService.getSetting('taxonomy_topics')) as TaxonomyTopic[] | undefined;
      let topics: TaxonomyTopic[] = [];
      if (savedTopics && savedTopics.length > 0) {
        const updated = await TopicHarvesterService.countCurrentMCQs(activeDataset.id, savedTopics);
        topics = TopicHarvesterService.getUndercoveredTopics(updated);
      }

      // Step 6: Generate MCQs if we have content
      const combinedText = harvestedTexts.join('\n\n');
      if (combinedText.length >= 50 && this.activeHarvestJobs < MAX_CONCURRENT_HARVEST) {
        this.activeHarvestJobs++;
        this.emitLog('generate', 'Starting MCQ generation from harvested content...', 'info');

        const remainingBudget = this.dailyLimit - this.dailyGenerated;
        const targetCount = Math.min(20, remainingBudget); // Generate up to 20 per cycle

        try {
          const concepts = extractConcepts(combinedText);
          conceptsExtracted = concepts.length;
          this.emitLog('concepts', `Extracted ${concepts.length} concept seeds`, 'success');

          if (concepts.length > 0) {
            const taxonomyConfig = (await StorageService.getSetting('taxonomy_config')) as string || '';
            const customDict = (await StorageService.getSetting('concept_dictionary')) as string || '';

            const result = await runHarvest(
              activeDataset.id,
              {
                targetCount,
                content: combinedText,
                topics: topics.length > 0 ? [topics[0]] : undefined,
                taxonomyConfig,
                customDictionary: customDict.split('\n').map(s => s.trim()).filter(Boolean),
              },
              undefined,
              (entry) => this.emitLog(entry.step, entry.message, entry.type),
              this.abortController?.signal,
            );

            mcqsGenerated = result.generated;
            mcqsAccepted = result.accepted;
            this.dailyGenerated += result.accepted;

            this.emitLog('generate', `Generated ${result.generated}, accepted ${result.accepted}`, 'success');
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          errors.push(`Generation: ${msg}`);
          this.emitLog('generate', `Generation error: ${msg}`, 'error');
        } finally {
          this.activeHarvestJobs--;
        }
      } else if (combinedText.length < 50) {
        this.emitLog('cycle', 'No harvestable content found this cycle', 'info');
      }

    } catch (err) {
      if (!(err instanceof Error && err.message === 'Aborted')) {
        const msg = err instanceof Error ? err.message : String(err);
        errors.push(msg);
        this.emitLog('cycle', `Cycle error: ${msg}`, 'error');
      }
    } finally {
      this.isCycleActive = false;
      this.lastCycleTime = Date.now();

      const entry: CycleHistoryEntry = {
        id: cycleId,
        startedAt: cycleStart,
        completedAt: new Date().toISOString(),
        sourcesScanned,
        eventsDetected,
        conceptsExtracted,
        mcqsGenerated,
        mcqsAccepted,
        errors,
      };
      this.cycleHistory.push(entry);
      if (this.cycleHistory.length > 20) this.cycleHistory.splice(0, this.cycleHistory.length - 20);

      this.saveState();
      this.notify();
      this.emitLog('cycle', `Cycle #${cycleId} complete. Accepted: ${mcqsAccepted}`, 'success');
    }
  }

  // ── Helpers ──

  private emitLog(step: string, message: string, type: HarvestLogEntry['type'] = 'info') {
    const entry: HarvestLogEntry = { timestamp: new Date().toISOString(), step, message, type };
    this.logListeners.forEach(l => l(entry));
  }

  private notify() {
    this.listeners.forEach(l => l());
  }

  private resetDailyCountIfNeeded() {
    const lastReset = localStorage.getItem('auto_harvest_daily_reset');
    const today = new Date().toDateString();
    if (lastReset !== today) {
      this.dailyGenerated = 0;
      localStorage.setItem('auto_harvest_daily_reset', today);
    }
  }

  private saveState() {
    const state = {
      dailyGenerated: this.dailyGenerated,
      dailyLimit: this.dailyLimit,
      intervalMs: this.intervalMs,
      lastCycleTime: this.lastCycleTime,
      cycleHistory: this.cycleHistory.slice(-10),
    };
    localStorage.setItem(STATE_KEY, JSON.stringify(state));
  }

  private loadState() {
    try {
      const raw = localStorage.getItem(STATE_KEY);
      if (!raw) return;
      const state = JSON.parse(raw);
      this.dailyGenerated = state.dailyGenerated || 0;
      this.dailyLimit = state.dailyLimit || DEFAULT_DAILY_LIMIT;
      this.intervalMs = state.intervalMs || DEFAULT_INTERVAL_MS;
      this.lastCycleTime = state.lastCycleTime || null;
      this.cycleHistory = state.cycleHistory || [];
    } catch { /* ignore */ }
  }
}

// ── Singleton ──
export const AutoHarvestDaemon = new AutoHarvestDaemonInstance();
