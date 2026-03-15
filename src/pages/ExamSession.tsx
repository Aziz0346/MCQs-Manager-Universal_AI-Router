import React, { useState, useEffect, useCallback, useRef } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { StorageService } from '@/services/StorageService';
import { shuffleQuestionOptions, scoreExam } from '@/services/ExamService';
import type { Exam, Question, ExamResult } from '@/lib/types';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Progress } from '@/components/ui/progress';
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter,
} from '@/components/ui/dialog';
import { ChevronLeft, ChevronRight, Clock, Award, Flag, CheckCircle, XCircle, HelpCircle, AlertTriangle } from 'lucide-react';
import { v4 as uuid } from 'uuid';
import { useToast } from '@/hooks/use-toast';

export default function ExamSession() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { toast } = useToast();

  const [exam, setExam] = useState<Exam | null>(null);
  // LRU display cache for rendering — may evict old questions
  const MAX_CACHE = 50;
  const [questions, setQuestions] = useState<Map<string, Question>>(new Map());
  const accessOrder = useRef<string[]>([]);
  // Permanent store of shuffled questions — NEVER evicted, always used for scoring
  const shuffledQuestionsRef = useRef<Map<string, Question>>(new Map());
  const [currentIndex, setCurrentIndex] = useState(0);
  // Ref to always hold the latest handleSubmit — prevents stale closure in timer
  const handleSubmitRef = useRef<() => Promise<void>>(async () => {});
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [flagged, setFlagged] = useState<Record<string, boolean>>({});
  
  const [showSubmitDialog, setShowSubmitDialog] = useState(false);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [startedAt] = useState(new Date().toISOString());
  
  // Results Modal State
  const [isTestFinished, setIsTestFinished] = useState(false);
  const [finalResult, setFinalResult] = useState<ExamResult | null>(null);

  // Timer
  const [timeLeft, setTimeLeft] = useState<number | null>(null);
  const timerRef = useRef<NodeJS.Timeout>();

  // Load exam
  useEffect(() => {
    if (!id) return;
    (async () => {
      const ex = await StorageService.getExam(id);
      if (!ex) {
        toast({ title: 'Exam not found', variant: 'destructive' });
        navigate('/exam-builder');
        return;
      }
      // Guard: exam must have at least one question
      if (!ex.question_ids.length) {
        toast({ title: 'Exam has no questions', description: 'This exam is empty. Please add questions and try again.', variant: 'destructive' });
        navigate('/exam-builder');
        return;
      }
      setExam(ex);
      if (ex.timer_minutes > 0) {
        setTimeLeft(ex.timer_minutes * 60);
      }

      // Load first question immediately
      const firstQ = await StorageService.getQuestion(ex.question_ids[0]);
      if (firstQ) {
        const processed = ex.config_snapshot.shuffle_options ? shuffleQuestionOptions(firstQ) : firstQ;
        // Store in permanent shuffled ref AND display cache
        shuffledQuestionsRef.current.set(firstQ.id, processed);
        setQuestions(new Map([[firstQ.id, processed]]));
        accessOrder.current = [firstQ.id];
      }
      setLoading(false);
    })();
  }, [id, navigate, toast]);

  // LRU cache helper: add question to display cache (may evict) AND permanent shuffle store (never evicts)
  const addToCache = useCallback((q: Question) => {
    // Always persist the shuffled question in the permanent ref for scoring
    shuffledQuestionsRef.current.set(q.id, q);
    // Update display cache with LRU eviction (only affects rendering)
    setQuestions(prev => {
      const next = new Map(prev);
      next.set(q.id, q);
      accessOrder.current = [...accessOrder.current.filter(id => id !== q.id), q.id];
      while (next.size > MAX_CACHE && accessOrder.current.length > MAX_CACHE) {
        const oldest = accessOrder.current.shift()!;
        next.delete(oldest);
      }
      return next;
    });
  }, []);

  // Load current question on demand with LRU eviction
  useEffect(() => {
    if (!exam) return;
    const qId = exam.question_ids[currentIndex];
    if (!qId) return;
    if (questions.has(qId)) {
      // Touch access order for cache hit
      accessOrder.current = [...accessOrder.current.filter(id => id !== qId), qId];
      return;
    }

    StorageService.getQuestion(qId).then(q => {
      if (q) {
        const processed = exam.config_snapshot.shuffle_options ? shuffleQuestionOptions(q) : q;
        addToCache(processed);
      }
    });
  }, [currentIndex, exam, addToCache, questions]);

  // Timer countdown
  useEffect(() => {
    if (timeLeft === null || timeLeft <= 0) return;
    timerRef.current = setInterval(() => {
      setTimeLeft(prev => {
        if (prev === null || prev <= 1) {
          clearInterval(timerRef.current);
          // Use ref to always call the latest handleSubmit (avoids stale closure)
          void handleSubmitRef.current();
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => clearInterval(timerRef.current);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [timeLeft !== null]);

  const handleSubmit = useCallback(async () => {
    if (!exam) return;
    setSubmitting(true);
    clearInterval(timerRef.current);

    try {
      // Pull questions from the permanent shuffled store (never re-shuffle — that would
      // produce a different option order than the one the user saw, making scores wrong).
      // For any question not yet loaded (user never navigated to it), use the DB original
      // since the user never answered it (so no shuffle mismatch can occur).
      const allQs: Question[] = [];
      const SCORE_BATCH = 20;
      for (let i = 0; i < exam.question_ids.length; i += SCORE_BATCH) {
        const batch = exam.question_ids.slice(i, i + SCORE_BATCH);
        const loaded = await Promise.all(
          batch.map(async qId => {
            // Use the permanenly-stored shuffled version — NEVER re-shuffle
            const shuffled = shuffledQuestionsRef.current.get(qId);
            if (shuffled) return shuffled;

            // Question was never visited (no answer recorded for it) — load original from DB
            return StorageService.getQuestion(qId);
          })
        );
        for (const q of loaded) {
          if (q) allQs.push(q);
        }
        await new Promise(r => setTimeout(r, 0));
      }

      const resultData = scoreExam(exam, answers, allQs);
      const result: ExamResult = {
        id: uuid(),
        ...resultData,
        started_at: startedAt,
        completed_at: new Date().toISOString(),
      };

      await StorageService.saveExamResult(result);
      await StorageService.incrementExamUsage(exam.question_ids);

      setFinalResult(result);
      setShowSubmitDialog(false);
      setIsTestFinished(true);
    } catch (err) {
      console.error('Submit failed:', err);
      toast({ title: 'Failed to submit exam', variant: 'destructive' });
    } finally {
      setSubmitting(false);
    }
  }, [exam, answers, questions, startedAt, toast]);

  // Keep ref updated with the latest handleSubmit to avoid stale closures in the timer
  useEffect(() => {
    handleSubmitRef.current = handleSubmit;
  }, [handleSubmit]);

  if (loading || !exam) {
    return (
      <div className="flex items-center justify-center p-20">
        <div className="w-8 h-8 rounded-full border-t-2 border-primary animate-spin" />
      </div>
    );
  }

  const currentQId = exam.question_ids[currentIndex];
  const currentQ = questions.get(currentQId);
  const totalQ = exam.question_ids.length;
  const answeredCount = Object.keys(answers).length;

  const formatTime = (s: number) => {
    const m = Math.floor(s / 60);
    const sec = s % 60;
    return `${m}:${sec.toString().padStart(2, '0')}`;
  };

  const handleOptionSelect = (letter: string) => {
    setAnswers(prev => ({ ...prev, [currentQId]: letter }));
    // Auto-advance logic
    if (currentIndex < totalQ - 1) {
      setTimeout(() => {
        setCurrentIndex(currentIndex + 1);
      }, 400); // Short delay to let the user see their selection before jumping
    }
  };

  const toggleFlag = () => {
    setFlagged(prev => ({ ...prev, [currentQId]: !prev[currentQId] }));
  };

  const jumpToFirstFlagged = () => {
    const firstFlaggedIndex = exam.question_ids.findIndex(id => flagged[id]);
    if (firstFlaggedIndex !== -1) {
      setCurrentIndex(firstFlaggedIndex);
    } else {
      toast({ title: 'No flagged questions', description: 'You haven\'t flagged any questions for review.' });
    }
  };
  
  // Renders the Results Modal
  if (isTestFinished && finalResult) {
    const getBadgeInfo = (pct: number) => {
      if (pct >= 90) return { title: 'Gold Badge: Excellent Work!', icon: '🏆', color: 'text-yellow-500' };
      if (pct >= 70) return { title: 'Silver Badge: Great Job!', icon: '🏅', color: 'text-gray-400' };
      if (pct >= 50) return { title: 'Bronze Badge: Good Effort!', icon: '🎖️', color: 'text-amber-700' };
      return { title: 'Keep Practicing!', icon: '📚', color: 'text-blue-500' };
    };
    
    const badge = getBadgeInfo(finalResult.accuracy_pct);

    return (
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4 animate-in fade-in duration-300">
        <Card className="w-full max-w-xl shadow-2xl border-0 overflow-hidden scale-in-95">
          <div className="bg-gradient-to-r from-primary/10 to-transparent px-6 py-4 flex items-center gap-3 border-b">
            <Award className="w-6 h-6 text-primary" />
            <h2 className="text-xl font-bold tracking-tight">Test Results</h2>
          </div>
          
          <CardContent className="p-6">
            <div className="grid grid-cols-2 gap-4 mb-6">
              {/* Correct */}
              <div className="bg-emerald-50 dark:bg-emerald-950/30 rounded-xl p-4 flex flex-col items-center justify-center border border-emerald-100 dark:border-emerald-900/50">
                <div className="flex items-center gap-2 text-emerald-600 dark:text-emerald-400 mb-1">
                  <CheckCircle className="w-5 h-5" />
                  <span className="font-semibold text-sm uppercase tracking-wider">Correct</span>
                </div>
                <span className="text-3xl font-black text-emerald-700 dark:text-emerald-300">{finalResult.correct_count}</span>
              </div>
              
              {/* Incorrect */}
              <div className="bg-rose-50 dark:bg-rose-950/30 rounded-xl p-4 flex flex-col items-center justify-center border border-rose-100 dark:border-rose-900/50">
                <div className="flex items-center gap-2 text-rose-600 dark:text-rose-400 mb-1">
                  <XCircle className="w-5 h-5" />
                  <span className="font-semibold text-sm uppercase tracking-wider">Incorrect</span>
                </div>
                <span className="text-3xl font-black text-rose-700 dark:text-rose-300">{finalResult.incorrect_count}</span>
              </div>

              {/* Flagged */}
              <div className="bg-amber-50 dark:bg-amber-950/30 rounded-xl p-4 flex flex-col items-center justify-center border border-amber-100 dark:border-amber-900/50">
                <div className="flex items-center gap-2 text-amber-600 dark:text-amber-400 mb-1">
                  <Flag className="w-5 h-5" />
                  <span className="font-semibold text-sm uppercase tracking-wider">Flagged</span>
                </div>
                <span className="text-3xl font-black text-amber-700 dark:text-amber-300">
                  {Object.values(flagged).filter(Boolean).length}
                </span>
              </div>

              {/* Unanswered */}
              <div className="bg-slate-50 dark:bg-slate-900/50 rounded-xl p-4 flex flex-col items-center justify-center border border-slate-100 dark:border-slate-800">
                <div className="flex items-center gap-2 text-slate-600 dark:text-slate-400 mb-1">
                  <HelpCircle className="w-5 h-5" />
                  <span className="font-semibold text-sm uppercase tracking-wider">Unanswered</span>
                </div>
                <span className="text-3xl font-black text-slate-700 dark:text-slate-300">{finalResult.unanswered_count}</span>
              </div>
              
              {/* Score Span full */}
              <div className="col-span-2 bg-blue-50 dark:bg-blue-950/30 rounded-xl p-6 flex flex-col items-center justify-center border border-blue-100 dark:border-blue-900/50">
                <div className="flex items-center gap-2 text-blue-600 dark:text-blue-400 mb-1">
                  <span className="font-semibold text-sm uppercase tracking-wider">Overall Score</span>
                </div>
                <div className="flex items-end gap-2">
                  <span className="text-5xl font-black text-blue-700 dark:text-blue-300">{finalResult.score}</span>
                  <span className="text-xl text-blue-500/70 mb-1 font-bold">/ {totalQ}</span>
                </div>
              </div>
            </div>

            <div className="flex items-center gap-3 mb-8 px-2">
              <span className="text-3xl drop-shadow-sm">{badge.icon}</span>
              <span className={`font-semibold text-lg ${badge.color}`}>{badge.title}</span>
            </div>

            <div className="flex items-center justify-between gap-4">
              <Button 
                className="w-full bg-blue-600 hover:bg-blue-700 text-white" 
                size="lg"
                onClick={() => navigate(`/exam/${exam.id}/results`)}
              >
                Review Answers
              </Button>
              <Button 
                variant="outline" 
                className="w-full border-2 hover:bg-slate-50 dark:hover:bg-slate-900" 
                size="lg"
                onClick={() => window.location.reload()}
              >
                Restart Test
              </Button>
            </div>
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="max-w-6xl mx-auto p-4 md:p-6 lg:p-8">
      
      {/* 2-Column Grid Layout */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
        
        {/* Left Column: Question Area */}
        <div className="lg:col-span-8 space-y-6">
          <Card className="shadow-sm border-border/50">
            <div className="bg-card px-6 py-5 border-b border-border/50 rounded-t-xl flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
              <div className="flex items-center gap-3">
                <div className="bg-primary/10 p-2 rounded-md">
                  <CheckCircle className="w-5 h-5 text-primary" />
                </div>
                <h1 className="text-lg font-bold tracking-tight text-foreground/90">
                  Mock Test: <span className="text-primary">{exam.name || 'Untitled Exam'}</span>
                </h1>
              </div>
              
              {timeLeft !== null && (
                <div className={`flex items-center gap-2 px-4 py-2 rounded-full font-mono text-sm font-bold tracking-widest bg-accent ${timeLeft < 60 ? 'text-destructive animate-pulse bg-destructive/10' : 'text-foreground/80'}`}>
                  <Clock className="w-4 h-4" />
                  Time Left: {formatTime(timeLeft)}
                </div>
              )}
            </div>

            <CardContent className="p-6 md:p-8">
              {currentQ ? (
                <div className="animate-in fade-in slide-in-from-right-4 duration-300">
                  <div className="flex items-start gap-4 mb-8">
                    <span className="text-lg font-bold text-primary shrink-0 mt-0.5">
                      {currentIndex + 1}.
                    </span>
                    <p className="text-lg font-medium leading-relaxed text-foreground/90">{currentQ.question}</p>
                  </div>

                  <div className="space-y-3">
                    {(['A', 'B', 'C', 'D'] as const).map(letter => {
                      const optionKey = `option_${letter.toLowerCase()}` as keyof Question;
                      const optionText = currentQ[optionKey] as string;
                      if (!optionText) return null;
                      
                      const isSelected = answers[currentQId] === letter;
                      
                      return (
                        <button
                          key={letter}
                          onClick={() => handleOptionSelect(letter)}
                          className={`w-full text-left px-5 py-4 rounded-xl border-2 text-base transition-all duration-200 group flex items-start gap-4 ${
                            isSelected
                              ? 'border-primary bg-primary/5 shadow-sm scale-[1.01]'
                              : 'border-border/60 hover:border-primary/40 hover:bg-accent/40 bg-card'
                          }`}
                        >
                          <div className={`flex items-center justify-center w-7 h-7 rounded-full border text-sm font-semibold shrink-0 transition-colors ${
                            isSelected ? 'bg-primary border-primary text-primary-foreground' : 'border-muted-foreground/30 text-muted-foreground group-hover:border-primary/50 group-hover:text-primary/70'
                          }`}>
                            {letter}
                          </div>
                          <span className={`${isSelected ? 'text-foreground font-medium' : 'text-foreground/80'}`}>{optionText}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              ) : (
                <div className="flex flex-col items-center justify-center py-20 space-y-4">
                  <div className="w-8 h-8 rounded-full border-t-2 border-primary animate-spin" />
                  <p className="text-sm text-muted-foreground font-medium">Loading next question...</p>
                </div>
              )}
            </CardContent>

            {/* Left Action Footer */}
            <div className="px-6 py-4 bg-accent/30 border-t border-border/50 rounded-b-xl flex items-center justify-between">
              <div className="flex gap-2">
                <Button
                  variant="outline"
                  onClick={() => setCurrentIndex(i => Math.max(0, i - 1))}
                  disabled={currentIndex === 0}
                  className="gap-2 bg-card hover:bg-accent"
                >
                  <ChevronLeft className="w-4 h-4" /> Previous
                </Button>
                <Button
                  className="gap-2 bg-primary hover:bg-primary/90 text-primary-foreground shadow-sm"
                  onClick={() => setCurrentIndex(i => Math.min(totalQ - 1, i + 1))}
                  disabled={currentIndex === totalQ - 1}
                >
                  Next <ChevronRight className="w-4 h-4" />
                </Button>
              </div>

              <Button
                variant={flagged[currentQId] ? "default" : "outline"}
                onClick={toggleFlag}
                className={`gap-2 ${flagged[currentQId] ? 'bg-amber-500 hover:bg-amber-600 text-white border-transparent' : 'border-amber-500/50 text-amber-600 hover:bg-amber-50 bg-card'}`}
              >
                <Flag className={`w-4 h-4 ${flagged[currentQId] ? 'fill-current' : ''}`} /> 
                {flagged[currentQId] ? 'Flagged' : 'Flag'}
              </Button>
            </div>
          </Card>
        </div>

        {/* Right Column: Sidebar Navigation */}
        <div className="lg:col-span-4 space-y-6 lg:sticky lg:top-8">
          <Card className="shadow-sm border-border/50">
            <CardContent className="p-6">
              <div className="flex items-center gap-2 mb-6">
                <div className="w-1 h-5 bg-primary rounded-full"></div>
                <h3 className="font-bold text-lg tracking-tight">Test Navigation</h3>
              </div>

              <div className="mb-6 space-y-3">
                <div className="flex justify-between items-center text-sm font-semibold">
                  <span className="text-foreground/80">Progress:</span>
                  <span className="bg-primary/10 text-primary px-3 py-1 rounded-full">{answeredCount} / {totalQ}</span>
                </div>
                <Progress value={(answeredCount / totalQ) * 100} className="h-2.5 rounded-full" />
              </div>

              <div className="grid grid-cols-5 gap-2 mb-8">
                {exam.question_ids.map((qId, i) => {
                  const isAns = answers[qId] !== undefined;
                  const isFlagged = flagged[qId];
                  const isCurrent = i === currentIndex;
                  
                  let stateClass = 'bg-card border-border hover:border-primary/50 text-foreground/70';
                  
                  if (isCurrent) {
                    stateClass = 'ring-2 ring-primary ring-offset-2 ring-offset-background bg-card border-primary text-primary font-bold';
                  } else if (isFlagged) {
                    stateClass = 'bg-amber-500 border-amber-600 text-white font-semibold shadow-sm';
                  } else if (isAns) {
                    stateClass = 'bg-emerald-500 border-emerald-600 text-white font-semibold shadow-sm';
                  }

                  return (
                    <button
                      key={qId}
                      onClick={() => setCurrentIndex(i)}
                      className={`h-10 w-full rounded-full border transition-all duration-200 flex items-center justify-center text-sm ${stateClass}`}
                    >
                      {i + 1}
                    </button>
                  );
                })}
              </div>

              <div className="space-y-3">
                <Button 
                  variant="outline" 
                  className="w-full bg-amber-50 hover:bg-amber-100 dark:bg-amber-950/30 dark:hover:bg-amber-900/50 text-amber-600 dark:text-amber-500 border-amber-200 dark:border-amber-900 shadow-sm"
                  onClick={jumpToFirstFlagged}
                >
                  Review Flagged Questions
                </Button>
                <Button 
                  className="w-full bg-emerald-600 hover:bg-emerald-700 text-white shadow-md font-bold text-base h-12"
                  onClick={() => setShowSubmitDialog(true)}
                >
                  Finish Test
                </Button>
              </div>
            </CardContent>
          </Card>
        </div>

      </div>

      {/* Confirmation Dialog before actual submit */}
      <Dialog open={showSubmitDialog} onOpenChange={setShowSubmitDialog}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="text-xl">Finish Exam?</DialogTitle>
            <DialogDescription className="text-base pt-2">
              You have answered <strong className="text-foreground">{answeredCount}</strong> of <strong className="text-foreground">{totalQ}</strong> questions.
              
              {Object.values(flagged).filter(Boolean).length > 0 && (
                <div className="flex items-center gap-2 mt-4 text-amber-600 bg-amber-50 p-3 rounded-lg border border-amber-100 dark:bg-amber-950/30 dark:border-amber-900/50">
                  <Flag className="w-5 h-5 shrink-0" />
                  <span>You have <strong>{Object.values(flagged).filter(Boolean).length} flagged</strong> questions for review.</span>
                </div>
              )}

              {answeredCount < totalQ && (
                <div className="flex items-center gap-2 mt-3 text-rose-600 bg-rose-50 p-3 rounded-lg border border-rose-100 dark:bg-rose-950/30 dark:border-rose-900/50">
                  <AlertTriangle className="w-5 h-5 shrink-0" />
                  <span><strong>{totalQ - answeredCount} questions</strong> are still unanswered.</span>
                </div>
              )}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="mt-4 sm:justify-between items-center">
            <Button variant="ghost" onClick={() => setShowSubmitDialog(false)}>Continue Exam</Button>
            <Button 
              onClick={handleSubmit} 
              disabled={submitting} 
              className="gap-2 bg-emerald-600 hover:bg-emerald-700 text-white px-6 w-full sm:w-auto"
            >
              {submitting ? (
                <><div className="w-4 h-4 rounded-full border-t-2 border-white animate-spin" /> Scoring...</>
              ) : (
                <><CheckCircle className="w-4 h-4" /> Submit Anyway</>
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
