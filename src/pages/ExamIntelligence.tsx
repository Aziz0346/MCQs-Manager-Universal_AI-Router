import React, { useState, useEffect, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { useDataset } from '@/contexts/DatasetContext';
import {
  Radar, RefreshCw, Play, FileText, Bell, Calendar, BookOpen,
  Plus, Loader2, CheckCircle2, AlertCircle, Clock, FileDown,
  Settings2, ExternalLink, Trash2, Edit2, TrendingUp, Target,
  Zap, Timer, BarChart3
} from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Progress } from '@/components/ui/progress';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter,
  DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import { Label } from '@/components/ui/label';
import { toast } from '@/hooks/use-toast';
import { ExamSourceRegistry } from '@/services/ExamSourceRegistry';
import { ExamSourceMonitor } from '@/services/ExamSourceMonitor';
import { PastPaperRadar } from '@/services/PastPaperRadar';
import { harvestSyllabusFromText } from '@/services/SyllabusHarvester';
import { ExamIntelligenceEngine, type UpcomingExam, type HarvestRecommendation } from '@/services/ExamIntelligenceEngine';
import { runTargetedHarvest, type HarvestLogEntry } from '@/services/HarvestScheduler';
import { TopicHarvesterService } from '@/services/TopicHarvesterService';
import { StorageService } from '@/services/StorageService';
import type { ExamSource, ExamEvent, ExamSourceParserType, TaxonomyTopic } from '@/lib/types';

const EVENT_TYPE_ICONS: Record<string, React.ReactNode> = {
  advertisement: <Bell className="w-4 h-4" />,
  syllabus: <BookOpen className="w-4 h-4" />,
  exam_schedule: <Calendar className="w-4 h-4" />,
  past_paper: <FileText className="w-4 h-4" />,
  answer_key: <FileDown className="w-4 h-4" />,
};

const EVENT_TYPE_COLORS: Record<string, string> = {
  advertisement: 'bg-blue-500/10 text-blue-600 dark:text-blue-400',
  syllabus: 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400',
  exam_schedule: 'bg-amber-500/10 text-amber-600 dark:text-amber-400',
  past_paper: 'bg-purple-500/10 text-purple-600 dark:text-purple-400',
  answer_key: 'bg-rose-500/10 text-rose-600 dark:text-rose-400',
};

