import React, { useState, useEffect, useRef, useCallback } from 'react';
import { useDataset } from '@/contexts/DatasetContext';
import { StorageService } from '@/services/StorageService';
import { TopicHarvesterService } from '@/services/TopicHarvesterService';
import { runHarvest, type HarvestResult, type HarvestLogEntry, type HarvestOptions } from '@/services/HarvestScheduler';
import { AutoHarvestDaemon, type AutoDaemonState, type CycleHistoryEntry } from '@/services/AutoHarvestDaemon';
import type { TaxonomyTopic } from '@/lib/types';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Progress } from '@/components/ui/progress';
import { Textarea } from '@/components/ui/textarea';
import { Separator } from '@/components/ui/separator';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Slider } from '@/components/ui/slider';
import { EmptyState } from '@/components/EmptyState';
import { Database, Sprout, Play, Square, Loader2, CheckCircle, XCircle, AlertTriangle, Info, Zap, Clock, BarChart3, Activity } from 'lucide-react';
import { toast } from '@/hooks/use-toast';

export default function KnowledgeHarvester() {
  const { activeDataset } = useDataset();
  const [topics, setTopics] = useState<TaxonomyTopic[]>([]);
  const [content, setContent] = useState('');
  const [progress, setProgress] = useState(0);
  const [isRunning, setIsRunning] = useState(false);
  const [logs, setLogs] = useState<HarvestLogEntry[]>([]);
  const [lastResult, setLastResult] = useState<HarvestResult | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const logEndRef = useRef<HTMLDivElement>(null);

  // Autonomous engine state
  const [daemonState, setDaemonState] = useState<AutoDaemonState>(AutoHarvestDaemon.getState());
  const [autoLogs, setAutoLogs] = useState<HarvestLogEntry[]>([]);
  const autoLogEndRef = useRef<HTMLDivElement>(null);

  const loadTopics = useCallback(async () => {
    if (!activeDataset) return;
    const saved = (await StorageService.getSetting('taxonomy_topics')) as TaxonomyTopic[] | undefined;
    if (saved && saved.length > 0) {
      const updated = await TopicHarvesterService.countCurrentMCQs(activeDataset.id, saved);
      setTopics(updated);
    } else {
      setTopics([]);
    }
  }, [activeDataset]);

  useEffect(() => { loadTopics(); }, [loadTopics]);

  useEffect(() => {
    logEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [logs]);

  useEffect(() => {
    autoLogEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [autoLogs]);

  // Subscribe to daemon state + logs
  useEffect(() => {
    const unsub1 = AutoHarvestDaemon.subscribe(() => {
      setDaemonState(AutoHarvestDaemon.getState());
    });
    const unsub2 = AutoHarvestDaemon.subscribeToLogs((entry) => {
      setAutoLogs(prev => [...prev.slice(-200), entry]);
    });
    return () => { unsub1(); unsub2(); };
  }, []);

  const handleHarvest = async (count: number) => {
    if (!activeDataset) return;
    if (!content.trim()) {
      toast({ title: 'No content', description: 'Paste educational content to extract concepts from.', variant: 'destructive' });
      return;
    }

    setIsRunning(true);
    setProgress(0);
    setLogs([]);
    setLastResult(null);
    abortRef.current = new AbortController();

    try {
      const taxonomyConfig = (await StorageService.getSetting('taxonomy_config')) as string || '';
      const customDict = (await StorageService.getSetting('concept_dictionary')) as string || '';

      const options: HarvestOptions = {
        targetCount: count,
        content: content.trim(),
        taxonomyConfig,
        customDictionary: customDict.split('\n').map(s => s.trim()).filter(Boolean),
      };

      const result = await runHarvest(
        activeDataset.id,
        options,
        (p) => setProgress(p),
        (entry) => setLogs(prev => [...prev, entry]),
        abortRef.current.signal,
      );

      setLastResult(result);
      await loadTopics();

      if (result.accepted > 0) {
        toast({ title: 'Harvest Complete', description: `${result.accepted} MCQs generated and saved.` });
      } else {
        toast({ title: 'Harvest Complete', description: 'No MCQs were added. Check logs for details.', variant: 'destructive' });
      }
    } catch (err) {
      toast({ title: 'Harvest Failed', description: err instanceof Error ? err.message : 'Unknown error', variant: 'destructive' });
    } finally {
      setIsRunning(false);
      abortRef.current = null;
    }
  };

  const handleAbort = () => {
    abortRef.current?.abort();
    setIsRunning(false);
  };

  const handleDaemonToggle = () => {
    if (AutoHarvestDaemon.isRunning()) {
      AutoHarvestDaemon.stop();
      toast({ title: 'Engine Stopped', description: 'Autonomous harvesting paused.' });
    } else {
      AutoHarvestDaemon.start();
      toast({ title: 'Engine Started', description: 'Autonomous harvesting is now active.' });
    }
  };

  if (!activeDataset) {
    return (
      <EmptyState
        icon={Database}
        title="No Active Dataset"
        subtitle="Create a dataset to begin harvesting knowledge."
      />
    );
  }

  const undercovered = TopicHarvesterService.getUndercoveredTopics(topics);
  const overallCoverage = topics.length > 0
    ? topics.reduce((sum, t) => sum + TopicHarvesterService.getCoverage(t), 0) / topics.length
    : 0;

  return (
    <div className="space-y-6 max-w-6xl mx-auto">
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl font-semibold tracking-tight flex items-center gap-2">
          <Sprout className="w-6 h-6 text-primary" />
          Knowledge Harvester
        </h1>
        <p className="text-sm text-muted-foreground">
          Generate original MCQs from educational content, guided by taxonomy coverage.
        </p>
      </div>

      <Tabs defaultValue="manual" className="w-full">
        <TabsList className="grid w-full grid-cols-2">
          <TabsTrigger value="manual" className="gap-2">
            <Sprout className="w-4 h-4" /> Manual Harvest
          </TabsTrigger>
          <TabsTrigger value="autonomous" className="gap-2">
            <Zap className="w-4 h-4" /> Autonomous Engine
            {daemonState.status === 'running' && (
              <span className="ml-1 w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
            )}
          </TabsTrigger>
        </TabsList>

        {/* ── Manual Harvest Tab ── */}
        <TabsContent value="manual" className="space-y-6 mt-6">
          {/* Coverage Summary */}
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            <SummaryCard label="Total Topics" value={topics.length} />
            <SummaryCard label="Under-covered" value={undercovered.length} className="text-destructive" />
            <SummaryCard label="Overall Coverage" value={`${(overallCoverage * 100).toFixed(0)}%`} />
            <SummaryCard label="Last Accepted" value={lastResult?.accepted ?? '—'} className="text-emerald-600" />
          </div>

          {/* Coverage Table */}
          {topics.length > 0 && <TopicCoverageTable topics={topics} />}

          {topics.length === 0 && (
            <Card className="border-dashed border-primary/30 bg-primary/5">
              <CardContent className="py-6 text-center text-sm text-muted-foreground space-y-1">
                <Info className="w-5 h-5 mx-auto text-primary mb-2" />
                <p className="font-medium text-foreground">No taxonomy topics configured</p>
                <p>Content-based generation is active — MCQs will be generated directly from your pasted content.</p>
                <p className="text-[10px]">For targeted generation, set up topics in <strong>Settings → Taxonomy & Concepts</strong>.</p>
              </CardContent>
            </Card>
          )}

          {/* Content Input */}
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-sm font-medium text-muted-foreground">Educational Content</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              <Textarea
                value={content}
                onChange={e => setContent(e.target.value)}
                placeholder="Paste educational content here..."
                className="min-h-[150px] font-mono text-xs"
                disabled={isRunning}
              />
              <div className="flex items-center gap-2 text-[10px] text-muted-foreground">
                <Info className="w-3 h-3" />
                <span>{content.split(/\s+/).filter(Boolean).length} words</span>
              </div>
            </CardContent>
          </Card>

          {/* Controls */}
          <div className="flex flex-wrap gap-3">
            <Button onClick={() => handleHarvest(10)} disabled={isRunning || !content.trim()} className="rounded-xl">
              {isRunning ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : <Play className="w-4 h-4 mr-2" />}
              Generate 10 MCQs
            </Button>
            <Button onClick={() => handleHarvest(50)} disabled={isRunning || !content.trim()} variant="secondary" className="rounded-xl">
              Generate 50 MCQs
            </Button>
            {isRunning && (
              <Button variant="destructive" onClick={handleAbort} className="rounded-xl">
                <Square className="w-4 h-4 mr-2" /> Abort
              </Button>
            )}
          </div>

          {(isRunning || progress > 0) && (
            <Card>
              <CardContent className="py-4">
                <div className="space-y-2">
                  <div className="flex items-center justify-between text-sm">
                    <span className="font-medium">Progress</span>
                    <span className="text-muted-foreground">{progress}%</span>
                  </div>
                  <Progress value={progress} className="h-2" />
                </div>
              </CardContent>
            </Card>
          )}

          {logs.length > 0 && <LogPanel logs={logs} logEndRef={logEndRef} title="Pipeline Log" />}

          {lastResult && (
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-sm font-medium text-muted-foreground">Harvest Results</CardTitle>
              </CardHeader>
              <CardContent>
                <div className="grid grid-cols-2 md:grid-cols-5 gap-4 text-center text-xs">
                  <div><p className="text-lg font-bold text-foreground">{lastResult.generated}</p><p className="text-muted-foreground">Generated</p></div>
                  <div><p className="text-lg font-bold text-emerald-600">{lastResult.accepted}</p><p className="text-muted-foreground">Accepted</p></div>
                  <div><p className="text-lg font-bold text-destructive">{lastResult.duplicatesRejected}</p><p className="text-muted-foreground">Duplicates</p></div>
                  <div><p className="text-lg font-bold text-amber-600">{lastResult.qualityRejected}</p><p className="text-muted-foreground">Quality Fails</p></div>
                  <div><p className="text-lg font-bold text-primary">{lastResult.tokensUsed}</p><p className="text-muted-foreground">Tokens Used</p></div>
                </div>
              </CardContent>
            </Card>
          )}
        </TabsContent>

        {/* ── Autonomous Engine Tab ── */}
        <TabsContent value="autonomous" className="space-y-6 mt-6">
          {/* Engine Control */}
          <Card>
            <CardHeader className="pb-3">
              <div className="flex items-center justify-between">
                <CardTitle className="text-sm font-medium flex items-center gap-2">
                  <Zap className="w-4 h-4 text-primary" />
                  Autonomous Engine
                </CardTitle>
                <div className="flex items-center gap-3">
                  <Badge variant={daemonState.status === 'running' ? 'default' : 'secondary'} className="gap-1.5">
                    <span className={`w-2 h-2 rounded-full ${daemonState.status === 'running' ? 'bg-emerald-400 animate-pulse' : 'bg-muted-foreground'}`} />
                    {daemonState.status === 'running' ? 'Running' : 'Stopped'}
                  </Badge>
                  <Button
                    size="sm"
                    variant={daemonState.status === 'running' ? 'destructive' : 'default'}
                    onClick={handleDaemonToggle}
                    className="rounded-xl"
                  >
                    {daemonState.status === 'running' ? (
                      <><Square className="w-3 h-3 mr-1.5" /> Stop</>
                    ) : (
                      <><Play className="w-3 h-3 mr-1.5" /> Start</>
                    )}
                  </Button>
                </div>
              </div>
            </CardHeader>
            <CardContent>
              <div className="grid grid-cols-2 md:grid-cols-4 gap-4 text-center">
                <div className="space-y-1">
                  <p className="text-2xl font-bold text-foreground">{daemonState.dailyGenerated}</p>
                  <p className="text-[10px] text-muted-foreground">Generated Today</p>
                  <Progress value={(daemonState.dailyGenerated / daemonState.dailyLimit) * 100} className="h-1.5" />
                  <p className="text-[9px] text-muted-foreground">/ {daemonState.dailyLimit} limit</p>
                </div>
                <div className="space-y-1">
                  <p className="text-2xl font-bold text-foreground">
                    {daemonState.lastCycleTime ? formatTimeAgo(daemonState.lastCycleTime) : '—'}
                  </p>
                  <p className="text-[10px] text-muted-foreground">Last Cycle</p>
                </div>
                <div className="space-y-1">
                  <p className="text-2xl font-bold text-foreground">
                    {Math.round(daemonState.intervalMs / 60000)}m
                  </p>
                  <p className="text-[10px] text-muted-foreground">Cycle Interval</p>
                </div>
                <div className="space-y-1">
                  <p className="text-2xl font-bold text-foreground">
                    {daemonState.isCycleActive ? '🔄' : '⏸'}
                  </p>
                  <p className="text-[10px] text-muted-foreground">
                    {daemonState.isCycleActive ? 'Cycle Active' : 'Idle'}
                  </p>
                </div>
              </div>
            </CardContent>
          </Card>

          {/* Settings */}
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-sm font-medium text-muted-foreground">Engine Settings</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="space-y-2">
                <div className="flex justify-between text-xs">
                  <span>Daily Generation Limit</span>
                  <span className="font-medium">{daemonState.dailyLimit}</span>
                </div>
                <Slider
                  value={[daemonState.dailyLimit]}
                  min={10}
                  max={500}
                  step={10}
                  onValueChange={([v]) => AutoHarvestDaemon.setDailyLimit(v)}
                />
              </div>
              <div className="space-y-2">
                <div className="flex justify-between text-xs">
                  <span>Cycle Interval</span>
                  <span className="font-medium">{Math.round(daemonState.intervalMs / 60000)} min</span>
                </div>
                <Slider
                  value={[daemonState.intervalMs / 60000]}
                  min={5}
                  max={120}
                  step={5}
                  onValueChange={([v]) => AutoHarvestDaemon.setInterval(v * 60000)}
                />
              </div>
            </CardContent>
          </Card>

          {/* Coverage Dashboard */}
          {topics.length > 0 && (
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-sm font-medium text-muted-foreground flex items-center gap-2">
                  <BarChart3 className="w-4 h-4" /> Coverage Dashboard
                </CardTitle>
              </CardHeader>
              <CardContent>
                <div className="space-y-2">
                  {topics
                    .sort((a, b) => TopicHarvesterService.getCoverage(a) - TopicHarvesterService.getCoverage(b))
                    .slice(0, 10)
                    .map(t => {
                      const cov = TopicHarvesterService.getCoverage(t);
                      return (
                        <div key={t.id} className="flex items-center gap-3 text-xs">
                          <span className="w-32 truncate font-medium">{t.topic}</span>
                          <Progress
                            value={cov * 100}
                            className={`h-2 flex-1 ${cov < 0.5 ? '[&>div]:bg-destructive' : cov < 0.8 ? '[&>div]:bg-amber-500' : '[&>div]:bg-emerald-500'}`}
                          />
                          <span className="w-16 text-right text-muted-foreground">
                            {t.current_mcq_count}/{t.target_mcq_count}
                          </span>
                        </div>
                      );
                    })}
                </div>
              </CardContent>
            </Card>
          )}

          {/* Cycle History */}
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-sm font-medium text-muted-foreground flex items-center gap-2">
                <Clock className="w-4 h-4" /> Cycle History
              </CardTitle>
            </CardHeader>
            <CardContent>
              {daemonState.cycleHistory.length === 0 ? (
                <p className="text-xs text-muted-foreground text-center py-4">No harvest cycles yet. Start the engine to begin.</p>
              ) : (
                <div className="space-y-2">
                  {[...daemonState.cycleHistory].reverse().map(cycle => (
                    <CycleRow key={cycle.id} cycle={cycle} />
                  ))}
                </div>
              )}
            </CardContent>
          </Card>

          {/* Live Log */}
          {autoLogs.length > 0 && (
            <LogPanel logs={autoLogs} logEndRef={autoLogEndRef} title="Live Harvest Log" />
          )}
        </TabsContent>
      </Tabs>
    </div>
  );
}

// ── Sub-components ──

function SummaryCard({ label, value, className }: { label: string; value: string | number; className?: string }) {
  return (
    <Card className="text-center py-4">
      <p className={`text-2xl font-bold ${className || 'text-foreground'}`}>{value}</p>
      <p className="text-[10px] text-muted-foreground mt-1">{label}</p>
    </Card>
  );
}

function LogIcon({ type }: { type: HarvestLogEntry['type'] }) {
  switch (type) {
    case 'success': return <CheckCircle className="w-3 h-3 text-emerald-500 mt-0.5 shrink-0" />;
    case 'warning': return <AlertTriangle className="w-3 h-3 text-amber-500 mt-0.5 shrink-0" />;
    case 'error': return <XCircle className="w-3 h-3 text-destructive mt-0.5 shrink-0" />;
    default: return <Info className="w-3 h-3 text-muted-foreground mt-0.5 shrink-0" />;
  }
}

function LogPanel({ logs, logEndRef, title }: { logs: HarvestLogEntry[]; logEndRef: React.RefObject<HTMLDivElement>; title: string }) {
  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-sm font-medium text-muted-foreground flex items-center gap-2">
          <Activity className="w-4 h-4" /> {title}
        </CardTitle>
      </CardHeader>
      <CardContent>
        <div className="space-y-1 max-h-64 overflow-y-auto font-mono text-[11px]">
          {logs.map((entry, i) => (
            <div key={i} className="flex items-start gap-2 py-1">
              <LogIcon type={entry.type} />
              <span className="text-muted-foreground shrink-0 w-16">[{entry.step}]</span>
              <span className={entry.type === 'error' ? 'text-destructive' : entry.type === 'warning' ? 'text-amber-600' : entry.type === 'success' ? 'text-emerald-600' : 'text-foreground'}>
                {entry.message}
              </span>
            </div>
          ))}
          <div ref={logEndRef} />
        </div>
      </CardContent>
    </Card>
  );
}

function TopicCoverageTable({ topics }: { topics: TaxonomyTopic[] }) {
  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-sm font-medium text-muted-foreground">Topic Coverage</CardTitle>
      </CardHeader>
      <CardContent>
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="border-b text-muted-foreground">
                <th className="text-left py-2 px-2">Topic</th>
                <th className="text-left py-2 px-2">Subject</th>
                <th className="text-center py-2 px-2">Target</th>
                <th className="text-center py-2 px-2">Current</th>
                <th className="text-center py-2 px-2 min-w-[120px]">Coverage</th>
                <th className="text-center py-2 px-2">Priority</th>
                <th className="text-center py-2 px-2">Status</th>
              </tr>
            </thead>
            <tbody>
              {topics.map(t => {
                const cov = TopicHarvesterService.getCoverage(t);
                const covPct = (cov * 100).toFixed(0);
                return (
                  <tr key={t.id} className="border-b last:border-0 hover:bg-muted/30">
                    <td className="py-2 px-2 font-medium">{t.topic}</td>
                    <td className="py-2 px-2 text-muted-foreground">{t.subject}</td>
                    <td className="py-2 px-2 text-center">{t.target_mcq_count}</td>
                    <td className="py-2 px-2 text-center">{t.current_mcq_count}</td>
                    <td className="py-2 px-2">
                      <div className="flex items-center gap-2">
                        <Progress
                          value={cov * 100}
                          className={`h-2 flex-1 ${cov < 0.5 ? '[&>div]:bg-destructive' : cov < 0.8 ? '[&>div]:bg-amber-500' : '[&>div]:bg-emerald-500'}`}
                        />
                        <span className="text-[10px] w-8 text-right">{covPct}%</span>
                      </div>
                    </td>
                    <td className="py-2 px-2 text-center">
                      <Badge variant="outline" className={`text-[10px] ${t.priority === 'high' ? 'border-destructive text-destructive' : t.priority === 'medium' ? 'border-amber-500 text-amber-600' : 'border-muted'}`}>
                        {t.priority}
                      </Badge>
                    </td>
                    <td className="py-2 px-2 text-center">
                      <Badge variant={t.status === 'complete' ? 'default' : 'secondary'} className="text-[10px]">
                        {t.status}
                      </Badge>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </CardContent>
    </Card>
  );
}

function CycleRow({ cycle }: { cycle: CycleHistoryEntry }) {
  const time = new Date(cycle.completedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const date = new Date(cycle.completedAt).toLocaleDateString([], { month: 'short', day: 'numeric' });
  const hasErrors = cycle.errors.length > 0;

  return (
    <div className="flex items-center gap-3 py-2 px-3 rounded-lg bg-muted/30 text-xs">
      <div className="flex items-center gap-1.5 text-muted-foreground shrink-0">
        <Clock className="w-3 h-3" />
        <span>{date} {time}</span>
      </div>
      <Separator orientation="vertical" className="h-4" />
      <div className="flex items-center gap-3 flex-1 flex-wrap">
        <span className="text-muted-foreground">Sources: <strong className="text-foreground">{cycle.sourcesScanned}</strong></span>
        <span className="text-muted-foreground">Events: <strong className="text-foreground">{cycle.eventsDetected}</strong></span>
        <span className="text-muted-foreground">Concepts: <strong className="text-foreground">{cycle.conceptsExtracted}</strong></span>
        <span className="text-muted-foreground">Accepted: <strong className="text-emerald-600">{cycle.mcqsAccepted}</strong></span>
      </div>
      {hasErrors && (
        <Badge variant="destructive" className="text-[9px] shrink-0">{cycle.errors.length} errors</Badge>
      )}
    </div>
  );
}

function formatTimeAgo(ts: number): string {
  const diff = Math.floor((Date.now() - ts) / 1000);
  if (diff < 60) return `${diff}s ago`;
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  return `${Math.floor(diff / 86400)}d ago`;
}
