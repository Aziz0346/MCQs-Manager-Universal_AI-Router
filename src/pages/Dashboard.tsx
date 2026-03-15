import React, { useEffect, useState } from 'react';
import { useDataset } from '@/contexts/DatasetContext';
import { useRecalc } from '@/hooks/useRecalc';
import { StorageService } from '@/services/StorageService';
import { analyzeDatasetWithQueue, type DatasetIntelligenceReport } from '@/services/DatasetIntelligenceService';
import { getOptimizationSuggestions, type OptimizationSuggestion } from '@/services/AutoOptimizationService';
import { TopicHarvesterService } from '@/services/TopicHarvesterService';
import { ProductionFactoryDaemon, type FactoryDailyLog, type FactoryState } from '@/services/ProductionFactoryDaemon';
import type { ImportLog, ActivityLog, TaxonomyTopic } from '@/lib/types';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Progress } from '@/components/ui/progress';
import { Badge } from '@/components/ui/badge';
import { FileText, CheckCircle, AlertTriangle, XCircle, Activity, Database, Loader2, Copy, Search, Brain, Sprout, Factory, Play, Square, BarChart3 } from 'lucide-react';
import { QUESTION_TYPES, TARGET_DISTRIBUTION, type QuestionType } from '@/services/QuestionEntropyService';
import { EmptyState } from '@/components/EmptyState';
import { useToast } from '@/hooks/use-toast';
import { exportDatasetSnapshot } from '@/services/SnapshotService';
import { TaskQueueService } from '@/services/TaskQueueService';

