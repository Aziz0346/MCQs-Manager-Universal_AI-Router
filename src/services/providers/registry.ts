import type { AIPlatform } from '@/lib/types';
import type { AIProviderHandler } from './types';
import { GeminiHandler } from './GeminiHandler';
import { GroqHandler } from './GroqHandler';
import { HuggingFaceHandler } from './HuggingFaceHandler';
import { OpenRouterHandler } from './OpenRouterHandler';
import { VertexHandler } from './VertexHandler';
import { SelfHostedHandler } from './SelfHostedHandler';

const SUPPORTED_PLATFORMS: Record<AIPlatform, AIProviderHandler> = {
  google: new GeminiHandler(),
  groq: new GroqHandler(),
  huggingface: new HuggingFaceHandler(),
  openrouter: new OpenRouterHandler(),
  vertex: new VertexHandler(),
  self_hosted: new SelfHostedHandler(),
};

export function getHandler(platform: AIPlatform): AIProviderHandler {
  const handler = SUPPORTED_PLATFORMS[platform];
  if (!handler) throw new Error(`Unsupported AI platform: ${platform}`);
  return handler;
}
