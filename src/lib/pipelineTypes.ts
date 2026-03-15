/**
 * Pipeline Processing Types
 * Separated to avoid circular dependencies between db.ts and PipelineJobService.ts
 */

export type PipelineTaskType = 'paraphrase' | 'improve' | 'generate_explanations' | 'correct_options' | 'exam_prep' | 'categorize';
export type PipelineJobStatus = 'queued' | 'processing' | 'paused' | 'completed' | 'failed';
export type PipelineBatchStatus = 'queued' | 'processing' | 'completed' | 'failed' | 'paused';

export type PipelineJobSource = 'local' | 'drive';

export interface PipelineJob {
  id: string;
  file_name: string;
  status: PipelineJobStatus;
  task_type: PipelineTaskType;
  total_mcqs: number;
  processed_mcqs: number;
  failed_mcqs: number;
  total_batches: number;
  completed_batches: number;
  failed_batch_ids: string[];
  created_at: string;
  started_at?: string;
  completed_at?: string;
  speed_mcqs_per_min: number;
  eta_seconds: number;
  error_log: string[];
  source: PipelineJobSource;
  drive_file_id?: string;
  taxonomy?: string;
}

export interface PipelineBatch {
  id: string;
  job_id: string;
  batch_index: number;
  mcq_ids: string[];
  status: PipelineBatchStatus;
  retries: number;
  error?: string;
  token_estimate: number;
}

export interface PipelineMCQ {
  id: string;
  job_id: string;
  batch_id: string;
  input: Record<string, unknown>;
  output: Record<string, unknown> | null;
  status: 'pending' | 'completed' | 'failed';
}
