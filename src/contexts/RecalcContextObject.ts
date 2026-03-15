import { createContext } from 'react';
import type { Question, IntegrityFlag } from '@/lib/types';

export interface RecalcState {
  isRecalculating: boolean;
  recalcProgress: number;
  recalcDatasetId: string | null;
}

export interface RecalcContextValue extends RecalcState {
  startRecalc: (datasetId: string, onComplete?: () => Promise<void>) => void;
  runNearDuplicateScan: (datasetId: string, onComplete?: () => Promise<void>) => void;
}

export const RecalcContext = createContext<RecalcContextValue | null>(null);
