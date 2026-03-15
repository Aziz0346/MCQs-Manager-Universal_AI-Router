import React, {
  useEffect,
  useState,
  useCallback,
  useRef,
  useMemo,
  CSSProperties,
} from "react";
import { useSearchParams, useNavigate } from "react-router-dom";
import { useVirtualizer } from "@tanstack/react-virtual";
import { useDataset } from "@/contexts/DatasetContext";
import { StorageService } from "@/services/StorageService";
import { AIRouterService } from "@/services/AIRouterService";
import {
  TransformService,
  runBulkTransformWithQueue,
  type TransformSuccess,
} from "@/services/TransformService";
import { AIBatchManager } from "@/services/AIBatchManager";
import {
  ValidationService,
  computeStemHash,
  computeOptionsHash,
} from "@/services/ValidationService";
import type {
  Question,
  QuestionSummary,
  Difficulty,
  QuestionStatus,
  IntegrityIssue,
  ContentArtifact,
  AITaskType,
} from "@/lib/types";
import {
  QuestionFilters,
  applyFilters,
  isDefaultFilter,
  DEFAULT_FILTERS,
  type FilterState,
} from "@/components/QuestionFilters";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Progress } from "@/components/ui/progress";
import { Switch } from "@/components/ui/switch";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { Alert, AlertDescription } from "@/components/ui/alert";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  ChevronDown,
  ChevronUp,
  Trash2,
  Tag,
  Shuffle,
  CheckSquare,
  Search,
  ArrowUpDown,
  BookOpen,
  AlertTriangle,
  Loader2,
  FileText,
  Sparkles,
  Wand2,
  RefreshCw,
  Zap,
  Info,
  CheckCircle2,
  MousePointer2,
  XSquare,
  MessageSquare,
} from "lucide-react";
import { EmptyState } from "@/components/EmptyState";
import { safeParseJSONArray } from "@/lib/jsonRecovery";
import { AIGenerateMCQs } from "@/components/AIGenerateMCQs";
import { v4 as uuid } from "uuid";
import { toast } from "@/hooks/use-toast";
import { useProgressTask } from "@/hooks/useProgressTask";
import { usePremiumJobs } from "@/hooks/usePremiumJobs";
import { useIsMobile } from "@/hooks/use-mobile";

const STATUS_COLORS: Record<QuestionStatus, string> = {
  complete: "bg-status-complete text-status-complete-foreground",
  flagged: "bg-status-flagged text-status-flagged-foreground",
  incomplete: "bg-status-incomplete text-status-incomplete-foreground",
};

const DIFF_COLORS: Record<Difficulty, string> = {
  easy: "bg-difficulty-easy/15 text-difficulty-easy border-difficulty-easy/30",
  medium:
    "bg-difficulty-medium/15 text-difficulty-medium border-difficulty-medium/30",
  hard: "bg-difficulty-hard/15 text-difficulty-hard border-difficulty-hard/30",
};

const ROW_HEIGHT = 40;
const EXPANDED_ROW_HEIGHT = 520;
const BATCH_SIZE = 500;

/** Strip markdown code fences from AI JSON responses */
function stripJsonFences(text: string): string {
  let t = text.trim();
  if (t.startsWith('```json')) t = t.slice(7);
  else if (t.startsWith('```')) t = t.slice(3);
  if (t.endsWith('```')) t = t.slice(0, -3);
  return t.trim();
}

// Row props type for react-window v2
interface VirtualRowProps {
  summaries: QuestionSummary[];
  selected: Set<string>;
  expandedId: string | null;
  expandedQuestion: Question | null;
  isLargeDataset: boolean;
  onSelect: (id: string) => void;
  onToggleExpand: (id: string) => void;
  onSave: (q: Question) => void;
  allSummaries: QuestionSummary[];
  onCompactAIAction: (id: string, action: string, label: string) => void;
}

interface VirtualRowData {
  summaries: QuestionSummary[];
  selected: Set<string>;
  expandedId: string | null;
  expandedQuestion: Question | null;
  isLargeDataset: boolean;
  onSelect: (id: string) => void;
  onToggleExpand: (id: string) => void;
  onSave: (q: Question) => void;
  allSummaries: QuestionSummary[];
  onCompactAIAction: (id: string, action: string, label: string) => void;
}

const VirtualRow = ({
  index,
  style,
  data,
}: {
  index: number;
  style: CSSProperties;
  data: VirtualRowData;
}) => {
  const {
    summaries,
    selected,
    expandedId,
    expandedQuestion,
    isLargeDataset,
    onSelect,
    onToggleExpand,
    onSave,
    allSummaries,
    onCompactAIAction,
  } = data;
  const s = summaries[index];
  if (!s) return null;
  const isExpanded = expandedId === s.id;
  return (
    <div style={style}>
      {isExpanded && expandedQuestion ? (
        <ExpandedQuestionRow
          question={expandedQuestion}
          summary={s}
          isSelected={selected.has(s.id)}
          onSelect={() => onSelect(s.id)}
          onToggleExpand={() => onToggleExpand(s.id)}
          onSave={onSave}
          allSummaries={allSummaries}
        />
      ) : (
        <CompactRow
          summary={s}
          isSelected={selected.has(s.id)}
          isLargeDataset={isLargeDataset}
          onSelect={() => onSelect(s.id)}
          onToggleExpand={() => onToggleExpand(s.id)}
          onCompactAIAction={(action, label) =>
            onCompactAIAction(s.id, action, label)
          }
        />
      )}
    </div>
  );
};

