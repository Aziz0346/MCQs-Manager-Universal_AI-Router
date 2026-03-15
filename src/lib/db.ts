import { openDB, type IDBPDatabase, type DBSchema } from 'idb';
import type {
  Dataset, Question, ImportLog, ActivityLog, Exam, ExamResult,
  ContentArtifact, ContentArtifactVersion,
  AIProviderInstance, AIProviderKey, AIJob, AppSetting, AIJobFeedback,
  BackgroundTask, CloudJob, ExamSource, ExamEvent,
} from './types';
import type { PipelineJob, PipelineBatch, PipelineMCQ } from './pipelineTypes';

if (typeof window !== 'undefined' && typeof IDBObjectStore !== 'undefined') {
  const originalPut = IDBObjectStore.prototype.put;
  IDBObjectStore.prototype.put = function(value: unknown, key?: IDBValidKey) {
    if (!this.name.startsWith('activityLogs')) window.dispatchEvent(new Event('db-change'));
    return originalPut.call(this, value, key);
  };

  const originalDelete = IDBObjectStore.prototype.delete;
  IDBObjectStore.prototype.delete = function(key: IDBValidKey | IDBKeyRange) {
    if (!this.name.startsWith('activityLogs')) window.dispatchEvent(new Event('db-change'));
    return originalDelete.call(this, key);
  };

  const originalClear = IDBObjectStore.prototype.clear;
  IDBObjectStore.prototype.clear = function() {
    if (!this.name.startsWith('activityLogs')) window.dispatchEvent(new Event('db-change'));
    return originalClear.call(this);
  };

  const originalAdd = IDBObjectStore.prototype.add;
  IDBObjectStore.prototype.add = function(value: unknown, key?: IDBValidKey) {
    if (!this.name.startsWith('activityLogs')) window.dispatchEvent(new Event('db-change'));
    return originalAdd.call(this, value, key);
  };
}

interface MCQsMindSchema extends DBSchema {
  datasets: {
    key: string;
    value: Dataset;
    indexes: {
      'by-name': string;
      'by-created': string;
    };
  };
  questions: {
    key: string;
    value: Question;
    indexes: {
      'by-dataset': string;
      'by-dataset-status': [string, string];
      'by-dataset-score': [string, number];
      'by-dataset-updated': [string, string];
      'by-dataset-difficulty': [string, string];
      'by-dataset-stemhash': [string, string];
    };
  };
  importLogs: {
    key: string;
    value: ImportLog;
    indexes: {
      'by-dataset': string;
    };
  };
  activityLogs: {
    key: string;
    value: ActivityLog;
    indexes: {
      'by-dataset': string;
    };
  };
  exams: {
    key: string;
    value: Exam;
    indexes: {
      'by-dataset': string;
    };
  };
  examResults: {
    key: string;
    value: ExamResult;
    indexes: {
      'by-exam': string;
      'by-dataset': string;
    };
  };
  contentArtifacts: {
    key: string;
    value: ContentArtifact;
    indexes: {
      'by-dataset': string;
      'by-type': string;
      'by-updated': string;
    };
  };
  contentArtifactVersions: {
    key: string;
    value: ContentArtifactVersion;
    indexes: {
      'by-artifact': string;
      'by-artifact-version': [string, number];
    };
  };
  aiProviderInstances: {
    key: string;
    value: AIProviderInstance;
    indexes: {
      'by-platform': string;
      'by-priority': number;
    };
  };
  aiProviderKeys: {
    key: string;
    value: AIProviderKey;
    indexes: {
      'by-provider-instance': string;
    };
  };
  aiJobs: {
    key: string;
    value: AIJob;
    indexes: {
      'by-status': string;
      'by-artifact': string;
      'by-created': string;
    };
  };
  appSettings: {
    key: string;
    value: AppSetting;
  };
  aiJobFeedback: {
    key: string;
    value: AIJobFeedback;
    indexes: {
      'by-provider': string;
      'by-task': string;
      'by-job': string;
    };
  };
  backgroundTasks: {
    key: string;
    value: BackgroundTask;
    indexes: {
      'by-status': string;
      'by-created': string;
      'by-type': string;
    };
  };
  cloudJobs: {
    key: string;
    value: CloudJob;
    indexes: {
      'by-status': string;
      'by-dataset': string;
    };
  };
  examSources: {
    key: string;
    value: ExamSource;
    indexes: {
      'by-name': string;
    };
  };
  examEvents: {
    key: string;
    value: ExamEvent;
    indexes: {
      'by-source': string;
      'by-type': string;
      'by-created': string;
      'by-processed': string;
    };
  };
  pipeline_jobs: {
    key: string;
    value: PipelineJob;
    indexes: {
      'by-status': string;
      'by-created': string;
    };
  };
  pipeline_batches: {
    key: string;
    value: PipelineBatch;
    indexes: {
      'by-job': string;
      'by-status': string;
      'by-job-status': [string, string];
    };
  };
  pipeline_mcqs: {
    key: string;
    value: PipelineMCQ;
    indexes: {
      'by-job': string;
      'by-batch': string;
    };
  };
  harvest_content: {
    key: string;
    value: {
      hash: string;
      source_url: string;
      harvested_at: string;
      concepts_extracted: number;
    };
    indexes: {
      'by-source': string;
      'by-date': string;
    };
  };
  aiMetrics: {
    key: string;
    value: any; // Using any for now to avoid circular import if needed, or I'll define types here
    indexes: {
      'by-timestamp': string;
      'by-model': string;
    };
  };
  ai_task_queue: {
    key: string;
    value: any;
    indexes: {
      'by-status': string;
      'by-priority': number;
      'by-created': string;
    };
  };
}

