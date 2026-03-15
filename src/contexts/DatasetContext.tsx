import React, { createContext, useContext, useState, useEffect, useCallback } from 'react';
import type { Dataset } from '@/lib/types';
import { StorageService } from '@/services/StorageService';

interface DatasetContextType {
  datasets: Dataset[];
  activeDataset: Dataset | null;
  setActiveDatasetId: (id: string) => void;
  refreshDatasets: () => Promise<void>;
  createDataset: (name: string) => Promise<Dataset>;
  renameDataset: (id: string, name: string) => Promise<void>;
  deleteDataset: (id: string) => Promise<void>;
  refreshHealthScore: () => Promise<void>;
}

const DatasetContext = createContext<DatasetContextType | null>(null);

export function DatasetProvider({ children }: { children: React.ReactNode }) {
  const [datasets, setDatasets] = useState<Dataset[]>([]);
  const [activeDatasetId, setActiveDatasetId] = useState<string | null>(null);

  const refreshDatasets = useCallback(async () => {
    const all = await StorageService.getDatasets();
    setDatasets(all);
    if (!activeDatasetId && all.length > 0) {
      setActiveDatasetId(all[0].id);
    }
  }, [activeDatasetId]);

  useEffect(() => {
    refreshDatasets();
  }, []);

  const activeDataset = datasets.find(d => d.id === activeDatasetId) || null;

  const createDataset = async (name: string) => {
    const ds = await StorageService.createDataset(name);
    await refreshDatasets();
    setActiveDatasetId(ds.id);
    return ds;
  };

  const renameDataset = async (id: string, name: string) => {
    await StorageService.renameDataset(id, name);
    await refreshDatasets();
  };

  const deleteDataset = async (id: string) => {
    await StorageService.deleteDataset(id);
    const remaining = datasets.filter(d => d.id !== id);
    setDatasets(remaining);
    if (activeDatasetId === id) {
      setActiveDatasetId(remaining[0]?.id || null);
    }
  };

  const refreshHealthScore = useCallback(async () => {
    if (activeDatasetId) {
      await StorageService.updateDatasetHealthScore(activeDatasetId);
      await refreshDatasets();
    }
  }, [activeDatasetId, refreshDatasets]);

  return (
    <DatasetContext.Provider value={{
      datasets, activeDataset, setActiveDatasetId, refreshDatasets,
      createDataset, renameDataset, deleteDataset, refreshHealthScore,
    }}>
      {children}
    </DatasetContext.Provider>
  );
}

export function useDataset() {
  const ctx = useContext(DatasetContext);
  if (!ctx) throw new Error('useDataset must be used within DatasetProvider');
  return ctx;
}
