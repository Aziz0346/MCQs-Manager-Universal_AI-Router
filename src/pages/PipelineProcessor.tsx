import React, { useState, useEffect, useCallback, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import {
  PipelineJobService, pipelineEvents,
  type PipelineJob, type PipelineBatch, type PipelineTaskType
} from '@/services/PipelineJobService';
import { PipelineDaemon } from '@/services/PipelineDaemon';
import { useDataset } from '@/contexts/DatasetContext';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Progress } from '@/components/ui/progress';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Switch } from '@/components/ui/switch';
import { Label } from '@/components/ui/label';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import {
  Collapsible, CollapsibleContent, CollapsibleTrigger,
} from '@/components/ui/collapsible';
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger, DialogFooter,
} from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/textarea';
import { toast } from '@/hooks/use-toast';
import {
  Upload, Play, Pause, Square, RotateCcw, Download,
  FileJson, Trash2, ChevronDown, AlertTriangle, CheckCircle2,
  Loader2, Zap, Clock, ArrowUpDown, Cloud, HardDrive, BookOpen,
  Eye, Tag,
} from 'lucide-react';
import DriveQueuePanel from '@/components/DriveQueuePanel';

const TASK_LABELS: Record<PipelineTaskType, string> = {
  paraphrase: 'Paraphrase MCQs',
  improve: 'Improve Quality',
  generate_explanations: 'Generate Explanations',
  correct_options: 'Correct Options',
  exam_prep: 'Exam Preparation',
  categorize: 'Classify Subject & Topic',
};

const STATUS_CONFIG: Record<string, { label: string; variant: 'default' | 'secondary' | 'destructive' | 'outline' }> = {
  queued: { label: 'Queued', variant: 'secondary' },
  processing: { label: 'Processing', variant: 'default' },
  paused: { label: 'Paused', variant: 'outline' },
  completed: { label: 'Completed', variant: 'secondary' },
  failed: { label: 'Failed', variant: 'destructive' },
};

const CANONICAL_FIELDS = ['question', 'option_a', 'option_b', 'option_c', 'option_d', 'correct_option', 'explanation', 'subject', 'topic', 'difficulty', 'tags'];

function detectFields(data: unknown[]): string[] {
  if (!data.length) return [];
  const fields = new Set<string>();
  for (const item of data.slice(0, 5)) {
    if (typeof item === 'object' && item !== null) {
      Object.keys(item).forEach(k => fields.add(k));
    }
  }
  return Array.from(fields);
}