export default function ExamIntelligence() {
  const { t } = useTranslation();
  const { activeDataset } = useDataset();
  const [sources, setSources] = useState<ExamSource[]>([]);
  const [events, setEvents] = useState<ExamEvent[]>([]);
  const [scanning, setScanning] = useState(false);
  const [scanProgress, setScanProgress] = useState('');
  const [processing, setProcessing] = useState<string | null>(null);
  const [eventCounts, setEventCounts] = useState<Record<string, number>>({});

  // Source Management State
  const [isSourceDialogOpen, setIsSourceDialogOpen] = useState(false);
  const [editingSource, setEditingSource] = useState<Partial<ExamSource> | null>(null);
  const [savingSource, setSavingSource] = useState(false);

  // Syllabus harvester state
  const [syllabusText, setSyllabusText] = useState('');
  const [syllabusSubject, setSyllabusSubject] = useState('');
  const [harvesting, setHarvesting] = useState(false);

  // Predictive dashboard state
  const [upcomingExams, setUpcomingExams] = useState<UpcomingExam[]>([]);
  const [recommendations, setRecommendations] = useState<HarvestRecommendation[]>([]);
  const [readinessData, setReadinessData] = useState<{ topic: string; subject: string; coverage: number; current: number; target: number }[]>([]);
  const [generatingId, setGeneratingId] = useState<string | null>(null);
  const [genLogs, setGenLogs] = useState<HarvestLogEntry[]>([]);

  const loadData = useCallback(async () => {
    const [s, e, c] = await Promise.all([
      ExamSourceRegistry.getAll(),
      ExamSourceMonitor.getAllEvents(),
      ExamSourceMonitor.getEventCounts(),
    ]);
    setSources(s);
    setEvents(e.sort((a, b) => b.created_at.localeCompare(a.created_at)));
    setEventCounts(c);

    // Load predictive data
    const upcoming = ExamIntelligenceEngine.getUpcomingExams(e);
    setUpcomingExams(upcoming);

    if (activeDataset) {
      const recs = await ExamIntelligenceEngine.getRecommendations(activeDataset.id);
      setRecommendations(recs);

      // Build readiness from taxonomy
      const taxonomy = ((await StorageService.getSetting('taxonomy_topics')) as TaxonomyTopic[]) || [];
      if (taxonomy.length > 0) {
        const updated = await TopicHarvesterService.countCurrentMCQs(activeDataset.id, taxonomy);
        const readiness = updated
          .filter(t => t.status === 'active')
          .map(t => ({
            topic: t.topic,
            subject: t.subject,
            coverage: Math.round(TopicHarvesterService.getCoverage(t) * 100),
            current: t.current_mcq_count,
            target: t.target_mcq_count,
          }))
          .sort((a, b) => a.coverage - b.coverage);
        setReadinessData(readiness);
      }
    }
  }, [activeDataset]);

  useEffect(() => { loadData(); }, [loadData]);

  // ── Handlers (same as before) ──

  const handleAddAllPresets = async () => {
    await ExamSourceRegistry.addAllPresets();
    await loadData();
    toast({ title: 'Presets added', description: '6 exam source presets loaded.' });
  };

  const handleScanAll = async () => {
    if (sources.length === 0) {
      toast({ title: 'No sources', description: 'Add exam sources first.', variant: 'destructive' });
      return;
    }
    setScanning(true);
    setScanProgress('Initializing parallel scan...');
    try {
      const { events: newEvents, errors } = await ExamSourceMonitor.checkAllSources((name, i, total) => {
        setScanProgress(`Checking ${name} (${Math.round((i / total) * 100)}%)...`);
      });
      const successCount = sources.length - errors.length;
      toast({
        title: errors.length === 0 ? 'Scan Complete' : 'Scan Completed with Issues',
        description: errors.length > 0
          ? `Found ${newEvents.length} events. ${successCount}/${sources.length} sources OK.`
          : `Found ${newEvents.length} new events across ${sources.length} sources.`,
        variant: errors.length > 0 ? 'destructive' : 'default',
      });
      await loadData();
    } catch (err) {
      toast({ title: 'Scan Failed', description: String(err), variant: 'destructive' });
    } finally {
      setScanning(false);
      setScanProgress('');
    }
  };

  const handleProcessEvent = async (event: ExamEvent) => {
    if (!activeDataset) {
      toast({ title: 'No dataset', description: 'Select a dataset first.', variant: 'destructive' });
      return;
    }
    setProcessing(event.id);
    try {
      if (event.event_type === 'past_paper' && event.document_url) {
        const result = await PastPaperRadar.processPastPaper(event, activeDataset.id);
        toast({
          title: 'Past paper processed',
          description: `Detected: ${result.totalDetected}, Imported: ${result.imported}, Duplicates: ${result.duplicates}`,
        });
      } else {
        await ExamSourceMonitor.markProcessed(event.id);
        toast({ title: 'Event marked as processed' });
      }
      await loadData();
    } catch (err) {
      toast({ title: 'Processing failed', description: String(err), variant: 'destructive' });
    } finally {
      setProcessing(null);
    }
  };

  const handleProcessAll = async () => {
    const pending = events.filter(e => !e.processed);
    for (const event of pending) {
      await handleProcessEvent(event);
    }
  };

  const handleHarvestSyllabus = async () => {
    if (!syllabusText.trim() || !syllabusSubject.trim()) {
      toast({ title: 'Missing input', description: 'Enter syllabus text and subject name.', variant: 'destructive' });
      return;
    }
    setHarvesting(true);
    try {
      const result = await harvestSyllabusFromText(syllabusText, syllabusSubject);
      toast({
        title: 'Syllabus harvested',
        description: `Added ${result.added} topics, skipped ${result.skipped} duplicates.`,
      });
      setSyllabusText('');
      setSyllabusSubject('');
    } catch (err) {
      toast({ title: 'Harvest failed', description: String(err), variant: 'destructive' });
    } finally {
      setHarvesting(false);
    }
  };

  const handleRemoveSource = async (id: string) => {
    if (!confirm('Are you sure you want to remove this source?')) return;
    await ExamSourceRegistry.remove(id);
    await loadData();
    toast({ title: 'Source removed' });
  };

  const handleOpenSourceDialog = (source?: ExamSource) => {
    setEditingSource(source || {
      name: '', base_url: '', advertisements_url: '', syllabus_url: '',
      past_papers_url: '', parser_type: 'generic', check_interval_hours: 24, allowed_domains: [],
    });
    setIsSourceDialogOpen(true);
  };

  const handleSaveSource = async () => {
    if (!editingSource?.name || !editingSource?.base_url) {
      toast({ title: 'Validation Error', description: 'Name and Base URL are required.', variant: 'destructive' });
      return;
    }
    setSavingSource(true);
    try {
      if (editingSource.id) {
        await ExamSourceRegistry.update(editingSource as ExamSource);
      } else {
        const domains = editingSource.allowed_domains?.length
          ? editingSource.allowed_domains
          : [new URL(editingSource.base_url).hostname];
        await ExamSourceRegistry.add({ ...editingSource, allowed_domains: domains } as Omit<ExamSource, 'id'>);
      }
      setIsSourceDialogOpen(false);
      await loadData();
    } catch (err) {
      toast({ title: 'Save failed', description: String(err), variant: 'destructive' });
    } finally {
      setSavingSource(false);
    }
  };

  const handleStartTargeted = async (rec: HarvestRecommendation) => {
    if (!activeDataset) {
      toast({ title: 'No dataset', variant: 'destructive' });
      return;
    }
    setGeneratingId(rec.id);
    setGenLogs([]);
    try {
      const taxonomy = ((await StorageService.getSetting('taxonomy_topics')) as TaxonomyTopic[]) || [];
      const topic = taxonomy.find(t => t.id === rec.id);
      if (!topic) throw new Error('Topic not found');

      const content = `${rec.topicName} ${rec.subject} exam preparation concepts`;
      const result = await runTargetedHarvest(
        activeDataset.id,
        [{ topic, examName: rec.examName, gap: rec.gap }],
        content,
        undefined,
        (entry) => setGenLogs(prev => [...prev.slice(-50), entry]),
      );
      toast({
        title: 'Targeted generation complete',
        description: `Generated ${result.accepted} MCQs for ${rec.topicName}.`,
      });
      await loadData();
    } catch (err) {
      toast({ title: 'Generation failed', description: String(err), variant: 'destructive' });
    } finally {
      setGeneratingId(null);
    }
  };

  const pendingCount = events.filter(e => !e.processed).length;

  const timeSince = (iso?: string) => {
    if (!iso) return 'Never';
    const diff = Date.now() - new Date(iso).getTime();
    const hours = Math.floor(diff / 3600000);
    if (hours < 1) return 'Just now';
    if (hours < 24) return `${hours}h ago`;
    return `${Math.floor(hours / 24)}d ago`;
  };

  const coverageColor = (pct: number) =>
    pct >= 70 ? 'text-emerald-600 dark:text-emerald-400' :
    pct >= 40 ? 'text-amber-600 dark:text-amber-400' :
    'text-red-600 dark:text-red-400';

  const coverageBarColor = (pct: number) =>
    pct >= 70 ? '[&>div]:bg-emerald-500' :
    pct >= 40 ? '[&>div]:bg-amber-500' :
    '[&>div]:bg-red-500';

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-foreground flex items-center gap-2">
            <Radar className="w-6 h-6 text-primary" />
            {t('sidebar.exam_intelligence')}
          </h1>
          <p className="text-sm text-muted-foreground mt-1">
            Monitor exams, predict priorities, and generate targeted MCQs
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" size="sm" onClick={() => handleOpenSourceDialog()}>
            <Plus className="w-4 h-4 mr-1" /> Add Source
          </Button>
          <Button variant="outline" size="sm" onClick={handleAddAllPresets}>
            <Settings2 className="w-4 h-4 mr-1" /> Load Presets
          </Button>
          <Button size="sm" onClick={handleScanAll} disabled={scanning}>
            {scanning ? <Loader2 className="w-4 h-4 mr-1 animate-spin" /> : <RefreshCw className="w-4 h-4 mr-1" />}
            {scanning ? scanProgress : 'Scan All'}
          </Button>
        </div>
      </div>

      {/* Summary Stats */}
      <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
        {[
          { label: 'Past Papers', key: 'past_paper', icon: <FileText className="w-4 h-4" /> },
          { label: 'Syllabuses', key: 'syllabus', icon: <BookOpen className="w-4 h-4" /> },
          { label: 'Advertisements', key: 'advertisement', icon: <Bell className="w-4 h-4" /> },
          { label: 'Answer Keys', key: 'answer_key', icon: <FileDown className="w-4 h-4" /> },
          { label: 'Pending', key: 'pending', icon: <Clock className="w-4 h-4" /> },
        ].map(item => (
          <Card key={item.key}>
            <CardContent className="pt-4 pb-3 px-4 flex items-center gap-3">
              <div className="text-muted-foreground">{item.icon}</div>
              <div>
                <div className="text-xl font-bold text-foreground">{item.key === 'pending' ? pendingCount : (eventCounts[item.key] || 0)}</div>
                <div className="text-xs text-muted-foreground">{item.label}</div>
              </div>
            </CardContent>
          </Card>
        ))}
      </div>

      <Tabs defaultValue="predictive" className="space-y-4">
        <TabsList className="grid w-full grid-cols-4">
          <TabsTrigger value="predictive" className="flex items-center gap-1.5">
            <TrendingUp className="w-3.5 h-3.5" /> Predictive
          </TabsTrigger>
          <TabsTrigger value="sources" className="flex items-center gap-1.5">
            <Radar className="w-3.5 h-3.5" /> Sources
          </TabsTrigger>
          <TabsTrigger value="events" className="flex items-center gap-1.5">
            <Bell className="w-3.5 h-3.5" /> Events
          </TabsTrigger>
          <TabsTrigger value="syllabus" className="flex items-center gap-1.5">
            <BookOpen className="w-3.5 h-3.5" /> Syllabus
          </TabsTrigger>
        </TabsList>

        {/* ═══════ PREDICTIVE TAB ═══════ */}
        <TabsContent value="predictive" className="space-y-4">
          {/* Upcoming Exams Timeline */}
          <Card>
            <CardHeader>
              <CardTitle className="text-base flex items-center gap-2">
                <Timer className="w-4 h-4 text-primary" />
                {t('exam_intelligence.upcoming_exams')}
              </CardTitle>
            </CardHeader>
            <CardContent>
              {upcomingExams.length === 0 ? (
                <p className="text-sm text-muted-foreground text-center py-6">
                  {t('exam_intelligence.no_upcoming')}
                </p>
              ) : (
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  {upcomingExams.map(exam => (
                    <div key={exam.id} className="relative p-4 rounded-xl border bg-card hover:shadow-md transition-shadow">
                      <div className="flex items-start justify-between mb-2">
                        <div>
                          <div className="font-bold text-sm text-foreground">{exam.examName}</div>
                          <div className="text-xs text-muted-foreground">{exam.organization}</div>
                        </div>
                        {exam.daysAway != null && (
                          <Badge variant={exam.daysAway <= 30 ? 'destructive' : exam.daysAway <= 60 ? 'default' : 'secondary'} className="font-mono text-xs">
                            {exam.daysAway}d
                          </Badge>
                        )}
                      </div>
                      <div className="flex items-center gap-2 mt-3">
                        {exam.syllabusDetected ? (
                          <Badge variant="outline" className="text-[10px] bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/20">
                            <CheckCircle2 className="w-3 h-3 mr-1" /> Syllabus
                          </Badge>
                        ) : (
                          <Badge variant="outline" className="text-[10px] bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-500/20">
                            <AlertCircle className="w-3 h-3 mr-1" /> No Syllabus
                          </Badge>
                        )}
                        {exam.subjects.length > 0 && (
                          <span className="text-[10px] text-muted-foreground">
                            {exam.subjects.length} subject{exam.subjects.length !== 1 ? 's' : ''}
                          </span>
                        )}
                      </div>
                      {exam.estimatedDate && (
                        <div className="text-[10px] text-muted-foreground mt-2 flex items-center gap-1">
                          <Calendar className="w-3 h-3" /> {exam.estimatedDate}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>

          {/* Topic Readiness Meter */}
          <Card>
            <CardHeader>
              <CardTitle className="text-base flex items-center gap-2">
                <BarChart3 className="w-4 h-4 text-primary" />
                {t('exam_intelligence.topic_readiness')}
              </CardTitle>
              <CardDescription className="text-xs">
                Coverage progress per topic, sorted by lowest coverage first
              </CardDescription>
            </CardHeader>
            <CardContent>
              {readinessData.length === 0 ? (
                <p className="text-sm text-muted-foreground text-center py-4">
                  Configure taxonomy topics to see readiness data.
                </p>
              ) : (
                <div className="space-y-3 max-h-[400px] overflow-y-auto scrollbar-thin pr-1">
                  {readinessData.slice(0, 25).map((item, i) => (
                    <div key={i} className="space-y-1">
                      <div className="flex items-center justify-between text-xs">
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="font-medium text-foreground truncate">{item.topic}</span>
                          <span className="text-muted-foreground shrink-0">({item.subject})</span>
                        </div>
                        <span className={`font-mono font-bold text-xs ${coverageColor(item.coverage)}`}>
                          {item.coverage}%
                        </span>
                      </div>
                      <div className="flex items-center gap-2">
                        <Progress value={item.coverage} className={`h-2 flex-1 ${coverageBarColor(item.coverage)}`} />
                        <span className="text-[10px] text-muted-foreground shrink-0 w-16 text-right">
                          {item.current}/{item.target}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>

          {/* Recommended Generation */}
          <Card>
            <CardHeader>
              <CardTitle className="text-base flex items-center gap-2">
                <Target className="w-4 h-4 text-primary" />
                {t('exam_intelligence.recommendations')}
              </CardTitle>
              <CardDescription className="text-xs">
                AI-ranked topics for targeted MCQ generation · {t('exam_intelligence.per_exam_limit')}
              </CardDescription>
            </CardHeader>
            <CardContent>
              {recommendations.length === 0 ? (
                <p className="text-sm text-muted-foreground text-center py-6">
                  {t('exam_intelligence.no_recommendations')}
                </p>
              ) : (
                <div className="grid gap-3 sm:grid-cols-2">
                  {recommendations.slice(0, 10).map(rec => (
                    <div key={rec.id} className="p-4 rounded-xl border bg-card hover:shadow-md transition-shadow">
                      <div className="flex items-start justify-between mb-2">
                        <div>
                          <div className="font-bold text-sm text-foreground">{rec.topicName}</div>
                          <div className="text-xs text-muted-foreground">{rec.subject}</div>
                        </div>
                        <Badge variant="outline" className="text-[10px] font-mono">
                          {Math.round(rec.priority * 100)}%
                        </Badge>
                      </div>
                      <div className="flex items-center gap-3 text-xs text-muted-foreground mt-2">
                        <span>{t('exam_intelligence.gap')}: <strong className="text-foreground">{rec.gap}</strong></span>
                        <span>{rec.currentCount}/{rec.targetCount}</span>
                      </div>
                      <div className="flex items-center gap-2 mt-2">
                        {rec.examName && (
                          <Badge variant="secondary" className="text-[10px]">
                            <Calendar className="w-3 h-3 mr-1" />
                            {rec.examName}
                            {rec.daysUntilExam != null && ` · ${rec.daysUntilExam}d`}
                          </Badge>
                        )}
                        <span className="text-[10px] text-muted-foreground italic">{rec.reason}</span>
                      </div>
                      <Button
                        size="sm"
                        className="w-full mt-3 h-8 text-xs"
                        onClick={() => handleStartTargeted(rec)}
                        disabled={generatingId !== null}
                      >
                        {generatingId === rec.id ? (
                          <><Loader2 className="w-3.5 h-3.5 mr-1 animate-spin" /> {t('exam_intelligence.generating')}</>
                        ) : (
                          <><Zap className="w-3.5 h-3.5 mr-1" /> {t('exam_intelligence.start_targeted')}</>
                        )}
                      </Button>
                    </div>
                  ))}
                </div>
              )}

              {/* Generation log */}
              {genLogs.length > 0 && (
                <div className="mt-4 p-3 rounded-lg bg-muted/30 border max-h-48 overflow-y-auto scrollbar-thin">
                  <div className="text-xs font-medium text-muted-foreground mb-2">Generation Log</div>
                  {genLogs.map((log, i) => (
                    <div key={i} className={`text-[11px] font-mono py-0.5 ${
                      log.type === 'error' ? 'text-red-500' :
                      log.type === 'warning' ? 'text-amber-500' :
                      log.type === 'success' ? 'text-emerald-500' :
                      'text-muted-foreground'
                    }`}>
                      [{log.step}] {log.message}
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {/* ═══════ SOURCES TAB ═══════ */}
        <TabsContent value="sources">
          <Card>
            <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
              <div>
                <CardTitle className="text-base font-bold">Monitored Organizations</CardTitle>
                <CardDescription className="text-xs">Manage scraping targets and view synchronization health</CardDescription>
              </div>
              <Badge variant="outline" className="font-mono text-[10px]">{sources.length} SOURCES</Badge>
            </CardHeader>
            <CardContent>
              {sources.length === 0 ? (
                <div className="text-center py-8 border-2 border-dashed rounded-xl">
                  <Radar className="w-8 h-8 text-muted-foreground/30 mx-auto mb-2" />
                  <p className="text-sm text-muted-foreground">No exam sources configured. Load presets or add a custom one.</p>
                </div>
              ) : (
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  {sources.map(source => (
                    <div key={source.id} className="group relative flex flex-col p-4 rounded-xl bg-card border shadow-sm hover:shadow-md transition-all">
                      <div className="flex items-start justify-between mb-3">
                        <div className="flex items-center gap-3">
                          <div className="w-10 h-10 rounded-xl bg-primary/10 flex items-center justify-center text-primary font-bold shadow-inner">
                            {source.name.slice(0, 2).toUpperCase()}
                          </div>
                          <div className="min-w-0">
                            <div className="font-bold text-sm text-foreground truncate">{source.name}</div>
                            <div className="flex items-center gap-1.5 mt-0.5">
                              {source.last_status === 'error' ? (
                                <Badge variant="destructive" className="p-0.5 h-auto"><AlertCircle className="w-3 h-3" /></Badge>
                              ) : (
                                <div className={`w-2 h-2 rounded-full ${source.last_status === 'ok' ? 'bg-emerald-500 shadow-[0_0_8px_rgba(16,185,129,0.5)]' : 'bg-muted'}`} />
                              )}
                              <span className="text-[10px] text-muted-foreground uppercase tracking-tight">
                                {source.last_status === 'error' ? 'Sync Error' : source.last_status === 'ok' ? 'Healthy' : 'Pending'}
                              </span>
                            </div>
                          </div>
                        </div>
                        <div className="flex gap-1">
                          <Button variant="ghost" size="icon" className="h-7 w-7 rounded-lg" onClick={() => handleOpenSourceDialog(source)}>
                            <Edit2 className="w-3.5 h-3.5" />
                          </Button>
                          <Button variant="ghost" size="icon" className="h-7 w-7 rounded-lg text-destructive hover:text-destructive hover:bg-destructive/10" onClick={() => handleRemoveSource(source.id)}>
                            <Trash2 className="w-3.5 h-3.5" />
                          </Button>
                        </div>
                      </div>
                      <div className="space-y-2 mt-auto">
                        <div className="flex items-center justify-between text-[11px]">
                          <span className="text-muted-foreground flex items-center gap-1"><Clock className="w-3 h-3" /> Last check:</span>
                          <span className="font-medium text-foreground">{timeSince(source.last_checked_at)}</span>
                        </div>
                        {source.last_error && (
                          <div className="mt-2 p-2 rounded bg-destructive/5 border border-destructive/10 text-[10px] text-destructive line-clamp-2 leading-relaxed">
                            {source.last_error}
                          </div>
                        )}
                        <div className="flex gap-2 pt-2">
                          <Button variant="secondary" size="sm" className="h-7 w-full text-[11px] font-medium" asChild>
                            <a href={source.base_url} target="_blank" rel="noopener noreferrer">
                              <ExternalLink className="w-3 h-3 mr-1" /> Website
                            </a>
                          </Button>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {/* ═══════ EVENTS TAB ═══════ */}
        <TabsContent value="events">
          <div className="grid md:grid-cols-2 gap-4">
            <Card>
              <CardHeader className="flex-row items-center justify-between">
                <CardTitle className="text-base">Recent Events ({events.length})</CardTitle>
              </CardHeader>
              <CardContent>
                {events.length === 0 ? (
                  <p className="text-sm text-muted-foreground py-4 text-center">No events detected yet. Run a scan.</p>
                ) : (
                  <div className="space-y-2 max-h-[400px] overflow-y-auto scrollbar-thin">
                    {events.slice(0, 20).map(event => (
                      <div key={event.id} className="flex items-start gap-3 p-2.5 rounded-lg border bg-background">
                        <div className={`p-1.5 rounded-md ${EVENT_TYPE_COLORS[event.event_type] || ''}`}>
                          {EVENT_TYPE_ICONS[event.event_type]}
                        </div>
                        <div className="flex-1 min-w-0">
                          <div className="text-sm font-medium text-foreground truncate">{event.title}</div>
                          <div className="flex items-center gap-2 mt-0.5">
                            <span className="text-xs text-muted-foreground">{event.organization}</span>
                            <Badge variant="outline" className="text-[10px] px-1.5 py-0">{event.event_type.replace('_', ' ')}</Badge>
                            {event.processed ? <CheckCircle2 className="w-3 h-3 text-emerald-500" /> : <AlertCircle className="w-3 h-3 text-amber-500" />}
                          </div>
                        </div>
                        {!event.processed && (
                          <Button variant="ghost" size="sm" onClick={() => handleProcessEvent(event)} disabled={processing === event.id}>
                            {processing === event.id ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}
                          </Button>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="flex-row items-center justify-between">
                <CardTitle className="text-base">Pending Queue ({pendingCount})</CardTitle>
                {pendingCount > 0 && (
                  <Button size="sm" variant="outline" onClick={handleProcessAll}>Process All</Button>
                )}
              </CardHeader>
              <CardContent>
                {pendingCount === 0 ? (
                  <p className="text-sm text-muted-foreground py-4 text-center">All events processed. ✓</p>
                ) : (
                  <div className="space-y-2 max-h-[400px] overflow-y-auto scrollbar-thin">
                    {events.filter(e => !e.processed).map(event => (
                      <div key={event.id} className="flex items-center gap-3 p-2.5 rounded-lg border bg-muted/30">
                        <div className={`p-1.5 rounded-md ${EVENT_TYPE_COLORS[event.event_type] || ''}`}>
                          {EVENT_TYPE_ICONS[event.event_type]}
                        </div>
                        <div className="flex-1 min-w-0">
                          <div className="text-sm font-medium truncate">{event.title}</div>
                          <span className="text-xs text-muted-foreground">{event.organization}</span>
                        </div>
                        <Button variant="outline" size="sm" onClick={() => handleProcessEvent(event)} disabled={processing === event.id}>
                          {processing === event.id ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : 'Process'}
                        </Button>
                      </div>
                    ))}
                  </div>
                )}
              </CardContent>
            </Card>
          </div>
        </TabsContent>

        {/* ═══════ SYLLABUS TAB ═══════ */}
        <TabsContent value="syllabus">
          <Card>
            <CardHeader>
              <CardTitle className="text-base flex items-center gap-2">
                <BookOpen className="w-4 h-4 text-primary" /> Syllabus Harvester
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              <p className="text-sm text-muted-foreground">
                Paste syllabus text to automatically extract topics and merge into taxonomy.
              </p>
              <Input
                placeholder="Subject name (e.g. Pakistan Affairs)"
                value={syllabusSubject}
                onChange={e => setSyllabusSubject(e.target.value)}
              />
              <Textarea
                placeholder="Paste syllabus content here..."
                value={syllabusText}
                onChange={e => setSyllabusText(e.target.value)}
                rows={6}
              />
              <Button onClick={handleHarvestSyllabus} disabled={harvesting}>
                {harvesting ? <Loader2 className="w-4 h-4 mr-1 animate-spin" /> : <BookOpen className="w-4 h-4 mr-1" />}
                {harvesting ? 'Harvesting...' : 'Extract Topics'}
              </Button>
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      {/* Source Management Dialog */}
      <Dialog open={isSourceDialogOpen} onOpenChange={setIsSourceDialogOpen}>
        <DialogContent className="sm:max-w-[500px]">
          <DialogHeader>
            <DialogTitle>{editingSource?.id ? 'Edit Exam Source' : 'Add New Exam Source'}</DialogTitle>
            <DialogDescription>Configure the crawler settings for this organization.</DialogDescription>
          </DialogHeader>
          <div className="grid gap-4 py-4">
            <div className="grid grid-cols-4 items-center gap-4">
              <Label htmlFor="name" className="text-right">Name</Label>
              <Input id="name" className="col-span-3" value={editingSource?.name || ''} onChange={e => setEditingSource(s => s ? { ...s, name: e.target.value } : null)} placeholder="e.g. AJKPSC" />
            </div>
            <div className="grid grid-cols-4 items-center gap-4">
              <Label htmlFor="base_url" className="text-right">Base URL</Label>
              <Input id="base_url" className="col-span-3" value={editingSource?.base_url || ''} onChange={e => setEditingSource(s => s ? { ...s, base_url: e.target.value } : null)} placeholder="https://example.gov.pk" />
            </div>
            <div className="grid grid-cols-4 items-center gap-4">
              <Label htmlFor="ads_url" className="text-right">Ads URL</Label>
              <Input id="ads_url" className="col-span-3" value={editingSource?.advertisements_url || ''} onChange={e => setEditingSource(s => s ? { ...s, advertisements_url: e.target.value } : null)} placeholder="Optional" />
            </div>
            <div className="grid grid-cols-4 items-center gap-4">
              <Label htmlFor="parser" className="text-right">Parser</Label>
              <Select value={editingSource?.parser_type} onValueChange={(val: ExamSourceParserType) => setEditingSource(s => s ? { ...s, parser_type: val } : null)}>
                <SelectTrigger className="col-span-3"><SelectValue placeholder="Select parser type" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="generic">Generic Crawler</SelectItem>
                  <SelectItem value="fpsc">FPSC Special</SelectItem>
                  <SelectItem value="ppsc">PPSC Special</SelectItem>
                  <SelectItem value="nts">NTS Special</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="grid grid-cols-4 items-center gap-4">
              <Label htmlFor="interval" className="text-right">Interval</Label>
              <div className="col-span-3 flex items-center gap-2">
                <Input id="interval" type="number" value={editingSource?.check_interval_hours || 24} onChange={e => setEditingSource(s => s ? { ...s, check_interval_hours: parseInt(e.target.value) } : null)} />
                <span className="text-xs text-muted-foreground">Hours</span>
              </div>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setIsSourceDialogOpen(false)}>Cancel</Button>
            <Button onClick={handleSaveSource} disabled={savingSource}>
              {savingSource && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}
              Save Changes
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
