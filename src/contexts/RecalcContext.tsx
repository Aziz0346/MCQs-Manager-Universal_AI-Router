import React, { createContext, useContext, useState, useCallback, useRef } from 'react';
import { StorageService } from '@/services/StorageService';
import { ValidationService, computeQuestionHash, computeStemHash, computeOptionsHash } from '@/services/ValidationService';
import { VALIDATION_VERSION } from '@/services/ParserService';
import { useProgressTask } from '@/hooks/useProgressTask';
import { useToast } from '@/hooks/use-toast';
import type { Question, IntegrityFlag } from '@/lib/types';

import { RecalcContext, type RecalcState, type RecalcContextValue } from './RecalcContextObject';

const RECALC_BATCH_SIZE = 300;

export function RecalcProvider({ children }: { children: React.ReactNode }) {
  const [state, setState] = useState<RecalcState>({
    isRecalculating: false,
    recalcProgress: 0,
    recalcDatasetId: null,
  });
  const runningRef = useRef(false);
  const { startProgress, updateProgress, endProgress } = useProgressTask();
  const { toast } = useToast();

  const startRecalc = useCallback((datasetId: string, onComplete?: () => Promise<void>) => {
    if (runningRef.current) {
      toast({ title: 'Recalculation already running', description: 'Please wait for the current recalculation to finish.' });
      return;
    }

    runningRef.current = true;
    setState({ isRecalculating: true, recalcProgress: 0, recalcDatasetId: datasetId });
    startProgress('Recalculating integrity…');

    (async () => {
      try {
        const allQ = await StorageService.getQuestionsForRecalc(datasetId);

        // Phase 1: Compute hashes and integrity for all questions
        const totalQ = allQ.length;
        let processedCount = 0;
        let changedCount = 0;

        // Collect hash projections for duplicate detection after scoring
        const hashProjections: Array<{ id: string; stem_hash: string; options_hash: string }> = [];

        for (let i = 0; i < totalQ; i += RECALC_BATCH_SIZE) {
          const batchEnd = Math.min(i + RECALC_BATCH_SIZE, totalQ);
          const batchUpdates: { id: string; changes: Partial<Question> }[] = [];

          for (let j = i; j < batchEnd; j++) {
            const q = allQ[j];
            const currentHash = computeQuestionHash(q);
            const stemHash = q.question ? computeStemHash(q.question) : '';
            const optionsHash = computeOptionsHash(
              q.option_a || '', q.option_b || '', q.option_c || '', q.option_d || ''
            );

            // Calculate integrity without duplicate context (duplicates handled separately)
            const { score, status, flags } = ValidationService.calculateIntegrity(q, []);

            hashProjections.push({ id: q.id!, stem_hash: stemHash, options_hash: optionsHash });

            if (
              q.integrity_score !== score ||
              q.status !== status ||
              q.question_hash !== currentHash ||
              q.stem_hash !== stemHash ||
              q.options_hash !== optionsHash
            ) {
              batchUpdates.push({
                id: q.id!,
                changes: {
                  integrity_score: score,
                  status: status,
                  question_hash: currentHash,
                  stem_hash: stemHash,
                  options_hash: optionsHash,
                  integrity_flags: flags,
                  needs_recalc: false,
                },
              });
              changedCount++;
            } else if (
              !q.integrity_flags ||
              JSON.stringify(q.integrity_flags) !== JSON.stringify(flags)
            ) {
              batchUpdates.push({
                id: q.id!,
                changes: {
                  integrity_flags: flags,
                  stem_hash: stemHash,
                  options_hash: optionsHash,
                  needs_recalc: false,
                },
              });
              changedCount++;
            }
          }

          if (batchUpdates.length > 0) {
            await StorageService.updateQuestionsBatch(batchUpdates);
          }

          processedCount = batchEnd;
          const pct = Math.round((processedCount / totalQ) * 70); // 0-70% for integrity
          setState(prev => ({ ...prev, recalcProgress: pct }));
          updateProgress(pct, `Recalculating integrity… ${pct}%`);
          await new Promise(r => setTimeout(r, 0));
        }

        // Phase 2: Detect exact duplicates using hashes
        setState(prev => ({ ...prev, recalcProgress: 75 }));
        updateProgress(75, 'Detecting duplicates…');
        await new Promise(r => setTimeout(r, 0));

        const duplicateMap = ValidationService.detectExactDuplicatesHashed(hashProjections);

        // Apply duplicate flags and score adjustments
        // Collect all group memberships, then clean orphans (groups with only 1 member)
        const groupMembers = new Map<string, string[]>();
        for (const [qId, info] of duplicateMap) {
          const members = groupMembers.get(info.groupId) || [];
          members.push(qId);
          groupMembers.set(info.groupId, members);
        }
        // Remove orphan groups (only 1 member = not actually a duplicate)
        const orphanIds = new Set<string>();
        for (const [groupId, members] of groupMembers) {
          if (members.length < 2) {
            for (const id of members) {
              orphanIds.add(id);
              duplicateMap.delete(id);
            }
          }
        }

        const dupBatchUpdates: { id: string; changes: Partial<Question> }[] = [];
        for (const q of allQ) {
          const dupInfo = duplicateMap.get(q.id!);
          const oldGroupId = q.duplicate_group_id;
          const newGroupId = dupInfo?.groupId || undefined;

          if (oldGroupId !== newGroupId) {
            const changes: Partial<Question> = { duplicate_group_id: newGroupId };

            // If newly duplicated, add flag and adjust score
            if (dupInfo) {
              const currentFlags: IntegrityFlag[] = q.integrity_flags || [];
              if (!currentFlags.includes('duplicate_question')) {
                changes.integrity_flags = [...currentFlags, 'duplicate_question'];
              }
              // Deduct 20 points for duplicate
              const currentScore = q.integrity_score ?? 100;
              const newScore = Math.max(0, currentScore - 20);
              changes.integrity_score = newScore;
              if (newScore < 70) changes.status = 'incomplete';
              else if (newScore < 90) changes.status = 'flagged';
            } else {
              // Remove duplicate flag if no longer duplicate (including orphans)
              const currentFlags: IntegrityFlag[] = q.integrity_flags || [];
              changes.integrity_flags = currentFlags.filter(f => f !== 'duplicate_question');
            }

            dupBatchUpdates.push({ id: q.id!, changes });
          }
        }

        if (dupBatchUpdates.length > 0) {
          for (let i = 0; i < dupBatchUpdates.length; i += RECALC_BATCH_SIZE) {
            const batch = dupBatchUpdates.slice(i, i + RECALC_BATCH_SIZE);
            await StorageService.updateQuestionsBatch(batch);
            await new Promise(r => setTimeout(r, 0));
          }
        }

        setState(prev => ({ ...prev, recalcProgress: 90 }));
        updateProgress(90, 'Updating dataset metadata…');

        // Update dataset metadata
        await StorageService.updateDatasetMeta(datasetId, { validation_version: VALIDATION_VERSION });
        await StorageService.updateDatasetHealthScore(datasetId);
        await StorageService.updateDatasetSummary(datasetId);

        setState(prev => ({ ...prev, recalcProgress: 100 }));
        updateProgress(100, 'Complete');

        if (onComplete) await onComplete();

        toast({
          title: 'Recalculation complete',
          description: `${changedCount} of ${totalQ} questions updated. ${duplicateMap.size} duplicates found.`,
        });
      } catch (err) {
        console.error('Recalculation failed:', err);
        toast({ title: 'Recalculation failed', description: 'Database operation failed. Try refreshing.', variant: 'destructive' });
      } finally {
        runningRef.current = false;
        setState({ isRecalculating: false, recalcProgress: 0, recalcDatasetId: null });
        endProgress();
      }
    })();
  }, [startProgress, updateProgress, endProgress, toast]);

  const runNearDuplicateScan = useCallback((datasetId: string, onComplete?: () => Promise<void>) => {
    if (runningRef.current) {
      toast({ title: 'Operation already running', description: 'Please wait for the current operation to finish.' });
      return;
    }

    runningRef.current = true;
    setState({ isRecalculating: true, recalcProgress: 0, recalcDatasetId: datasetId });
    startProgress('Scanning near-duplicates…');

    (async () => {
      try {
        const allQ = await StorageService.getQuestionsForRecalc(datasetId);
        const qData = allQ
          .filter(q => q.id && q.question)
          .map(q => ({ id: q.id!, question: q.question!, subject: q.subject || '' }));

        const nearDups = await ValidationService.detectNearDuplicates(qData, 0.85, (pct) => {
          setState(prev => ({ ...prev, recalcProgress: Math.round(pct * 0.8) }));
          updateProgress(Math.round(pct * 0.8), `Scanning near-duplicates… ${Math.round(pct * 0.8)}%`);
        });

        // Apply near-duplicate scores
        const updates: { id: string; changes: Partial<Question> }[] = [];
        for (const q of allQ) {
          const nd = nearDups.get(q.id!);
          const newScore = nd?.score ?? undefined;
          const oldScore = q.near_duplicate_score ?? undefined;

          if (newScore !== oldScore) {
            const flags: IntegrityFlag[] = q.integrity_flags || [];
            const newFlags = nd
              ? (flags.includes('near_duplicate_question') ? flags : [...flags, 'near_duplicate_question' as IntegrityFlag])
              : flags.filter(f => f !== 'near_duplicate_question');

            updates.push({
              id: q.id!,
              changes: {
                near_duplicate_score: newScore,
                integrity_flags: newFlags,
              },
            });
          }
        }

        for (let i = 0; i < updates.length; i += RECALC_BATCH_SIZE) {
          await StorageService.updateQuestionsBatch(updates.slice(i, i + RECALC_BATCH_SIZE));
          await new Promise(r => setTimeout(r, 0));
        }

        await StorageService.updateDatasetSummary(datasetId);

        if (onComplete) await onComplete();
        toast({
          title: 'Near-duplicate scan complete',
          description: `${nearDups.size} near-duplicates detected.`,
        });
      } catch (err) {
        console.error('Near-duplicate scan failed:', err);
        toast({ title: 'Scan failed', description: 'Try refreshing.', variant: 'destructive' });
      } finally {
        runningRef.current = false;
        setState({ isRecalculating: false, recalcProgress: 0, recalcDatasetId: null });
        endProgress();
      }
    })();
  }, [startProgress, updateProgress, endProgress, toast]);

  return (
    <RecalcContext.Provider value={{ ...state, startRecalc, runNearDuplicateScan }}>
      {children}
    </RecalcContext.Provider>
  );
}