export default function QuestionBank() {
  const { activeDataset, refreshHealthScore } = useDataset();
  const navigate = useNavigate();
  const isMobile = useIsMobile();
  const { startProgress, updateProgress, endProgress } = useProgressTask();
  const { isPremiumMode, togglePremiumMode } = usePremiumJobs();
  const [searchParams, setSearchParams] = useSearchParams();
  const [summaries, setSummaries] = useState<QuestionSummary[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [expandedQuestion, setExpandedQuestion] = useState<Question | null>(
    null,
  );
  const [filters, setFilters] = useState<FilterState>(() => {
    // 1. Start with DEFAULT
    let state = { ...DEFAULT_FILTERS };

    // 2. Try URL Search Params (Highest priority)
    const hasUrlParams = Array.from(searchParams.keys()).some(key => 
      ['status', 'sub', 'top', 'dup', 'near', 'no_exp', 'no_ans', 'no_opt', 'duo_opt', 'inv_map', 'empty', 'diff', 'src', 'min', 'max', 'usage'].includes(key)
    );

    if (hasUrlParams) {
      const statuses = searchParams.getAll('status') as QuestionStatus[];
      const difficulties = searchParams.getAll('diff') as Difficulty[];
      const subjects = searchParams.getAll('sub');
      const topics = searchParams.getAll('top');
      state = {
        ...state,
        statuses,
        difficulties,
        subjects,
        topics,
        duplicatesOnly: searchParams.get('dup') === 'true',
        nearDuplicatesOnly: searchParams.get('near') === 'true',
        missingExplanation: searchParams.get('no_exp') === 'true',
        missingAnswer: searchParams.get('no_ans') === 'true',
        missingOptions: searchParams.get('no_opt') === 'true',
        duplicateOptions: searchParams.get('duo_opt') === 'true',
        invalidMapping: searchParams.get('inv_map') === 'true',
        emptyStem: searchParams.get('empty') === 'true',
        sourceFile: searchParams.get('src') || '',
        scoreMin: parseInt(searchParams.get('min') || '0'),
        scoreMax: parseInt(searchParams.get('max') || '100'),
        examUsage: (searchParams.get('usage') as 'all' | 'used' | 'never') || 'all',
      };
      return state;
    }

    // 3. Try LocalStorage
    if (activeDataset) {
      try {
        const saved = localStorage.getItem(`mcqsmind-filters-${activeDataset.id}`);
        if (saved) return JSON.parse(saved);
      } catch (err) {
        console.warn('Failed to parse saved filters', err);
      }
    }

    return state;
  });

  const [sortField, setSortField] = useState<
    "updated_at" | "integrity_score" | "difficulty" | "random"
  >(() => {
    const s = searchParams.get('sort');
    if (s === "updated_at" || s === "integrity_score" || s === "difficulty" || s === "random") return s;
    return "updated_at";
  });
  const [sortDir, setSortDir] = useState<"asc" | "desc">(() => {
    const o = searchParams.get('order');
    if (o === "asc" || o === "desc") return o;
    return "desc";
  });
  const [shuffleSeed, setShuffleSeed] = useState(0);
  const [selectionLimit, setSelectionLimit] = useState(50);
  const [isLimitEnabled, setIsLimitEnabled] = useState(true);
  const [searchQuery, setSearchQuery] = useState(() => {
    return searchParams.get('q') || "";
  });

  // Effect to sync URL with filters + sort + search
  useEffect(() => {
    const newParams = new URLSearchParams(searchParams);
    
    // Clear existing filter params
    ['status', 'sub', 'top', 'dup', 'near', 'no_exp', 'no_ans', 'no_opt', 'duo_opt', 'inv_map', 'empty', 'diff', 'src', 'min', 'max', 'usage', 'sort', 'order', 'q'].forEach(k => newParams.delete(k));

    if (!isDefaultFilter(filters)) {
      filters.statuses.forEach(s => newParams.append('status', s));
      filters.subjects.forEach(s => newParams.append('sub', s));
      filters.topics.forEach(t => newParams.append('top', t));
      if (filters.duplicatesOnly) newParams.set('dup', 'true');
      if (filters.nearDuplicatesOnly) newParams.set('near', 'true');
      if (filters.missingExplanation) newParams.set('no_exp', 'true');
      if (filters.missingAnswer) newParams.set('no_ans', 'true');
      if (filters.missingOptions) newParams.set('no_opt', 'true');
      if (filters.duplicateOptions) newParams.set('duo_opt', 'true');
      if (filters.invalidMapping) newParams.set('inv_map', 'true');
      if (filters.emptyStem) newParams.set('empty', 'true');
      filters.difficulties.forEach(d => newParams.append('diff', d));
      if (filters.sourceFile) newParams.set('src', filters.sourceFile);
      if (filters.scoreMin > 0) newParams.set('min', filters.scoreMin.toString());
      if (filters.scoreMax < 100) newParams.set('max', filters.scoreMax.toString());
      if (filters.examUsage !== 'all') newParams.set('usage', filters.examUsage);
    }

    if (sortField !== 'updated_at') newParams.set('sort', sortField);
    if (sortDir !== 'desc') newParams.set('order', sortDir);
    if (searchQuery) newParams.set('q', searchQuery);

    if (newParams.toString() !== searchParams.toString()) {
      setSearchParams(newParams, { replace: true });
    }
  }, [filters, sortField, sortDir, searchQuery, setSearchParams, searchParams]);
  const [deleting, setDeleting] = useState(false);
  const [showBulkDeleteDialog, setShowBulkDeleteDialog] = useState(false);
  const [bulkDeleteConfirmText, setBulkDeleteConfirmText] = useState("");
  const [loading, setLoading] = useState(false);
  const [loadedCount, setLoadedCount] = useState(0);
  const [totalCount, setTotalCount] = useState(0);
  const debounceRef = useRef<NodeJS.Timeout>();
  const parentRef = React.useRef<HTMLDivElement>(null);

  // AI generation state
  const [aiGenerating, setAiGenerating] = useState(false);
  const [showCompactAIConfirm, setShowCompactAIConfirm] = useState<{
    id: string;
    action: string;
    label: string;
    tokenEstimate: number;
    question: Question;
  } | null>(null);
  const [showAIConfirm, setShowAIConfirm] = useState<{
    type: "notes" | "blog";
    questionCount: number;
    tokenEstimate: number;
  } | null>(null);
  const [showLargeSelectionWarning, setShowLargeSelectionWarning] = useState<{
    type: "notes" | "blog";
  } | null>(null);
  const [showBulkAIConfirm, setShowBulkAIConfirm] = useState<{
    action: "generate_explanations" | "paraphrase_stems" | "improve_mcqs" | "normalize_options" | "fix_everything";
    label: string;
    questionCount: number;
    tokenEstimate: number;
  } | null>(null);
  const [showCategorizePipelineDialog, setShowCategorizePipelineDialog] = useState(false);
  const [categorizeTaxonomy, setCategorizeTaxonomy] = useState("");

  const loadSummaries = useCallback(async () => {
    if (!activeDataset) return;

    try {
      const count = await StorageService.getDatasetQuestionCount(
        activeDataset.id,
      );
      setTotalCount(count);

      if (count === 0) {
        setSummaries([]);
        setLoading(false);
        return;
      }

      setLoading(true);
      setLoadedCount(0);

      if (count > 1000) {
        const allSummaries = await StorageService.getQuestionSummariesChunked(
          activeDataset.id,
          BATCH_SIZE,
          (total) => setLoadedCount(total),
        );
        setSummaries(allSummaries);
      } else {
        const qs = await StorageService.getQuestions(activeDataset.id);
        setSummaries(
          qs.map((q) => ({
            id: q.id,
            dataset_id: q.dataset_id,
            question: q.question,
            subject: q.subject,
            topic: q.topic,
            difficulty: q.difficulty,
            status: q.status,
            integrity_score: q.integrity_score,
            updated_at: q.updated_at,
            created_at: q.created_at,
            source_file: q.source_file,
            correct_option: q.correct_option,
            tags: q.tags,
            stem_hash: q.stem_hash,
            integrity_flags: q.integrity_flags,
            duplicate_group_id: q.duplicate_group_id,
            near_duplicate_score: q.near_duplicate_score,
            exam_usage_count: q.exam_usage_count,
          })),
        );
        setLoadedCount(qs.length);
      }
    } catch (err: unknown) {
      console.error("QuestionBank load failed:", err);
    } finally {
      setLoading(false);
    }
  }, [activeDataset]);

  useEffect(() => {
    loadSummaries();
    setSelected(new Set());
    setExpandedId(null);
    setExpandedQuestion(null);
  }, [loadSummaries]);

  // Fetch full question when expanding
  useEffect(() => {
    if (!expandedId) {
      setExpandedQuestion(null);
      return;
    }
    let cancelled = false;
    StorageService.getQuestion(expandedId).then((q) => {
      if (!cancelled && q) setExpandedQuestion(q);
    });
    return () => {
      cancelled = true;
    };
  }, [expandedId]);

  // Persist filters
  useEffect(() => {
    if (!activeDataset) return;
    localStorage.setItem(
      `mcqsmind-filters-${activeDataset.id}`,
      JSON.stringify(filters),
    );
  }, [filters, activeDataset]);

  const sortedSummaries = useMemo(() => {
    let filtered = [...summaries];

    // Apply search
    if (searchQuery) {
      filtered = filtered.filter((q) =>
        q.question.toLowerCase().includes(searchQuery.toLowerCase()),
      );
    }

    // Apply advanced filters
    if (!isDefaultFilter(filters)) {
      filtered = applyFilters(filtered, filters);
    }

    return filtered.sort((a, b) => {
      const dir = sortDir === "asc" ? 1 : -1;
      if (sortField === "random") {
        // Seeded random sort
        const valA = (parseInt(a.id.substring(0, 8), 16) || 0) + shuffleSeed;
        const valB = (parseInt(b.id.substring(0, 8), 16) || 0) + shuffleSeed;
        const hashA = (valA * 16807) % 2147483647;
        const hashB = (valB * 16807) % 2147483647;
        return (hashA - hashB) * dir;
      }
      if (sortField === "integrity_score")
        return (a.integrity_score - b.integrity_score) * dir;
      if (sortField === "difficulty") {
        const order = { easy: 0, medium: 1, hard: 2 };
        return (order[a.difficulty] - order[b.difficulty]) * dir;
      }
      return (a.updated_at > b.updated_at ? 1 : -1) * dir;
    });
  }, [summaries, searchQuery, sortField, sortDir, filters, shuffleSeed]);

  const isLargeDataset = sortedSummaries.length > 5000;

  // Handle highlight param
  useEffect(() => {
    const highlightId = searchParams.get("highlight");
    if (highlightId && summaries.length > 0) {
      setExpandedId(highlightId);
      setSearchParams({}, { replace: true });
      const idx = sortedSummaries.findIndex((q) => q.id === highlightId);
      if (idx >= 0) {
        // scroll handled by virtualizer
      }
    }
  }, [searchParams, summaries, sortedSummaries, setSearchParams]);

  const getRowHeight = useCallback(
    (index: number) => {
      const q = sortedSummaries[index];
      return q && q.id === expandedId ? EXPANDED_ROW_HEIGHT : ROW_HEIGHT;
    },
    [sortedSummaries, expandedId],
  );

  const toggleSort = (field: typeof sortField) => {
    if (sortField === field && field !== "random") {
      setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    } else if (field === "random") {
      if (sortField === "random") {
        setShuffleSeed(Math.floor(Math.random() * 1000000));
      } else {
        setSortField("random");
        if (shuffleSeed === 0) setShuffleSeed(Math.floor(Math.random() * 1000000));
      }
    } else {
      setSortField(field);
      setSortDir("desc");
    }
  };

  const handleSelectAll = (forceAll: boolean = false) => {
    if (!forceAll && selected.size > 0 && selected.size === Math.min(sortedSummaries.length, isLimitEnabled ? selectionLimit : Infinity)) {
      setSelected(new Set());
    } else {
      const toSelect = (isLimitEnabled && !forceAll)
        ? sortedSummaries.slice(0, selectionLimit) 
        : sortedSummaries;
      setSelected(new Set(toSelect.map((q) => q.id)));
    }
  };

  const handleSelect = useCallback((id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  }, []);

  const handleToggleExpand = useCallback((id: string) => {
    setExpandedId((prev) => (prev === id ? null : id));
  }, []);

  // Pre-compute duplicate stems for fast integrity checks on save
  const duplicateStemSet = useMemo(() => {
    const normalize = (t: string) =>
      t
        .toLowerCase()
        .trim()
        .replace(/\s+/g, " ")
        .replace(/[^\w\s]/g, "")
        .trim();
    const stemCounts = new Map<string, number>();
    for (const s of summaries) {
      if (!s.question) continue;
      const norm = normalize(s.question);
      stemCounts.set(norm, (stemCounts.get(norm) || 0) + 1);
    }
    const dups = new Set<string>();
    for (const [stem, count] of stemCounts) {
      if (count > 1) dups.add(stem);
    }
    return dups;
  }, [summaries]);

  const availableFiles = useMemo(() => {
    const files = new Set(summaries.map(s => s.source_file).filter(Boolean));
    return Array.from(files).sort() as string[];
  }, [summaries]);

  const subjects = useMemo(() => {
    const s = new Set<string>();
    summaries.forEach((q) => {
      if (q.subject) s.add(q.subject);
    });
    return Array.from(s).sort();
  }, [summaries]);

  const topics = useMemo(() => {
    const s = new Set<string>();
    summaries.forEach((q) => {
      if (q.topic) s.add(q.topic);
    });
    return Array.from(s).sort();
  }, [summaries]);

  const handleSave = useCallback(
    async (q: Question) => {
      if (!activeDataset) return;
      if (debounceRef.current) clearTimeout(debounceRef.current);
      debounceRef.current = setTimeout(async () => {
        try {
          const {
            score: baseScore,
            status: baseStatus,
            flags,
          } = ValidationService.calculateIntegrity(q, []);
          const normalize = (t: string) =>
            t
              .toLowerCase()
              .trim()
              .replace(/\s+/g, " ")
              .replace(/[^\w\s]/g, "")
              .trim();
          const isDuplicate = q.question
            ? duplicateStemSet.has(normalize(q.question))
            : false;

          let finalScore = baseScore;
          let finalStatus = baseStatus;
          if (isDuplicate) {
            finalScore = Math.max(0, finalScore - 20);
            if (finalScore < 70) finalStatus = "incomplete";
            else if (finalScore < 90) finalStatus = "flagged";
          }

          const stemHash = q.question ? computeStemHash(q.question) : "";
          const optionsHash = computeOptionsHash(
            q.option_a || "",
            q.option_b || "",
            q.option_c || "",
            q.option_d || "",
          );

          const updated = {
            ...q,
            integrity_score: finalScore,
            status: finalStatus,
            integrity_flags: isDuplicate
              ? [...flags, "duplicate_question" as const]
              : flags,
            stem_hash: stemHash,
            options_hash: optionsHash,
            updated_at: new Date().toISOString(),
          };
          await StorageService.updateQuestion(q.id, updated);
          await StorageService.logActivity(
            activeDataset.id,
            "edit",
            q.id,
            `Edited question: ${q.question.substring(0, 50)}...`,
          );
          await refreshHealthScore();
          setSummaries((prev) =>
            prev.map((s) =>
              s.id === q.id
                ? {
                    ...s,
                    question: updated.question,
                    subject: updated.subject,
                    topic: updated.topic,
                    difficulty: updated.difficulty,
                    status: updated.status,
                    integrity_score: updated.integrity_score,
                    updated_at: updated.updated_at,
                    correct_option: updated.correct_option,
                    tags: updated.tags,
                    stem_hash: updated.stem_hash,
                    integrity_flags: updated.integrity_flags,
                  }
                : s,
            ),
          );
          setExpandedQuestion(updated);
        } catch (err: unknown) {
          console.error("Save failed:", err);
        }
      }, 400);
    },
    [activeDataset, refreshHealthScore, duplicateStemSet],
  );

  const executeBulkDelete = async () => {
    if (!activeDataset || selected.size === 0) return;
    setDeleting(true);
    try {
      await StorageService.deleteQuestions([...selected]);
      await StorageService.logActivity(
        activeDataset.id,
        "bulk_action",
        "",
        `Deleted ${selected.size} questions`,
      );
      await refreshHealthScore();
      setSelected(new Set());
      setSummaries((prev) => prev.filter((s) => !selected.has(s.id)));
    } finally {
      setDeleting(false);
      setShowBulkDeleteDialog(false);
      setBulkDeleteConfirmText("");
    }
  };

  const handleBulkDelete = async () => {
    if (!activeDataset || selected.size === 0) return;
    const institutional = await StorageService.isInstitutionalModeEnabled();
    if (institutional) {
      const typed = window.prompt(
        "Institutional Mode: type DELETE to confirm bulk deletion",
      );
      if (typed !== "DELETE") return;
    }
    if (selected.size > 50) {
      setShowBulkDeleteDialog(true);
      return;
    }
    await executeBulkDelete();
  };

  const handleBulkDifficulty = async (diff: Difficulty) => {
    if (!activeDataset) return;
    for (const id of selected) {
      await StorageService.updateQuestion(id, { difficulty: diff });
    }
    await StorageService.logActivity(
      activeDataset.id,
      "bulk_action",
      "",
      `Set difficulty to ${diff} for ${selected.size} questions`,
    );
    setSummaries((prev) =>
      prev.map((s) => (selected.has(s.id) ? { ...s, difficulty: diff } : s)),
    );
    setSelected(new Set());
  };

  const handleBulkShuffleOptions = async () => {
    if (!activeDataset) return;
    for (const id of selected) {
      const q = await StorageService.getQuestion(id);
      if (!q) continue;
      const opts = [
        { key: "A", val: q.option_a },
        { key: "B", val: q.option_b },
        { key: "C", val: q.option_c },
        { key: "D", val: q.option_d },
      ];
      const correctVal = opts.find((o) => o.key === q.correct_option)?.val;
      for (let i = opts.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [opts[i], opts[j]] = [opts[j], opts[i]];
      }
      const newCorrect =
        ["A", "B", "C", "D"][opts.findIndex((o) => o.val === correctVal)] ||
        q.correct_option;
      await StorageService.updateQuestion(id, {
        option_a: opts[0].val,
        option_b: opts[1].val,
        option_c: opts[2].val,
        option_d: opts[3].val,
        correct_option: newCorrect,
        updated_at: new Date().toISOString(),
      });
      setSummaries((prev) =>
        prev.map((s) =>
          s.id === id ? { ...s, correct_option: newCorrect, updated_at: new Date().toISOString() } : s,
        ),
      );
    }
    await StorageService.logActivity(
      activeDataset.id,
      "bulk_action",
      "",
      `Shuffled options for ${selected.size} questions`,
    );
    setSelected(new Set());
    toast({ title: "Options Shuffled", description: `Shuffled A,B,C,D for ${selected.size} questions.` });
  };

  const handleBulkShuffleOrder = async () => {
    if (!activeDataset || selected.size === 0) return;
    
    // To shuffle order in a list sorted by updated_at, we assign slightly differing recent timestamps randomly.
    const shuffledIds = [...selected].sort(() => Math.random() - 0.5);
    const now = Date.now();
    
    for (let i = 0; i < shuffledIds.length; i++) {
        const id = shuffledIds[i];
        // Ensure each is unique incrementally so sort order matches the shuffle array
        const newTime = new Date(now - i * 1000).toISOString();
        await StorageService.updateQuestion(id, { updated_at: newTime });
        setSummaries((prev) => prev.map((s) => s.id === id ? { ...s, updated_at: newTime } : s));
    }
    
    await StorageService.logActivity(
      activeDataset.id,
      "bulk_action",
      "",
      `Randomized sort order for ${selected.size} questions`,
    );
    setSelected(new Set());
    // Auto-switch sort to updated_at desc to show the newly shuffled items at top
    setSortField("updated_at");
    setSortDir("desc");
    toast({ title: "Order Shuffled", description: `Re-ordered ${selected.size} questions. Sorted by Date to view changes.` });
  };

  // ── AI Generate Notes/Blog ──
  const initiateAIGeneration = (type: "notes" | "blog") => {
    if (selected.size > 500) {
      setShowLargeSelectionWarning({ type });
    } else {
      prepareAIGeneration(type);
    }
  };

  const prepareAIGeneration = async (type: "notes" | "blog") => {
    setShowLargeSelectionWarning(null);
    const questions = await StorageService.getQuestionsByIds([...selected]);
    const formatted = questions
      .map(
        (q, i) =>
          `Q${i + 1}: ${q.question}\nA) ${q.option_a}\nB) ${q.option_b}\nC) ${q.option_c}\nD) ${q.option_d}\nCorrect: ${q.correct_option}`,
      )
      .join("\n\n");
    const tokenEstimate = TransformService.estimateTokens(formatted);
    setShowAIConfirm({ type, questionCount: selected.size, tokenEstimate });
  };

  const executeAIGeneration = async () => {
    if (!showAIConfirm || !activeDataset) return;
    const { type } = showAIConfirm;
    setShowAIConfirm(null);
    setAiGenerating(true);
    startProgress(`Generating ${type}...`);

    try {
      const questions = await StorageService.getQuestionsByIds([...selected]);
      updateProgress(20);

      const result =
        type === "notes"
          ? await runBulkTransformWithQueue("mcqs_to_notes", { questions })
          : await runBulkTransformWithQueue("mcqs_to_blog", { questions });

      updateProgress(80);

      if (result.success) {
        const now = new Date().toISOString();
        const artifact: ContentArtifact = {
          id: uuid(),
          dataset_id: activeDataset.id,
          title: `${type === "notes" ? "Notes" : "Blog"} from ${selected.size} MCQs`,
          type: type,
          source: "mcq",
          content_markdown: (result as TransformSuccess).content,
          created_at: now,
          updated_at: now,
          current_version: 1,
        };
        await StorageService.createArtifact(artifact);
        await StorageService.saveArtifactWithVersion(
          artifact.id,
          (result as TransformSuccess).content,
          "ai",
        );
        updateProgress(100);
        toast({
          title: `${type === "notes" ? "Notes" : "Blog"} generated successfully`,
        });
        navigate("/studio");
      } else {
        toast({
          title: "Generation failed",
          description: (result as { error?: string })?.error || "Task failed",
          variant: "destructive",
        });
      }
    } catch (err) {
      toast({
        title: "Generation error",
        description: err instanceof Error ? err.message : "Unknown error",
        variant: "destructive",
      });
    } finally {
      endProgress();
      setAiGenerating(false);
    }
  };

  // ── Bulk AI Actions (Batch Processing) ──
  const BULK_BATCH_SIZE = 10;

  const initiateBulkAI = async (
    action: "generate_explanations" | "paraphrase_stems" | "improve_mcqs" | "normalize_options" | "fix_everything",
  ) => {
    const ids = [...selected];
    const questions = await StorageService.getQuestionsByIds(ids);

    let qualifying: Question[];
    let label: string;
    if (action === "generate_explanations") {
      qualifying = questions;
      label = "Generate / Improve Explanations";
    } else if (action === "paraphrase_stems") {
      qualifying = questions;
      label = "Paraphrase Selected Stems";
    } else if (action === "normalize_options") {
      qualifying = questions;
      label = "Normalize Options Format";
    } else if (action === "fix_everything") {
      // Only target questions that have missing fields
      qualifying = questions.filter(q => 
        !q.question?.trim() || !q.option_a?.trim() || !q.option_b?.trim() || 
        !q.option_c?.trim() || !q.option_d?.trim() || !q.correct_option?.trim() || 
        !q.explanation?.trim()
      );
      label = "Fix Everything (Missing Fields)";
    } else {
      qualifying = questions;
      label = "Improve Selected MCQs";
    }

    if (qualifying.length === 0) {
      toast({
        title: "No qualifying questions",
        description:
          action === "generate_explanations"
            ? "All selected questions already have explanations."
            : "No questions selected.",
      });
      return;
    }

    const sampleText = qualifying
      .slice(0, 1) // Just one sample for estimate
      .map((q) => q.question)
      .join(" ");
    const tokenEstimate =
      AIService.estimateTokens(sampleText) * qualifying.length * 1.5; // multiplier for response buffer

    setShowBulkAIConfirm({
      action,
      label,
      questionCount: qualifying.length,
      tokenEstimate,
    });
  };

  const executeBulkAI = async () => {
    if (!showBulkAIConfirm || !activeDataset) return;
    
    const { action, label: bulkLabel } = showBulkAIConfirm;
    const total = showBulkAIConfirm.questionCount;
    
    setShowBulkAIConfirm(null);
    setAiGenerating(true);

    const ids = Array.from(selected);
    const allQuestions = await StorageService.getQuestionsByIds(ids);

    let qualifying: Question[];
    if (action === "fix_everything") {
      qualifying = allQuestions.filter(q => 
        !q.question?.trim() || !q.option_a?.trim() || !q.option_b?.trim() || 
        !q.option_c?.trim() || !q.option_d?.trim() || !q.correct_option?.trim() || 
        !q.explanation?.trim()
      );
    } else {
      qualifying = allQuestions;
    }

    let succeeded = 0;
    let failed = 0;

    startProgress(`${bulkLabel}: ${total} questions...`, total);

    try {
      const taskTypeMapper: Record<string, AITaskType> = {
        "generate_explanations": "generate_explanation",
        "paraphrase_stems": "paraphrase_stem",
        "normalize_options": "formatting",
        "fix_everything": "fix_everything",
        "improve_mcqs": "improve_mcq"
      };
      
      const taskType = taskTypeMapper[action] || "improve_mcq";
      const questions = await StorageService.getQuestionsByIds(qualifying.map(q => q.id));

      const results = await AIBatchManager.processBatch(
        taskType,
        questions,
        (completed, totalCount) => {
          updateProgress(
            Math.round((completed / totalCount) * 100),
            undefined,
            { 
              completed, 
              succeeded, 
              failed,
              logs: [`Batch processing: ${completed}/${totalCount}`]
            }
          );
        }
      );

      if (results && results.length > 0) {
        const updates: { id: string; changes: Partial<Question> }[] = [];
        
        for (const item of results) {
          const q = questions.find(q => q.id === item.id);
          if (!q) continue;

          const changes: Partial<Question> = {};
          
          if (action === "generate_explanations" && item.explanation) {
            changes.explanation = String(item.explanation);
          } else if (action === "paraphrase_stems") {
            if (item.question) changes.question = String(item.question);
            if (item.explanation) changes.explanation = String(item.explanation);
          } else if (action === "normalize_options" || action === "normalize_options") {
            if (item.option_a) changes.option_a = String(item.option_a);
            if (item.option_b) changes.option_b = String(item.option_b);
            if (item.option_c) changes.option_c = String(item.option_c);
            if (item.option_d) changes.option_d = String(item.option_d);
          } else {
            if (item.question) changes.question = String(item.question);
            if (item.option_a) changes.option_a = String(item.option_a);
            if (item.option_b) changes.option_b = String(item.option_b);
            if (item.option_c) changes.option_c = String(item.option_c);
            if (item.option_d) changes.option_d = String(item.option_d);
            if (item.correct_option) changes.correct_option = String(item.correct_option);
            if (item.explanation) changes.explanation = String(item.explanation);
          }
          
          updates.push({ id: q.id, changes });
          succeeded++;
        }
        
        if (updates.length > 0) {
          await StorageService.updateQuestionsBatch(updates);
        }
        failed = total - succeeded;
      } else {
        failed = total;
      }
    } catch (err) {
      console.error("Bulk AI failed:", err);
      failed = total - succeeded;
      setAiGenerating(false);
      await refreshHealthScore();
      await loadSummaries();
      setSelected(new Set());
      
      if (succeeded > 0 || failed > 0) {
        toast({
          title: "Bulk AI Operation Finished",
          description: `${succeeded} succeeded, ${failed} failed out of ${total} total questions.`,
        });
      }
    }
  };

  const executeCategorizationPipeline = async () => {
    if (!activeDataset || selected.size === 0) return;

    setShowCategorizePipelineDialog(false);
    setAiGenerating(true);

    const selectedIds = Array.from(selected);
    const total = selectedIds.length;
    let succeeded = 0;
    let failed = 0;

    startProgress(`Auto Categorize (AI): ${total} questions...`, total);

    try {
      const { parseTaxonomyString, categorizeBatch } = await import('@/services/MCQCategorizationService');

      // Load taxonomy from dialog or settings
      const taxonomy = parseTaxonomyString(categorizeTaxonomy);

      // Load custom concept dictionary from settings
      const customDictRaw = await StorageService.getSetting('concept_dictionary');
      const customDictionary: string[] = typeof customDictRaw === 'string'
        ? customDictRaw.split('\n').map((l: string) => l.trim()).filter(Boolean)
        : [];

      // Fetch full questions
      const questions = await StorageService.getQuestionsByIds(selectedIds);

      const results = await categorizeBatch(
        questions,
        taxonomy,
        customDictionary,
        (completed, t, lastResult) => {
          if (lastResult) {
            if (lastResult.confidence > 0) succeeded++;
            else failed++;
          }
          updateProgress(
            Math.round((completed / t) * 100),
            undefined,
            { 
              completed, 
              succeeded, 
              failed,
              logs: lastResult ? [`Categorized: ${lastResult.topic} (${Math.round(lastResult.confidence * 100)}% confidence)`] : []
            }
          );
        },
      );

      // Apply results in one batch
      const batchUpdates = results.map(result => ({
        id: result.questionId,
        changes: {
          topic: result.topic,
          tags: result.tags,
          difficulty: result.difficulty,
          categorization_confidence: result.confidence,
          classification_method: result.classification_method,
          updated_at: new Date().toISOString(),
          subject: result.subject || '',
          category: result.category || '',
        } as Partial<Question>
      }));

      await StorageService.updateQuestionsBatch(batchUpdates);
      succeeded = results.filter(r => r.confidence > 0).length;
      failed = results.length - succeeded;
    } catch (err) {
      console.error("Categorization pipeline failed:", err);
      toast({
        title: "Categorization Error",
        description: err instanceof Error ? err.message : "Unknown error",
        variant: "destructive",
      });
    } finally {
      endProgress();
      setAiGenerating(false);
      setSelected(new Set());
      setCategorizeTaxonomy("");

      if (succeeded > 0 || failed > 0) {
        toast({
          title: "Auto Categorize Complete",
          description: `${succeeded} categorized, ${failed} failed out of ${total} questions.`,
        });
      }
      await refreshHealthScore();
      await loadSummaries();
    }
  };

  const initiateCompactAIAction = async (
    id: string,
    action: string,
    label: string,
  ) => {
    const question = await StorageService.getQuestion(id);
    if (!question) return;

    // Quick local build prompt to estimate
    const qText = `Question: ${question.question}\nA) ${question.option_a}\nB) ${question.option_b}\nC) ${question.option_c}\nD) ${question.option_d}\nCorrect: ${question.correct_option}\nExplanation: ${question.explanation || "None"}`;
    let prompt = "";
    if (action === "paraphrase_stem") {
      const existingExpl = question.explanation?.trim() || '';
      prompt = `Paraphrase this MCQ's question stem to make it unique and clear, keeping the same meaning. Do NOT change or shuffle the options.\n${existingExpl ? `Also paraphrase the explanation below, keeping the same meaning but rewording it.` : `Also generate a detailed explanation for the correct answer.`}\n\nOriginal Question: ${question.question}\nA) ${question.option_a}\nB) ${question.option_b}\nC) ${question.option_c}\nD) ${question.option_d}\nCorrect: ${question.correct_option}\n${existingExpl ? `Existing Explanation: ${existingExpl}` : ''}\n\nReturn ONLY a JSON object with keys: question, explanation. Do NOT include options.`;
    } else if (action.includes("explanation")) {
      const existingExpl = question.explanation?.trim() || '';
      if (existingExpl) {
        prompt = `Rewrite this MCQ's explanation as a concise single paragraph (3-5 sentences, max 80 words) that explains why the correct answer is right and briefly addresses distractors. No bullet points or numbered lists.\n\n${qText}\n\nReturn ONLY the explanation paragraph, nothing else.`;
      } else {
        prompt = `Generate a concise explanation paragraph (3-5 sentences, max 80 words) explaining why the correct answer is right and briefly addressing why the main distractors are wrong. No bullet points or numbered lists.\n\n${qText}\n\nReturn ONLY the explanation paragraph, nothing else.`;
      }
    }
    else if (action === "improve_options")
      prompt = `Improve the four options for this MCQ. Make distractors more plausible while keeping the correct answer accurate.\n\n${qText}\n\nReturn ONLY a JSON object with keys: option_a, option_b, option_c, option_d, correct_option.`;
    else if (action === "improve_mcq")
      prompt = `Improve this entire MCQ: paraphrase the stem, improve options, and provide a detailed explanation.\n\n${qText}\n\nReturn ONLY a JSON object with keys: question, option_a, option_b, option_c, option_d, correct_option, explanation.`;

    const tokenEstimate = AIService.estimateTokens(prompt);
    setShowCompactAIConfirm({ id, action, label, tokenEstimate, question });
  };

  const executeCompactAIAction = async () => {
    if (!showCompactAIConfirm || !activeDataset) return;
    const { action, question, label } = showCompactAIConfirm;
    setShowCompactAIConfirm(null);
    setAiGenerating(true);
    startProgress(`AI: ${label}...`);

    try {
      const qText = `Question: ${question.question}\nA) ${question.option_a}\nB) ${question.option_b}\nC) ${question.option_c}\nD) ${question.option_d}\nCorrect: ${question.correct_option}\nExplanation: ${question.explanation || "None"}`;
      let taskType: AITaskType = "improve_clarity";
      let prompt = "";

      if (action === "paraphrase_stem") {
        taskType = "paraphrase_stem";
        const existingExpl = question.explanation?.trim() || '';
        prompt = `Paraphrase this MCQ's question stem to make it unique and clear, keeping the same meaning. Do NOT change or shuffle the options.\n${existingExpl ? `Also paraphrase the explanation below, keeping the same meaning but rewording it.` : `Also generate a detailed explanation for the correct answer.`}\n\nOriginal Question: ${question.question}\nA) ${question.option_a}\nB) ${question.option_b}\nC) ${question.option_c}\nD) ${question.option_d}\nCorrect: ${question.correct_option}\n${existingExpl ? `Existing Explanation: ${existingExpl}` : ''}\n\nReturn ONLY a JSON object with keys: question, explanation. Do NOT include options.`;
      } else if (action.includes("explanation")) {
        taskType = "generate_explanation";
        const existingExpl = question.explanation?.trim() || '';
        if (existingExpl) {
          prompt = `Rewrite this MCQ's explanation as a concise single paragraph (3-5 sentences, max 80 words) that explains why the correct answer is right and briefly addresses distractors. No bullet points or numbered lists.\n\n${qText}\n\nReturn ONLY the explanation paragraph, nothing else.`;
        } else {
          prompt = `Generate a concise explanation paragraph (3-5 sentences, max 80 words) explaining why the correct answer is right and briefly addressing why the main distractors are wrong. No bullet points or numbered lists.\n\n${qText}\n\nReturn ONLY the explanation paragraph, nothing else.`;
        }
      } else if (action === "improve_options") {
        taskType = "improve_options";
        prompt = `Improve the four options for this MCQ. Make distractors more plausible while keeping the correct answer accurate.\n\n${qText}\n\nReturn ONLY a JSON object with keys: option_a, option_b, option_c, option_d, correct_option.`;
      } else if (action === "improve_mcq") {
        taskType = "improve_mcq";
        prompt = `Improve this entire MCQ: paraphrase the stem, improve options, and provide a detailed explanation.\n\n${qText}\n\nReturn ONLY a JSON object with keys: question, option_a, option_b, option_c, option_d, correct_option, explanation.`;
      } else if (action === "notes" || action === "blog") {
        // Handled via bulk queue
        const result =
          action === "notes"
            ? await runBulkTransformWithQueue("mcqs_to_notes", {
                questions: [question],
              })
            : await runBulkTransformWithQueue("mcqs_to_blog", {
                questions: [question],
              });

        if (result.success) {
          const now = new Date().toISOString();
          const artifact: ContentArtifact = {
            id: uuid(),
            dataset_id: question.dataset_id,
            title: `${action === "notes" ? "Notes" : "Blog"} from: ${question.question.substring(0, 40)}...`,
            type: action as "notes" | "blog",
            source: "mcq",
            content_markdown: (result as TransformSuccess).content,
            created_at: now,
            updated_at: now,
            current_version: 1,
          };
          await StorageService.createArtifact(artifact);
          await StorageService.saveArtifactWithVersion(
            artifact.id,
            (result as TransformSuccess).content,
            "ai",
          );
          toast({
            title: `${action === "notes" ? "Notes" : "Blog"} generated`,
          });
        } else {
          toast({
            title: "Generation failed",
            description: (result as { error?: string })?.error || "Task failed",
            variant: "destructive",
          });
        }
        setAiGenerating(false);
        endProgress();
        return;
      }

      const aiResponse = await AIRouterService.executeAITask<any>(taskType, prompt);
      updateProgress(80);

      if (!aiResponse) {
        toast({
          title: "AI Action Failed",
          description: "Task failed to return content",
          variant: "destructive",
        });
        setAiGenerating(false);
        endProgress();
        return;
      }

      const resultText = typeof aiResponse === 'string' ? aiResponse : JSON.stringify(aiResponse);

      const updates: Partial<Question> = {
        updated_at: new Date().toISOString(),
      };

      if (action === "paraphrase_stem") {
        try {
          const parsed = typeof aiResponse === 'object' ? aiResponse : JSON.parse(stripJsonFences(resultText));
          if (parsed.question) updates.question = parsed.question;
          if (parsed.explanation) updates.explanation = parsed.explanation;
        } catch {
          // Fallback: treat as plain text stem
          updates.question = resultText.trim();
        }
      } else if (action.includes("explanation")) {
        updates.explanation = resultText.trim();
      } else if (action === "improve_options" || action === "improve_mcq") {
        try {
          const resultTextClean = typeof aiResponse === 'string' ? stripJsonFences(resultText) : '';
          const parsed = (typeof aiResponse === 'object' ? aiResponse : JSON.parse(resultTextClean)) as Record<string, string>;
          if (parsed.question) updates.question = parsed.question;
          if (parsed.option_a) updates.option_a = parsed.option_a;
          if (parsed.option_b) updates.option_b = parsed.option_b;
          if (parsed.option_c) updates.option_c = parsed.option_c;
          if (parsed.option_d) updates.option_d = parsed.option_d;
          if (parsed.correct_option)
            updates.correct_option = parsed.correct_option;
          if (parsed.explanation) updates.explanation = parsed.explanation;
        } catch {
          toast({
            title: "Parse Error",
            description: "AI returned invalid JSON.",
            variant: "destructive",
          });
          setAiGenerating(false);
          endProgress();
          return;
        }
      }

      // Perform save
      const updatedQuestion = { ...question, ...updates };

      const {
        score: baseScore,
        status: baseStatus,
        flags,
      } = ValidationService.calculateIntegrity(updatedQuestion, []);
      const normalize = (t: string) =>
        t
          .toLowerCase()
          .trim()
          .replace(/\s+/g, " ")
          .replace(/[^\w\s]/g, "")
          .trim();
      const isDuplicate = updatedQuestion.question
        ? duplicateStemSet.has(normalize(updatedQuestion.question))
        : false;

      let finalScore = baseScore;
      let finalStatus = baseStatus;
      if (isDuplicate) {
        finalScore = Math.max(0, finalScore - 20);
        if (finalScore < 70) finalStatus = "incomplete";
        else if (finalScore < 90) finalStatus = "flagged";
      }

      updatedQuestion.integrity_score = finalScore;
      updatedQuestion.status = finalStatus;
      updatedQuestion.integrity_flags = isDuplicate
        ? [...flags, "duplicate_question" as const]
        : flags;
      updatedQuestion.stem_hash = computeStemHash(updatedQuestion.question);
      updatedQuestion.options_hash = computeOptionsHash(
        updatedQuestion.option_a || "",
        updatedQuestion.option_b || "",
        updatedQuestion.option_c || "",
        updatedQuestion.option_d || "",
      );

      await StorageService.updateQuestion(updatedQuestion.id, updatedQuestion);
      await StorageService.logActivity(
        activeDataset.id,
        "edit",
        updatedQuestion.id,
        `AI Editor: ${label}`,
      );

      updateProgress(100);
      toast({
        title: "AI Action Applied",
        description: `${label} completed successfully.`,
      });

      // Update local state gently
      setSummaries((prev) =>
        prev.map((s) =>
          s.id === updatedQuestion.id
            ? ({
                ...s,
                question: updatedQuestion.question,
                subject: updatedQuestion.subject,
                topic: updatedQuestion.topic,
                difficulty: updatedQuestion.difficulty,
                status: updatedQuestion.status,
                integrity_score: updatedQuestion.integrity_score,
                updated_at: updatedQuestion.updated_at,
                correct_option: updatedQuestion.correct_option,
                tags: updatedQuestion.tags,
                stem_hash: updatedQuestion.stem_hash,
                integrity_flags: updatedQuestion.integrity_flags,
              } as QuestionSummary)
            : s,
        ),
      );

      if (expandedId === updatedQuestion.id) {
        setExpandedQuestion(updatedQuestion);
      }
    } catch (err) {
      toast({
        title: "AI Error",
        description: err instanceof Error ? err.message : "Unknown error",
        variant: "destructive",
      });
    } finally {
      endProgress();
      setAiGenerating(false);
      refreshHealthScore();
    }
  };

  // Stable rowProps for react-window
  const rowProps = useMemo<VirtualRowProps>(
    () => ({
      summaries: sortedSummaries,
      selected,
      expandedId,
      expandedQuestion,
      isLargeDataset,
      onSelect: handleSelect,
      onToggleExpand: handleToggleExpand,
      onSave: handleSave,
      allSummaries: summaries,
      onCompactAIAction: initiateCompactAIAction,
    }),
    [
      sortedSummaries,
      selected,
      expandedId,
      expandedQuestion,
      isLargeDataset,
      handleSelect,
      handleToggleExpand,
      handleSave,
      summaries,
    ],
  );

  const virtualizer = useVirtualizer({
    count: sortedSummaries.length,
    getScrollElement: () => parentRef.current,
    estimateSize: (index) => getRowHeight(index),
    overscan: 5,
  });

  // Recalculate all row sizes when expanded row changes
  useEffect(() => {
    virtualizer.measure();
  }, [expandedId, virtualizer]);

  if (!activeDataset) {
    return (
      <div className="relative h-full">
        <div className="border rounded-md overflow-hidden opacity-30 pointer-events-none">
          <div className="hidden md:grid grid-cols-[40px_1fr_100px_100px_80px_60px_80px_40px] items-center px-3 py-2 text-xs font-medium text-muted-foreground bg-muted/50 border-b">
            <div className="w-4 h-4 rounded bg-muted" />
            <div>Question</div>
            <div>Subject</div>
            <div>Topic</div>
            <div>Difficulty</div>
            <div>Score</div>
            <div>Status</div>
            <div />
          </div>
          {[...Array(3)].map((_, i) => (
            <div key={i} className="p-3 border-b">
              <div className="h-3 w-3/4 rounded bg-muted" />
            </div>
          ))}
        </div>
        <div className="absolute inset-0 flex items-center justify-center">
          <EmptyState
            icon={BookOpen}
            title="No Dataset Selected"
            subtitle="Select or create a dataset to manage questions."
            actionLabel="Create Dataset"
            onAction={() =>
              document
                .querySelector<HTMLButtonElement>("[data-create-dataset]")
                ?.click()
            }
          />
        </div>
      </div>
    );
  }

  const progressPercent =
    totalCount > 0 ? Math.round((loadedCount / totalCount) * 100) : 0;

  return (
    <div className="space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
        <div className="flex items-center gap-3">
          <h1 className="text-lg font-semibold">Question Bank</h1>
          <AIGenerateMCQs
            datasetId={activeDataset.id}
            onComplete={loadSummaries}
            refreshHealthScore={refreshHealthScore}
          />
        </div>
        <span className="text-sm text-muted-foreground">
          {loading
            ? `Loading ${loadedCount.toLocaleString()} / ${totalCount.toLocaleString()}...`
            : sortedSummaries.length !== summaries.length
              ? `Showing ${sortedSummaries.length.toLocaleString()} of ${summaries.length.toLocaleString()}`
              : `${summaries.length.toLocaleString()} questions`}
        </span>
      </div>

      {/* Loading State */}
      {loading && (
        <Card className="border-primary/20">
          <CardContent className="py-6 flex flex-col items-center gap-3">
            <Loader2 className="w-8 h-8 text-primary animate-spin" />
            <div className="text-center space-y-1">
              <p className="text-sm font-medium">
                Loading {totalCount.toLocaleString()} questions...
              </p>
              <p className="text-xs text-muted-foreground">
                {loadedCount.toLocaleString()} / {totalCount.toLocaleString()}{" "}
                loaded
              </p>
            </div>
            <div className="w-full max-w-xs">
              <Progress value={progressPercent} className="h-2" />
            </div>
            <p className="text-[10px] text-muted-foreground">
              {progressPercent}% complete
            </p>
          </CardContent>
        </Card>
      )}

      {/* Large dataset mode badge */}
      {!loading && isLargeDataset && (
        <div className="flex items-center gap-2 px-3 py-2 rounded bg-accent text-xs">
          <Info className="w-3.5 h-3.5 text-muted-foreground" />
          <span className="font-medium">
            Large dataset mode active — compact view enabled for performance
          </span>
        </div>
      )}

      {!loading && (
        <>
          {/* Filter Panel */}
          <QuestionFilters
            filters={filters}
            onChange={setFilters}
            availableFiles={availableFiles}
            subjects={subjects}
            topics={topics}
            filteredCount={sortedSummaries.length}
            totalCount={summaries.length}
          />

          {/* Search + Sort */}
          <div className="flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-3">
            <div className="relative flex-1 sm:max-w-sm">
              <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
              <Input
                placeholder="Search questions..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="pl-9 h-9 md:h-8 text-sm"
              />
            </div>
            <div className="flex items-center gap-1 overflow-x-auto scrollbar-thin">
              <Button
                variant="ghost"
                size="sm"
                className="gap-1 text-xs shrink-0 h-9 md:h-8 touch-target"
                onClick={() => toggleSort("updated_at")}
              >
                <ArrowUpDown className="w-3 h-3" /> Date
              </Button>
              <Button
                variant="ghost"
                size="sm"
                className="gap-1 text-xs shrink-0 h-9 md:h-8 touch-target"
                onClick={() => toggleSort("integrity_score")}
              >
                <ArrowUpDown className="w-3 h-3" /> Score
              </Button>
              <Button
                variant="ghost"
                size="sm"
                className={`gap-1 text-xs shrink-0 h-9 md:h-8 touch-target ${sortField === "random" ? "bg-accent text-accent-foreground" : ""}`}
                onClick={() => toggleSort("random")}
              >
                <Shuffle className={`w-3 h-3 ${sortField === "random" ? "animate-spin-slow" : ""}`} /> Shuffle
              </Button>
              <Button
                variant="ghost"
                size="sm"
                className={`gap-1.5 text-xs shrink-0 h-9 md:h-8 touch-target hover:bg-accent/50 ${
                  selected.size > 0 && selected.size === sortedSummaries.length 
                    ? "text-primary font-medium" 
                    : "text-muted-foreground"
                }`}
                onClick={() => {
                  if (selected.size > 0 && selected.size === sortedSummaries.length) {
                    setSelected(new Set());
                  } else {
                    handleSelectAll(true);
                  }
                }}
              >
                {selected.size > 0 && selected.size === sortedSummaries.length ? (
                  <CheckCircle2 className="w-4 h-4" />
                ) : (
                  <div className="w-4 h-4 rounded-full border-2 border-muted-foreground/30" />
                )}
                Select All
              </Button>
            </div>
          </div>

          {/* Bulk Actions */}
          {selected.size > 0 && (
            <div className="flex items-center gap-2 p-2 rounded bg-accent overflow-x-auto scrollbar-thin">
              <div className="flex items-center gap-1.5 px-3 py-1 rounded-full bg-primary/10 text-primary border border-primary/20 shrink-0">
                <span className="text-sm font-bold">{selected.size.toLocaleString()}</span>
                <span className="text-[10px] uppercase tracking-wider opacity-80">Selected</span>
              </div>
              
              {isLimitEnabled && selected.size === Math.min(sortedSummaries.length, selectionLimit) && sortedSummaries.length > selectionLimit && (
                <div className="flex items-center gap-2 px-3 py-1 rounded-full bg-amber-500/10 text-amber-600 border border-amber-500/20 text-xs animate-in fade-in slide-in-from-left-2">
                  <span>Only first {selectionLimit} selected.</span>
                  <Button 
                    variant="link" 
                    size="sm" 
                    className="h-auto p-0 text-xs font-bold underline underline-offset-2 hover:text-amber-700"
                    onClick={() => handleSelectAll(true)}
                  >
                    Select all {sortedSummaries.length.toLocaleString()} questions
                  </Button>
                </div>
              )}

              <Button
                variant={isPremiumMode ? "default" : "outline"}
                size="sm"
                className={`h-7 text-xs gap-1 ${isPremiumMode ? 'bg-indigo-600 hover:bg-indigo-700 text-white border-transparent' : ''}`}
                onClick={togglePremiumMode}
                disabled={aiGenerating || deleting}
              >
                <Zap className={`w-3 h-3 ${isPremiumMode ? 'text-amber-300' : ''}`} />
                Premium Overdrive
              </Button>
              <Button
                variant="destructive"
                size="sm"
                className="h-7 text-xs gap-1"
                onClick={handleBulkDelete}
                disabled={deleting}
              >
                <Trash2 className="w-3 h-3" /> Delete
              </Button>
              <Select
                onValueChange={(v) => handleBulkDifficulty(v as Difficulty)}
              >
                <SelectTrigger className="w-28 h-7 text-xs">
                  <SelectValue placeholder="Difficulty" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="easy">Easy</SelectItem>
                  <SelectItem value="medium">Medium</SelectItem>
                  <SelectItem value="hard">Hard</SelectItem>
                </SelectContent>
              </Select>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    variant="outline"
                    size="sm"
                    className="h-7 text-xs gap-1"
                    disabled={deleting}
                  >
                    <Shuffle className="w-3 h-3" /> Shuffle...
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start">
                  <DropdownMenuItem onClick={handleBulkShuffleOptions}>
                    Shuffle Options (A, B, C, D)
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={handleBulkShuffleOrder}>
                    Shuffle Questions Order
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
              <Button
                variant="outline"
                size="sm"
                className="h-7 text-xs gap-1"
                onClick={() => initiateAIGeneration("notes")}
                disabled={aiGenerating || deleting}
              >
                {aiGenerating ? (
                  <Loader2 className="w-3 h-3 animate-spin" />
                ) : (
                  <FileText className="w-3 h-3" />
                )}
                Notes
              </Button>
              <Button
                variant="outline"
                size="sm"
                className="h-7 text-xs gap-1"
                onClick={() => initiateAIGeneration("blog")}
                disabled={aiGenerating || deleting}
              >
                {aiGenerating ? (
                  <Loader2 className="w-3 h-3 animate-spin" />
                ) : (
                  <BookOpen className="w-3 h-3" />
                )}
                Blog
              </Button>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    variant="outline"
                    size="sm"
                    className="h-7 text-xs gap-1"
                    disabled={aiGenerating || deleting}
                  >
                    <Sparkles className="w-3 h-3" /> AI Actions
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start" className="bg-popover z-50">
                  <DropdownMenuItem
                    onClick={() => initiateBulkAI("generate_explanations")}
                  >
                    <MessageSquare className="w-3.5 h-3.5 mr-2" /> Generate /
                    Improve Explanations
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onClick={() => initiateBulkAI("paraphrase_stems")}
                  >
                    <Wand2 className="w-3.5 h-3.5 mr-2" /> Paraphrase Selected
                    Stems
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onClick={() => initiateBulkAI("improve_mcqs")}
                  >
                    <Zap className="w-3.5 h-3.5 mr-2" /> Improve Selected MCQs
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    onClick={() => initiateBulkAI("fix_everything")}
                  >
                    <RefreshCw className="w-3.5 h-3.5 mr-2" /> Fix Everything
                    (Missing Fields)
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    onClick={async () => {
                      // Pre-load saved taxonomy from Settings
                      const savedTaxonomy = await StorageService.getSetting('taxonomy_config');
                      if (typeof savedTaxonomy === 'string' && savedTaxonomy.trim() && !categorizeTaxonomy.trim()) {
                        setCategorizeTaxonomy(savedTaxonomy);
                      }
                      setShowCategorizePipelineDialog(true);
                    }}
                  >
                    <Sparkles className="w-3.5 h-3.5 mr-2 text-primary" /> Auto Categorize (AI)
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          )}

          {/* Virtualized Table */}
          <div className="border border-border/40 rounded-xl overflow-hidden shadow-soft bg-card">
            {/* Header — hidden on mobile (card layout doesn't need column headers) */}
            <div className="hidden md:grid grid-cols-[40px_1fr_100px_100px_80px_60px_80px_40px] items-center px-4 py-3 text-[11px] uppercase tracking-wider font-semibold text-muted-foreground bg-muted/40 border-b border-border/40">
              <div>
                <Checkbox
                  checked={selected.size > 0 && selected.size === Math.min(sortedSummaries.length, isLimitEnabled ? selectionLimit : Infinity)}
                  onCheckedChange={handleSelectAll}
                />
              </div>
              <div>Question</div>
              <div>Subject</div>
              <div>Topic</div>
              <div>Difficulty</div>
              <div>Score</div>
              <div>Status</div>
              <div />
            </div>
            {/* Mobile selection summary (only visible when selected) */}
            {selected.size > 0 && (
              <div className="flex md:hidden items-center justify-between gap-2 px-3 py-2 bg-primary/5 border-b border-primary/10 animate-in slide-in-from-top-1">
                <span className="text-[11px] font-bold text-primary">
                  {selected.size.toLocaleString()} Selected
                </span>
                <Button 
                  variant="ghost" 
                  size="sm" 
                  className="h-6 text-[10px] text-primary"
                  onClick={() => setSelected(new Set())}
                >
                  Clear
                </Button>
              </div>
            )}

            {/* Rows */}
            {sortedSummaries.length === 0 ? (
              <div className="py-12 text-center text-sm text-muted-foreground">
                No questions found. Import some MCQs first.
              </div>
            ) : (
              <div 
                ref={parentRef} 
                className="scrollbar-thin" 
                style={{ height: "calc(100vh - 320px)", minHeight: 300, overflow: "auto" }}
              >
                <div style={{ height: `${virtualizer.getTotalSize()}px`, width: "100%", position: "relative" }}>
                  {virtualizer.getVirtualItems().map((virtualRow) => (
                    <VirtualRow
                      key={virtualRow.index}
                      index={virtualRow.index}
                      style={{
                        position: "absolute",
                        top: 0,
                        left: 0,
                        width: "100%",
                        height: `${virtualRow.size}px`,
                        transform: `translateY(${virtualRow.start}px)`,
                      }}
                      data={{
                        summaries: sortedSummaries,
                        selected: selected,
                        expandedId: expandedId,
                        expandedQuestion: expandedQuestion,
                        isLargeDataset: isLargeDataset,
                        onSelect: handleSelect,
                        onToggleExpand: handleToggleExpand,
                        onSave: handleSave,
                        allSummaries: summaries,
                        onCompactAIAction: initiateCompactAIAction,
                      }}
                    />
                  ))}
                </div>
              </div>
            )}
          </div>
        </>
      )}

      {/* Bulk Delete > 50 Confirmation Dialog */}
      <Dialog
        open={showBulkDeleteDialog}
        onOpenChange={(open) => {
          setShowBulkDeleteDialog(open);
          if (!open) setBulkDeleteConfirmText("");
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <AlertTriangle className="w-5 h-5 text-destructive" />
              Confirm Bulk Delete
            </DialogTitle>
            <DialogDescription>
              You are about to delete <strong>{selected.size}</strong> questions
              from "{activeDataset.name}". This cannot be undone.
              <br />
              <br />
              Type the dataset name exactly to confirm:
            </DialogDescription>
          </DialogHeader>
          <Input
            value={bulkDeleteConfirmText}
            onChange={(e) => setBulkDeleteConfirmText(e.target.value)}
            placeholder={activeDataset.name}
            className="mt-2"
          />
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => {
                setShowBulkDeleteDialog(false);
                setBulkDeleteConfirmText("");
              }}
            >
              Cancel
            </Button>
            <Button
              variant="destructive"
              onClick={executeBulkDelete}
              disabled={
                bulkDeleteConfirmText !== activeDataset.name || deleting
              }
            >
              Delete {selected.size} Questions
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Large Selection Warning */}
      <Dialog
        open={!!showLargeSelectionWarning}
        onOpenChange={() => setShowLargeSelectionWarning(null)}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <AlertTriangle className="w-5 h-5 text-amber-500" />
              Large Selection Warning
            </DialogTitle>
            <DialogDescription>
              You have selected <strong>{selected.size}</strong> questions. This
              may consume significant AI tokens and processing time. Consider
              generating in batches of 200-300 for better control.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setShowLargeSelectionWarning(null)}
            >
              Cancel
            </Button>
            <Button
              onClick={() =>
                showLargeSelectionWarning &&
                prepareAIGeneration(showLargeSelectionWarning.type)
              }
            >
              Continue Anyway
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* AI Token Confirmation Dialog */}
      <Dialog
        open={!!showAIConfirm}
        onOpenChange={() => setShowAIConfirm(null)}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Confirm AI Generation</DialogTitle>
            <DialogDescription>
              Generate {showAIConfirm?.type} from{" "}
              <strong>{showAIConfirm?.questionCount}</strong> MCQs. Estimated ~
              <strong>{showAIConfirm?.tokenEstimate.toLocaleString()}</strong>{" "}
              tokens.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowAIConfirm(null)}>
              Cancel
            </Button>
            <Button onClick={executeAIGeneration}>Proceed</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Bulk AI Confirmation Dialog */}
      <Dialog
        open={!!showBulkAIConfirm}
        onOpenChange={() => setShowBulkAIConfirm(null)}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Sparkles className="w-5 h-5 text-primary" />
              {showBulkAIConfirm?.label}
            </DialogTitle>
            <DialogDescription>
              Process <strong>{showBulkAIConfirm?.questionCount}</strong>{" "}
              questions in batches of {BULK_BATCH_SIZE}.
              <br />
              Estimated ~
              <strong>
                {showBulkAIConfirm?.tokenEstimate.toLocaleString()}
              </strong>{" "}
              tokens.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setShowBulkAIConfirm(null)}
            >
              Cancel
            </Button>
            <Button onClick={executeBulkAI} disabled={aiGenerating}>
              Proceed
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Auto Categorize (AI) Pipeline Dialog */}
      <Dialog open={showCategorizePipelineDialog} onOpenChange={setShowCategorizePipelineDialog}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Sparkles className="w-5 h-5 text-primary" />
              Auto Categorize (AI)
            </DialogTitle>
            <DialogDescription>
              Unified categorization pipeline: Topic classification → Concept tag extraction → Difficulty estimation.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3 py-2 max-h-[50vh] overflow-y-auto">
            <div className="space-y-1">
              <label className="text-xs font-semibold text-foreground">Taxonomy (optional)</label>
              <p className="text-xs text-muted-foreground">
                Format: <code className="bg-muted px-1 rounded">Subject &gt; Category &gt; Topic</code> — one per line. Leave empty to use heuristic-only mode.
              </p>
              <textarea
                className="w-full min-h-[120px] rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring resize-y font-mono"
                placeholder={`Biology > Genetics > DNA Replication\nBiology > Physiology > Kidney Function\nPhysics > Mechanics > Newton's Laws\nChemistry > Organic > Hydrocarbons`}
                value={categorizeTaxonomy}
                onChange={(e) => setCategorizeTaxonomy(e.target.value)}
              />
            </div>

            <Alert className="bg-primary/5 border-primary/20 py-2">
              <Sparkles className="h-4 w-4 text-primary" />
              <AlertDescription className="text-xs">
                <strong>Pipeline:</strong> Taxonomy matching (fast) → ML fallback (if low confidence) → Concept dictionary → AI tag fallback → Heuristic difficulty.
                Configure taxonomy presets in Settings → Taxonomy & Concepts.
              </AlertDescription>
            </Alert>

            <p className="text-xs text-muted-foreground">
              Selected: <strong>{selected.size}</strong> question{selected.size !== 1 ? "s" : ""} will be categorized.
            </p>
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={() => setShowCategorizePipelineDialog(false)}>
              Cancel
            </Button>
            <Button
              onClick={executeCategorizationPipeline}
              disabled={aiGenerating || selected.size === 0}
            >
              {aiGenerating ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : <Sparkles className="w-4 h-4 mr-2" />}
              Auto Categorize
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Compact AI Action Dialog */}
      <Dialog
        open={!!showCompactAIConfirm}
        onOpenChange={() => setShowCompactAIConfirm(null)}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Sparkles className="w-5 h-5 text-primary" />
              {showCompactAIConfirm?.label}
            </DialogTitle>
            <DialogDescription>
              Apply AI to this question. Estimated ~
              <strong>
                {showCompactAIConfirm?.tokenEstimate.toLocaleString()}
              </strong>{" "}
              tokens.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setShowCompactAIConfirm(null)}
            >
              Cancel
            </Button>
            <Button onClick={executeCompactAIAction} disabled={aiGenerating}>
              {aiGenerating ? (
                <Loader2 className="w-3 h-3 animate-spin mr-1" />
              ) : null}
              Proceed
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

