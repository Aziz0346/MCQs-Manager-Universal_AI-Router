import React, { useEffect, useState, useCallback, useMemo } from 'react';
import { useDataset } from '@/contexts/DatasetContext';
import { useRecalc } from '@/hooks/useRecalc';
import { StorageService } from '@/services/StorageService';
import { VALIDATION_VERSION } from '@/services/ParserService';
import type { Question, IntegrityIssue, IntegrityFlag } from '@/lib/types';
import { autoFixBatch, hasAutoFixableIssues } from '@/services/AutoFixService';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Progress } from '@/components/ui/progress';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { RefreshCw, AlertTriangle, ExternalLink, Shield, Copy, Info, Loader2, Wrench, Scan } from 'lucide-react';
import { EmptyState } from '@/components/EmptyState';
import { useNavigate } from 'react-router-dom';
import { useToast } from '@/hooks/use-toast';

type IssueFilter = 'all' | IntegrityFlag;

const ISSUE_LABELS: Record<string, string> = {
  all: 'All Issues',
  empty_stem: 'Empty Stem',
  missing_answer: 'Missing Answer',
  missing_explanation: 'Missing Explanation',
  missing_options: 'Missing Options',
  duplicate_options: 'Duplicate Options',
  duplicate_question: 'Duplicate Question',
  invalid_answer_mapping: 'Invalid Answer Mapping',
  short_explanation: 'Short Explanation',
  near_duplicate_question: 'Near Duplicate',
  duplicate_options_detected: 'Duplicate Options Detected',
  needs_expansion: 'Needs Expansion',
};

const BATCH_SIZE = 500;

