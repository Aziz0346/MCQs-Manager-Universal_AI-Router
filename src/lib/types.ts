export type Difficulty = 'easy' | 'medium' | 'hard';
export type QuestionStatus = 'complete' | 'incomplete' | 'flagged';
export type ActionType = 'import' | 'edit' | 'delete' | 'bulk_action';

export type IntegrityFlag =
  | 'empty_stem'
  | 'missing_answer'
  | 'missing_explanation'
  | 'missing_options'
  | 'duplicate_options'
  | 'duplicate_question'
  | 'invalid_answer_mapping'
  | 'short_explanation'
  | 'near_duplicate_question'
  | 'duplicate_options_detected'
  | 'needs_expansion';

export interface Dataset {
  id: string;
  name: string;
  created_at: string;
  health_score: number;
  validation_version?: string;
  summary?: DatasetSummary;
}

export interface DatasetSummary {
  total_questions: number;
  complete_count: number;
  flagged_count: number;
  incomplete_count: number;
  duplicate_count: number;
  near_duplicate_count: number;
  last_integrity_scan_at: string;
}

export interface Question {
  id: string;
  dataset_id: string;
  question: string;
  option_a: string;
  option_b: string;
  option_c: string;
  option_d: string;
  correct_option: string;
  explanation: string;
  subject: string;
  topic: string;
  topics: string[];
  category: string;
  categories: string[];
  paper_info: string;
  source_subject: string;
  difficulty: Difficulty;
  tags: string[];
  status: QuestionStatus;
  integrity_score: number;
  raw_block_text: string;
  source_line_start: number;
  source_line_end: number;
  parser_version: string;
  source_file: string;
  created_at: string;
  updated_at: string;
  question_hash?: string;
  stem_hash?: string;
  options_hash?: string;
  duplicate_group_id?: string;
  integrity_flags?: IntegrityFlag[];
  needs_recalc?: boolean;
  near_duplicate_score?: number;
  exam_usage_count?: number;
  last_used_in_exam?: string;
  categorization_confidence?: number;
  classification_method?: 'taxonomy_match' | 'ml_classification' | 'manual' | 'concept_generation';
  source_type?: 'import' | 'concept_generation' | 'manual' | 'exam_targeted';
  generation_method?: string;
  exam_association?: string;
  question_type?: 'definition' | 'mechanism' | 'comparison' | 'application' | 'scenario';
  concept_id?: string;
}

export type TaxonomyTopicPriority = 'high' | 'medium' | 'low';
export type TaxonomyTopicStatus = 'active' | 'complete' | 'paused';

export interface TaxonomyTopic {
  id: string;
  subject: string;
  category: string;
  topic: string;
  target_mcq_count: number;
  current_mcq_count: number;
  priority: TaxonomyTopicPriority;
  status: TaxonomyTopicStatus;
  keywords: string[];
}

export interface HarvestLog {
  id: string;
  dataset_id: string;
  topic_id: string;
  concept_count: number;
  generated_count: number;
  accepted_count: number;
  duplicates_rejected: number;
  quality_rejected: number;
  ai_tokens_used: number;
  timestamp: string;
}

export interface QuestionSummary {
  id: string;
  dataset_id: string;
  question: string;
  subject: string;
  topic: string;
  topics?: string[];
  category?: string;
  categories?: string[];
  paper_info?: string;
  source_subject?: string;
  difficulty: Difficulty;
  status: QuestionStatus;
  integrity_score: number;
  updated_at: string;
  created_at: string;
  source_file: string;
  correct_option: string;
  tags: string[];
  stem_hash?: string;
  integrity_flags?: IntegrityFlag[];
  duplicate_group_id?: string;
  near_duplicate_score?: number;
  exam_usage_count?: number;
  categorization_confidence?: number;
  classification_method?: 'taxonomy_match' | 'ml_classification' | 'manual' | 'concept_generation';
  source_type?: 'import' | 'concept_generation' | 'manual' | 'exam_targeted';
  generation_method?: string;
}

export interface ImportLog {
  id: string;
  dataset_id: string;
  file_name: string;
  format: string;
  total_detected: number;
  flagged_count: number;
  duplicate_count: number;
  confidence_score: number;
  raw_content: string;
  extraction_engine?: string;
  timestamp: string;
  file_health_score?: number;
  file_duplicate_count?: number;
}

