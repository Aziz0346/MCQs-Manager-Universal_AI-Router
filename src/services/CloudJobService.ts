import { getDB } from '@/lib/db';
import type { CloudJob, CloudJobType, CloudJobStatus } from '@/lib/types';
import { v4 as uuid } from 'uuid';

export interface CloudJobSubmitResult {
  job_id: string;
  status: CloudJobStatus;
}

export interface CloudJobStatusResult {
  job_id: string;
  status: CloudJobStatus;
  progress: number;
  error: string | null;
}

export interface CloudJobResultData {
  questions: Array<Record<string, unknown>>;
}

export const CloudJobService = {
  async submitJob(
    file: File,
    taskType: CloudJobType,
    baseUrl: string,
    apiKey: string,
    datasetId: string,
  ): Promise<CloudJob> {
    const formData = new FormData();
    formData.append('file', file);
    formData.append('task_type', taskType);

    const response = await fetch(`${baseUrl.replace(/\/+$/, '')}/jobs`, {
      method: 'POST',
      headers: { 'X-API-Key': apiKey },
      body: formData,
    });

    if (!response.ok) {
      const text = await response.text();
      throw new Error(`Cloud submission failed (${response.status}): ${text.slice(0, 200)}`);
    }

    const data: CloudJobSubmitResult = await response.json();

    const job: CloudJob = {
      id: uuid(),
      job_id: data.job_id,
      type: taskType,
      status: data.status || 'queued',
      progress: 0,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      error: null,
      base_url: baseUrl,
      dataset_id: datasetId,
      file_name: file.name,
    };

    const db = await getDB();
    await db.put('cloudJobs', job);
    return job;
  },

  async pollJobStatus(jobId: string, baseUrl: string, apiKey: string): Promise<CloudJobStatusResult> {
    const response = await fetch(`${baseUrl.replace(/\/+$/, '')}/jobs/${jobId}`, {
      headers: { 'X-API-Key': apiKey },
    });

    if (!response.ok) {
      throw new Error(`Status check failed (${response.status})`);
    }

    return response.json();
  },

  async downloadResult(jobId: string, baseUrl: string, apiKey: string): Promise<CloudJobResultData> {
    const response = await fetch(`${baseUrl.replace(/\/+$/, '')}/jobs/${jobId}/result`, {
      headers: { 'X-API-Key': apiKey },
    });

    if (!response.ok) {
      throw new Error(`Result download failed (${response.status})`);
    }

    return response.json();
  },

  async retryJob(jobId: string, baseUrl: string, apiKey: string): Promise<CloudJobSubmitResult> {
    const response = await fetch(`${baseUrl.replace(/\/+$/, '')}/jobs/${jobId}/retry`, {
      method: 'POST',
      headers: { 'X-API-Key': apiKey },
    });

    if (!response.ok) {
      throw new Error(`Retry failed (${response.status})`);
    }

    return response.json();
  },

  async getLocalJobs(): Promise<CloudJob[]> {
    const db = await getDB();
    return db.getAll('cloudJobs');
  },

  async updateLocalJob(id: string, updates: Partial<CloudJob>): Promise<void> {
    const db = await getDB();
    const existing = await db.get('cloudJobs', id);
    if (existing) {
      await db.put('cloudJobs', { ...existing, ...updates, updated_at: new Date().toISOString() });
    }
  },

  async deleteLocalJob(id: string): Promise<void> {
    const db = await getDB();
    await db.delete('cloudJobs', id);
  },

  async submitTextJob(
    text: string,
    taskType: CloudJobType,
    baseUrl: string,
    apiKey: string,
    datasetId: string,
    label: string = 'text-submission',
  ): Promise<CloudJob> {
    const response = await fetch(`${baseUrl.replace(/\/+$/, '')}/jobs`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-API-Key': apiKey,
      },
      body: JSON.stringify({ task_type: taskType, payload: text }),
    });

    if (!response.ok) {
      const errText = await response.text();
      throw new Error(`Cloud submission failed (${response.status}): ${errText.slice(0, 200)}`);
    }

    const data: CloudJobSubmitResult = await response.json();

    const job: CloudJob = {
      id: uuid(),
      job_id: data.job_id,
      type: taskType,
      status: data.status || 'queued',
      progress: 0,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      error: null,
      base_url: baseUrl,
      dataset_id: datasetId,
      file_name: label,
    };

    const db = await getDB();
    await db.put('cloudJobs', job);
    return job;
  },

  async testConnection(baseUrl: string, apiKey: string): Promise<boolean> {
    try {
      const response = await fetch(`${baseUrl.replace(/\/+$/, '')}/health`, {
        headers: { 'X-API-Key': apiKey },
        signal: AbortSignal.timeout(10000),
      });
      return response.ok;
    } catch {
      return false;
    }
  },
};
