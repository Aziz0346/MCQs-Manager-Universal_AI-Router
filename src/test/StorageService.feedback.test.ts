import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { AIJobFeedback } from '@/lib/types';

const addMock = vi.fn<() => Promise<void>>();
const getDBMock = vi.fn(async () => ({
  add: addMock,
}));

vi.mock('@/lib/db', () => ({
  getDB: getDBMock,
}));

import { StorageService } from '@/services/StorageService';
import { ProviderScoreService } from '@/services/ProviderScoreService';

describe('StorageService.createAIJobFeedback', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('recomputes the affected provider score after feedback insert', async () => {
    const recomputeSpy = vi.spyOn(ProviderScoreService, 'recomputeProviderScore').mockResolvedValue(0.5);

    const feedback: AIJobFeedback = {
      id: 'feedback-1',
      job_id: 'job-1',
      provider_instance_id: 'provider-1',
      task_type: 'simplify',
      rating: 4,
      was_edited: false,
      created_at: Date.now(),
    };

    await StorageService.createAIJobFeedback(feedback);

    expect(addMock).toHaveBeenCalledWith('aiJobFeedback', feedback);
    expect(recomputeSpy).toHaveBeenCalledWith('provider-1');
  });
});