export interface ActivityLog {
  id: string;
  dataset_id: string;
  action_type: ActionType;
  entity_id: string;
  description: string;
  timestamp: string;
}

export interface IntegrityIssue {
  type: 'empty_stem' | 'missing_answer' | 'missing_explanation' | 'missing_options' | 'duplicate_options' | 'duplicate_question' | 'invalid_answer_mapping' | 'short_explanation';
  label: string;
  deduction: number;
}

export interface ParseResult {
  questions: Partial<Question>[];
  totalDetected: number;
  completeCount: number;
  incompleteCount: number;
  flaggedCount: number;
  duplicateCount: number;
  confidenceScore: number;
  issues: ParseIssue[];
}

export type ParseIssueCategory = 'parse' | 'integrity';

export type BackgroundTaskType =
  | 'similarity_scan'
  | 'similarity'
  | 'dataset_intelligence'
  | 'dataset_analysis'
  | 'bulk_ai_transform'
  | 'bulk_ai'
  | 'budget_forecast';

export type BackgroundTaskStatus =
  | 'pending'
  | 'queued'
  | 'running'
  | 'completed'
  | 'failed'
  | 'cancelled';

export interface DatasetSnapshot {
  id: string;
  dataset_id: string;
  version_number: number;
  question_count: number;
  snapshot_data: string;
  content_hash?: string;
  created_by: string;
  created_at: number;
}

export interface BackgroundTask {
  id: string;
  type: BackgroundTaskType;
  status: BackgroundTaskStatus;
  payload: Record<string, unknown>;
  progress: number;
  attempts: number;
  max_attempts: number;
  error_message?: string;
  result?: unknown;
  cancel_requested: boolean;
  created_at: string;
  started_at?: string;
  completed_at?: string;
  updated_at: string;
}

export interface ParseIssue {
  lineStart: number;
  lineEnd: number;
  message: string;
  severity: 'error' | 'warning' | 'info';
  category: ParseIssueCategory;
}

export interface ExamConfig {
  dataset_id: string;
  question_count: number;
  subjects: string[];
  difficulties: Difficulty[];
  source_files: string[];
  exclude_duplicates: boolean;
  shuffle_options: boolean;
  shuffle_questions: boolean;
  timer_minutes: number;
  negative_marking: boolean;
}

export interface Exam {
  id: string;
  name: string;
  dataset_id: string;
  created_at: string;
  config_snapshot: ExamConfig;
  question_ids: string[];
  timer_minutes: number;
  negative_marking: boolean;
}

export interface ExamResult {
  id: string;
  exam_id: string;
  dataset_id: string;
  started_at: string;
  completed_at: string;
  answers: Record<string, string>;
  score: number;
  correct_count: number;
  incorrect_count: number;
  unanswered_count: number;
  accuracy_pct: number;
  negative_marks: number;
}

export type ContentArtifactType = 'blog' | 'notes' | 'article' | 'draft';
export type ContentArtifactSource = 'manual' | 'mcq' | 'imported' | 'ai';
export type AIPlatform = 'google' | 'groq' | 'huggingface' | 'openrouter' | 'vertex' | 'self_hosted' | 'cerebras' | 'cloudflare' | 'kaggle';

export type CloudJobType = 'pdf_extract' | 'image_extract' | 'bulk_transform' | 'paraphrase' | 'generate_explanation' | 'mcq_generate';
export type CloudJobStatus = 'queued' | 'processing' | 'completed' | 'failed';

export interface CloudJob {
  id: string;
  job_id: string;
  type: CloudJobType;
  status: CloudJobStatus;
  progress: number;
  created_at: string;
  updated_at: string;
  error: string | null;
  base_url: string;
  dataset_id: string;
  file_name: string;
}
export type AIRotationMode = 'failover' | 'round_robin';
export type AIJobStatus = 'pending' | 'running' | 'completed' | 'failed';
export type AIAutonomyMode = 'manual' | 'assisted' | 'autonomous';
export type AIRiskTolerance = 'conservative' | 'balanced' | 'aggressive';
export type RoutingTierUsed = 'speed' | 'free_brain' | 'extended_brain' | 'paid';
// (BackgroundTaskType and BackgroundTaskStatus defined above at lines 136-147)
export type AITaskType =
  | 'expand'
  | 'rewrite_academic'
  | 'simplify'
  | 'to_notes'
  | 'to_blog'
  | 'generate_mcqs'
  | 'improve_clarity'
  | 'refine_selection'
  | 'rewrite_full'
  | 'paraphrase_stem'
  | 'generate_explanation'
  | 'improve_options'
  | 'improve_mcq'
  | 'formatting'
  | 'summarize'
  | 'fix_grammar'
  | 'extract_keywords'
  | 'extract_mcqs_from_image'
  | 'fix_everything'
  | 'auto_categorize'
  | 'quick_classify'
  | 'harvest_mcqs'
  | 'mcq_paraphrase'
  | 'mcq_improve'
  | 'difficulty_classify'
  | 'concept_extract'
  | 'semantic_embedding'
  | 'duplicate_detection'
  | 'topic_tag';

