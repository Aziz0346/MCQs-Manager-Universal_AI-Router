import React, { useState, useCallback, useRef } from 'react';
import { useDataset } from '@/contexts/DatasetContext';
import { useNavigate } from 'react-router-dom';
import { ParserService } from '@/services/ParserService';
import { ValidationService, computeQuestionHash, computeStemHash, computeOptionsHash } from '@/services/ValidationService';
import { StorageService } from '@/services/StorageService';
import type { Question, ParseResult, ParseIssue } from '@/lib/types';
import { v4 as uuid } from 'uuid';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { Progress } from '@/components/ui/progress';
import { Badge } from '@/components/ui/badge';
import {
  Upload, FileText, FileJson, FileSpreadsheet, CheckCircle,
  AlertTriangle, XCircle, ChevronDown, ChevronUp, Loader2,
  FileType, Info, Shield, FileImage, Bot, Cloud,
} from 'lucide-react';
import { EmptyState } from '@/components/EmptyState';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { useToast } from '@/hooks/use-toast';
import { verifyBundle } from '@/services/ExportBundleService';
import { ExtractionOrchestrator, type ExtractionPhase, type ExtractionReport } from '@/services/ExtractionOrchestrator';
import { AIGenerateMCQs } from '@/components/AIGenerateMCQs';

const PHASE_LABELS: Record<ExtractionPhase, string> = {
  reading: 'Reading file...',
  detecting: 'Detecting content type...',
  extracting: 'Extracting content...',
  structuring: 'AI processing...',
  validating: 'Validating results...',
  saving: 'Saving questions...',
};

