import React, { createContext, useContext, useState, useCallback } from 'react';

interface ProgressState {
  active: boolean;
  label: string;
  percent: number;
  total?: number;
  completed?: number;
  succeeded?: number;
  failed?: number;
  logs?: string[];
}

interface ProgressContextValue {
  progress: ProgressState;
  startProgress: (label: string, total?: number) => void;
  updateProgress: (percent: number, label?: string, details?: Partial<Pick<ProgressState, 'completed' | 'succeeded' | 'failed' | 'logs'>>) => void;
  endProgress: () => void;
}

const ProgressContext = createContext<ProgressContextValue | null>(null);

export function ProgressProvider({ children }: { children: React.ReactNode }) {
  const [progress, setProgress] = useState<ProgressState>({ active: false, label: '', percent: 0, succeeded: 0, failed: 0, completed: 0, logs: [] });

  const startProgress = useCallback((label: string, total?: number) => {
    setProgress({ active: true, label, percent: 0, total, completed: 0, succeeded: 0, failed: 0, logs: [] });
  }, []);

  const updateProgress = useCallback((percent: number, label?: string, details?: Partial<Pick<ProgressState, 'completed' | 'succeeded' | 'failed' | 'logs'>>) => {
    setProgress(prev => {
      const newLogs = details?.logs ? [...(prev.logs || []), ...details.logs] : prev.logs;
      return {
        ...prev,
        percent: Math.min(100, percent),
        ...(label ? { label } : {}),
        ...(details?.completed !== undefined ? { completed: details.completed } : {}),
        ...(details?.succeeded !== undefined ? { succeeded: details.succeeded } : {}),
        ...(details?.failed !== undefined ? { failed: details.failed } : {}),
        logs: newLogs?.slice(-5) // Keep only last 5 logs for memory efficiency in state
      };
    });
  }, []);

  const endProgress = useCallback(() => {
    setProgress(prev => ({ ...prev, active: false, percent: 100 }));
  }, []);

  return (
    <ProgressContext.Provider value={{ progress, startProgress, updateProgress, endProgress }}>
      {children}
    </ProgressContext.Provider>
  );
}

export function useProgressTask() {
  const ctx = useContext(ProgressContext);
  if (!ctx) throw new Error('useProgressTask must be used within ProgressProvider');
  return ctx;
}