export default function Dashboard() {
  const { activeDataset } = useDataset();
  const { isRecalculating, recalcProgress, recalcDatasetId } = useRecalc();
  const { toast } = useToast();
  const [stats, setStats] = useState({ total: 0, complete: 0, incomplete: 0, flagged: 0 });
  const [imports, setImports] = useState<ImportLog[]>([]);
  const [activities, setActivities] = useState<ActivityLog[]>([]);
  const [intelligence, setIntelligence] = useState<DatasetIntelligenceReport | null>(null);
  const [optimizationSuggestions, setOptimizationSuggestions] = useState<OptimizationSuggestion[]>([]);
  const [intelligenceLoading, setIntelligenceLoading] = useState(false);
  const [timeline, setTimeline] = useState<Array<{ ts: number; type: string; desc: string }>>([]);
  const [taxonomyCoverage, setTaxonomyCoverage] = useState<{ total: number; undercovered: number; avgCoverage: number } | null>(null);
  const [factoryState, setFactoryState] = useState<FactoryState>(ProductionFactoryDaemon.getState());
  const [factoryLog, setFactoryLog] = useState<FactoryDailyLog | null>(null);

  const isRecalcThisDataset = isRecalculating && recalcDatasetId === activeDataset?.id;

  useEffect(() => {
    if (!activeDataset) return;
    const controller = new AbortController();
    const load = async () => {
      try {
        const [s, i, a] = await Promise.all([
          StorageService.getQuestionStatsEfficient(activeDataset.id),
          StorageService.getImportLogs(activeDataset.id),
          StorageService.getActivityLogs(activeDataset.id, 10),
        ]);
        setStats(s);
        setImports(i.slice(0, 5));
        setActivities(a);

        const [jobs, snaps] = await Promise.all([
          StorageService.getAIJobs(50),
          StorageService.getSnapshots(activeDataset.id),
        ]);
        const timelineItems: Array<{ ts: number; type: string; desc: string }> = [
          ...jobs.map(j => ({ ts: new Date(j.created_at).getTime(), type: 'AI Job', desc: `${j.task_type} ${j.status}` })),
          ...snaps.map(s => ({ ts: s.created_at, type: 'Snapshot', desc: `Snapshot v${s.version_number} (${s.question_count} questions)` })),
          ...i.map(x => ({ ts: new Date(x.timestamp).getTime(), type: 'Import', desc: `${x.file_name} (${x.total_detected})` })),
          ...a.filter(x => x.description.toLowerCase().includes('export')).map(x => ({ ts: new Date(x.timestamp).getTime(), type: 'Export', desc: x.description })),
        ].sort((x, y) => y.ts - x.ts).slice(0, 50);
        setTimeline(timelineItems);

        // Dataset intelligence (parallel)
        setIntelligenceLoading(true);
        try {
          const report = await analyzeDatasetWithQueue(activeDataset.id);
          setIntelligence(report);
          setOptimizationSuggestions(getOptimizationSuggestions(report));
        } catch {
          setIntelligence(null);
          setOptimizationSuggestions([]);
        }
        setIntelligenceLoading(false);

        // Load taxonomy coverage
        const taxTopics = (await StorageService.getSetting('taxonomy_topics')) as TaxonomyTopic[] | undefined;
        if (taxTopics && taxTopics.length > 0) {
          const updated = await TopicHarvesterService.countCurrentMCQs(activeDataset.id, taxTopics);
          const undercovered = TopicHarvesterService.getUndercoveredTopics(updated);
          const avgCov = updated.length > 0
            ? updated.reduce((s, t) => s + TopicHarvesterService.getCoverage(t), 0) / updated.length
            : 0;
          setTaxonomyCoverage({ total: updated.length, undercovered: undercovered.length, avgCoverage: avgCov });
        }
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') return;
        console.error('Dashboard load failed:', err);
        toast({ title: 'Database operation failed', description: 'Try refreshing the page.', variant: 'destructive' });
      } finally {
        // Only set loading false if we weren't aborted
        if (!controller.signal.aborted) {
          setIntelligenceLoading(false);
        }
      }
    };
    load();

    // Factory state subscription
    const unsubFactory = ProductionFactoryDaemon.subscribe(() => {
      setFactoryState(ProductionFactoryDaemon.getState());
      ProductionFactoryDaemon.getDailyLog().then(setFactoryLog);
    });
    ProductionFactoryDaemon.getDailyLog().then(setFactoryLog);

    return () => { controller.abort(); unsubFactory(); };
  }, [activeDataset, toast]);

  if (!activeDataset) {
    return (
      <EmptyState
        icon={Database}
        title="No Active Dataset"
        subtitle="Create a dataset to begin importing and managing MCQs."
        actionLabel="Create Your First Dataset"
        onAction={() => document.querySelector<HTMLButtonElement>('[data-create-dataset]')?.click()}
      />
    );
  }

  const summary = activeDataset.summary;

  const healthColor = isRecalcThisDataset ? 'text-muted-foreground' :
    activeDataset.health_score >= 90 ? 'text-status-complete' :
    activeDataset.health_score >= 70 ? 'text-status-flagged' : 'text-status-incomplete';

  const healthBg = isRecalcThisDataset ? 'stroke-muted' :
    activeDataset.health_score >= 90 ? 'stroke-status-complete' :
    activeDataset.health_score >= 70 ? 'stroke-status-flagged' : 'stroke-status-incomplete';

  const handleExportSnapshot = async () => {
    if (!activeDataset) return;
    try {
      const json = await exportDatasetSnapshot(activeDataset.id);
      const safeName = activeDataset.name.replace(/[^a-z0-9-_]/gi, '_').toLowerCase();
      const fileName = `dataset-${safeName}-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
      const blob = new Blob([json], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      a.click();
      // Delay revoke to ensure browser has initiated the download before the URL is revoked
      setTimeout(() => URL.revokeObjectURL(url), 100);
      toast({ title: 'Snapshot exported', description: fileName });
    } catch (err) {
      toast({ title: 'Snapshot export failed', description: err instanceof Error ? err.message : 'Unknown error', variant: 'destructive' });
    }
  };

  return (
    <div className="space-y-8 max-w-6xl mx-auto auto-rows-min">
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl font-semibold tracking-tight">Dashboard</h1>
        <p className="text-sm text-muted-foreground">Monitor dataset intelligence and recent activity.</p>
      </div>

      {isRecalcThisDataset && (
        <Card className="border-primary/20 bg-primary/5 shadow-none">
          <CardContent className="py-4 flex items-center gap-4">
            <Loader2 className="w-5 h-5 animate-spin text-primary shrink-0" />
            <div className="flex-1 min-w-0">
              <p className="text-sm font-medium">Recalculating integrity… {recalcProgress}%</p>
              <p className="text-xs text-muted-foreground">Health score locked until complete</p>
            </div>
            <div className="w-48 hidden sm:block">
              <Progress value={recalcProgress} className="h-2" />
            </div>
          </CardContent>
        </Card>
      )}

      {/* Hero Section: Health Ring + Core Stats */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Health Ring Hero */}
        <Card className="lg:col-span-1 flex flex-col items-center justify-center py-8 bg-gradient-to-b from-card to-muted/20">
          <CardHeader className="pb-4 items-center pt-0 text-center">
            <CardTitle className="text-sm font-medium text-muted-foreground uppercase tracking-wider">Overall Health</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col items-center justify-center pb-0">
            <div className="relative w-40 h-40 drop-shadow-sm">
              <svg viewBox="0 0 100 100" className="w-full h-full -rotate-90">
                <circle cx="50" cy="50" r="42" fill="none" className="stroke-muted/30" strokeWidth="8" />
                <circle cx="50" cy="50" r="42" fill="none" className={healthBg} strokeWidth="8"
                  strokeDasharray={isRecalcThisDataset ? '0 264' : `${activeDataset.health_score * 2.64} 264`}
                  strokeLinecap="round" />
              </svg>
              <div className="absolute inset-0 flex items-center justify-center">
                {isRecalcThisDataset ? (
                  <div className="text-center">
                    <Loader2 className="w-6 h-6 animate-spin text-muted-foreground mx-auto" />
                  </div>
                ) : (
                  <span className={`text-4xl font-bold tracking-tighter ${healthColor}`}>{activeDataset.health_score}</span>
                )}
              </div>
            </div>
            <p className="text-xs text-muted-foreground mt-6 text-center max-w-[200px]">
              Based on completeness, uniqueness, and structure metrics.
            </p>
          </CardContent>
        </Card>

        {/* Stats Grid */}
        <div className="lg:col-span-2 grid grid-cols-2 gap-4">
          <StatCard icon={FileText} label="Total Questions" value={stats.total} className="text-primary" />
          <StatCard icon={CheckCircle} label="Complete" value={stats.complete} className="text-status-complete" />
          <StatCard icon={AlertTriangle} label="Flagged" value={stats.flagged} className="text-status-flagged" />
          <StatCard icon={Copy} label="Duplicates" value={summary?.duplicate_count ?? 0} className="text-muted-foreground" />
        </div>
      </div>

      <div className="grid lg:grid-cols-2 gap-6">
        {/* Recent Imports */}
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium text-muted-foreground">Recent Imports</CardTitle>
          </CardHeader>
          <CardContent>
            {imports.length === 0 ? (
              <p className="text-sm text-muted-foreground py-4">No imports yet.</p>
            ) : (
              <div className="space-y-2">
                {imports.map(imp => (
                  <div key={imp.id} className="flex items-center justify-between text-sm py-1.5 border-b last:border-0">
                    <span className="truncate font-medium">{imp.file_name}</span>
                    <span className="text-muted-foreground text-xs">{imp.total_detected} MCQs</span>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>

        {/* Recent Activity */}
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium text-muted-foreground">Recent Activity</CardTitle>
          </CardHeader>
          <CardContent>
            {activities.length === 0 ? (
              <p className="text-sm text-muted-foreground py-4">No activity yet.</p>
            ) : (
              <div className="space-y-2">
                {activities.map(act => (
                  <div key={act.id} className="flex items-start gap-2 text-sm py-1.5 border-b last:border-0">
                    <Activity className="w-3.5 h-3.5 mt-0.5 text-muted-foreground shrink-0" />
                    <div>
                      <p className="text-xs">{act.description}</p>
                      <p className="text-xs text-muted-foreground">{new Date(act.timestamp).toLocaleString()}</p>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Topic Coverage Summary */}
      {taxonomyCoverage && (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium text-muted-foreground flex items-center gap-2">
              <Sprout className="w-4 h-4" /> Topic Coverage
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="flex items-center gap-6 text-xs">
              <div className="text-center">
                <p className="text-lg font-bold">{taxonomyCoverage.total}</p>
                <p className="text-muted-foreground">Topics</p>
              </div>
              <div className="text-center">
                <p className="text-lg font-bold text-status-flagged">{taxonomyCoverage.undercovered}</p>
                <p className="text-muted-foreground">Under-covered</p>
              </div>
              <div className="flex-1">
                <div className="flex items-center justify-between mb-1">
                  <span className="text-muted-foreground">Avg Coverage</span>
                  <span className="font-medium">{(taxonomyCoverage.avgCoverage * 100).toFixed(0)}%</span>
                </div>
                <Progress value={taxonomyCoverage.avgCoverage * 100} className="h-2" />
              </div>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Production Factory Metrics */}
      <Card>
        <CardHeader className="pb-2">
          <div className="flex items-center justify-between gap-2">
            <CardTitle className="text-sm font-medium text-muted-foreground flex items-center gap-2">
              <Factory className="w-4 h-4" /> Production Factory
            </CardTitle>
            <div className="flex items-center gap-2">
              <Badge variant="outline" className={`text-[9px] h-5 ${
                factoryState.status === 'running' ? 'border-status-complete text-status-complete' :
                factoryState.status === 'idle' ? 'border-primary text-primary' :
                'border-muted-foreground text-muted-foreground'
              }`}>
                {factoryState.status === 'running' ? 'Running' : factoryState.status === 'idle' ? 'Idle' : 'Stopped'}
              </Badge>
              {factoryState.status === 'stopped' ? (
                <Button size="sm" variant="outline" className="h-7 text-[11px]" onClick={() => ProductionFactoryDaemon.start()}>
                  <Play className="w-3 h-3 mr-1" /> Start
                </Button>
              ) : (
                <Button size="sm" variant="outline" className="h-7 text-[11px]" onClick={() => ProductionFactoryDaemon.stop()}>
                  <Square className="w-3 h-3 mr-1" /> Stop
                </Button>
              )}
            </div>
          </div>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 text-center text-xs">
            <div>
              <p className="text-lg font-bold">{factoryLog?.generated ?? 0}</p>
              <p className="text-muted-foreground">Generated Today</p>
            </div>
            <div>
              <p className="text-lg font-bold">{(factoryLog?.explanationsAdded ?? 0) + (factoryLog?.rewritten ?? 0)}</p>
              <p className="text-muted-foreground">Improved Today</p>
            </div>
            <div>
              <p className="text-lg font-bold">{factoryLog?.explanationsAdded ?? 0}</p>
              <p className="text-muted-foreground">Explanations</p>
            </div>
            <div>
              <p className="text-lg font-bold">{factoryLog?.topicGapsFilled ?? 0}</p>
              <p className="text-muted-foreground">Gaps Filled</p>
            </div>
          </div>
          {factoryState.lastCycleTime && (
            <p className="text-[10px] text-muted-foreground mt-3 text-center">
              Last cycle: {new Date(factoryState.lastCycleTime).toLocaleString()}
            </p>
          )}
        </CardContent>
      </Card>

      {/* Production Insights */}
      {intelligence && stats.total > 0 && (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium text-muted-foreground flex items-center gap-2">
              <Search className="w-4 h-4" /> Production Insights
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 text-xs">
              <div className="space-y-1">
                <p className="text-[10px] font-semibold text-muted-foreground uppercase">Avg Quality</p>
                <p className={`text-lg font-bold ${intelligence.healthScore >= 75 ? 'text-status-complete' : intelligence.healthScore >= 50 ? 'text-status-flagged' : 'text-status-incomplete'}`}>
                  {intelligence.healthScore}%
                </p>
              </div>
              <div className="space-y-1">
                <p className="text-[10px] font-semibold text-muted-foreground uppercase">Duplicate Rate</p>
                <p className="text-lg font-bold">{Math.round(intelligence.duplicateRatio * 100)}%</p>
              </div>
              <div className="space-y-1">
                <p className="text-[10px] font-semibold text-muted-foreground uppercase">Needs Expansion</p>
                <p className="text-lg font-bold text-status-flagged">{taxonomyCoverage?.undercovered ?? 0}</p>
              </div>
              <div className="space-y-1">
                <p className="text-[10px] font-semibold text-muted-foreground uppercase">AI Success Rate</p>
                <p className="text-lg font-bold text-status-complete">
                  {(() => {
                    const jobs = timeline.filter(t => t.type === 'AI Job');
                    const completed = jobs.filter(j => j.desc.includes('completed')).length;
                    return jobs.length > 0 ? `${Math.round((completed / jobs.length) * 100)}%` : 'N/A';
                  })()}
                </p>
              </div>
            </div>

            {/* Question Type Distribution */}
            {intelligence.questionTypeDistribution && (
              <div className="mt-4 pt-4 border-t border-border">
                <p className="text-[10px] font-semibold text-muted-foreground uppercase mb-2">Question Type Distribution</p>
                <div className="flex gap-1 h-4 rounded overflow-hidden">
                  {QUESTION_TYPES.map((type) => {
                    const pct = (intelligence.questionTypeDistribution?.[type] ?? 0) * 100;
                    if (pct < 1) return null;
                    const colors: Record<QuestionType, string> = {
                      definition: 'bg-blue-500',
                      mechanism: 'bg-emerald-500',
                      comparison: 'bg-amber-500',
                      application: 'bg-purple-500',
                      scenario: 'bg-rose-500',
                    };
                    return (
                      <div
                        key={type}
                        className={`${colors[type]} transition-all`}
                        style={{ width: `${pct}%` }}
                        title={`${type}: ${Math.round(pct)}%`}
                      />
                    );
                  })}
                </div>
                <div className="flex flex-wrap gap-3 mt-2">
                  {QUESTION_TYPES.map((type) => {
                    const pct = Math.round((intelligence.questionTypeDistribution?.[type] ?? 0) * 100);
                    const colors: Record<QuestionType, string> = {
                      definition: 'text-blue-600',
                      mechanism: 'text-emerald-600',
                      comparison: 'text-amber-600',
                      application: 'text-purple-600',
                      scenario: 'text-rose-600',
                    };
                    return (
                      <span key={type} className={`text-[10px] ${colors[type]}`}>
                        <span className="capitalize font-medium">{type}</span> {pct}%
                      </span>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Dataset Entropy Score */}
            {intelligence.topicEntropyScore != null && (
              <div className="mt-3 flex items-center gap-3">
                <BarChart3 className="w-4 h-4 text-muted-foreground" />
                <div className="flex items-center gap-2">
                  <span className="text-[10px] font-semibold text-muted-foreground uppercase">Entropy</span>
                  <span className={`text-sm font-bold ${
                    intelligence.topicEntropyScore >= 0.7 ? 'text-status-complete' :
                    intelligence.topicEntropyScore >= 0.5 ? 'text-status-flagged' :
                    'text-status-incomplete'
                  }`}>
                    {(intelligence.topicEntropyScore * 100).toFixed(0)}%
                  </span>
                  <span className="text-[10px] text-muted-foreground">
                    {intelligence.topicEntropyScore >= 0.7 ? 'Excellent diversity' :
                     intelligence.topicEntropyScore >= 0.5 ? 'Good diversity' :
                     'Low diversity — needs rebalancing'}
                  </span>
                </div>
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {timeline.length > 0 && (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium text-muted-foreground">Activity Timeline</CardTitle>
          </CardHeader>
          <CardContent className="space-y-1.5 max-h-64 overflow-auto">
            {timeline.map((t, idx) => (
              <div key={idx} className="text-xs flex items-start justify-between border-b last:border-b-0 py-1">
                <div>
                  <p className="font-medium">{t.type}</p>
                  <p className="text-muted-foreground">{t.desc}</p>
                </div>
                <span className="text-[10px] text-muted-foreground">{new Date(t.ts).toLocaleString()}</span>
              </div>
            ))}
          </CardContent>
        </Card>
      )}

      {/* Dataset Intelligence */}
      {(intelligence || intelligenceLoading) && stats.total > 0 && (
        <Card>
          <CardHeader className="pb-2">
            <div className="flex items-center justify-between gap-2">
              <CardTitle className="text-sm font-medium text-muted-foreground flex items-center gap-2">
                <Brain className="w-4 h-4" /> Dataset Intelligence
              </CardTitle>
              <Button size="sm" variant="outline" className="h-7 text-[11px]" onClick={handleExportSnapshot}>Export Snapshot</Button>
            </div>
          </CardHeader>
          <CardContent>
            {intelligenceLoading ? (
              <div className="flex items-center gap-2 py-4 justify-center">
                <Loader2 className="w-4 h-4 animate-spin text-muted-foreground" />
                <span className="text-xs text-muted-foreground">Analyzing dataset...</span>
              </div>
            ) : intelligence ? (
              <div className="flex flex-col sm:flex-row gap-6">
                {/* Health Score Ring */}
                <div className="flex items-center justify-center shrink-0">
                  <div className="relative w-20 h-20">
                    <svg viewBox="0 0 100 100" className="w-full h-full -rotate-90">
                      <circle cx="50" cy="50" r="40" fill="none" className="stroke-muted" strokeWidth="10" />
                      <circle cx="50" cy="50" r="40" fill="none" strokeWidth="10"
                        className={intelligence.healthScore >= 75 ? 'stroke-emerald-500' : intelligence.healthScore >= 50 ? 'stroke-amber-500' : 'stroke-destructive'}
                        strokeDasharray={`${intelligence.healthScore * 2.51} 251`}
                        strokeLinecap="round" />
                    </svg>
                    <div className="absolute inset-0 flex flex-col items-center justify-center">
                      <span className="text-lg font-bold">{intelligence.healthScore}</span>
                      <span className="text-[8px] text-muted-foreground">IQ Score</span>
                    </div>
                  </div>
                </div>

                {/* Warnings & Strengths */}
                <div className="flex-1 flex flex-col sm:flex-row gap-4">
                  <div className="flex-1 space-y-1">
                    <p className="text-[10px] font-semibold text-muted-foreground uppercase">Weaknesses</p>
                    {intelligence.qualityWarnings.length === 0 ? (
                      <p className="text-[10px] text-muted-foreground">None detected</p>
                    ) : (
                      intelligence.qualityWarnings.slice(0, 3).map((w, i) => (
                        <Badge key={i} variant="outline" className="text-[9px] h-5 px-1.5 border-amber-400 text-amber-600 block w-fit">
                          {w}
                        </Badge>
                      ))
                    )}
                  </div>
                  <div className="flex-1 space-y-1">
                    <p className="text-[10px] font-semibold text-muted-foreground uppercase">Strengths</p>
                    {intelligence.strengthIndicators.length === 0 ? (
                      <p className="text-[10px] text-muted-foreground">Keep improving!</p>
                    ) : (
                      intelligence.strengthIndicators.slice(0, 3).map((s, i) => (
                        <Badge key={i} variant="outline" className="text-[9px] h-5 px-1.5 border-emerald-400 text-emerald-600 block w-fit">
                          {s}
                        </Badge>
                      ))
                    )}
                  </div>
                </div>

                {/* Optimizer Suggestions (suggest-only) */}
                <div className="shrink-0 space-y-1.5">
                  <p className="text-[10px] font-semibold text-muted-foreground uppercase">Optimizer</p>
                  {optimizationSuggestions.length === 0 ? (
                    <p className="text-[10px] text-muted-foreground">No suggestions right now</p>
                  ) : (
                    <div className="space-y-1">
                      {optimizationSuggestions.map((s, i) => (
                        <Badge
                          key={`${s.action}-${i}`}
                          variant="outline"
                          className={`text-[9px] h-5 px-1.5 block w-fit ${s.priority === 'high' ? 'border-destructive text-destructive' : 'border-amber-400 text-amber-700'}`}
                        >
                          {s.action.replace('_', ' ')}
                        </Badge>
                      ))}
                    </div>
                  )}
                </div>

                {/* Key Metrics */}
                <div className="shrink-0 space-y-1.5">
                  <p className="text-[10px] font-semibold text-muted-foreground uppercase">Metrics</p>
                  <div className="text-[10px] space-y-1">
                    <div className="flex justify-between gap-4">
                      <span className="text-muted-foreground">Avg explanation</span>
                      <span className="font-medium">{Math.round(intelligence.avgExplanationLength)} words</span>
                    </div>
                    <div className="flex justify-between gap-4">
                      <span className="text-muted-foreground">Difficulty balance</span>
                      <span className="font-medium">{Math.round(intelligence.difficultyVariance * 100)}%</span>
                    </div>
                    <div className="flex justify-between gap-4">
                      <span className="text-muted-foreground">Duplicate ratio</span>
                      <span className="font-medium">{Math.round(intelligence.duplicateRatio * 100)}%</span>
                    </div>
                  </div>
                </div>
              </div>
            ) : null}
          </CardContent>
        </Card>
      )}

      {/* Per File Health Table */}
      {imports.length > 0 && imports.some(i => i.file_health_score != null) && (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium text-muted-foreground">Per File Health</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b text-muted-foreground">
                    <th className="text-left py-1.5 font-medium">File</th>
                    <th className="text-right py-1.5 font-medium">Questions</th>
                    <th className="text-right py-1.5 font-medium">Health</th>
                    <th className="text-right py-1.5 font-medium">Duplicates</th>
                  </tr>
                </thead>
                <tbody>
                  {imports.filter(i => i.file_health_score != null).map(imp => (
                    <tr key={imp.id} className="border-b last:border-0">
                      <td className="py-1.5 truncate max-w-[200px]">{imp.file_name}</td>
                      <td className="text-right py-1.5">{imp.total_detected}</td>
                      <td className={`text-right py-1.5 font-medium ${
                        (imp.file_health_score ?? 0) >= 90 ? 'text-status-complete' :
                        (imp.file_health_score ?? 0) >= 70 ? 'text-status-flagged' : 'text-status-incomplete'
                      }`}>{imp.file_health_score}%</td>
                      <td className="text-right py-1.5">{imp.file_duplicate_count ?? 0}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  );
}

function StatCard({ icon: Icon, label, value, className = '' }: {
  icon: React.ElementType; label: string; value: number; className?: string;
}) {
  return (
    <Card>
      <CardContent className="flex items-center gap-3 pt-4 pb-4">
        <Icon className={`w-5 h-5 ${className || 'text-muted-foreground'}`} />
        <div className="space-y-1">
          <p className="text-3xl font-bold tracking-tight">{value.toLocaleString()}</p>
          <p className="text-sm text-muted-foreground font-medium">{label}</p>
        </div>
      </CardContent>
    </Card>
  );
}