export default function ImportCenter() {
  const navigate = useNavigate();
  const { toast } = useToast();
  const { activeDataset, refreshHealthScore } = useDataset();
  const [tab, setTab] = useState<'upload' | 'paste'>('upload');
  const [pasteContent, setPasteContent] = useState('');
  const [parsing, setParsing] = useState(false);
  const [result, setResult] = useState<ParseResult | null>(null);
  const [showDetails, setShowDetails] = useState(false);
  const [progress, setProgress] = useState(0);
  const [fileProgress, setFileProgress] = useState<{ current: number; total: number; fileName: string } | null>(null);
  const [rawPreview, setRawPreview] = useState('');
  const [showRawPreview, setShowRawPreview] = useState(false);
  const [verifiedImportMessage, setVerifiedImportMessage] = useState<string | null>(null);
  const [extractionPhase, setExtractionPhase] = useState<ExtractionPhase | null>(null);
  const [extractionPhaseDetail, setExtractionPhaseDetail] = useState<string>('');
  const [extractionReport, setExtractionReport] = useState<ExtractionReport | null>(null);
  const [showReportWarnings, setShowReportWarnings] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const cancelRef = useRef(false);
  const abortControllerRef = useRef<AbortController | null>(null);

  const processContent = useCallback(async (content: string, fileName: string, engine: string = 'plaintext') => {
    if (!activeDataset) return;
    setParsing(true);
    setProgress(10);
    setResult(null);
    setRawPreview(content.substring(0, 500));

    try {
      // Parse
      setProgress(30);
      const parseResult = ParserService.parse(content, activeDataset.id, fileName);
      setProgress(50);

      // Run duplicate detection + scoring
      const allExisting = await StorageService.getQuestions(activeDataset.id);
      const allQuestions = [...allExisting, ...parseResult.questions as Question[]];
      const duplicateIds = ValidationService.detectDuplicates(allQuestions);
      setProgress(70);

      // Score each new question and compute question_hash
      const scoredQuestions = parseResult.questions.map(q => {
        const { score, status, flags } = ValidationService.calculateIntegrity(q, allQuestions);
        const qHash = computeQuestionHash(q);
        const stemHash = q.question ? computeStemHash(q.question) : '';
        const optionsHash = computeOptionsHash(
          q.option_a || '', q.option_b || '', q.option_c || '', q.option_d || ''
        );
        return {
          ...q,
          integrity_score: score,
          status,
          source_file: fileName,
          question_hash: qHash,
          stem_hash: stemHash,
          options_hash: optionsHash,
          integrity_flags: flags,
        } as Question;
      });

      const dupCount = scoredQuestions.filter(q => duplicateIds.has(q.id)).length;
      const flaggedCount = scoredQuestions.filter(q => q.status === 'flagged' || q.status === 'incomplete').length;
      const confidenceScore = scoredQuestions.length > 0
        ? Math.max(0, Math.round(100 - (flaggedCount / scoredQuestions.length * 100)))
        : 0;

      setProgress(80);

      // Save in a single transaction
      await StorageService.addQuestions(scoredQuestions);

      // Log import with extraction engine
      const ext = fileName.split('.').pop()?.toLowerCase() || '';
      const formatMap: Record<string, string> = { json: 'json', csv: 'csv', txt: 'txt', md: 'md', pdf: 'pdf', docx: 'docx' };
      const completeInFile = scoredQuestions.filter(q => q.status === 'complete').length;
      const fileHealthScore = scoredQuestions.length > 0 ? Math.round((completeInFile / scoredQuestions.length) * 100) : 0;

      await StorageService.addImportLog({
        id: uuid(),
        dataset_id: activeDataset.id,
        file_name: fileName,
        format: formatMap[ext] || 'txt',
        total_detected: scoredQuestions.length,
        flagged_count: flaggedCount,
        duplicate_count: dupCount,
        confidence_score: confidenceScore,
        raw_content: content.length > 500000 ? content.substring(0, 500000) + '\n... [truncated]' : content,
        extraction_engine: engine,
        timestamp: new Date().toISOString(),
        file_health_score: fileHealthScore,
        file_duplicate_count: dupCount,
      });

      await StorageService.logActivity(activeDataset.id, 'import', '', `Imported ${scoredQuestions.length} MCQs from ${fileName}`);
      await refreshHealthScore();

      setProgress(100);
      setResult({
        ...parseResult,
        questions: scoredQuestions,
        totalDetected: scoredQuestions.length,
        completeCount: scoredQuestions.filter(q => q.status === 'complete').length,
        incompleteCount: scoredQuestions.filter(q => q.status === 'incomplete').length,
        flaggedCount,
        duplicateCount: dupCount,
        confidenceScore,
      });
    } catch (err) {
      console.error('Import failed:', err);
      setResult({
        questions: [], totalDetected: 0, completeCount: 0, incompleteCount: 0,
        flaggedCount: 0, duplicateCount: 0, confidenceScore: 0,
        issues: [{ lineStart: 0, lineEnd: 0, message: `Import failed: ${err}`, severity: 'error', category: 'parse' as const }],
      });
    } finally {
      setParsing(false);
    }
  }, [activeDataset, refreshHealthScore]);

  /** Save AI-extracted questions directly (already parsed by orchestrator) */
  const saveExtractedQuestions = useCallback(async (
    questions: Partial<Question>[],
    fileName: string,
    engine: string,
    report: ExtractionReport,
  ) => {
    if (!activeDataset) return;

    setExtractionPhase('saving');
    setProgress(90);

    const allExisting = await StorageService.getQuestions(activeDataset.id);

    const scoredQuestions = questions.map(q => {
      const qAny = q as any;
      const full: Partial<Question> = {
        ...q,
        id: uuid(),
        dataset_id: activeDataset.id,
        subject: qAny.subject || qAny.source_subject || '',
        topic: Array.isArray(qAny.topics) && qAny.topics.length > 0 ? qAny.topics[0] : (q.topic || ''),
        topics: Array.isArray(qAny.topics) ? qAny.topics : [],
        category: qAny.category || '',
        paper_info: qAny.paper_info || '',
        source_subject: qAny.subject || '',
        difficulty: 'medium',
        tags: [],
        raw_block_text: '',
        source_line_start: 0,
        source_line_end: 0,
        parser_version: 'extraction-orchestrator-v1',
        source_file: fileName,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
      const allQ = [...allExisting, full as Question];
      const { score, status, flags } = ValidationService.calculateIntegrity(full, allQ);
      const qHash = computeQuestionHash(full);
      const stemHash = full.question ? computeStemHash(full.question) : '';
      const optionsHash = computeOptionsHash(
        full.option_a || '', full.option_b || '', full.option_c || '', full.option_d || ''
      );
      return {
        ...full,
        integrity_score: score,
        status,
        question_hash: qHash,
        stem_hash: stemHash,
        options_hash: optionsHash,
        integrity_flags: flags,
      } as Question;
    });

    const duplicateIds = ValidationService.detectDuplicates([...allExisting, ...scoredQuestions]);
    const dupCount = scoredQuestions.filter(q => duplicateIds.has(q.id)).length;
    const flaggedCount = scoredQuestions.filter(q => q.status === 'flagged' || q.status === 'incomplete').length;
    const confidenceScore = scoredQuestions.length > 0
      ? Math.max(0, Math.round(100 - (flaggedCount / scoredQuestions.length * 100)))
      : 0;

    await StorageService.addQuestions(scoredQuestions);

    const ext = fileName.split('.').pop()?.toLowerCase() || '';
    const formatMap: Record<string, string> = { pdf: 'pdf', jpg: 'image', jpeg: 'image', png: 'image', webp: 'image' };

    await StorageService.addImportLog({
      id: uuid(),
      dataset_id: activeDataset.id,
      file_name: fileName,
      format: formatMap[ext] || 'ai-extract',
      total_detected: scoredQuestions.length,
      flagged_count: flaggedCount,
      duplicate_count: dupCount,
      confidence_score: confidenceScore,
      raw_content: `[AI-extracted from ${report.extractionMethod}]`,
      extraction_engine: engine,
      timestamp: new Date().toISOString(),
      file_health_score: scoredQuestions.length > 0 ? Math.round((scoredQuestions.filter(q => q.status === 'complete').length / scoredQuestions.length) * 100) : 0,
      file_duplicate_count: dupCount,
    });

    await StorageService.logActivity(activeDataset.id, 'import', '', `AI-extracted ${scoredQuestions.length} MCQs from ${fileName}`);
    await refreshHealthScore();

    // Update report with final count
    report.questionsExtracted = scoredQuestions.length;

    setProgress(100);
    setResult({
      questions: scoredQuestions,
      totalDetected: scoredQuestions.length,
      completeCount: scoredQuestions.filter(q => q.status === 'complete').length,
      incompleteCount: scoredQuestions.filter(q => q.status === 'incomplete').length,
      flaggedCount,
      duplicateCount: dupCount,
      confidenceScore,
      issues: report.warnings.map(w => ({
        lineStart: 0, lineEnd: 0, message: w, severity: 'warning' as const, category: 'parse' as const,
      })),
    });
  }, [activeDataset, refreshHealthScore]);

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;
    await handleFiles(Array.from(files));
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  // handleFile declared below, handleFiles declared after handleFile

  const handleCancel = useCallback(() => {
    cancelRef.current = true;
    abortControllerRef.current?.abort();
    setParsing(false);
    setExtractionPhase(null);
  }, []);

  const handleFile = useCallback(async (file: File) => {
    const ext = file.name.split('.').pop()?.toLowerCase() || '';

    // New extraction formats: PDF, DOCX, images → use ExtractionOrchestrator
    const extractionFormats = ['pdf', 'docx', 'jpg', 'jpeg', 'png', 'webp'];
    if (extractionFormats.includes(ext)) {
      if (!activeDataset) return;
      setParsing(true);
      setProgress(0);
      setResult(null);
      setExtractionReport(null);
      setExtractionPhase('reading');
      setExtractionPhaseDetail('');
 
      abortControllerRef.current = new AbortController();
 
      try {
        const extractionResult = await ExtractionOrchestrator.orchestrateExtraction(
          file,
          activeDataset.id,
          {
            onPhase: setExtractionPhase,
            onProgress: setProgress,
            onPhaseDetail: setExtractionPhaseDetail,
            cancelRef,
            abortSignal: abortControllerRef.current.signal,
          },
        );

        if (cancelRef.current) return;

        setExtractionReport(extractionResult.report);

        if (extractionResult.text) {
          // Text-based extraction (DOCX, selectable PDF) → feed to existing parser
          setExtractionPhase(null);
          await processContent(extractionResult.text, file.name, extractionResult.engine);
        } else if (extractionResult.questions) {
          // AI-extracted questions → save directly
          await saveExtractedQuestions(
            extractionResult.questions,
            file.name,
            extractionResult.engine,
            extractionResult.report,
          );
        }

        if (extractionResult.report.aiUsed) {
          toast({
            title: 'AI-assisted extraction complete',
            description: `${extractionResult.report.questionsExtracted} MCQs extracted from ${extractionResult.report.pagesProcessed} page(s)`,
          });
        }
      } catch (err) {
        console.error('Extraction failed:', err);
        const msg = err instanceof Error ? err.message : String(err);
        toast({ title: 'Extraction failed', description: msg, variant: 'destructive' });
        setResult({
          questions: [], totalDetected: 0, completeCount: 0, incompleteCount: 0,
          flaggedCount: 0, duplicateCount: 0, confidenceScore: 0,
          issues: [{ lineStart: 0, lineEnd: 0, message: msg, severity: 'error', category: 'parse' as const }],
        });
      } finally {
        setParsing(false);
        setExtractionPhase(null);
        setExtractionPhaseDetail('');
      }
      return;
    }

    // Existing flows: JSON, CSV, TXT, MD, Bundle
    const engineMap: Record<string, string> = { json: 'json', csv: 'plaintext', txt: 'plaintext', md: 'plaintext' };
    const content = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as string);
      reader.onerror = () => reject(reader.error);
      reader.readAsText(file);
    });

    if (ext === 'mcqsbundle') {
      const verification = await verifyBundle(content);
      if (!verification.valid || !verification.parsed) {
        toast({ title: 'Bundle verification failed', description: verification.error || 'Invalid bundle', variant: 'destructive' });
        return;
      }
      if (!activeDataset) return;
      const dsName = verification.parsed.data.dataset?.name || file.name.replace('.mcqsbundle', '');
      const newDs = await StorageService.createDataset(`${dsName} (Imported)`);

      const rawQuestions = verification.parsed.data.questions || [];
      const preScored = rawQuestions.map((q: Partial<Question>) => ({
        ...q,
        id: uuid(),
        dataset_id: newDs.id
      })) as Question[];

      const importedQs = preScored.map(q => {
        const { score, status, flags } = ValidationService.calculateIntegrity(q, preScored);
        return {
          ...q,
          integrity_score: score,
          status,
          question_hash: computeQuestionHash(q),
          stem_hash: q.question ? computeStemHash(q.question) : '',
          options_hash: computeOptionsHash(q.option_a || '', q.option_b || '', q.option_c || '', q.option_d || ''),
          integrity_flags: flags,
        } as Question;
      });

      await StorageService.addQuestions(importedQs);
      await StorageService.addImportLog({
        id: uuid(),
        dataset_id: newDs.id,
        file_name: file.name,
        format: 'bundle',
        total_detected: importedQs.length,
        flagged_count: importedQs.filter(q => q.status !== 'complete').length,
        duplicate_count: importedQs.filter(q => q.integrity_flags?.includes('duplicate_question')).length,
        confidence_score: 100,
        raw_content: content.slice(0, 500000),
        extraction_engine: 'verified_bundle',
        timestamp: new Date().toISOString(),
      });
      await StorageService.createDatasetSnapshot(newDs.id, 'bundle-import');
      await StorageService.logActivity(newDs.id, 'import', '', `Verified import completed from ${file.name}`);
      setVerifiedImportMessage('Verified import – integrity confirmed');
      toast({ title: 'Verified import complete', description: `${importedQs.length} questions imported into ${newDs.name}` });
      navigate('/');
      return;
    }

    await processContent(content, file.name, engineMap[ext] || 'plaintext');
  }, [activeDataset, navigate, saveExtractedQuestions, processContent, toast]);

  const handleFiles = useCallback(async (files: File[]) => {
    cancelRef.current = false;
    for (let i = 0; i < files.length; i++) {
      if (cancelRef.current) {
        toast({
          title: 'Import cancelled',
          description: `${i} of ${files.length} file(s) imported successfully. Already imported data is preserved.`,
        });
        break;
      }
      if (files.length > 1) {
        setFileProgress({ current: i + 1, total: files.length, fileName: files[i].name });
      }
      await handleFile(files[i]);
    }
    cancelRef.current = false;
    setFileProgress(null);
  }, [handleFile, toast]);

  const handleDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    const files = Array.from(e.dataTransfer.files);
    if (files.length === 0) return;
    handleFiles(files);
  }, [handleFiles]);

  if (!activeDataset) {
    return (
      <EmptyState
        icon={Upload}
        title="No Dataset Selected"
        subtitle="Create or select a dataset to start importing questions."
        actionLabel="Create Dataset"
        onAction={() => document.querySelector<HTMLButtonElement>('[data-create-dataset]')?.click()}
      />
    );
  }

  const zeroMcqIssues = result?.issues.filter(i =>
    i.message.includes('No MCQ pattern detected') || i.message.includes('question marks but 0 MCQs detected')
  ) || [];

  return (
    <div className="space-y-8 max-w-4xl mx-auto pt-4">
      <div className="flex flex-col gap-1">
        <div className="flex items-center justify-between">
          <h1 className="text-2xl font-semibold tracking-tight">Import Center</h1>
          <div className="flex items-center gap-2">
            <AIGenerateMCQs
              datasetId={activeDataset.id}
              onComplete={() => navigate('/questions')}
              refreshHealthScore={refreshHealthScore}
            />
          </div>
        </div>
        <p className="text-sm text-muted-foreground">Add new questions to your intelligence dataset.</p>
      </div>

      {/* Import Lock Overlay */}
      {parsing && (
        <div className="fixed inset-0 bg-background/80 backdrop-blur-sm z-50 flex items-center justify-center">
          <Card className="w-96">
            <CardContent className="pt-6 space-y-4 text-center">
              <Loader2 className="w-8 h-8 animate-spin mx-auto text-primary" />

              {/* Extraction phase indicator */}
              {extractionPhase && (
                <div className="space-y-2">
                  <div className="flex items-center justify-center gap-1.5">
                    {extractionReport?.aiUsed || extractionPhase === 'structuring' ? (
                      <Badge variant="secondary" className="text-[10px] gap-1">
                        <Bot className="w-3 h-3" /> AI-assisted
                      </Badge>
                    ) : null}
                  </div>
                  <p className="text-sm font-medium">{extractionPhaseDetail || PHASE_LABELS[extractionPhase]}</p>
                  {/* Phase steps */}
                  <div className="flex items-center justify-center gap-1 mt-2">
                    {(['reading', 'detecting', 'extracting', 'structuring', 'validating', 'saving'] as ExtractionPhase[]).map((ph) => {
                      const phases: ExtractionPhase[] = ['reading', 'detecting', 'extracting', 'structuring', 'validating', 'saving'];
                      const current = phases.indexOf(extractionPhase);
                      const idx = phases.indexOf(ph);
                      return (
                        <div
                          key={ph}
                          className={`w-2 h-2 rounded-full transition-all ${
                            idx < current ? 'bg-primary' : idx === current ? 'bg-primary animate-pulse scale-125' : 'bg-muted-foreground/20'
                          }`}
                        />
                      );
                    })}
                  </div>
                </div>
              )}

              {fileProgress && fileProgress.total > 1 ? (
                <>
                  <p className="text-xs text-muted-foreground">
                    File {fileProgress.current} of {fileProgress.total}: {fileProgress.fileName}
                  </p>
                  <Progress value={((fileProgress.current - 1) / fileProgress.total) * 100 + (progress / fileProgress.total)} className="h-1.5" />
                </>
              ) : !extractionPhase ? (
                <>
                  <p className="text-sm font-medium">Parsing in progress...</p>
                  <Progress value={progress} className="h-2" />
                </>
              ) : (
                <Progress value={progress} className="h-2" />
              )}

              <p className="text-xs text-muted-foreground">Do not navigate away</p>
              <Button variant="outline" size="sm" onClick={handleCancel} className="mt-2">
                <XCircle className="w-3.5 h-3.5 mr-1.5" /> Cancel Import
              </Button>
            </CardContent>
          </Card>
        </div>
      )}

      {/* Segmented Tabs */}
      <div className="inline-flex bg-muted/50 p-1 rounded-xl">
        <button 
          onClick={() => setTab('upload')}
          className={`flex items-center gap-2 px-4 py-2 text-sm font-medium rounded-lg transition-all ${tab === 'upload' ? 'bg-background shadow-soft text-foreground' : 'text-muted-foreground hover:text-foreground'}`}
        >
          <Upload className="w-4 h-4" /> File Upload
        </button>
        <button 
          onClick={() => setTab('paste')}
          className={`flex items-center gap-2 px-4 py-2 text-sm font-medium rounded-lg transition-all ${tab === 'paste' ? 'bg-background shadow-soft text-foreground' : 'text-muted-foreground hover:text-foreground'}`}
        >
          <FileText className="w-4 h-4" /> Paste Text
        </button>
      </div>

      {tab === 'upload' ? (
        <Card 
          onDrop={handleDrop}
          onDragOver={e => e.preventDefault()}
          onClick={() => fileInputRef.current?.click()}
          className="border border-border/40 p-16 text-center cursor-pointer hover:shadow-soft-md hover:border-primary/20 transition-all bg-card/50"
        >
          <div className="w-16 h-16 rounded-2xl bg-primary/10 flex items-center justify-center mx-auto mb-6 shadow-inner">
            <Upload className="w-8 h-8 text-primary" />
          </div>
          <p className="text-lg font-medium tracking-tight">Drop files here or click to browse</p>
          <p className="text-sm text-muted-foreground mt-2 max-w-sm mx-auto">Upload JSON, TXT, CSV, Markdown, PDF, DOCX, or image files to populate your dataset.</p>
          
          <div className="flex items-center justify-center gap-2 mt-8 flex-wrap">
            <Badge variant="secondary" className="bg-secondary/50 font-medium px-3 text-muted-foreground"><FileJson className="w-3 h-3 mr-1.5" /> JSON</Badge>
            <Badge variant="secondary" className="bg-secondary/50 font-medium px-3 text-muted-foreground"><FileText className="w-3 h-3 mr-1.5" /> TXT</Badge>
            <Badge variant="secondary" className="bg-secondary/50 font-medium px-3 text-muted-foreground"><FileSpreadsheet className="w-3 h-3 mr-1.5" /> CSV</Badge>
            <Badge variant="secondary" className="bg-secondary/50 font-medium px-3 text-muted-foreground"><FileType className="w-3 h-3 mr-1.5" /> MD</Badge>
            <Badge variant="secondary" className="bg-secondary/50 font-medium px-3 text-muted-foreground"><Shield className="w-3 h-3 mr-1.5" /> BUNDLE</Badge>
            <Badge variant="secondary" className="bg-secondary/50 font-medium px-3 text-muted-foreground"><FileText className="w-3 h-3 mr-1.5" /> PDF</Badge>
            <Badge variant="secondary" className="bg-secondary/50 font-medium px-3 text-muted-foreground"><FileType className="w-3 h-3 mr-1.5" /> DOCX</Badge>
            <Badge variant="secondary" className="bg-secondary/50 font-medium px-3 text-muted-foreground"><FileImage className="w-3 h-3 mr-1.5" /> IMG</Badge>
          </div>
          <input ref={fileInputRef} type="file" accept=".json,.txt,.csv,.md,.mcqsbundle,.pdf,.docx,.jpg,.jpeg,.png,.webp" multiple className="hidden" onChange={handleFileChange} />
        </Card>
      ) : (
        <div className="space-y-3">
          <Textarea
            value={pasteContent}
            onChange={e => setPasteContent(e.target.value)}
            placeholder={`Paste your MCQs here...\n\n1. What is the capital of France?\nA) London\nB) Berlin\nC) Paris\nD) Madrid\nAnswer: C\nExplanation: Paris is the capital of France.`}
            className="min-h-[300px] font-mono text-sm"
          />
          <Button
            onClick={() => processContent(pasteContent, 'pasted-text.txt', 'plaintext')}
            disabled={!pasteContent.trim() || parsing}
          >
            Parse & Import
          </Button>
        </div>
      )}

      {verifiedImportMessage && (
        <Card className="border-emerald-400/40 bg-emerald-500/5">
          <CardContent className="pt-3 pb-3 text-xs text-emerald-700">{verifiedImportMessage}</CardContent>
        </Card>
      )}

      {/* Zero-MCQ Warning */}
      {result && zeroMcqIssues.length > 0 && (
        <Card className="border-status-flagged/50 bg-status-flagged/5">
          <CardContent className="flex items-start gap-3 pt-4 pb-4">
            <AlertTriangle className="w-5 h-5 text-status-flagged shrink-0 mt-0.5" />
            <div className="flex-1">
              <p className="text-sm font-medium">No MCQs Detected</p>
              {zeroMcqIssues.map((issue, i) => (
                <p key={i} className="text-xs text-muted-foreground mt-1">{issue.message}</p>
              ))}
            </div>
          </CardContent>
        </Card>
      )}

      {/* Extraction Report Card */}
      {extractionReport && !parsing && (
        <Card className="border-primary/20 bg-primary/5">
          <CardHeader className="px-6 py-4 border-b border-border/30">
            <CardTitle className="text-sm font-medium flex items-center gap-2">
              <Info className="w-4 h-4 text-primary" />
              Extraction Report
              {extractionReport.aiUsed && (
                <Badge variant="secondary" className="text-[10px] gap-1">
                  <Bot className="w-3 h-3" /> AI-assisted
                </Badge>
              )}
            </CardTitle>
          </CardHeader>
          <CardContent className="pt-4 px-6 pb-5 space-y-3">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
              <div>
                <p className="text-muted-foreground mb-0.5">Method</p>
                <p className="font-medium">{extractionReport.extractionMethod}</p>
              </div>
              <div>
                <p className="text-muted-foreground mb-0.5">Pages</p>
                <p className="font-medium">{extractionReport.pagesProcessed}</p>
              </div>
              <div>
                <p className="text-muted-foreground mb-0.5">Questions</p>
                <p className="font-medium">{extractionReport.questionsExtracted}</p>
              </div>
              <div>
                <p className="text-muted-foreground mb-0.5">Confidence</p>
                <div className="flex items-center gap-2">
                  <Progress value={extractionReport.confidenceScore} className="h-1.5 flex-1" />
                  <span className="font-medium">{extractionReport.confidenceScore}%</span>
                </div>
              </div>
            </div>
            {extractionReport.tokenEstimate && (
              <p className="text-[11px] text-muted-foreground">
                Estimated tokens used: ~{extractionReport.tokenEstimate.toLocaleString()}
              </p>
            )}
            {extractionReport.warnings.length > 0 && (
              <Collapsible open={showReportWarnings} onOpenChange={setShowReportWarnings}>
                <CollapsibleTrigger asChild>
                  <button className="flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground transition-colors">
                    {showReportWarnings ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
                    {extractionReport.warnings.length} warning{extractionReport.warnings.length !== 1 ? 's' : ''}
                  </button>
                </CollapsibleTrigger>
                <CollapsibleContent>
                  <div className="mt-2 space-y-1 max-h-40 overflow-y-auto">
                    {extractionReport.warnings.map((w, i) => (
                      <p key={i} className="text-[11px] text-muted-foreground bg-muted/50 rounded px-2 py-1">
                        <AlertTriangle className="w-3 h-3 inline mr-1 text-status-flagged" />{w}
                      </p>
                    ))}
                  </div>
                </CollapsibleContent>
              </Collapsible>
            )}
          </CardContent>
        </Card>
      )}

      {/* Parsing Summary */}
      {result && (
        <Card className="mt-8 border-border/50 bg-card overflow-hidden">
          <CardHeader className="bg-muted/20 border-b border-border/30 px-8 py-5">
            <CardTitle className="text-base font-medium">Parsing Summary</CardTitle>
          </CardHeader>
          <CardContent className="space-y-6 pt-6 px-8 pb-8">
            <div className="grid grid-cols-3 lg:grid-cols-6 gap-3">
              <MiniStat label="Detected" value={result.totalDetected} />
              <MiniStat label="Complete" value={result.completeCount} icon={CheckCircle} className="text-status-complete" />
              <MiniStat label="Incomplete" value={result.incompleteCount} icon={XCircle} className="text-status-incomplete" />
              <MiniStat label="Flagged" value={result.flaggedCount} icon={AlertTriangle} className="text-status-flagged" />
              <MiniStat label="Duplicates" value={result.duplicateCount} />
              <div>
                <p className="text-xs text-muted-foreground mb-1">Confidence</p>
                <p className={`text-lg font-bold ${result.confidenceScore >= 80 ? 'text-status-complete' : result.confidenceScore >= 50 ? 'text-status-flagged' : 'text-status-incomplete'}`}>
                  {result.confidenceScore}%
                </p>
              </div>
            </div>

            {result.issues.length > 0 && (
              <div>
                <button
                  onClick={() => setShowDetails(!showDetails)}
                  className="flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground transition-colors"
                >
                  {showDetails ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                  {result.issues.length} issue{result.issues.length !== 1 ? 's' : ''} found
                </button>
                {showDetails && (
                  <div className="mt-2 space-y-1 max-h-60 overflow-y-auto scrollbar-thin">
                    {result.issues.map((issue, i) => {
                      const matchedQ = result.questions.find(
                        q => q.source_line_start === issue.lineStart || q.source_line_end === issue.lineEnd
                      );
                      return (
                        <IssueRow
                          key={i}
                          issue={issue}
                          onJump={matchedQ?.id ? () => navigate(`/questions?highlight=${matchedQ.id}`) : undefined}
                        />
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {/* Extracted Text Preview */}
      {rawPreview && result && (
        <Collapsible open={showRawPreview} onOpenChange={setShowRawPreview}>
          <CollapsibleTrigger asChild>
            <Button variant="ghost" size="sm" className="gap-1.5 text-xs text-muted-foreground">
              <Info className="w-3.5 h-3.5" />
              {showRawPreview ? 'Hide' : 'Show'} Extracted Text Preview
            </Button>
          </CollapsibleTrigger>
          <CollapsibleContent>
            <Card className="mt-2">
              <CardContent className="pt-4">
                <p className="text-xs text-muted-foreground mb-2">First 500 characters of raw input:</p>
                <pre className="text-xs font-mono whitespace-pre-wrap break-all bg-muted/50 rounded p-3 max-h-48 overflow-y-auto scrollbar-thin">
                  {rawPreview}
                </pre>
              </CardContent>
            </Card>
          </CollapsibleContent>
        </Collapsible>
      )}

    </div>
  );
}

function MiniStat({ label, value, icon: Icon, className = '' }: {
  label: string; value: number; icon?: React.ElementType; className?: string;
}) {
  return (
    <div>
      <p className="text-xs text-muted-foreground mb-1">{label}</p>
      <div className="flex items-center gap-1">
        {Icon && <Icon className={`w-3.5 h-3.5 ${className}`} />}
        <span className={`text-lg font-bold ${className}`}>{value}</span>
      </div>
    </div>
  );
}

function IssueRow({ issue, onJump }: { issue: ParseIssue; onJump?: () => void }) {
  const color = issue.severity === 'error' ? 'text-status-incomplete' :
    issue.severity === 'warning' ? 'text-status-flagged' : 'text-muted-foreground';
  return (
    <div className="flex items-start gap-2 text-xs py-1 px-2 rounded bg-muted/50">
      {onJump ? (
        <button onClick={onJump} className={`font-mono ${color} hover:underline cursor-pointer`}>
          L{issue.lineStart}
        </button>
      ) : (
        <span className={`font-mono ${color}`}>L{issue.lineStart}</span>
      )}
      <span className={color}>{issue.message}</span>
    </div>
  );
}
