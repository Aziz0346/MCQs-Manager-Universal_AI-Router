/**
 * PipelineDaemon — Singleton auto-detection watcher for Drive-based pipeline jobs.
 * 
 * - Polls Drive /input folder every 60 seconds
 * - Downloads new files, moves to /processing, creates pipeline jobs
 * - Listens for job completion to upload results back to Drive
 * - Backpressure: maxActiveJobs = 3
 * - Auto-starts on app load if Drive token exists
 */

import { DriveJobService, type DriveFileInfo } from './DriveJobService';
import { PipelineJobService, pipelineEvents, type PipelineJob } from './PipelineJobService';
import { NotificationService } from './NotificationService';

const POLL_INTERVAL_MS = 60_000;
const MAX_ACTIVE_JOBS = 3;
const PROCESSED_IDS_KEY = 'pipeline_daemon_processed_ids';
const TOKEN_KEY = 'pipeline_drive_token';
const DEFAULT_TASK_TYPE = 'improve' as const;

export type DaemonStatus = 'running' | 'idle' | 'disconnected';

export interface DaemonState {
  status: DaemonStatus;
  lastScanTime: number | null;
  activeJobCount: number;
  processedToday: number;
  totalMcqsProcessed: number;
}

class PipelineDaemonInstance {
  private intervalId: ReturnType<typeof setInterval> | null = null;
  private driveService: DriveJobService | null = null;
  private lastScanTime: number | null = null;
  private processedToday = 0;
  private totalMcqsProcessed = 0;
  private listeners: Set<() => void> = new Set();
  private jobCompleteUnsub: (() => void) | null = null;
  private jobErrorUnsub: (() => void) | null = null;

  // ── Public API ──

  start(token: string) {
    if (this.intervalId) return;
    this.driveService = new DriveJobService(token);
    localStorage.setItem(TOKEN_KEY, token);

    // Listen for job completion/failure to handle Drive uploads
    this.jobCompleteUnsub = pipelineEvents.on('job-complete', (e) => {
      this.handleJobComplete(e.jobId);
    });
    this.jobErrorUnsub = pipelineEvents.on('error', () => {
      // Errors are handled per-batch; job-level failure handled in job-complete
    });

    // Initial scan immediately
    this.tick();

    // Then poll every 60s
    this.intervalId = setInterval(() => this.tick(), POLL_INTERVAL_MS);
    this.notifyListeners();
  }

  stop() {
    if (this.intervalId) {
      clearInterval(this.intervalId);
      this.intervalId = null;
    }
    this.jobCompleteUnsub?.();
    this.jobErrorUnsub?.();
    this.jobCompleteUnsub = null;
    this.jobErrorUnsub = null;
    this.driveService = null;
    this.notifyListeners();
  }

  isRunning(): boolean {
    return this.intervalId !== null;
  }

  getState(): DaemonState {
    return {
      status: this.getStatus(),
      lastScanTime: this.lastScanTime,
      activeJobCount: this.getActiveJobCount(),
      processedToday: this.processedToday,
      totalMcqsProcessed: this.totalMcqsProcessed,
    };
  }