export interface ContentArtifact {
  id: string;
  dataset_id?: string;
  title: string;
  type: ContentArtifactType;
  source: ContentArtifactSource;
  content_markdown: string;
  created_at: string;
  updated_at: string;
  current_version: number;
}

export interface ContentArtifactVersion {
  id: string;
  content_artifact_id: string;
  version_number: number;
  content_snapshot: string;
  created_at: string;
  created_by: 'manual' | 'ai';
}

export interface AIProviderInstance {
  id: string;
  platform: AIPlatform;
  model_name: string;
  priority: number;
  rotation_mode: AIRotationMode;
  active: boolean;
  experimental: boolean;
  consecutive_failures: number;
  gcp_project_id?: string;
  gcp_location?: string;
  config?: Record<string, unknown>;
  isEnabled?: boolean;
}

export interface AIProviderKey {
  id: string;
  provider_instance_id: string;
  api_key: string;
  tokens_used: number;
  error_count: number;
  last_used_at?: string;
  monthly_budget_limit?: number;
  active: boolean;
}


export interface AIJob {
  id: string;
  provider_instance_id: string;
  task_type: AITaskType;
  routing_tier_used?: RoutingTierUsed;
  provider_score_at_execution?: number;
  autonomy_mode?: AIAutonomyMode;
  content_artifact_id?: string;
  question_ids?: string[];
  tokens_estimated?: number;
  tokens_used?: number;
  estimated_cost?: number;
  // (duplicate fields removed — routing_tier_used, provider_score_at_execution, autonomy_mode defined above)
  status: AIJobStatus;
  error_message?: string;
  created_at: string;
  completed_at?: string;
}

export interface AIPromptAudit {
  id: string;
  job_id: string;
  provider_instance_id: string;
  task_type: AITaskType;
  prompt_length: number;
  token_estimate: number;
  created_at: number;
}

export interface AppSetting {
  key: string;
  value: unknown;
}

// ── Exam Intelligence types ──

export type ExamSourceParserType = 'generic' | 'fpsc' | 'ppsc' | 'nts';
export type ExamEventType = 'advertisement' | 'syllabus' | 'exam_schedule' | 'past_paper' | 'answer_key';

export interface ExamSource {
  id: string;
  name: string;
  base_url: string;
  advertisements_url?: string;
  syllabus_url?: string;
  past_papers_url?: string;
  parser_type: ExamSourceParserType;
  check_interval_hours: number;
  last_checked_at?: string;
  last_status?: 'ok' | 'error' | 'pending';
  last_error?: string;
  page_hashes?: Record<string, string>;
  allowed_domains: string[];
}

export interface ExamEvent {
  id: string;
  source_id: string;
  title: string;
  organization: string;
  event_type: ExamEventType;
  advertisement_date?: string;
  exam_date?: string;
  estimated_exam_date?: string;
  exam_subjects?: string[];
  syllabus_url?: string;
  document_url?: string;
  content_hash?: string;
  document_hash?: string;
  processed: boolean;
  processed_at?: string;
  created_at: string;
}

export interface ExamRadarQuery {
  organization: string;
  queries: string[];
  last_results_hash?: string;
}

export interface AIJobFeedback {
  id: string;
  job_id: string;
  provider_instance_id: string;
  task_type: AITaskType;
  rating: 1 | 2 | 3 | 4 | 5;
  was_edited: boolean;
  created_at: number;
}


// (BackgroundTask interface defined above at lines 149-163)

export interface OptimizationSuggestion {
  type: 'deduplicate' | 'improve_explanations' | 'rebalance_difficulty';
  severity: 'low' | 'medium' | 'high';
  estimatedImpact: number;
  description: string;
}

// GrowthForecast is defined in GrowthProjectionService.ts
