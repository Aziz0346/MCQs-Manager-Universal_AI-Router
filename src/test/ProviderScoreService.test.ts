import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AIJob, AIJobFeedback } from '@/lib/types';

const getAIJobsMock = vi.fn<() => Promise<AIJob[]>>();
const getAllFeedbackMock = vi.fn<() => Promise<AIJobFeedback[]>>();
const getProvidersMock = vi.fn<() => Promise<Array<{ id: string }>>>();

vi.mock('@/services/StorageService', () => ({
  StorageService: {
    getAIJobs: getAIJobsMock,
    getAllAIJobFeedback: getAllFeedbackMock,
    getProviderInstances: getProvidersMock,
  },
}));

import { ProviderScoreService } from '@/services/ProviderScoreService';

function makeJob(index: number, providerId: string, status: 'completed' | 'failed'): AIJob {
  return {
    id: `job-${providerId}-${index}`,
    provider_instance_id: providerId,
    task_type: 'simplify',
    status,
    created_at: new Date(2024, 0, 1, 0, index, 0).toISOString(),
  };
}

describe('ProviderScoreService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    ProviderScoreService.clearCache();
  });

  it('uses cache for repeated getProviderScore calls', async () => {
    getAIJobsMock.mockResolvedValue([makeJob(1, 'provider-1', 'completed')]);
    getAllFeedbackMock.mockResolvedValue([]);

    const first = await ProviderScoreService.getProviderScore('provider-1');
    const second = await ProviderScoreService.getProviderScore('provider-1');

    expect(first).toBe(second);
    expect(getAIJobsMock).toHaveBeenCalledTimes(1);
    expect(getAllFeedbackMock).toHaveBeenCalledTimes(1);
  });

  it('uses only the latest 100 jobs in rolling-window scoring', async () => {
    const failedOld = Array.from({ length: 20 }, (_, i) => makeJob(i, 'provider-rolling', 'failed'));
    const completedRecent = Array.from({ length: 100 }, (_, i) => makeJob(i + 20, 'provider-rolling', 'completed'));

    getAIJobsMock.mockResolvedValue([...failedOld, ...completedRecent]);
    getAllFeedbackMock.mockResolvedValue([]);

    const score = await ProviderScoreService.recomputeProviderScore('provider-rolling');
    expect(score).toBeCloseTo(0.58, 5);
  });
});