/** Compact row — renders from lightweight summary only */
function CompactRow({
  summary: s,
  isSelected,
  isLargeDataset,
  onSelect,
  onToggleExpand,
  onCompactAIAction,
}: {
  summary: QuestionSummary;
  isSelected: boolean;
  isLargeDataset: boolean;
  onSelect: () => void;
  onToggleExpand: () => void;
  onCompactAIAction?: (action: string, label: string) => void;
}) {
  return (
    <div className="border-b border-border/40 last:border-0 h-full px-1 py-1">
      {/* Desktop: grid row */}
      <div
        className={`hidden md:grid grid-cols-[40px_1fr_100px_100px_80px_60px_80px_40px] items-center px-3 py-2 text-sm rounded-lg hover:bg-muted/50 transition-colors ${isLargeDataset ? "cursor-default" : "cursor-pointer"}`}
        onClick={isLargeDataset ? undefined : onToggleExpand}
      >
        <div onClick={(e) => e.stopPropagation()}>
          <Checkbox checked={isSelected} onCheckedChange={onSelect} />
        </div>
        <div className="truncate pr-2 font-medium text-xs">
          {s.question || "(empty stem)"}
        </div>
        <div className="text-xs text-muted-foreground truncate">
          {s.subject || "—"}
        </div>
        <div className="text-xs text-muted-foreground truncate">
          {s.topic || "—"}
        </div>
        <div>
          <Badge
            variant="outline"
            className={`text-[10px] border ${DIFF_COLORS[s.difficulty]}`}
          >
            {s.difficulty}
          </Badge>
        </div>
        <div
          className={`text-xs font-bold ${
            s.integrity_score >= 90
              ? "text-status-complete"
              : s.integrity_score >= 70
                ? "text-status-flagged"
                : "text-status-incomplete"
          }`}
        >
          {s.integrity_score}
        </div>
        <div>
          <Badge className={`text-[10px] ${STATUS_COLORS[s.status]}`}>
            {s.status}
          </Badge>
        </div>
        <div className="flex justify-end" onClick={(e) => e.stopPropagation()}>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                className="h-6 w-6 rounded-full hover:bg-accent group-hover:bg-accent/50"
              >
                <Sparkles className="w-3.5 h-3.5 text-primary/70 hover:text-primary transition-colors" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="bg-popover z-50">
              <DropdownMenuItem onClick={() => onCompactAIAction?.("paraphrase_stem", "Paraphrase Stem")}>
                <Wand2 className="w-3.5 h-3.5 mr-2" /> Paraphrase Stem
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => onCompactAIAction?.("generate_explanation", "Generate Explanation")}>
                <MessageSquare className="w-3.5 h-3.5 mr-2" /> Gen/Regen Explanation
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => onCompactAIAction?.("improve_options", "Improve Options")}>
                <Shuffle className="w-3.5 h-3.5 mr-2" /> Improve Options
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => onCompactAIAction?.("improve_mcq", "Improve Entire MCQ")}>
                <Zap className="w-3.5 h-3.5 mr-2" /> Improve Entire MCQ
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      {/* Mobile: card layout */}
      <div
        className={`flex md:hidden items-start gap-2.5 px-2 py-2.5 rounded-lg hover:bg-muted/50 transition-colors active:bg-muted/70 touch-target ${isLargeDataset ? "cursor-default" : "cursor-pointer"}`}
        onClick={isLargeDataset ? undefined : onToggleExpand}
      >
        <div className="pt-0.5" onClick={(e) => e.stopPropagation()}>
          <Checkbox checked={isSelected} onCheckedChange={onSelect} />
        </div>
        <div className="flex-1 min-w-0 space-y-1">
          <p className="text-xs font-medium leading-snug line-clamp-2">
            {s.question || "(empty stem)"}
          </p>
          <div className="flex items-center gap-1.5 flex-wrap">
            <Badge variant="outline" className={`text-[9px] border ${DIFF_COLORS[s.difficulty]}`}>
              {s.difficulty}
            </Badge>
            <Badge className={`text-[9px] ${STATUS_COLORS[s.status]}`}>
              {s.status}
            </Badge>
            <span className={`text-[10px] font-bold ${
              s.integrity_score >= 90 ? "text-status-complete" :
              s.integrity_score >= 70 ? "text-status-flagged" : "text-status-incomplete"
            }`}>
              {s.integrity_score}
            </span>
            {s.subject && (
              <span className="text-[10px] text-muted-foreground truncate max-w-[80px]">{s.subject}</span>
            )}
          </div>
        </div>
        <div className="shrink-0" onClick={(e) => e.stopPropagation()}>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon" className="h-8 w-8 rounded-full touch-target">
                <Sparkles className="w-3.5 h-3.5 text-primary/70" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="bg-popover z-50">
              <DropdownMenuItem onClick={() => onCompactAIAction?.("paraphrase_stem", "Paraphrase Stem")}>
                <Wand2 className="w-3.5 h-3.5 mr-2" /> Paraphrase Stem
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => onCompactAIAction?.("generate_explanation", "Generate Explanation")}>
                <MessageSquare className="w-3.5 h-3.5 mr-2" /> Gen/Regen Explanation
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => onCompactAIAction?.("improve_options", "Improve Options")}>
                <Shuffle className="w-3.5 h-3.5 mr-2" /> Improve Options
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => onCompactAIAction?.("improve_mcq", "Improve Entire MCQ")}>
                <Zap className="w-3.5 h-3.5 mr-2" /> Improve Entire MCQ
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
    </div>
  );
}