export default function PipelineProcessor() {
  const { t } = useTranslation();
  const { activeDataset } = useDataset();
  const [jobs, setJobs] = useState<PipelineJob[]>([]);
  const [taskType, setTaskType] = useState<PipelineTaskType>('improve');
  const [autoCategorize, setAutoCategorize] = useState(true);
  const [showFormatPreview, setShowFormatPreview] = useState(false);
  const [sentJobs, setSentJobs] = useState<Set<string>>(new Set());
  const [pendingFiles, setPendingFiles] = useState<{ 
    name: string; 
    data: unknown[]; 
    mcqCount: number;
    taxonomy?: string;
    skipCategorization?: boolean;
  }[]>([]);
  const [editingFileIndex, setEditingFileIndex] = useState<number | null>(null);
  const [tempTaxonomy, setTempTaxonomy] = useState<string>('');
  const [showTaxonomyDialog, setShowTaxonomyDialog] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [expandedJob, setExpandedJob] = useState<string | null>(null);
  const [batchDetails, setBatchDetails] = useState<Record<string, PipelineBatch[]>>({});
  const fileInputRef = useRef<HTMLInputElement>(null);

  const loadJobs = useCallback(async () => {
    const allJobs = await PipelineJobService.getAllJobs();
    setJobs(allJobs);
  }, []);

  useEffect(() => {
    loadJobs();
    PipelineJobService.resumeActiveJobs();
    PipelineDaemon.tryAutoStart();

    const unsubs = [
      pipelineEvents.on('job-updated', () => loadJobs()),
      pipelineEvents.on('progress', () => loadJobs()),
      pipelineEvents.on('batch-complete', () => loadJobs()),
      pipelineEvents.on('job-complete', (e) => {
        loadJobs();
        toast({ title: 'Job Complete', description: `Pipeline job finished.` });
      }),
      pipelineEvents.on('error', (e) => {
        toast({ title: 'Batch Error', description: e.data?.error || 'Unknown error', variant: 'destructive' });
      }),
    ];
    return () => unsubs.forEach(u => u());
  }, [loadJobs]);

  // File handling
  const handleFileSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files) return;

    const newFiles: typeof pendingFiles = [];
    for (const file of Array.from(files)) {
      try {
        const text = await file.text();
        const data = JSON.parse(text);
        if (!Array.isArray(data)) {
          toast({ title: 'Invalid file', description: `${file.name} is not a JSON array`, variant: 'destructive' });
          continue;
        }
        newFiles.push({ name: file.name, data, mcqCount: data.length });
      } catch {
        toast({ title: 'Parse error', description: `Could not parse ${file.name}`, variant: 'destructive' });
      }
    }
    setPendingFiles(prev => [...prev, ...newFiles]);
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const startProcessing = async () => {
    if (pendingFiles.length === 0) return;
    setUploading(true);
    try {
      for (const file of pendingFiles) {
        // Use per-file taxonomy or global if skip isn't set
        const finalTaxonomy = file.skipCategorization || !autoCategorize ? undefined : file.taxonomy;
        const jobId = await PipelineJobService.createJob(file.name, file.data, taskType, 'local', undefined, finalTaxonomy);
        await PipelineJobService.startJob(jobId);
      }
      setPendingFiles([]);
      toast({ title: 'Processing started', description: `${pendingFiles.length} job(s) queued.` });
    } catch (err) {
      toast({ title: 'Error', description: String(err), variant: 'destructive' });
    } finally {
      setUploading(false);
    }
  };

  const openTaxonomyEditor = (index: number) => {
    setEditingFileIndex(index);
    setTempTaxonomy(pendingFiles[index].taxonomy || '');
    setShowTaxonomyDialog(true);
  };

  const saveTaxonomy = () => {
    if (editingFileIndex === null) return;
    const updated = [...pendingFiles];
    updated[editingFileIndex].taxonomy = tempTaxonomy;
    setPendingFiles(updated);
    setShowTaxonomyDialog(false);
    setEditingFileIndex(null);
  };

  const toggleSkip = (index: number) => {
    const updated = [...pendingFiles];
    updated[index].skipCategorization = !updated[index].skipCategorization;
    setPendingFiles(updated);
  };

  const toggleBatchDetails = async (jobId: string) => {
    if (expandedJob === jobId) {
      setExpandedJob(null);
      return;
    }
    setExpandedJob(jobId);
    const batches = await PipelineJobService.getJobBatches(jobId);
    setBatchDetails(prev => ({ ...prev, [jobId]: batches }));
  };

  const handleExport = async (jobId: string, fileName: string, canonical: boolean = false) => {
    const results = canonical
      ? await PipelineJobService.exportCanonical(jobId, autoCategorize)
      : await PipelineJobService.exportJobResults(jobId);
    const blob = new Blob([JSON.stringify(results, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${canonical ? 'canonical_' : 'processed_'}${fileName}`;
    a.click();
    URL.revokeObjectURL(url);
    toast({ title: 'Exported', description: `${results.length} MCQs exported${canonical ? ' (MCQsMind format)' : ''}.` });
  };

  const handleSendToBank = async (jobId: string) => {
    if (!activeDataset) {
      toast({ title: 'No dataset', description: 'Please create or select a dataset first.', variant: 'destructive' });
      return;
    }
    try {
      const count = await PipelineJobService.sendToQuestionBank(jobId, activeDataset.id);
      setSentJobs(prev => new Set(prev).add(jobId));
      toast({ title: t('pipeline.sent_to_bank'), description: `${count} MCQs added to Question Bank.` });
    } catch (err) {
      toast({ title: 'Error', description: String(err), variant: 'destructive' });
    }
  };

  const handleExportErrors = async (jobId: string) => {
    const report = await PipelineJobService.getErrorReport(jobId);
    const blob = new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `error_report_${jobId.slice(0, 8)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const formatEta = (seconds: number) => {
    if (seconds <= 0) return '—';
    const m = Math.floor(seconds / 60);
    const s = seconds % 60;
    return m > 0 ? `${m}m ${s}s` : `${s}s`;
  };

  const getProgressPct = (job: PipelineJob) => {
    if (job.total_mcqs === 0) return 0;
    return Math.round(((job.processed_mcqs + job.failed_mcqs) / job.total_mcqs) * 100);
  };

  // Format preview data
  const detectedFields = pendingFiles.length > 0 ? detectFields(pendingFiles[0].data) : [];
  const missingFields = CANONICAL_FIELDS.filter(f => !detectedFields.includes(f));
  const extraFields = detectedFields.filter(f => !CANONICAL_FIELDS.includes(f));

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-foreground">{t('sidebar.pipeline')}</h1>
        <p className="text-sm text-muted-foreground mt-1">
          High-throughput MCQ processing engine. Upload JSON files and process thousands of MCQs with AI.
        </p>
      </div>

      {/* ── Main Tabs: Local vs Drive ── */}
      <Tabs defaultValue="local" className="w-full">
        <TabsList>
          <TabsTrigger value="local" className="gap-2">
            <HardDrive className="w-3.5 h-3.5" /> Local Processing
          </TabsTrigger>
          <TabsTrigger value="drive" className="gap-2">
            <Cloud className="w-3.5 h-3.5" /> Drive Queue
          </TabsTrigger>
        </TabsList>

        <TabsContent value="local" className="space-y-6 mt-4">
          {/* ── Upload Center ── */}
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-base flex items-center gap-2">
                <Upload className="w-4 h-4" /> Upload Center
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <div
                className="border-2 border-dashed border-border rounded-xl p-8 text-center cursor-pointer hover:border-primary/50 hover:bg-accent/30 transition-colors"
                onClick={() => fileInputRef.current?.click()}
              >
                <FileJson className="w-10 h-10 mx-auto text-muted-foreground mb-3" />
                <p className="text-sm font-medium text-foreground">Drop JSON files here or click to browse</p>
                <p className="text-xs text-muted-foreground mt-1">Accepts arrays of MCQ objects (2k–4k per file)</p>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".json"
                  multiple
                  className="hidden"
                  onChange={handleFileSelect}
                />
              </div>

              {pendingFiles.length > 0 && (
                <div className="space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="text-sm font-medium text-foreground">
                      {pendingFiles.length} file(s) ready
                    </span>
                    <div className="flex items-center gap-2">
                      <Button variant="ghost" size="sm" onClick={() => setShowFormatPreview(!showFormatPreview)} className="gap-1 text-xs">
                        <Eye className="w-3 h-3" /> {t('pipeline.format_preview')}
                      </Button>
                      <Button variant="ghost" size="sm" onClick={() => setPendingFiles([])}>Clear</Button>
                    </div>
                  </div>

                  {/* Format Preview */}
                  {showFormatPreview && detectedFields.length > 0 && (
                    <div className="bg-muted/30 rounded-lg p-3 space-y-2 text-xs">
                      <p className="font-medium text-foreground">{t('pipeline.detected_fields')}:</p>
                      <div className="flex flex-wrap gap-1">
                        {detectedFields.map(f => (
                          <Badge key={f} variant={CANONICAL_FIELDS.includes(f) ? 'secondary' : 'outline'} className="text-[10px]">
                            {f}
                          </Badge>
                        ))}
                      </div>
                      {extraFields.length > 0 && (
                        <p className="text-muted-foreground">
                          Auto-mapped: {extraFields.filter(f => ['options', 'correct_answer', 'answer', 'solution', 'correctAnswer', 'correctOption'].includes(f)).join(', ') || 'none'}
                        </p>
                      )}
                      {missingFields.length > 0 && (
                        <p className="text-destructive flex items-center gap-1">
                          <AlertTriangle className="w-3 h-3" /> Missing: {missingFields.join(', ')}
                        </p>
                      )}
                    </div>
                  )}

                  {pendingFiles.map((f, i) => (
                    <div key={i} className="flex flex-col gap-2 p-3 bg-muted/30 border rounded-xl">
                      <div className="flex items-center justify-between">
                        <div className="flex items-center gap-3">
                          <div className="w-8 h-8 rounded-lg bg-primary/10 flex items-center justify-center text-primary">
                            <FileJson className="w-4 h-4" />
                          </div>
                          <div>
                            <span className="text-sm font-semibold truncate max-w-[250px] block">{f.name}</span>
                            <span className="text-[10px] text-muted-foreground uppercase tracking-wider">{f.mcqCount.toLocaleString()} MCQs</span>
                          </div>
                        </div>
                        <div className="flex items-center gap-2">
                          <Button 
                            variant="outline" 
                            size="sm" 
                            onClick={() => openTaxonomyEditor(i)}
                            className={`h-8 text-xs gap-2 ${f.taxonomy ? 'bg-primary/5 border-primary/30' : ''}`}
                            disabled={f.skipCategorization || !autoCategorize}
                          >
                            <Tag className="w-3.5 h-3.5" />
                            {f.taxonomy ? 'Taxonomy Set' : 'Add Taxonomy'}
                          </Button>
                          <div className="flex items-center gap-2 ml-2 px-3 h-8 rounded-md border bg-background/50">
                            <Switch 
                              id={`skip-file-${i}`}
                              checked={!f.skipCategorization && autoCategorize}
                              onCheckedChange={() => toggleSkip(i)}
                              disabled={!autoCategorize}
                            />
                            <Label htmlFor={`skip-file-${i}`} className="text-[10px] font-medium whitespace-nowrap cursor-pointer">
                              {(!f.skipCategorization && autoCategorize) ? 'Categorize' : 'Skip'}
                            </Label>
                          </div>
                          <Button variant="ghost" size="sm" onClick={() => setPendingFiles(prev => prev.filter((_, idx) => idx !== i))} className="h-8 w-8 p-0 text-destructive hover:text-destructive hover:bg-destructive/10">
                            <Trash2 className="w-3.5 h-3.5" />
                          </Button>
                        </div>
                      </div>
                      {f.taxonomy && !f.skipCategorization && autoCategorize && (
                        <div className="text-[10px] text-muted-foreground px-2 py-1 bg-primary/5 rounded border border-primary/20 flex items-center gap-2">
                          <Zap className="w-3 h-3 text-primary" />
                          <span>Using custom taxonomy for this file.</span>
                        </div>
                      )}
                    </div>
                  ))}

                  <div className="flex items-center gap-3 flex-wrap">
                    <Select value={taskType} onValueChange={(v) => setTaskType(v as PipelineTaskType)}>
                      <SelectTrigger className="w-[220px]">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {Object.entries(TASK_LABELS).map(([key, label]) => (
                          <SelectItem key={key} value={key}>{label}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>

                    <div className="flex items-center gap-2 px-2 py-1 bg-muted/30 rounded-lg border">
                      <Switch 
                        id="auto-categorize-global"
                        checked={autoCategorize}
                        onCheckedChange={setAutoCategorize}
                      />
                      <Label htmlFor="auto-categorize-global" className="text-xs font-medium cursor-pointer">
                        {autoCategorize ? 'AI Auto-categorize' : 'Skip AI Categorization'}
                      </Label>
                    </div>

                  <Dialog open={showTaxonomyDialog} onOpenChange={setShowTaxonomyDialog}>
                    <DialogContent className="max-w-2xl">
                      <DialogHeader>
                        <DialogTitle className="flex items-center gap-2">
                          <Tag className="w-5 h-5 text-primary" />
                          Custom Classification Taxonomy
                        </DialogTitle>
                      </DialogHeader>
                      <div className="space-y-4 py-4">
                        <div className="bg-primary/5 border border-primary/20 rounded-lg p-3">
                          <p className="text-xs text-muted-foreground leading-relaxed">
                            Paste your categories mapping here for <span className="font-semibold text-foreground">"{editingFileIndex !== null ? pendingFiles[editingFileIndex]?.name : 'this file'}"</span>. 
                            Format: <code className="text-primary bg-primary/10 px-1 rounded">Subject &gt; Category &gt; Topic</code> (one per line). 
                          </p>
                        </div>
                        <Textarea 
                          value={tempTaxonomy}
                          onChange={(e: React.ChangeEvent<HTMLTextAreaElement>) => setTempTaxonomy(e.target.value)}
                          placeholder="e.g. Science > Biology > Cell Biology"
                          className="h-64 font-mono text-xs focus-visible:ring-primary shadow-inner"
                        />
                      </div>
                      <DialogFooter className="gap-2">
                        <Button variant="ghost" onClick={() => { setTempTaxonomy(''); }}>Clear</Button>
                        <Button variant="outline" onClick={() => setShowTaxonomyDialog(false)}>Cancel</Button>
                        <Button onClick={saveTaxonomy} className="bg-primary shadow-lg shadow-primary/20">Apply to File</Button>
                      </DialogFooter>
                    </DialogContent>
                  </Dialog>

                    <Button onClick={startProcessing} disabled={uploading} className="gap-2">
                      {uploading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Play className="w-4 h-4" />}
                      Start Processing
                    </Button>
                  </div>
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="drive" className="mt-4">
          <DriveQueuePanel />
        </TabsContent>
      </Tabs>

      {/* ── Shared Job Dashboard ── */}
      {jobs.length > 0 && (
        <div className="space-y-3">
          <h2 className="text-lg font-semibold text-foreground flex items-center gap-2">
            <ArrowUpDown className="w-4 h-4" /> Job Dashboard
          </h2>

          {jobs.map(job => {
            const pct = getProgressPct(job);
            const statusCfg = STATUS_CONFIG[job.status] || STATUS_CONFIG.queued;
            const isRunning = PipelineJobService.isJobRunning(job.id);
            const batches = batchDetails[job.id] || [];
            const alreadySent = sentJobs.has(job.id);

            return (
              <Card key={job.id} className="overflow-hidden">
                <CardContent className="p-4 space-y-3">
                  {/* Header row */}
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-medium text-sm truncate max-w-[250px]">{job.file_name}</span>
                        <Badge variant={statusCfg.variant} className="text-[10px]">{statusCfg.label}</Badge>
                        <Badge variant="outline" className="text-[10px]">{TASK_LABELS[job.task_type]}</Badge>
                        {job.source === 'drive' && (
                          <Badge variant="outline" className="text-[10px] gap-1">
                            <Cloud className="w-2.5 h-2.5" /> Drive
                          </Badge>
                        )}
                      </div>
                      <p className="text-xs text-muted-foreground mt-1">
                        {job.total_mcqs.toLocaleString()} MCQs · {job.total_batches} batches ·
                        Created {new Date(job.created_at).toLocaleString()}
                      </p>
                    </div>

                    {/* Actions */}
                    <div className="flex items-center gap-1 shrink-0 flex-wrap">
                      {(job.status === 'queued' && !isRunning) && (
                        <Button size="sm" variant="ghost" onClick={() => PipelineJobService.startJob(job.id)}>
                          <Play className="w-3.5 h-3.5" />
                        </Button>
                      )}
                      {(job.status === 'processing' || isRunning) && (
                        <Button size="sm" variant="ghost" onClick={() => PipelineJobService.pauseJob(job.id)}>
                          <Pause className="w-3.5 h-3.5" />
                        </Button>
                      )}
                      {job.status === 'paused' && (
                        <Button size="sm" variant="ghost" onClick={() => PipelineJobService.resumeJob(job.id)}>
                          <Play className="w-3.5 h-3.5" />
                        </Button>
                      )}
                      {(job.status === 'processing' || job.status === 'paused') && (
                        <Button size="sm" variant="ghost" onClick={() => PipelineJobService.cancelJob(job.id)}>
                          <Square className="w-3.5 h-3.5" />
                        </Button>
                      )}
                      {job.status === 'completed' && (
                        <>
                          <Button size="sm" variant="ghost" onClick={() => handleExport(job.id, job.file_name, false)} title="Export Raw">
                            <Download className="w-3.5 h-3.5" />
                          </Button>
                          <Button size="sm" variant="ghost" onClick={() => handleExport(job.id, job.file_name, true)} title="Export MCQsMind Format">
                            <FileJson className="w-3.5 h-3.5" />
                          </Button>
                          <Button
                            size="sm"
                            variant={alreadySent ? 'secondary' : 'ghost'}
                            onClick={() => handleSendToBank(job.id)}
                            disabled={alreadySent}
                            title={t('pipeline.send_to_bank')}
                            className="gap-1"
                          >
                            <BookOpen className="w-3.5 h-3.5" />
                            {alreadySent && <CheckCircle2 className="w-3 h-3 text-primary" />}
                          </Button>
                        </>
                      )}
                      {job.failed_batch_ids.length > 0 && (
                        <Button size="sm" variant="ghost" onClick={() => PipelineJobService.retryFailed(job.id)}>
                          <RotateCcw className="w-3.5 h-3.5" />
                        </Button>
                      )}
                      {(job.status === 'completed' || job.status === 'failed') && (
                        <Button size="sm" variant="ghost" onClick={() => PipelineJobService.deleteJob(job.id)}>
                          <Trash2 className="w-3.5 h-3.5" />
                        </Button>
                      )}
                    </div>
                  </div>

                  {/* Progress */}
                  <div className="space-y-1.5">
                    <Progress value={pct} className="h-2" />
                    <div className="flex items-center justify-between text-[11px] text-muted-foreground">
                      <span>{pct}% · {job.processed_mcqs.toLocaleString()} processed · {job.failed_mcqs} failed</span>
                      <div className="flex items-center gap-3">
                        {job.speed_mcqs_per_min > 0 && (
                          <span className="flex items-center gap-1">
                            <Zap className="w-3 h-3" /> {job.speed_mcqs_per_min} MCQs/min
                          </span>
                        )}
                        {job.eta_seconds > 0 && (
                          <span className="flex items-center gap-1">
                            <Clock className="w-3 h-3" /> ETA: {formatEta(job.eta_seconds)}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Batch Monitor (collapsible) */}
                  <Collapsible open={expandedJob === job.id} onOpenChange={() => toggleBatchDetails(job.id)}>
                    <CollapsibleTrigger asChild>
                      <Button variant="ghost" size="sm" className="w-full justify-between text-xs h-7">
                        <span>Batch Details ({job.completed_batches}/{job.total_batches})</span>
                        <ChevronDown className={`w-3 h-3 transition-transform ${expandedJob === job.id ? 'rotate-180' : ''}`} />
                      </Button>
                    </CollapsibleTrigger>
                    <CollapsibleContent>
                      <ScrollArea className="h-40 mt-2">
                        <div className="space-y-1">
                          {batches.map(batch => (
                            <div key={batch.id} className="flex items-center justify-between px-2 py-1 rounded bg-muted/30 text-[11px]">
                              <span>Batch #{batch.batch_index + 1} ({batch.mcq_ids.length} MCQs)</span>
                              <div className="flex items-center gap-2">
                                {batch.retries > 0 && (
                                  <span className="text-muted-foreground">retry {batch.retries}</span>
                                )}
                                <Badge
                                  variant={
                                    batch.status === 'completed' ? 'secondary' :
                                    batch.status === 'failed' ? 'destructive' :
                                    batch.status === 'processing' ? 'default' : 'outline'
                                  }
                                  className="text-[9px] h-4"
                                >
                                  {batch.status}
                                </Badge>
                              </div>
                            </div>
                          ))}
                        </div>
                      </ScrollArea>
                    </CollapsibleContent>
                  </Collapsible>

                  {/* Error Log */}
                  {job.error_log.length > 0 && (
                    <div className="space-y-1">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-medium text-destructive flex items-center gap-1">
                          <AlertTriangle className="w-3 h-3" /> {job.error_log.length} error(s)
                        </span>
                        <Button size="sm" variant="ghost" className="h-6 text-[10px]" onClick={() => handleExportErrors(job.id)}>
                          Export Errors
                        </Button>
                      </div>
                      <ScrollArea className="h-20">
                        {job.error_log.slice(-5).map((log, i) => (
                          <p key={i} className="text-[10px] text-destructive/80 font-mono truncate">{log}</p>
                        ))}
                      </ScrollArea>
                    </div>
                  )}
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}

      {/* Empty state */}
      {jobs.length === 0 && pendingFiles.length === 0 && (
        <Card className="border-dashed">
          <CardContent className="py-12 text-center">
            <Zap className="w-10 h-10 mx-auto text-muted-foreground mb-3" />
            <h3 className="font-medium text-foreground">No pipeline jobs yet</h3>
            <p className="text-sm text-muted-foreground mt-1">
              Upload JSON files with MCQs to start batch processing with AI.
            </p>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