let dbInstance: IDBPDatabase<MCQsMindSchema> | null = null;

export async function getDB(): Promise<IDBPDatabase<MCQsMindSchema>> {
  if (dbInstance) return dbInstance;

  dbInstance = await openDB<MCQsMindSchema>('MCQsMindDB', 10, {
    upgrade(db, oldVersion) {
      if (oldVersion < 1) {
        const dsStore = db.createObjectStore('datasets', { keyPath: 'id' });
        dsStore.createIndex('by-name', 'name');
        dsStore.createIndex('by-created', 'created_at');

        const qStore = db.createObjectStore('questions', { keyPath: 'id' });
        qStore.createIndex('by-dataset', 'dataset_id');
        qStore.createIndex('by-dataset-status', ['dataset_id', 'status']);
        qStore.createIndex('by-dataset-score', ['dataset_id', 'integrity_score']);
        qStore.createIndex('by-dataset-updated', ['dataset_id', 'updated_at']);
        qStore.createIndex('by-dataset-difficulty', ['dataset_id', 'difficulty']);
        qStore.createIndex('by-dataset-stemhash', ['dataset_id', 'stem_hash']);

        const ilStore = db.createObjectStore('importLogs', { keyPath: 'id' });
        ilStore.createIndex('by-dataset', 'dataset_id');

        const alStore = db.createObjectStore('activityLogs', { keyPath: 'id' });
        alStore.createIndex('by-dataset', 'dataset_id');

        const exStore = db.createObjectStore('exams', { keyPath: 'id' });
        exStore.createIndex('by-dataset', 'dataset_id');

        const erStore = db.createObjectStore('examResults', { keyPath: 'id' });
        erStore.createIndex('by-exam', 'exam_id');
        erStore.createIndex('by-dataset', 'dataset_id');
      }

      if (oldVersion >= 1 && oldVersion < 2) {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const qTx = (db as any).transaction.objectStore('questions');
        if (!qTx.indexNames.contains('by-dataset-stemhash')) {
          qTx.createIndex('by-dataset-stemhash', ['dataset_id', 'stem_hash']);
        }

        if (!db.objectStoreNames.contains('exams')) {
          const exStore = db.createObjectStore('exams', { keyPath: 'id' });
          exStore.createIndex('by-dataset', 'dataset_id');
        }
        if (!db.objectStoreNames.contains('examResults')) {
          const erStore = db.createObjectStore('examResults', { keyPath: 'id' });
          erStore.createIndex('by-exam', 'exam_id');
          erStore.createIndex('by-dataset', 'dataset_id');
        }
      }

      if (oldVersion < 3) {
        if (!db.objectStoreNames.contains('contentArtifacts')) {
          const caStore = db.createObjectStore('contentArtifacts', { keyPath: 'id' });
          caStore.createIndex('by-dataset', 'dataset_id');
          caStore.createIndex('by-type', 'type');
          caStore.createIndex('by-updated', 'updated_at');
        }

        if (!db.objectStoreNames.contains('contentArtifactVersions')) {
          const cavStore = db.createObjectStore('contentArtifactVersions', { keyPath: 'id' });
          cavStore.createIndex('by-artifact', 'content_artifact_id');
          cavStore.createIndex('by-artifact-version', ['content_artifact_id', 'version_number']);
        }

        if (!db.objectStoreNames.contains('aiProviderInstances')) {
          const apiStore = db.createObjectStore('aiProviderInstances', { keyPath: 'id' });
          apiStore.createIndex('by-platform', 'platform');
          apiStore.createIndex('by-priority', 'priority');
        }

        if (!db.objectStoreNames.contains('aiProviderKeys')) {
          const apkStore = db.createObjectStore('aiProviderKeys', { keyPath: 'id' });
          apkStore.createIndex('by-provider-instance', 'provider_instance_id');
        }

        if (!db.objectStoreNames.contains('aiJobs')) {
          const ajStore = db.createObjectStore('aiJobs', { keyPath: 'id' });
          ajStore.createIndex('by-status', 'status');
          ajStore.createIndex('by-artifact', 'content_artifact_id');
          ajStore.createIndex('by-created', 'created_at');
        }

        if (!db.objectStoreNames.contains('appSettings')) {
          db.createObjectStore('appSettings', { keyPath: 'key' });
        }
      }

      if (oldVersion < 4) {
        if (!db.objectStoreNames.contains('aiJobFeedback')) {
          const fbStore = db.createObjectStore('aiJobFeedback', { keyPath: 'id' });
          fbStore.createIndex('by-provider', 'provider_instance_id');
          fbStore.createIndex('by-task', 'task_type');
          fbStore.createIndex('by-job', 'job_id');
        }
      }

      // Version 5: background task queue store
      if (oldVersion < 5) {
        if (!db.objectStoreNames.contains('backgroundTasks')) {
          const btStore = db.createObjectStore('backgroundTasks', { keyPath: 'id' });
          btStore.createIndex('by-status', 'status');
          btStore.createIndex('by-created', 'created_at');
          btStore.createIndex('by-type', 'type');
        }
      }

      // Version 6: cloud GPU jobs store
      if (oldVersion < 6) {
        if (!db.objectStoreNames.contains('cloudJobs')) {
          const cjStore = db.createObjectStore('cloudJobs', { keyPath: 'id' });
          cjStore.createIndex('by-status', 'status');
          cjStore.createIndex('by-dataset', 'dataset_id');
        }
      }

      // Version 7: Exam Intelligence stores
      if (oldVersion < 7) {
        if (!db.objectStoreNames.contains('examSources')) {
          const esStore = db.createObjectStore('examSources', { keyPath: 'id' });
          esStore.createIndex('by-name', 'name');
        }
        if (!db.objectStoreNames.contains('examEvents')) {
          const eeStore = db.createObjectStore('examEvents', { keyPath: 'id' });
          eeStore.createIndex('by-source', 'source_id');
          eeStore.createIndex('by-type', 'event_type');
          eeStore.createIndex('by-created', 'created_at');
          eeStore.createIndex('by-processed', 'processed');
        }
      }

      // Version 8: Pipeline processing stores
      if (oldVersion < 8) {
        if (!db.objectStoreNames.contains('pipeline_jobs')) {
          const pjStore = db.createObjectStore('pipeline_jobs', { keyPath: 'id' });
          pjStore.createIndex('by-status', 'status');
          pjStore.createIndex('by-created', 'created_at');
        }
        if (!db.objectStoreNames.contains('pipeline_batches')) {
          const pbStore = db.createObjectStore('pipeline_batches', { keyPath: 'id' });
          pbStore.createIndex('by-job', 'job_id');
          pbStore.createIndex('by-status', 'status');
          pbStore.createIndex('by-job-status', ['job_id', 'status']);
        }
        if (!db.objectStoreNames.contains('pipeline_mcqs')) {
          const pmStore = db.createObjectStore('pipeline_mcqs', { keyPath: 'id' });
          pmStore.createIndex('by-job', 'job_id');
          pmStore.createIndex('by-batch', 'batch_id');
        }
      }

      // Version 9: Harvest content deduplication store
      if (oldVersion < 9) {
        if (!db.objectStoreNames.contains('harvest_content')) {
          const hcStore = db.createObjectStore('harvest_content', { keyPath: 'hash' });
          hcStore.createIndex('by-source', 'source_url');
          hcStore.createIndex('by-date', 'harvested_at');
        }
      }

      // Version 10: AI Router metrics and task queue
      if (oldVersion < 10) {
        if (!db.objectStoreNames.contains('aiMetrics')) {
          const amStore = db.createObjectStore('aiMetrics', { keyPath: 'id' });
          amStore.createIndex('by-timestamp', 'timestamp');
          amStore.createIndex('by-model', 'model');
        }
        if (!db.objectStoreNames.contains('ai_task_queue')) {
          const atqStore = db.createObjectStore('ai_task_queue', { keyPath: 'id' });
          atqStore.createIndex('by-status', 'status');
          atqStore.createIndex('by-priority', 'priority');
          atqStore.createIndex('by-created', 'created_at');
        }
      }
    },
  });

  return dbInstance;
}