/** Expanded row — renders with full Question data fetched on-demand */
function ExpandedQuestionRow({
  question,
  summary,
  isSelected,
  onSelect,
  onToggleExpand,
  onSave,
  allSummaries,
}: {
  question: Question;
  summary: QuestionSummary;
  isSelected: boolean;
  onSelect: () => void;
  onToggleExpand: () => void;
  onSave: (q: Question) => void;
  allSummaries: QuestionSummary[];
}) {
  const navigate = useNavigate();
  const [local, setLocal] = useState(question);
  const [dirty, setDirty] = useState(false);
  const [aiLoading, setAiLoading] = useState(false);
  const [showAIActionConfirm, setShowAIActionConfirm] = useState<{
    action: string;
    label: string;
    tokenEstimate: number;
  } | null>(null);

  useEffect(() => {
    setLocal(question);
    setDirty(false);
  }, [question]);

  const update = <K extends keyof Question>(field: K, value: Question[K]) => {
    const updated = { ...local, [field]: value };
    setLocal(updated);
    setDirty(true);
    onSave(updated);
  };

  const handleToggleExpand = () => {
    if (dirty) {
      const proceed = window.confirm("You have unsaved changes. Discard?");
      if (!proceed) return;
    }
    onToggleExpand();
  };

  const issues = useMemo(
    () => ValidationService.calculateIntegrity(local, allSummaries).issues,
    [local, allSummaries],
  );

  const buildPromptForAction = (
    action: string,
  ): { taskType: AITaskType; prompt: string } => {
    const qText = `Question: ${local.question}\nA) ${local.option_a}\nB) ${local.option_b}\nC) ${local.option_c}\nD) ${local.option_d}\nCorrect: ${local.correct_option}\nExplanation: ${local.explanation || "None"}`;

    switch (action) {
      case "paraphrase_stem":
        return {
          taskType: "paraphrase_stem",
          prompt: `Paraphrase this question stem to make it unique and clear, keeping the same meaning.\n\nOriginal: ${local.question}\n\nReturn ONLY the paraphrased stem text, nothing else.`,
        };
      case "generate_explanation":
      case "regenerate_explanation":
        return {
          taskType: "generate_explanation",
          prompt: `Generate a detailed explanation for this MCQ.\n\n${qText}\n\nReturn ONLY the explanation paragraph, nothing else.`,
        };
      case "improve_options":
        return {
          taskType: "improve_options",
          prompt: `Improve the four options for this MCQ. Make distractors more plausible while keeping the correct answer accurate.\n\n${qText}\n\nReturn ONLY a JSON object with keys: option_a, option_b, option_c, option_d, correct_option.`,
        };
      case "improve_mcq":
        return {
          taskType: "improve_mcq",
          prompt: `Improve this entire MCQ: paraphrase the stem, improve options, and provide a detailed explanation.\n\n${qText}\n\nReturn ONLY a JSON object with keys: question, option_a, option_b, option_c, option_d, correct_option, explanation.`,
        };
      default:
        return { taskType: "improve_clarity", prompt: "" };
    }
  };

  const requestAIAction = (action: string, label: string) => {
    const { prompt } = buildPromptForAction(action);
    const tokenEstimate = AIRouterService.estimateTokens(prompt);
    setShowAIActionConfirm({ action, label, tokenEstimate });
  };

  const executeAIAction = async () => {
    if (!showAIActionConfirm) return;
    const { action } = showAIActionConfirm;
    setShowAIActionConfirm(null);
    setAiLoading(true);

    try {
      const { taskType, prompt } = buildPromptForAction(action);
      const aiResponse = await AIRouterService.executeAITask<any>(taskType, prompt);

      if (!aiResponse) {
        toast({
          title: "AI Action Failed",
          description: "Extraction failed",
          variant: "destructive",
        });
        return;
      }

      const resultText = typeof aiResponse === 'string' ? aiResponse : JSON.stringify(aiResponse);

      if (action === "paraphrase_stem") {
        update("question", resultText.trim());
      } else if (
        action === "generate_explanation" ||
        action === "regenerate_explanation"
      ) {
        update("explanation", resultText.trim());
      } else if (action === "improve_options") {
        try {
          const resultTextClean = typeof aiResponse === 'string' ? stripJsonFences(resultText) : '';
          const parsed = (typeof aiResponse === 'object' ? aiResponse : JSON.parse(resultTextClean)) as Record<string, string>;
          const updated = { ...local };
          if (parsed.option_a) updated.option_a = parsed.option_a;
          if (parsed.option_b) updated.option_b = parsed.option_b;
          if (parsed.option_c) updated.option_c = parsed.option_c;
          if (parsed.option_d) updated.option_d = parsed.option_d;
          if (parsed.correct_option)
            updated.correct_option = parsed.correct_option;
          setLocal(updated);
          setDirty(true);
          onSave(updated);
        } catch {
          toast({
            title: "Parse Error",
            description: "AI returned invalid JSON for options.",
            variant: "destructive",
          });
          return;
        }
      } else if (action === "improve_mcq") {
        try {
          const resultText = typeof aiResponse === 'string' ? aiResponse : JSON.stringify(aiResponse);
          const parsed = JSON.parse(stripJsonFences(resultText)) as Record<string, string>;
          const updated = { ...local };
          if (parsed.question) updated.question = parsed.question;
          if (parsed.option_a) updated.option_a = parsed.option_a;
          if (parsed.option_b) updated.option_b = parsed.option_b;
          if (parsed.option_c) updated.option_c = parsed.option_c;
          if (parsed.option_d) updated.option_d = parsed.option_d;
          if (parsed.correct_option)
            updated.correct_option = parsed.correct_option;
          if (parsed.explanation) updated.explanation = parsed.explanation;
          setLocal(updated);
          setDirty(true);
          onSave(updated);
        } catch {
          toast({
            title: "Parse Error",
            description: "AI returned invalid JSON for MCQ improvement.",
            variant: "destructive",
          });
          return;
        }
      }

      toast({
        title: "AI Action Applied",
        description: `${showAIActionConfirm.label} completed successfully.`,
      });
    } catch (err) {
      toast({
        title: "AI Error",
        description: err instanceof Error ? err.message : "Unknown error",
        variant: "destructive",
      });
    } finally {
      setAiLoading(false);
    }
  };


  return (
    <div className="border-b border-border/40 last:border-0 h-full px-1 py-1 bg-muted/10">
      {/* Collapsed header — desktop grid, mobile card */}
      <div
        className="hidden md:grid grid-cols-[40px_1fr_100px_100px_80px_60px_80px_40px] items-center px-3 py-2 text-sm rounded-lg hover:bg-muted/50 transition-colors cursor-pointer"
        onClick={handleToggleExpand}
      >
        <div onClick={(e) => e.stopPropagation()}>
          <Checkbox checked={isSelected} onCheckedChange={onSelect} />
        </div>
        <div className="truncate pr-2 font-medium text-xs">{summary.question || "(empty stem)"}</div>
        <div className="text-xs text-muted-foreground truncate">{summary.subject || "—"}</div>
        <div className="text-xs text-muted-foreground truncate">{summary.topic || "—"}</div>
        <div><Badge variant="outline" className={`text-[10px] border ${DIFF_COLORS[summary.difficulty]}`}>{summary.difficulty}</Badge></div>
        <div className={`text-xs font-bold ${summary.integrity_score >= 90 ? "text-status-complete" : summary.integrity_score >= 70 ? "text-status-flagged" : "text-status-incomplete"}`}>{summary.integrity_score}</div>
        <div><Badge className={`text-[10px] ${STATUS_COLORS[summary.status]}`}>{summary.status}</Badge></div>
        <div />
      </div>
      {/* Mobile compact header for expanded row */}
      <div
        className="flex md:hidden items-start gap-2.5 px-2 py-2.5 rounded-lg hover:bg-muted/50 cursor-pointer touch-target"
        onClick={handleToggleExpand}
      >
        <div className="pt-0.5" onClick={(e) => e.stopPropagation()}>
          <Checkbox checked={isSelected} onCheckedChange={onSelect} />
        </div>
        <div className="flex-1 min-w-0">
          <p className="text-xs font-medium leading-snug line-clamp-2">{summary.question || "(empty stem)"}</p>
          <div className="flex items-center gap-1.5 flex-wrap mt-1">
            <Badge variant="outline" className={`text-[9px] border ${DIFF_COLORS[summary.difficulty]}`}>{summary.difficulty}</Badge>
            <Badge className={`text-[9px] ${STATUS_COLORS[summary.status]}`}>{summary.status}</Badge>
            <span className={`text-[10px] font-bold ${summary.integrity_score >= 90 ? "text-status-complete" : summary.integrity_score >= 70 ? "text-status-flagged" : "text-status-incomplete"}`}>{summary.integrity_score}</span>
          </div>
        </div>
        <ChevronUp className="w-4 h-4 text-muted-foreground shrink-0 mt-1" />
      </div>

      <div
        className="px-3 md:px-6 py-4 bg-muted/20 border-t space-y-4 overflow-y-auto"
        style={{ maxHeight: EXPANDED_ROW_HEIGHT - ROW_HEIGHT - 10 }}
      >
        {/* AI Actions Bar */}
        <div className="flex items-center gap-2">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="outline"
                size="sm"
                className="h-7 text-xs gap-1"
                disabled={aiLoading}
              >
                {aiLoading ? (
                  <Loader2 className="w-3 h-3 animate-spin" />
                ) : (
                  <Sparkles className="w-3 h-3" />
                )}
                AI Actions
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="bg-popover z-50">
              <DropdownMenuItem
                onClick={() =>
                  requestAIAction("paraphrase_stem", "Paraphrase Stem")
                }
              >
                <Wand2 className="w-3.5 h-3.5 mr-2" /> Paraphrase Stem
              </DropdownMenuItem>
              {!local.explanation || local.explanation.trim() === "" ? (
                <DropdownMenuItem
                  onClick={() =>
                    requestAIAction(
                      "generate_explanation",
                      "Generate Explanation",
                    )
                  }
                >
                  <MessageSquare className="w-3.5 h-3.5 mr-2" /> Generate
                  Explanation
                </DropdownMenuItem>
              ) : (
                <DropdownMenuItem
                  onClick={() =>
                    requestAIAction(
                      "regenerate_explanation",
                      "Regenerate Explanation",
                    )
                  }
                >
                  <RefreshCw className="w-3.5 h-3.5 mr-2" /> Regenerate
                  Explanation
                </DropdownMenuItem>
              )}
              <DropdownMenuItem
                onClick={() =>
                  requestAIAction("improve_options", "Improve Options")
                }
              >
                <Shuffle className="w-3.5 h-3.5 mr-2" /> Improve Options
              </DropdownMenuItem>
              <DropdownMenuItem
                onClick={() =>
                  requestAIAction("improve_mcq", "Improve Entire MCQ")
                }
              >
                <Zap className="w-3.5 h-3.5 mr-2" /> Improve Entire MCQ
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          {aiLoading && (
            <span className="text-[10px] text-muted-foreground">
              Processing AI action...
            </span>
          )}
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="space-y-3">
            <div>
              <label className="text-xs font-medium text-muted-foreground mb-1 block">
                Question Stem
              </label>
              <Textarea
                value={local.question}
                onChange={(e) => update("question", e.target.value)}
                className="text-sm min-h-[60px]"
              />
            </div>
            {(["A", "B", "C", "D"] as const).map((opt) => {
              const field = `option_${opt.toLowerCase()}` as keyof Question;
              return (
                <div key={opt} className="flex items-center gap-2">
                  <input
                    type="radio"
                    name={`correct-${question.id}`}
                    checked={local.correct_option === opt}
                    onChange={() => update("correct_option", opt)}
                    className="accent-primary"
                  />
                  <span className="text-xs font-medium w-4">{opt}</span>
                  <Input
                    value={local[field] as string}
                    onChange={(e) => update(field, e.target.value)}
                    className="h-8 text-sm flex-1"
                  />
                </div>
              );
            })}
            <div>
              <label className="text-xs font-medium text-muted-foreground mb-1 block">
                Correct Answer
              </label>
              <div className="flex items-center gap-2 px-3 py-2 rounded-md bg-primary/10 border border-primary/20">
                <span className="text-sm font-bold text-primary">
                  {local.correct_option || "—"}
                </span>
                <span className="text-xs text-muted-foreground">
                  {local.correct_option
                    ? (local[
                        `option_${local.correct_option.toLowerCase()}` as keyof Question
                      ] as string) || "(empty option)"
                    : "Not set — select via radio buttons above"}
                </span>
              </div>
            </div>
            <div>
              <label className="text-xs font-medium text-muted-foreground mb-1 block">
                Explanation
              </label>
              <Textarea
                value={local.explanation}
                onChange={(e) => update("explanation", e.target.value)}
                className="text-sm min-h-[60px]"
              />
            </div>
          </div>

          <div className="space-y-3">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="text-xs font-medium text-muted-foreground mb-1 block">
                  Subject
                </label>
                <Input
                  value={local.subject}
                  onChange={(e) => update("subject", e.target.value)}
                  className="h-8 text-sm"
                />
              </div>
              <div>
                <label className="text-xs font-medium text-muted-foreground mb-1 block">
                  Topic
                </label>
                <Input
                  value={local.topic}
                  onChange={(e) => update("topic", e.target.value)}
                  className="h-8 text-sm"
                />
              </div>
            </div>
            <div>
              <label className="text-xs font-medium text-muted-foreground mb-1 block">
                Difficulty
              </label>
              <Select
                value={local.difficulty}
                onValueChange={(v) => update("difficulty", v as Difficulty)}
              >
                <SelectTrigger className="h-8 text-sm">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="easy">Easy</SelectItem>
                  <SelectItem value="medium">Medium</SelectItem>
                  <SelectItem value="hard">Hard</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div>
              <label className="text-xs font-medium text-muted-foreground mb-1 block">
                Tags
              </label>
              <Input
                value={local.tags.join(", ")}
                onChange={(e) =>
                  update(
                    "tags",
                    e.target.value
                      .split(",")
                      .map((t) => t.trim())
                      .filter(Boolean),
                  )
                }
                className="h-8 text-sm"
                placeholder="comma-separated"
              />
            </div>

            {/* Integrity Breakdown + Auto-save indicator */}
            <Card>
              <CardContent className="pt-3 pb-3 space-y-1.5">
                <div className="flex items-center justify-between">
                  <p className="text-xs font-medium text-muted-foreground">
                    Integrity Breakdown
                  </p>
                  <span
                    className={`text-[10px] ${dirty ? "text-status-flagged" : "text-status-complete"}`}
                  >
                    {dirty ? "Saving..." : "Saved"}
                  </span>
                </div>
                {issues.length === 0 ? (
                  <p className="text-xs text-status-complete">
                    ✓ All checks passed
                  </p>
                ) : (
                  issues.map((issue, i) => (
                    <div
                      key={i}
                      className="flex items-center justify-between text-xs"
                    >
                      <span className="text-status-incomplete">
                        {issue.label}
                      </span>
                      <span className="text-muted-foreground">
                        -{issue.deduction}
                      </span>
                    </div>
                  ))
                )}
                <div className="flex items-center justify-between text-xs font-bold pt-1 border-t">
                  <span>Score</span>
                  <span>{question.integrity_score}/100</span>
                </div>
              </CardContent>
            </Card>
          </div>
        </div>
      </div>

      {/* Per-Question AI Confirmation Dialog */}
      <Dialog
        open={!!showAIActionConfirm}
        onOpenChange={() => setShowAIActionConfirm(null)}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Sparkles className="w-5 h-5 text-primary" />
              {showAIActionConfirm?.label}
            </DialogTitle>
            <DialogDescription>
              Apply AI to this question. Estimated ~
              <strong>
                {showAIActionConfirm?.tokenEstimate.toLocaleString()}
              </strong>{" "}
              tokens.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setShowAIActionConfirm(null)}
            >
              Cancel
            </Button>
            <Button onClick={executeAIAction} disabled={aiLoading}>
              {aiLoading ? (
                <Loader2 className="w-3 h-3 animate-spin mr-1" />
              ) : null}
              Proceed
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
