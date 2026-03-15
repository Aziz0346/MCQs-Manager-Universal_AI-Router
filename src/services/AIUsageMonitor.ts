import type { AIProviderName, AIProviderResult } from './providers/types';

interface ProviderStats {
  successes: number;
  failures: number;
  totalLatency: number;
  totalTokens: number;
  lastUsed: number;
}

export class AIUsageMonitor {
  private static stats: Record<AIProviderName, ProviderStats> = {
    gemini: { successes: 0, failures: 0, totalLatency: 0, totalTokens: 0, lastUsed: 0 },
    groq: { successes: 0, failures: 0, totalLatency: 0, totalTokens: 0, lastUsed: 0 },
    cerebras: { successes: 0, failures: 0, totalLatency: 0, totalTokens: 0, lastUsed: 0 },
    cloudflare: { successes: 0, failures: 0, totalLatency: 0, totalTokens: 0, lastUsed: 0 },
    kaggle: { successes: 0, failures: 0, totalLatency: 0, totalTokens: 0, lastUsed: 0 },
  };

  static track(result: AIProviderResult) {
    const stat = this.stats[result.provider];
    if (result.success) {
      stat.successes++;
      stat.totalLatency += result.latencyMs;
      stat.totalTokens += result.tokens_used;
    } else {
      stat.failures++;
    }
    stat.lastUsed = Date.now();
    
    // Log for debugging
    console.log(`[AIUsageMonitor] ${result.provider} (${result.model}): ${result.success ? 'SUCCESS' : 'FAILURE'} in ${result.latencyMs}ms`);
  }

  static getStats(provider: AIProviderName) {
    return this.stats[provider];
  }

  static getAverageLatency(provider: AIProviderName) {
    const stat = this.stats[provider];
    return stat.successes > 0 ? stat.totalLatency / stat.successes : 0;
  }

  static isHealthy(provider: AIProviderName): boolean {
    const stat = this.stats[provider];
    // Simple health check: last 5 calls not all failures
    // For now, just return true unless we implement a more complex window-based tracker
    return true;
  }
}
