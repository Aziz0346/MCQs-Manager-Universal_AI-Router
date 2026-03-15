import React, { useState, useEffect, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { useDataset } from '@/contexts/DatasetContext';
import { StorageService } from '@/services/StorageService';
import { generateExamQuestionIds, createExamFromConfig } from '@/services/ExamService';
import type { QuestionSummary, ExamConfig, Difficulty } from '@/lib/types';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Checkbox } from '@/components/ui/checkbox';
import { Badge } from '@/components/ui/badge';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { EmptyState } from '@/components/EmptyState';
import { ClipboardList, Shuffle, Timer, MinusCircle, Play, RefreshCw, Loader2 } from 'lucide-react';
import { useToast } from '@/hooks/use-toast';

export default function ExamBuilder() {
  const { activeDataset } = useDataset();
  const navigate = useNavigate();
  const { toast } = useToast();
  const [step, setStep] = useState<1 | 2>(1);
  const [summaries, setSummaries] = useState<QuestionSummary[]>([]);
  const [loading, setLoading] = useState(false);

  // Config state
  const [examName, setExamName] = useState('');
  const [questionCount, setQuestionCount] = useState(20);
  const [selectedSubjects, setSelectedSubjects] = useState<string[]>([]);
  const [selectedDifficulties, setSelectedDifficulties] = useState<Difficulty[]>([]);
  const [selectedFiles, setSelectedFiles] = useState<string[]>([]);
  const [excludeDuplicates, setExcludeDuplicates] = useState(true);
  const [shuffleOptions, setShuffleOptions] = useState(true);
  const [shuffleQuestions, setShuffleQuestions] = useState(true);
  const [timerMinutes, setTimerMinutes] = useState(0);
  const [negativeMarking, setNegativeMarking] = useState(false);

  // Generated exam
  const [generatedIds, setGeneratedIds] = useState<string[]>([]);

  useEffect(() => {
    if (!activeDataset) return;
    setLoading(true);
    StorageService.getQuestionSummariesChunked(activeDataset.id, 500, () => {})
      .then(s => setSummaries(s))
      .finally(() => setLoading(false));
  }, [activeDataset]);

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault();
        if (step === 1) {
          handleGenerate();
        } else if (step === 2) {
          handleStartExam();
        }
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }); // Binding on every render to ensure latest state is captured by closures without stale bugs

  const availableSubjects = useMemo(() => {
    const subjects = new Set(summaries.map(s => s.subject).filter(Boolean));
    return Array.from(subjects).sort();
  }, [summaries]);

  const availableFiles = useMemo(() => {
    const files = new Set(summaries.map(s => s.source_file).filter(Boolean));
    return Array.from(files).sort();
  }, [summaries]);

  const completeCount = useMemo(() =>
    summaries.filter(s => s.status === 'complete').length,
  [summaries]);

  const buildConfig = (): ExamConfig => ({
    dataset_id: activeDataset!.id,
    question_count: questionCount,
    subjects: selectedSubjects,
    difficulties: selectedDifficulties,
    source_files: selectedFiles,
    exclude_duplicates: excludeDuplicates,
    shuffle_options: shuffleOptions,
    shuffle_questions: shuffleQuestions,
    timer_minutes: timerMinutes,
    negative_marking: negativeMarking,
  });

  const handleGenerate = () => {
    const config = buildConfig();
    const ids = generateExamQuestionIds(config, summaries);
    if (ids.length === 0) {
      toast({ title: 'No questions match', description: 'Adjust filters or add more complete questions.', variant: 'destructive' });
      return;
    }
    setGeneratedIds(ids);
    setStep(2);
  };

  const handleStartExam = async () => {
    if (!activeDataset) return;
    const config = buildConfig();
    const name = examName.trim() || `Exam ${new Date().toLocaleDateString()}`;
    const exam = createExamFromConfig(name, config, generatedIds);

    try {
      await StorageService.createExam(exam);
      navigate(`/exam/${exam.id}`);
    } catch (err) {
      console.error('Failed to create exam:', err);
      toast({ title: 'Failed to create exam', variant: 'destructive' });
    }
  };

  if (!activeDataset) {
    return (
      <EmptyState
        icon={ClipboardList}
        title="No Dataset Selected"
        subtitle="Select a dataset to build exams."
        actionLabel="Create Dataset"
        onAction={() => document.querySelector<HTMLButtonElement>('[data-create-dataset]')?.click()}
      />
    );
  }

  if (loading) {
    return (
      <div className="flex items-center justify-center py-20">
        <Loader2 className="w-6 h-6 animate-spin text-primary" />
      </div>
    );
  }

  return (
    <div className="space-y-6 max-w-3xl">
      <div className="flex items-center justify-between">
        <h1 className="text-lg font-semibold">Exam Builder</h1>
        <Badge variant="secondary">{completeCount} complete questions available</Badge>
      </div>

      {step === 1 && (
        <Card>
          <CardHeader>
            <CardTitle className="text-sm font-medium">Exam Configuration</CardTitle>
          </CardHeader>
          <CardContent className="space-y-5">
            {/* Name & Count */}
            <div className="grid grid-cols-2 gap-6 bg-muted/20 p-5 rounded-2xl border border-border/40">
              <div>
                <label className="text-sm font-medium text-foreground mb-1.5 block">Exam Name (optional)</label>
                <Input
                  value={examName}
                  onChange={e => setExamName(e.target.value)}
                  placeholder="e.g., Midterm Practice"
                  className="h-9 transition-shadow focus-visible:ring-primary/20"
                />
              </div>

              <div>
                <label className="text-sm font-medium text-foreground mb-1.5 block">Number of Questions</label>
                <Input
                  type="number"
                  min={1}
                  max={completeCount}
                  value={questionCount}
                  onChange={e => setQuestionCount(Math.max(1, parseInt(e.target.value) || 1))}
                  className="h-9 w-full transition-shadow focus-visible:ring-primary/20"
                />
              </div>
            </div>

            {/* difficulty & subjects */}
            <div className="space-y-5 bg-card p-5 rounded-2xl border border-border/40 shadow-soft-sm">
              {/* Difficulty filter */}
              <div>
                <label className="text-sm font-medium text-foreground mb-3 block">Difficulty Level</label>
                <div className="flex flex-wrap gap-2">
                  {(['easy', 'medium', 'hard'] as Difficulty[]).map(d => {
                    const isActive = selectedDifficulties.includes(d);
                    return (
                      <button
                        key={d}
                        onClick={() => {
                          setSelectedDifficulties(prev =>
                            isActive ? prev.filter(x => x !== d) : [...prev, d]
                          );
                        }}
                        className={`px-4 py-2 rounded-xl text-sm font-medium transition-all duration-200 capitalize border ${
                          isActive 
                            ? 'bg-primary text-primary-foreground border-primary shadow-soft'
                            : 'bg-muted/50 text-muted-foreground border-transparent hover:bg-muted hover:text-foreground'
                        }`}
                      >
                        {d}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Subject filter */}
              {availableSubjects.length > 0 && (
                <div className="pt-2 border-t border-border/40">
                  <label className="text-sm font-medium text-foreground mt-3 mb-3 block">Include Subjects</label>
                  <div className="flex flex-wrap gap-2">
                    {availableSubjects.map(s => {
                      const isActive = selectedSubjects.includes(s);
                      return (
                        <button
                          key={s}
                          onClick={() => {
                            setSelectedSubjects(prev =>
                              isActive ? prev.filter(x => x !== s) : [...prev, s]
                            );
                          }}
                          className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors border ${
                            isActive
                              ? 'bg-primary/10 text-primary border-primary/20 font-semibold'
                              : 'bg-card text-muted-foreground border-border/50 hover:border-primary/20 hover:text-foreground'
                          }`}
                        >
                          {s}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>

            {/* Source file filter */}
            {availableFiles.length > 1 && (
              <div>
                <label className="text-xs font-medium text-muted-foreground mb-1 block">Source Files</label>
                <Select
                  value={selectedFiles.length === 1 ? selectedFiles[0] : 'all'}
                  onValueChange={v => setSelectedFiles(v === 'all' ? [] : [v])}
                >
                  <SelectTrigger className="h-8 text-sm w-64">
                    <SelectValue placeholder="All files" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All files</SelectItem>
                    {availableFiles.map(f => (
                      <SelectItem key={f} value={f}>{f}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}

            {/* Advanced & Toggles */}
            <div className="bg-muted/10 p-5 rounded-2xl border border-border/40 space-y-5">
              {/* Toggles */}
              <div className="grid grid-cols-2 gap-y-4 gap-x-6">
                <label className="flex items-center gap-2.5 text-sm font-medium cursor-pointer group">
                  <Checkbox checked={excludeDuplicates} onCheckedChange={c => setExcludeDuplicates(!!c)} className="transition-transform group-hover:scale-110" />
                  <span className="text-muted-foreground group-hover:text-foreground transition-colors">Exclude duplicates</span>
                </label>
                <label className="flex items-center gap-2.5 text-sm font-medium cursor-pointer group">
                  <Checkbox checked={shuffleOptions} onCheckedChange={c => setShuffleOptions(!!c)} className="transition-transform group-hover:scale-110" />
                  <span className="flex items-center gap-1.5 text-muted-foreground group-hover:text-foreground transition-colors"><Shuffle className="w-3.5 h-3.5" /> Shuffle options</span>
                </label>
                <label className="flex items-center gap-2.5 text-sm font-medium cursor-pointer group">
                  <Checkbox checked={shuffleQuestions} onCheckedChange={c => setShuffleQuestions(!!c)} className="transition-transform group-hover:scale-110" />
                  <span className="flex items-center gap-1.5 text-muted-foreground group-hover:text-foreground transition-colors"><Shuffle className="w-3.5 h-3.5" /> Shuffle questions</span>
                </label>
                <label className="flex items-center gap-2.5 text-sm font-medium cursor-pointer group">
                  <Checkbox checked={negativeMarking} onCheckedChange={c => setNegativeMarking(!!c)} className="transition-transform group-hover:scale-110" />
                  <span className="flex items-center gap-1.5 text-muted-foreground group-hover:text-foreground transition-colors"><MinusCircle className="w-3.5 h-3.5" /> Negative marking (−0.25)</span>
                </label>
              </div>

              {/* Timer */}
              <div className="pt-4 border-t border-border/40">
                <label className="text-sm font-medium text-foreground flex items-center gap-1.5 mb-2">
                  <Timer className="w-4 h-4 text-primary" /> Exam Timer (minutes)
                </label>
                <div className="flex items-center gap-3">
                  <Input
                    type="number"
                    min={0}
                    value={timerMinutes}
                    onChange={e => setTimerMinutes(Math.max(0, parseInt(e.target.value) || 0))}
                    className="h-9 w-32"
                  />
                  <span className="text-xs text-muted-foreground italic">Set to 0 for untimed exams</span>
                </div>
              </div>
            </div>

            <div className="flex justify-end pt-4">
              <Button onClick={handleGenerate} size="lg" className="w-full sm:w-auto gap-2 text-sm font-semibold shadow-soft-md hover:shadow-soft-lg transition-all px-8">
                <Play className="w-4 h-4" /> Generate Exam Outline
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      {step === 2 && (
        <Card>
          <CardHeader>
            <CardTitle className="text-sm font-medium">Exam Preview</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid grid-cols-3 gap-4 text-center">
              <div>
                <p className="text-2xl font-bold">{generatedIds.length}</p>
                <p className="text-xs text-muted-foreground">Questions</p>
              </div>
              <div>
                <p className="text-2xl font-bold">{timerMinutes || '∞'}</p>
                <p className="text-xs text-muted-foreground">Minutes</p>
              </div>
              <div>
                <p className="text-2xl font-bold">{negativeMarking ? 'Yes' : 'No'}</p>
                <p className="text-xs text-muted-foreground">Negative Marking</p>
              </div>
            </div>

            {generatedIds.length < questionCount && (
              <p className="text-xs text-status-flagged">
                Only {generatedIds.length} of {questionCount} requested questions matched your filters.
              </p>
            )}

            <div className="flex gap-2">
              <Button variant="outline" size="sm" onClick={() => { setStep(1); setGeneratedIds([]); }}>
                Back to Config
              </Button>
              <Button variant="outline" size="sm" className="gap-1" onClick={handleGenerate}>
                <RefreshCw className="w-3 h-3" /> Regenerate
              </Button>
              <Button size="sm" className="gap-1" onClick={handleStartExam}>
                <Play className="w-3.5 h-3.5" /> Start Exam
              </Button>
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
