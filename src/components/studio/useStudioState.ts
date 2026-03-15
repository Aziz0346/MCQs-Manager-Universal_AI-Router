import { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { v4 as uuid } from 'uuid';
import { marked } from 'marked';
import { StorageService } from '@/services/StorageService';
import { AIService } from '@/services/AIService';
import { TransformService } from '@/services/TransformService';
import { findSimilarContentWithQueue, type SimilarityResult, type SimilarityTarget } from '@/services/SimilarityService';
import { extractConcepts } from '@/services/ConceptExtractionService';
import type { ContentArtifact, ContentArtifactType, ContentArtifactVersion, AITaskType, AIJob, Question } from '@/lib/types';
import { toast } from '@/hooks/use-toast';
import { useDataset } from '@/contexts/DatasetContext';
import { useProgressTask } from '@/hooks/useProgressTask';

export type SaveState = 'saved' | 'saving' | 'unsaved';
export type ViewMode = 'editor' | 'split' | 'reading';

export const ARTIFACT_TYPES: { value: ContentArtifactType; label: string }[] = [
  { value: 'notes', label: 'Notes' },
  { value: 'blog', label: 'Blog' },
  { value: 'article', label: 'Article' },
  { value: 'draft', label: 'Draft' },
];

export const AI_ACTIONS: { taskType: AITaskType; label: string; description: string; shortcut?: string }[] = [
  { taskType: 'expand', label: 'Expand', description: 'Elaborate on content' },
  { taskType: 'rewrite_academic', label: 'Academic', description: 'Formal academic style' },
  { taskType: 'simplify', label: 'Simplify', description: 'Easier to understand' },
  { taskType: 'improve_clarity', label: 'Clarity', description: 'Improve readability', shortcut: 'Ctrl+Enter' },
  { taskType: 'summarize', label: 'Summarize', description: 'Extract main points' },
  { taskType: 'fix_grammar', label: 'Grammar', description: 'Fix errors & typos' },
  { taskType: 'extract_keywords', label: 'Keywords', description: 'Find key concepts' },
  { taskType: 'to_notes', label: 'To Notes', description: 'Convert to study notes' },
  { taskType: 'to_blog', label: 'To Blog', description: 'Convert to blog post' },
  { taskType: 'generate_mcqs', label: 'Gen MCQs', description: 'Generate questions' },
];

export function formatRelativeTime(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime();
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  return `${days}d ago`;
}

export function estimateReadingTime(words: number): string {
  const mins = Math.max(1, Math.round(words / 200));
  return `${mins} min read`;
}

export function analyzeContentDensity(text: string) {
  if (!text || text.length < 50) return null;
  const lines = text.split('\n');
  const headings = lines.filter(l => /^#{1,6}\s/.test(l)).length;
  const words = text.split(/\s+/).filter(Boolean);
  const totalWords = words.length;
  if (totalWords === 0) return null;

  const sentences = text.split(/[.!?]+/).filter(s => s.trim().length > 0);
  const wordsPerHeading = Math.round(totalWords / Math.max(headings, 1));
  const avgSentenceLength = Math.round(totalWords / Math.max(sentences.length, 1));

  const uniqueWords = new Set(words.map(w => w.toLowerCase())).size;
  const vocabularyDiversity = +(uniqueWords / Math.sqrt(totalWords)).toFixed(2);

  const syllables = words.reduce((acc, word) => {
    let w = word.toLowerCase().replace(/[^a-z]/g, '');
    if (!w) return acc;
    if (w.length <= 3) return acc + 1;
    w = w.replace(/(?:[^laeiouy]es|ed|[^laeiouy]e)$/, '');
    w = w.replace(/^y/, '');
    const matches = w.match(/[aeiouy]{1,2}/g);
    return acc + (matches ? matches.length : 1);
  }, 0);

  let readingEase = 206.835 - (1.015 * (totalWords / Math.max(sentences.length, 1))) - (84.6 * (syllables / Math.max(totalWords, 1)));
  readingEase = Math.round(Math.max(0, Math.min(100, readingEase)));

  const wphScore = wordsPerHeading >= 50 && wordsPerHeading <= 200 ? 100 : wordsPerHeading < 50 ? 60 : Math.max(30, 100 - (wordsPerHeading - 200) * 0.3);
  const aslScore = avgSentenceLength >= 10 && avgSentenceLength <= 25 ? 100 : avgSentenceLength < 10 ? 70 : Math.max(30, 100 - (avgSentenceLength - 25) * 2);
  const vdScore = vocabularyDiversity > 0.4 ? 100 : vocabularyDiversity > 0.3 ? 70 : 40;
  const readabilityScore = readingEase >= 60 ? 100 : readingEase >= 40 ? 70 : 40;
  const healthScore = Math.round((wphScore + aslScore + vdScore + readabilityScore) / 4);

  return { wordsPerHeading, avgSentenceLength, vocabularyDiversity, headingCount: headings, readingEase, healthScore };
}

export function useStudioState() {
  const { activeDataset } = useDataset();
  const { startProgress, updateProgress, endProgress } = useProgressTask();

  // Core state
  const [artifacts, setArtifacts] = useState<ContentArtifact[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [editorContent, setEditorContent] = useState('');
  const [editorTitle, setEditorTitle] = useState('');
  const [editorType, setEditorType] = useState<ContentArtifactType>('notes');
  const [saveState, setSaveState] = useState<SaveState>('saved');
  const [searchQuery, setSearchQuery] = useState('');
  const [viewMode, setViewMode] = useState<ViewMode>('split');
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [loading, setLoading] = useState(true);

  // AI state
  const [aiLoading, setAiLoading] = useState(false);
  const [aiDiff, setAiDiff] = useState<{ proposed: string; taskType: AITaskType } | null>(null);
  const [showTokenConfirm, setShowTokenConfirm] = useState<{ tokens: number; taskType: AITaskType; prompt: string } | null>(null);
  const [hasProviders, setHasProviders] = useState(true);
  const [showMcqDialog, setShowMcqDialog] = useState(false);
  const [targetMcqCount, setTargetMcqCount] = useState<number>(5);

  // Feedback
  const [feedbackJob, setFeedbackJob] = useState<{ jobId: string; providerId: string; taskType: AITaskType } | null>(null);
  const [feedbackRating, setFeedbackRating] = useState(0);
  const [feedbackEdited, setFeedbackEdited] = useState(false);

  // Similarity
  const [similarityResults, setSimilarityResults] = useState<SimilarityResult[]>([]);
  const [similarityLoading, setSimilarityLoading] = useState(false);
  const [showSimilarityConfirm, setShowSimilarityConfirm] = useState(false);
  const [showAllSimilarity, setShowAllSimilarity] = useState(false);

  // Versions
  const [versions, setVersions] = useState<ContentArtifactVersion[]>([]);
  const [previewVersion, setPreviewVersion] = useState<ContentArtifactVersion | null>(null);

  // New dialog
  const [showNewDialog, setShowNewDialog] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newType, setNewType] = useState<ContentArtifactType>('notes');

  // Shortcuts dialog
  const [showShortcuts, setShowShortcuts] = useState(false);

  // AI Jobs
  const [aiJobs, setAiJobs] = useState<AIJob[]>([]);

  // Concepts
  const [extractedConcepts, setExtractedConcepts] = useState<string[]>([]);

  // Typewriter mode
  const [typewriterMode, setTypewriterMode] = useState(false);

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const selected = useMemo(() => artifacts.find(a => a.id === selectedId), [artifacts, selectedId]);
  const contentDensity = useMemo(() => analyzeContentDensity(editorContent), [editorContent]);

  // Check providers
  useEffect(() => {
    StorageService.getProviderInstances().then(providers => {
      setHasProviders(providers.filter(p => p.active && p.consecutive_failures < 5).length > 0);
    });
  }, []);

  // Load artifacts
  const loadArtifacts = useCallback(async () => {
    setLoading(true);
    const all = await StorageService.getArtifacts(activeDataset?.id);
    setArtifacts(all);
    setLoading(false);
  }, [activeDataset?.id]);

  useEffect(() => { loadArtifacts(); }, [loadArtifacts]);

  // Load AI jobs
  const loadAIJobs = useCallback(async () => {
    try {
      const jobs = await StorageService.getAIJobs(20);
      setAiJobs(jobs);
    } catch { /* ignore */ }
  }, []);

  useEffect(() => { loadAIJobs(); }, [loadAIJobs]);

  // Extract concepts (debounced)
  useEffect(() => {
    if (!editorContent || editorContent.length < 50) {
      setExtractedConcepts([]);
      return;
    }
    const timer = setTimeout(() => {
      const concepts = extractConcepts(editorContent, [], 15);
      setExtractedConcepts(concepts);
    }, 500);
    return () => clearTimeout(timer);
  }, [editorContent]);

  // Load selected artifact
  useEffect(() => {
    if (!selectedId) return;
    const art = artifacts.find(a => a.id === selectedId);
    if (art) {
      setEditorContent(art.content_markdown);
      setEditorTitle(art.title);
      setEditorType(art.type);
      setSaveState('saved');
      setPreviewVersion(null);
      setAiDiff(null);
      setSimilarityResults([]);
      setShowAllSimilarity(false);
      setFeedbackJob(null);
      StorageService.getArtifactVersions(selectedId).then(setVersions);
    }
  }, [selectedId, artifacts]);

  const handleContentChange = (value: string) => {
    setEditorContent(value);
    setSaveState('unsaved');
  };

  const handleTitleChange = (value: string) => {
    setEditorTitle(value);
    setSaveState('unsaved');
  };

  const handleSave = useCallback(async () => {
    if (!selectedId || !selected) return;
    setSaveState('saving');
    try {
      if (editorTitle !== selected.title || editorType !== selected.type) {
        await StorageService.updateArtifact(selectedId, { title: editorTitle, type: editorType });
      }
      if (editorContent !== selected.content_markdown) {
        await StorageService.saveArtifactWithVersion(selectedId, editorContent, 'manual');
      }
      await loadArtifacts();
      const newVersions = await StorageService.getArtifactVersions(selectedId);
      setVersions(newVersions);
      setSaveState('saved');
      toast({ title: 'Saved successfully' });
    } catch {
      toast({ title: 'Save failed', variant: 'destructive' });
      setSaveState('unsaved');
    }
  }, [selectedId, selected, editorTitle, editorType, editorContent, loadArtifacts]);

  const insertMarkdown = (prefix: string, suffix: string) => {
    const textarea = textareaRef.current;
    if (!textarea) return;
    const start = textarea.selectionStart;
    const end = textarea.selectionEnd;
    const selectedText = editorContent.substring(start, end);
    const newText = editorContent.substring(0, start) + prefix + selectedText + suffix + editorContent.substring(end);
    handleContentChange(newText);
    setTimeout(() => {
      textarea.focus();
      textarea.setSelectionRange(start + prefix.length, end + prefix.length);
    }, 0);
  };

  const stripQuestionReferences = () => {
    const newText = editorContent.replace(/\s*\([Qq]\d+(?:,\s*[Qq]\d+)*\)/g, '');
    handleContentChange(newText);
    toast({ title: 'Cleaned Question References' });
  };

  // Keyboard shortcuts
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 's') {
        e.preventDefault();
        if (selectedId && saveState === 'unsaved') handleSave();
      }
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault();
        if (selectedId && editorContent.trim() && !aiLoading) handleAIAction('improve_clarity');
      }
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && (e.key === 'f' || e.key === 'F')) {
        e.preventDefault();
        if (selectedId && editorContent.trim() && !similarityLoading) setShowSimilarityConfirm(true);
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [selectedId, saveState, handleSave, editorContent, aiLoading, similarityLoading]);

  // Create
  const handleCreate = async () => {
    if (!newTitle.trim()) return;
    const now = new Date().toISOString();
    const artifact: ContentArtifact = {
      id: uuid(), dataset_id: activeDataset?.id, title: newTitle.trim(), type: newType,
      source: 'manual', content_markdown: '', created_at: now, updated_at: now, current_version: 0,
    };
    await StorageService.createArtifact(artifact);
    await loadArtifacts();
    setSelectedId(artifact.id);
    setShowNewDialog(false);
    setNewTitle('');
    toast({ title: `Artifact "${artifact.title}" created` });
  };

  // Delete
  const handleDelete = async (id: string) => {
    await StorageService.deleteArtifact(id);
    if (selectedId === id) { setSelectedId(null); setEditorContent(''); setEditorTitle(''); }
    await loadArtifacts();
  };

  // Import
  const handleFileImport = async (files: FileList | null) => {
    if (!files) return;
    for (const file of Array.from(files)) {
      const ext = file.name.split('.').pop()?.toLowerCase();
      let content = await file.text();
      if (ext === 'html' || ext === 'htm') {
        const parser = new DOMParser();
        const doc = parser.parseFromString(content, 'text/html');
        content = doc.body.textContent || '';
      }
      const now = new Date().toISOString();
      const artifact: ContentArtifact = {
        id: uuid(), dataset_id: activeDataset?.id, title: file.name.replace(/\.[^.]+$/, ''),
        type: 'draft', source: 'imported', content_markdown: content,
        created_at: now, updated_at: now, current_version: 1,
      };
      await StorageService.createArtifact(artifact);
      await StorageService.saveArtifactWithVersion(artifact.id, content, 'manual');
      setSelectedId(artifact.id);
    }
    await loadArtifacts();
  };

  // Paste
  const handlePaste = async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (!text.trim()) return;
      const now = new Date().toISOString();
      const artifact: ContentArtifact = {
        id: uuid(), dataset_id: activeDataset?.id, title: 'Pasted Content',
        type: 'draft', source: 'imported', content_markdown: text,
        created_at: now, updated_at: now, current_version: 1,
      };
      await StorageService.createArtifact(artifact);
      await StorageService.saveArtifactWithVersion(artifact.id, text, 'manual');
      await loadArtifacts();
      setSelectedId(artifact.id);
    } catch {
      toast({ title: 'Clipboard access denied', variant: 'destructive' });
    }
  };

  // AI action
  const handleAIAction = async (taskType: AITaskType, selectedText?: string) => {
    if (!selectedId) return;
    if (!hasProviders) {
      toast({ title: 'No AI providers configured', description: 'Add API keys in Settings.', variant: 'destructive' });
      return;
    }
    if (taskType === 'generate_mcqs') { setShowMcqDialog(true); return; }
    const content = selectedText || editorContent;
    const tokens = AIService.estimateTokens(content);
    setShowTokenConfirm({ tokens, taskType, prompt: content });
  };

  const confirmMcqConfig = () => {
    setShowMcqDialog(false);
    const tokens = AIService.estimateTokens(editorContent);
    setShowTokenConfirm({ tokens, taskType: 'generate_mcqs', prompt: editorContent });
  };

  const executeAIAction = async () => {
    if (!showTokenConfirm || !selectedId) return;
    const { taskType } = showTokenConfirm;
    const content = showTokenConfirm.prompt;
    setShowTokenConfirm(null);
    setAiLoading(true);

    try {
      let result: { success: boolean; error?: string; content?: string } = { success: false, error: 'Unknown Action' };
      switch (taskType) {
        case 'expand': result = await TransformService.expand(content, { allowHighTokenRequest: true }); break;
        case 'rewrite_academic': result = await TransformService.rewriteAcademic(content, { allowHighTokenRequest: true }); break;
        case 'simplify': result = await TransformService.simplify(content, { allowHighTokenRequest: true }); break;
        case 'improve_clarity': result = await TransformService.improveClarity(content, { allowHighTokenRequest: true }); break;
        case 'to_notes': result = await TransformService.blogToNotes(content, { allowHighTokenRequest: true }); break;
        case 'to_blog': result = await TransformService.notesToBlog(content, { allowHighTokenRequest: true }); break;
        case 'summarize': result = await TransformService.summarize(content, { allowHighTokenRequest: true }); break;
        case 'fix_grammar': result = await TransformService.fixGrammar(content, { allowHighTokenRequest: true }); break;
        case 'extract_keywords': result = await TransformService.extractKeywords(content, { allowHighTokenRequest: true }); break;
        case 'generate_mcqs': {
          const mcqResult = await TransformService.notesToMCQs(content, { allowHighTokenRequest: true, targetCount: targetMcqCount });
          if (mcqResult.success) {
            const rawQs = (mcqResult as { questions: Partial<Question>[] }).questions;
            const now = new Date().toISOString();
            const fullQs: Question[] = rawQs.map(q => ({
              id: uuid(), dataset_id: activeDataset!.id, question: q.question || '',
              option_a: q.option_a || '', option_b: q.option_b || '', option_c: q.option_c || '', option_d: q.option_d || '',
              correct_option: q.correct_option || 'A', explanation: q.explanation || 'Generated by AI from Knowledge Studio.',
              subject: q.subject || 'Knowledge Studio', topic: q.topic || selected?.title || 'General',
              topics: (q as any).topics || [], category: (q as any).category || '', paper_info: '',
              source_subject: q.subject || 'Knowledge Studio', difficulty: q.difficulty || 'medium',
              tags: ['AI-Generated', 'Knowledge Studio'], status: 'complete', integrity_score: 100,
              raw_block_text: JSON.stringify(q), source_line_start: 0, source_line_end: 0,
              parser_version: 'ks-ai-v1', source_file: selected?.title || 'Knowledge Studio',
              created_at: now, updated_at: now,
            }));
            await StorageService.addQuestions(fullQs);
            await StorageService.updateDatasetHealthScore(activeDataset!.id);
            await StorageService.updateDatasetSummary(activeDataset!.id);
            toast({ title: 'MCQs Saved', description: `${fullQs.length} questions saved.` });
          } else {
            toast({ title: 'MCQ Generation Issue', description: (mcqResult as { error: string }).error, variant: 'destructive' });
            if ((mcqResult as { rawOutput?: string }).rawOutput) {
              setAiDiff({ proposed: (mcqResult as { rawOutput: string }).rawOutput, taskType });
            }
          }
          setAiLoading(false);
          loadAIJobs();
          return;
        }
      }
      if (result.success) {
        setAiDiff({ proposed: result.content!, taskType });
      } else if (result.error) {
        toast({ title: 'AI Error', description: result.error, variant: 'destructive' });
      }
    } catch (err) {
      toast({ title: 'AI Error', description: err instanceof Error ? err.message : 'Unknown error', variant: 'destructive' });
    }
    setAiLoading(false);
    loadAIJobs();
  };

  // Apply diff
  const applyDiff = async () => {
    if (!aiDiff || !selectedId) return;
    setEditorContent(aiDiff.proposed);
    await StorageService.saveArtifactWithVersion(selectedId, aiDiff.proposed, 'ai');
    await loadArtifacts();
    const newVersions = await StorageService.getArtifactVersions(selectedId);
    setVersions(newVersions);
    setAiDiff(null);
    setSaveState('saved');
    toast({ title: 'AI changes applied' });
    try {
      const recentJobs = await StorageService.getAIJobs(5);
      const completedJob = recentJobs.find(j => j.status === 'completed');
      if (completedJob) {
        setFeedbackJob({ jobId: completedJob.id, providerId: completedJob.provider_instance_id, taskType: completedJob.task_type });
        setFeedbackRating(0);
        setFeedbackEdited(false);
      }
    } catch { /* ignore */ }
  };

  // Submit feedback
  const submitFeedback = async () => {
    if (!feedbackJob || feedbackRating === 0) return;
    try {
      await StorageService.createAIJobFeedback({
        id: uuid(), job_id: feedbackJob.jobId, provider_instance_id: feedbackJob.providerId,
        task_type: feedbackJob.taskType, rating: feedbackRating as 1 | 2 | 3 | 4 | 5,
        was_edited: feedbackEdited, created_at: Date.now(),
      });
      toast({ title: 'Feedback recorded' });
    } catch { /* ignore */ }
    setFeedbackJob(null);
  };

  // Restore version
  const restoreVersion = async (v: ContentArtifactVersion) => {
    if (!selectedId) return;
    await StorageService.saveArtifactWithVersion(selectedId, v.content_snapshot, 'manual');
    await loadArtifacts();
    setEditorContent(v.content_snapshot);
    const newVersions = await StorageService.getArtifactVersions(selectedId);
    setVersions(newVersions);
    setPreviewVersion(null);
    setSaveState('saved');
    toast({ title: 'Version restored', description: `Restored to v${v.version_number}` });
  };

  // Similarity scan
  const executeSimilarityScan = async () => {
    setShowSimilarityConfirm(false);
    setSimilarityLoading(true);
    startProgress('Scanning for similarity...');
    try {
      const targets: SimilarityTarget[] = [];
      const allArtifacts = await StorageService.getArtifacts();
      for (const a of allArtifacts) {
        if (a.id === selectedId) continue;
        targets.push({ id: a.id, title: a.title, text: a.content_markdown, type: 'artifact' });
      }
      if (activeDataset?.id) {
        const stems = await StorageService.getQuestionStemsOnly(activeDataset.id);
        for (const s of stems) {
          targets.push({ id: s.id, title: s.question.substring(0, 60), text: s.question, type: 'question' });
        }
      }
      const results = await findSimilarContentWithQueue(editorContent, targets, (pct) => updateProgress(pct));
      setSimilarityResults(results);
      setShowAllSimilarity(false);
    } catch {
      toast({ title: 'Similarity scan failed', variant: 'destructive' });
    } finally {
      endProgress();
      setSimilarityLoading(false);
    }
  };

  // Filtered & grouped artifacts
  const filteredArtifacts = useMemo(() => {
    if (!searchQuery.trim()) return artifacts;
    const q = searchQuery.toLowerCase();
    return artifacts.filter(a => a.title.toLowerCase().includes(q));
  }, [artifacts, searchQuery]);

  const groupedArtifacts = useMemo(() => {
    const groups: Record<string, ContentArtifact[]> = {};
    for (const type of ARTIFACT_TYPES) groups[type.value] = [];
    for (const a of filteredArtifacts) {
      if (groups[a.type]) groups[a.type].push(a);
      else groups[a.type] = [a];
    }
    return groups;
  }, [filteredArtifacts]);

  // Rendered HTML
  const renderedHtml = useMemo((): string => {
    const content = previewVersion ? previewVersion.content_snapshot : editorContent;
    try { return marked(content || '', { breaks: true, async: false }) as string; } catch { return ''; }
  }, [editorContent, previewVersion]);

  const wordCount = editorContent.split(/\s+/).filter(Boolean).length;
  const charCount = editorContent.length;
  const readingTime = estimateReadingTime(wordCount);

  // Copy
  const handleCopyContent = async () => {
    try {
      await navigator.clipboard.writeText(editorContent);
      toast({ title: 'Content copied to clipboard' });
    } catch {
      toast({ title: 'Copy failed', variant: 'destructive' });
    }
  };

  // Drop
  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    handleFileImport(e.dataTransfer.files);
  };

  const displayedSimilarity = showAllSimilarity ? similarityResults : similarityResults.slice(0, 10);

  return {
    // Data
    activeDataset, artifacts, filteredArtifacts, groupedArtifacts, selected, selectedId, setSelectedId,
    // Editor
    editorContent, editorTitle, editorType, handleContentChange, handleTitleChange, setEditorType,
    saveState, handleSave, viewMode, setViewMode, isFullscreen, setIsFullscreen,
    insertMarkdown, stripQuestionReferences, textareaRef, fileInputRef,
    previewVersion, setPreviewVersion, renderedHtml,
    wordCount, charCount, readingTime, contentDensity,
    // Loading
    loading,
    // Search
    searchQuery, setSearchQuery,
    // CRUD
    handleCreate, handleDelete, handleFileImport, handlePaste, handleDrop, handleCopyContent,
    // AI
    aiLoading, aiDiff, setAiDiff, handleAIAction, applyDiff,
    showTokenConfirm, setShowTokenConfirm, executeAIAction,
    hasProviders,
    showMcqDialog, setShowMcqDialog, targetMcqCount, setTargetMcqCount, confirmMcqConfig,
    // Feedback
    feedbackJob, setFeedbackJob, feedbackRating, setFeedbackRating, feedbackEdited, setFeedbackEdited, submitFeedback,
    // Similarity
    similarityResults, setSimilarityResults, similarityLoading, showSimilarityConfirm, setShowSimilarityConfirm,
    showAllSimilarity, setShowAllSimilarity, executeSimilarityScan, displayedSimilarity,
    // Versions
    versions, restoreVersion,
    // Dialogs
    showNewDialog, setShowNewDialog, newTitle, setNewTitle, newType, setNewType, showShortcuts, setShowShortcuts,
    // Concepts
    extractedConcepts,
    // AI Jobs
    aiJobs, loadAIJobs,
    // Typewriter
    typewriterMode, setTypewriterMode,
  };
}
