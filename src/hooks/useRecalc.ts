import { useContext } from 'react';
import { RecalcContext } from '@/contexts/RecalcContextObject';

export function useRecalc() {
  const ctx = useContext(RecalcContext);
  if (!ctx) throw new Error('useRecalc must be used within RecalcProvider');
  return ctx;
}