export default function IntegrityCenter() {
  const { activeDataset, refreshHealthScore, refreshDatasets } = useDataset();
  const { isRecalculating, recalcProgress, recalcDatasetId, startRecalc, runNearDuplicateScan } = useRecalc();
  const { toast } = useToast();
  const [questions, setQuestions] = useState<Question[]>([]);
  const [filter, setFilter] = useState<IssueFilter>('all');
  const [displayLimit, setDisplayLimit] = useState(200);
  const [loading, setLoading] = useState(false);
  const [loadedCount, setLoadedCount] = useState(0);
  const [totalCount, setTotalCount] = useState(0);
  const [autoFixProgress, setAutoFixProgress] = useState<number | null>(null);
  const navigate = useNavigate();

  const isRecalcThisDataset = isRecalculating && recalcDatasetId === activeDataset?.id;

  const loadData = useCallback(async () => {
    if (!activeDataset) return;

    try {
      const count = await StorageService.getDatasetQuestionCount(activeDataset.id);
      setTotalCount(count);

      if (count === 0) {
        setQuestions([]);
        setLoading(false);
        return;
      }

      setLoading(true);
      setLoadedCount(0);

      if (count > 1000) {
        const allQuestions = await StorageService.getQuestionsChunked(
          activeDataset.id,
          BATCH_SIZE,
          (_batch, total) => setLoadedCount(total)
        );
        setQuestions(allQuestions);
      } else {
        const qs = await StorageService.getQuestions(activeDataset.id);
        setQuestions(qs);
        setLoadedCount(qs.length);
      }
    } catch (err) {
      console.error('IntegrityCenter load failed:', err);
      toast({ title: 'Database operation failed', description: 'Try refreshing the page.', variant: 'destructive' });
    } finally {
      setLoading(false);
    }
  }, [activeDataset, toast]);

  useEffect(() => { loadData(); setDisplayLimit(200); }, [loadData]);

  // Use stored integrity_flags instead of recomputing
  const flaggedQuestions = useMemo(() =>
    questions.filter(q => q.status !== 'complete'),
  [questions]);

  const issueCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const key of Object.keys(ISSUE_LABELS)) {
      if (key !== 'all') counts[key] = 0;
    }
    for (const q of flaggedQuestions) {
      const flags = q.integrity_flags || [];
      for (const f of flags) {
        if (f in counts) counts[f]++;
      }
    }
    return counts;
  }, [flaggedQuestions]);

  const filteredQuestions = useMemo(() =>
    flaggedQuestions.filter(q => {
      if (filter === 'all') return true;
      return (q.integrity_flags || []).includes(filter as IntegrityFlag);
    }),
  [flaggedQuestions, filter]);

  // Group duplicates by duplicate_group_id
  const duplicateClusters = useMemo(() => {
    if (filter !== 'duplicate_question') return null;
    const groups = new Map<string, Question[]>();
    for (const q of filteredQuestions) {
      const groupId = q.duplicate_group_id || q.id;
      const arr = groups.get(groupId) || [];
      arr.push(q);
      groups.set(groupId, arr);
    }
    return Array.from(groups.entries()).filter(([, qs]) => qs.length >= 2);
  }, [filteredQuestions, filter]);

  // Auto-fix counts
  const autoFixableCount = useMemo(() =>
    questions.filter(q => hasAutoFixableIssues(q)).length,
  [questions]);

  const versionMismatch = activeDataset && activeDataset.validation_version !== VALIDATION_VERSION;

  // Check if questions are missing hashes (post-migration prompt)
  const needsMigrationRecalc = useMemo(() => {
    if (!activeDataset || questions.length === 0) return false;
    return questions.some(q => !q.stem_hash);
  }, [questions, activeDataset]);

  const handleRecalculate = () => {
    if (!activeDataset) return;
    startRecalc(activeDataset.id, async () => {
      await refreshDatasets();
      await loadData();
    });
  };

  const handleNearDuplicateScan = () => {
    if (!activeDataset) return;
    runNearDuplicateScan(activeDataset.id, async () => {
      await refreshDatasets();
      await loadData();
    });
  };

  const handleAutoFix = async () => {
    if (!activeDataset) return;
    const fixable = questions.filter(q => hasAutoFixableIssues(q));
    if (fixable.length === 0) {
      toast({ title: 'Nothing to fix', description: 'No auto-fixable issues found.' });
      return;
    }

    setAutoFixProgress(0);
    try {
      const { fixedQuestions, totalChanges } = await autoFixBatch(fixable, 300, (processed, total) => {
        setAutoFixProgress(Math.round((processed / total) * 100));
      });

      if (fixedQuestions.length > 0) {
        await StorageService.updateQuestionsBatch(fixedQuestions);
        await refreshHealthScore();
        await loadData();
      }

      toast({
        title: 'Auto-fix complete',
        description: `${fixedQuestions.length} questions fixed with ${totalChanges} total changes.`,
      });
    } catch (err) {
      console.error('Auto-fix failed:', err);
      toast({ title: 'Auto-fix failed', variant: 'destructive' });
    } finally {
      setAutoFixProgress(null);
    }
  };

  if (!activeDataset) {
    return (
      <EmptyState
        icon={Shield}
        title="No Dataset Selected"
        subtitle="Select or create a dataset to review integrity scores."
        actionLabel="Create Dataset"
        onAction={() => document.querySelector<HTMLButtonElement>('[data-create-dataset]')?.click()}
      />
    );
  }

  const healthColor = activeDataset.health_score >= 90 ? 'text-status-complete' :
    activeDataset.health_score >= 70 ? 'text-status-flagged' : 'text-status-incomplete';
  const healthBg = activeDataset.health_score >= 90 ? 'stroke-status-complete' :
    activeDataset.health_score >= 70 ? 'stroke-status-flagged' : 'stroke-status-incomplete';

  const displayedQuestions = filteredQuestions.slice(0, displayLimit);
  const hasMore = filteredQuestions.length > displayLimit;
  const progressPercent = totalCount > 0 ? Math.round((loadedCount / totalCount) * 100) : 0;

  return (
    <div className="space-y-6 max-w-5xl">
      <div className="flex items-center justify-between">
        <h1 className="text-lg font-semibold">Integrity Center</h1>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" className="gap-1.5 text-xs" onClick={handleNearDuplicateScan} disabled={isRecalculating || loading}>
            <Scan className="w-3.5 h-3.5" /> Near-Duplicates
          </Button>
          <Button variant="outline" size="sm" className="gap-1.5" onClick={handleRecalculate} disabled={isRecalculating || loading}>
            {isRecalcThisDataset ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
            {isRecalcThisDataset ? `Recalculating… ${recalcProgress}%` : 'Recalculate All'}
          </Button>
        </div>
      </div>

      {/* Migration prompt */}
      {!loading && needsMigrationRecalc && !isRecalcThisDataset && (
        <div className="flex items-center gap-2 p-3 rounded-md border border-primary/30 bg-primary/5 text-sm">
          <Info className="w-4 h-4 text-primary shrink-0" />
          <span>
            Database upgraded to v2. Please run a full recalculation to populate hash-based duplicate detection and stored integrity flags.
          </span>
          <Button variant="outline" size="sm" className="ml-auto shrink-0 gap-1" onClick={handleRecalculate} disabled={isRecalculating}>
            <RefreshCw className="w-3 h-3" /> Recalculate Now
          </Button>
        </div>
      )}

      {/* Recalculation progress */}
      {isRecalcThisDataset && (
        <Card className="border-primary/20">
          <CardContent className="py-4 flex flex-col items-center gap-2">
            <p className="text-sm font-medium">Recalculating integrity… {recalcProgress}%</p>
            <div className="w-full max-w-xs">
              <Progress value={recalcProgress} className="h-2" />
            </div>
            <p className="text-[10px] text-muted-foreground">You can navigate away — recalculation continues in the background</p>
          </CardContent>
        </Card>
      )}

      {/* Loading State */}
      {loading && (
        <Card className="border-primary/20">
          <CardContent className="py-6 flex flex-col items-center gap-3">
            <Loader2 className="w-8 h-8 text-primary animate-spin" />
            <div className="text-center space-y-1">
              <p className="text-sm font-medium">Loading {totalCount.toLocaleString()} questions...</p>
              <p className="text-xs text-muted-foreground">
                {loadedCount.toLocaleString()} / {totalCount.toLocaleString()} loaded
              </p>
            </div>
            <div className="w-full max-w-xs">
              <Progress value={progressPercent} className="h-2" />
            </div>
          </CardContent>
        </Card>
      )}

      {!loading && !isRecalcThisDataset && (
        <>
          {versionMismatch && (
            <div className="flex items-center gap-2 p-3 rounded-md border border-status-flagged/30 bg-status-flagged/5 text-sm">
              <Info className="w-4 h-4 text-status-flagged shrink-0" />
              <span>
                Validation rules updated (v{VALIDATION_VERSION}).
                Last scored with {activeDataset?.validation_version ? `v${activeDataset.validation_version}` : 'an older version'}.
              </span>
              <Button variant="outline" size="sm" className="ml-auto shrink-0 gap-1" onClick={handleRecalculate} disabled={isRecalculating}>
                <RefreshCw className="w-3 h-3" /> Recalculate Now
              </Button>
            </div>
          )}

          {/* Health overview */}
          <div className="grid lg:grid-cols-[200px_1fr] gap-6">
            <Card className="border-border/40 shadow-soft bg-card overflow-hidden">
              <CardContent className="flex flex-col items-center justify-center py-10 bg-gradient-to-b from-card to-muted/20">
                <div className="relative w-36 h-36">
                  <svg viewBox="0 0 100 100" className="w-full h-full -rotate-90">
                    <circle cx="50" cy="50" r="40" fill="none" className="stroke-muted" strokeWidth="8" />
                    <circle cx="50" cy="50" r="40" fill="none" className={healthBg} strokeWidth="8"
                      strokeDasharray={`${activeDataset.health_score * 2.51} 251`} strokeLinecap="round" />
                  </svg>
                  <div className="absolute inset-0 flex items-center justify-center flex-col">
                    <span className={`text-3xl font-bold tracking-tight ${healthColor}`}>{activeDataset.health_score}%</span>
                  </div>
                </div>
                <p className="text-sm font-medium text-muted-foreground mt-4">Dataset Health</p>
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-sm font-medium text-muted-foreground">Issue Breakdown</CardTitle>
              </CardHeader>
              <CardContent>
                <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-4 gap-2">
                  {Object.entries(issueCounts).slice(0, 8).map(([key, count]) => (
                    <button
                      key={key}
                      onClick={() => { setFilter(key as IssueFilter); setDisplayLimit(200); }}
                      disabled={isRecalculating}
                      className={`p-4 rounded-xl text-left transition-all duration-200 border ${
                        filter === key ? 'border-primary/30 bg-primary/5 shadow-soft' : 'border-border/40 bg-card hover:border-primary/20 hover:shadow-soft'
                      } ${isRecalculating ? 'opacity-50 pointer-events-none' : ''}`}
                    >
                      <p className={`text-2xl font-bold tracking-tight ${filter === key ? 'text-primary' : 'text-foreground'}`}>{count}</p>
                      <p className="text-xs font-medium text-muted-foreground mt-1 leading-tight">{ISSUE_LABELS[key] || key}</p>
                    </button>
                  ))}
                </div>
              </CardContent>
            </Card>
          </div>

          {/* Auto-Fix Section */}
          {autoFixableCount > 0 && (
            <Card>
              <CardContent className="py-4 flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Wrench className="w-4 h-4 text-primary" />
                  <div>
                    <p className="text-sm font-medium">Auto-Fix Simple Issues</p>
                    <p className="text-xs text-muted-foreground">{autoFixableCount} questions can be auto-fixed (whitespace, casing, prefixes)</p>
                  </div>
                </div>
                {autoFixProgress !== null ? (
                  <div className="flex items-center gap-2 w-40">
                    <Progress value={autoFixProgress} className="h-2 flex-1" />
                    <span className="text-xs text-muted-foreground">{autoFixProgress}%</span>
                  </div>
                ) : (
                  <Button variant="outline" size="sm" className="gap-1" onClick={handleAutoFix}>
                    <Wrench className="w-3 h-3" /> Apply All Safe Fixes
                  </Button>
                )}
              </CardContent>
            </Card>
          )}

          {/* Filter + List */}
          <div className="flex items-center gap-3">
            <Select value={filter} onValueChange={v => { setFilter(v as IssueFilter); setDisplayLimit(200); }} disabled={isRecalculating}>
              <SelectTrigger className="w-56 h-8 text-sm"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Issues</SelectItem>
                {Object.entries(ISSUE_LABELS).filter(([k]) => k !== 'all').map(([k, v]) => (
                  <SelectItem key={k} value={k}>{v}</SelectItem>
                ))}
              </SelectContent>
            </Select>
            <span className="text-sm text-muted-foreground">{filteredQuestions.length} items</span>
          </div>

          <div className="border rounded-md overflow-hidden">
            {filteredQuestions.length === 0 ? (
              <div className="py-12 text-center text-sm text-muted-foreground">
                {flaggedQuestions.length === 0 ? '✓ All questions have full integrity.' : 'No items match the current filter.'}
              </div>
            ) : filter === 'duplicate_question' && duplicateClusters ? (
              <div className="max-h-[calc(100vh-420px)] overflow-y-auto scrollbar-thin divide-y">
                {duplicateClusters.map(([groupId, cluster], ci) => (
                  <div key={groupId} className="border-b last:border-0">
                    <div className="flex items-center gap-2 px-4 py-2 bg-muted/40 border-b">
                      <Copy className="w-3.5 h-3.5 text-status-flagged" />
                      <span className="text-xs font-medium text-muted-foreground">
                        Duplicate Cluster #{ci + 1} — {cluster.length} copies
                      </span>
                    </div>
                    {cluster.map(q => (
                      <FlaggedRow key={q.id} question={q} onJump={() => navigate(`/questions?highlight=${q.id}`)} />
                    ))}
                  </div>
                ))}
              </div>
            ) : (
              <div className="max-h-[calc(100vh-420px)] overflow-y-auto scrollbar-thin divide-y">
                {displayedQuestions.map(q => (
                  <FlaggedRow key={q.id} question={q} onJump={() => navigate(`/questions?highlight=${q.id}`)} />
                ))}
                {hasMore && (
                  <div className="py-3 text-center">
                    <Button variant="ghost" size="sm" onClick={() => setDisplayLimit(prev => prev + 200)} disabled={isRecalculating}>
                      Show more ({filteredQuestions.length - displayLimit} remaining)
                    </Button>
                  </div>
                )}
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}

function FlaggedRow({ question: q, onJump }: { question: Question; onJump: () => void }) {
  const flags = q.integrity_flags || [];
  return (
    <div className="flex items-center gap-3 px-4 py-2.5 hover:bg-accent/30 transition-colors">
      <AlertTriangle className="w-4 h-4 text-status-flagged shrink-0" />
      <div className="flex-1 min-w-0">
        <p className="text-sm truncate font-medium">{q.question || '(empty stem)'}</p>
        <div className="flex gap-1.5 mt-1 flex-wrap">
          {flags.map((flag, i) => (
            <Badge key={i} variant="outline" className="text-[10px]">{ISSUE_LABELS[flag] || flag}</Badge>
          ))}
          {flags.length === 0 && q.status !== 'complete' && (
            <Badge variant="outline" className="text-[10px]">Score: {q.integrity_score}</Badge>
          )}
        </div>
      </div>
      <span className={`text-xs font-bold ${
        q.integrity_score >= 90 ? 'text-status-complete' :
        q.integrity_score >= 70 ? 'text-status-flagged' : 'text-status-incomplete'
      }`}>{q.integrity_score}</span>
      <Button variant="ghost" size="icon" className="h-7 w-7 shrink-0" onClick={onJump}>
        <ExternalLink className="w-3.5 h-3.5" />
      </Button>
    </div>
  );
}
