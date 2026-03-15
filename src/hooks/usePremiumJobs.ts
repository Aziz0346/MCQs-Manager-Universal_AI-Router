import { useState, useCallback } from 'react';
import { toast } from '@/hooks/use-toast';
import { StorageService } from '@/services/StorageService';

export function usePremiumJobs() {
  const [isPremiumMode, setIsPremiumMode] = useState(false);

  const togglePremiumMode = useCallback(async () => {
    // Check if vertex is configured
    const instances = await StorageService.getProviderInstances();
    const hasVertex = instances.some(p => p.platform === 'vertex' && p.active);
    
    if (!hasVertex && !isPremiumMode) {
      toast({
        title: 'Premium Tier Not Configured',
        description: 'Please add a Google Cloud Vertex AI provider in Settings first.',
        variant: 'destructive'
      });
      return;
    }

    setIsPremiumMode(prev => {
      const next = !prev;
      if (next) {
        toast({
          title: 'Premium Overdrive Enabled',
          description: 'All bulk AI tasks will now be routed exclusively through Vertex AI using GCP credits.',
        });
      } else {
        toast({
          title: 'Premium Overdrive Disabled',
          description: 'Reverted to standard free-tier intelligent routing.',
        });
      }
      return next;
    });
  }, [isPremiumMode]);

  return { isPremiumMode, setIsPremiumMode, togglePremiumMode };
}