  getStatus(): DaemonStatus {
    if (this.intervalId) return 'running';
    const token = localStorage.getItem(TOKEN_KEY);
    if (token) return 'idle';
    return 'disconnected';
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /**
   * Try to auto-start if a token exists in localStorage.
   */
  tryAutoStart() {
    const token = localStorage.getItem(TOKEN_KEY);
    if (token && !this.intervalId) {
      this.start(token);
    }
  }

  disconnect() {
    this.stop();
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(PROCESSED_IDS_KEY);
    localStorage.removeItem('pipeline_drive_folder_ids');
    this.notifyListeners();
  }

  getToken(): string | null {
    return localStorage.getItem(TOKEN_KEY);
  }

  getDriveService(): DriveJobService | null {
    return this.driveService;
  }

  // ── Internal ──

  private notifyListeners() {
    this.listeners.forEach(l => l());
  }

  private getProcessedIds(): Set<string> {
    try {
      const raw = localStorage.getItem(PROCESSED_IDS_KEY);
      return raw ? new Set(JSON.parse(raw)) : new Set();
    } catch {
      return new Set();
    }
  }

  private addProcessedId(fileId: string) {
    const ids = this.getProcessedIds();
    ids.add(fileId);
    // Keep only last 500 to prevent unbounded growth
    const arr = Array.from(ids);
    if (arr.length > 500) arr.splice(0, arr.length - 500);
    localStorage.setItem(PROCESSED_IDS_KEY, JSON.stringify(arr));
  }

  private getActiveJobCount(): number {
    // Synchronous estimate — check via PipelineJobService
    return 0; // Will be updated async
  }

  private async getActiveJobCountAsync(): Promise<number> {
    const jobs = await PipelineJobService.getAllJobs();
    return jobs.filter(j => j.status === 'processing' || j.status === 'queued').length;
  }

  private async tick() {
    if (!this.driveService) return;

    try {
      this.lastScanTime = Date.now();
      this.notifyListeners();

      // Ensure folder structure
      await this.driveService.ensureFolderStructure();

      // Check backpressure
      const activeCount = await this.getActiveJobCountAsync();
      if (activeCount >= MAX_ACTIVE_JOBS) {
        console.log(`[PipelineDaemon] Backpressure: ${activeCount}/${MAX_ACTIVE_JOBS} active jobs, skipping scan`);
        return;
      }

      // Scan for new files
      const files = await this.driveService.scanInputFolder();
      const processedIds = this.getProcessedIds();
      const newFiles = files.filter(f => !processedIds.has(f.id));

      if (newFiles.length === 0) return;

      console.log(`[PipelineDaemon] Found ${newFiles.length} new file(s) in /input`);

      // Process up to (MAX_ACTIVE_JOBS - activeCount) files
      const slotsAvailable = MAX_ACTIVE_JOBS - activeCount;
      const filesToProcess = newFiles.slice(0, slotsAvailable);

      for (const file of filesToProcess) {
        await this.processNewFile(file);
      }
    } catch (err: any) {
      console.error('[PipelineDaemon] Scan error:', err);
      if (err.message && err.message.includes('DRIVE_AUTH_ERROR')) {
        NotificationService.error('Drive Connection Lost', 'Your Google Drive session expired. Please reconnect in Settings.');
        this.disconnect();
      }
    }
  }

  private async processNewFile(file: DriveFileInfo) {
    if (!this.driveService) return;

    try {
      console.log(`[PipelineDaemon] Processing: ${file.name}`);

      // 1. Download
      const mcqData = await this.driveService.downloadFile(file.id);

      // 2. Move to /processing
      await this.driveService.moveFileBetween(file.id, 'input', 'processing');

      // 3. Create pipeline job
      const jobId = await PipelineJobService.createJob(
        file.name,
        mcqData,
        DEFAULT_TASK_TYPE,
        'drive',
        file.id
      );

      // 4. Mark as processed
      this.addProcessedId(file.id);

      // 5. Start job
      await PipelineJobService.startJob(jobId);

      this.processedToday++;
      this.totalMcqsProcessed += mcqData.length;
      this.notifyListeners();

      console.log(`[PipelineDaemon] Job created: ${jobId} for ${file.name} (${mcqData.length} MCQs)`);
    } catch (err) {
      console.error(`[PipelineDaemon] Failed to process ${file.name}:`, err);
    }
  }

  private async handleJobComplete(jobId: string) {
    if (!this.driveService) return;

    try {
      const job = await PipelineJobService.getJob(jobId);
      if (!job || job.source !== 'drive' || !job.drive_file_id) return;

      const folders = this.driveService.getFolderIds();
      if (!folders) return;

      if (job.status === 'completed') {
        // Export results
        const results = await PipelineJobService.exportJobResults(jobId);

        // Upload to /completed
        await this.driveService.uploadResultToCompleted(job.file_name, results);

        // Move original to /completed
        try {
          await this.driveService.moveFile(job.drive_file_id, folders.processing, folders.completed);
        } catch {
          // File may already have been moved
        }

        console.log(`[PipelineDaemon] Results uploaded for ${job.file_name}`);
      } else if (job.status === 'failed') {
        // Upload error report
        const errorReport = await PipelineJobService.getErrorReport(jobId);
        await this.driveService.uploadErrorReport(job.file_name, {
          job_id: jobId,
          file_name: job.file_name,
          total_mcqs: job.total_mcqs,
          processed_mcqs: job.processed_mcqs,
          failed_mcqs: job.failed_mcqs,
          errors: errorReport,
        });

        // Move original to /failed
        try {
          await this.driveService.moveFile(job.drive_file_id, folders.processing, folders.failed);
        } catch {
          // File may already have been moved
        }

        console.log(`[PipelineDaemon] Error report uploaded for ${job.file_name}`);
      }

      this.notifyListeners();
    } catch (err) {
      console.error(`[PipelineDaemon] Post-job handling error for ${jobId}:`, err);
    }
  }
}

// ── Singleton ──
export const PipelineDaemon = new PipelineDaemonInstance();
