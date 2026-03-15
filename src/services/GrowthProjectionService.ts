import { StorageService } from './StorageService';

export interface GrowthForecast {
  windowDays: number;
  observed: {
    questionsAdded: number;
    tokensUsed: number;
    storageGrowthKB: number;
  };
  projectedNext30Days: {
    questions: number;
    tokenUsage: number;
    storageKB: number;
  };
  dailyAverages: {
    questionsAdded: number;
    tokensUsed: number;
    storageGrowthKB: number;
  };
}

function toIsoDaysAgo(daysAgo: number): string {
  return new Date(Date.now() - daysAgo * 24 * 60 * 60 * 1000).toISOString();
}

function estimateArtifactSizeKB(content: string): number {
  return new Blob([content]).size / 1024;
}

export async function getGrowthForecast(datasetId?: string): Promise<GrowthForecast> {
  const windowDays = 30;
  const rangeStart = toIsoDaysAgo(windowDays);
  const rangeEnd = new Date().toISOString();

  const [questions, artifacts, aiJobs] = await Promise.all([
    datasetId
      ? StorageService.getQuestionsCreatedSince(rangeStart).then(qs => qs.filter(q => (q as any).dataset_id === datasetId))
      : StorageService.getQuestionsCreatedSince(rangeStart),
    StorageService.getArtifactsCreatedSince(rangeStart),
    StorageService.getAIJobsCreatedSince(rangeStart),
  ]);

  const questionsAdded = questions.length;
  const tokensUsed = aiJobs.reduce((sum, job) => sum + (job.tokens_used || 0), 0);
  const storageGrowthKB = artifacts.reduce((sum, artifact) => sum + estimateArtifactSizeKB(artifact.content_markdown || ''), 0);

  const dailyAverages = {
    questionsAdded: questionsAdded / windowDays,
    tokensUsed: tokensUsed / windowDays,
    storageGrowthKB: storageGrowthKB / windowDays,
  };

  return {
    windowDays,
    observed: {
      questionsAdded,
      tokensUsed,
      storageGrowthKB: Math.round(storageGrowthKB),
    },
    projectedNext30Days: {
      questions: Math.round(dailyAverages.questionsAdded * 30),
      tokenUsage: Math.round(dailyAverages.tokensUsed * 30),
      storageKB: Math.round(dailyAverages.storageGrowthKB * 30),
    },
    dailyAverages,
  };
}
