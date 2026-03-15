import React, { useState, useEffect } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { StorageService } from '@/services/StorageService';
import type { Exam, ExamResult, Question } from '@/lib/types';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { CheckCircle, XCircle, MinusCircle, ArrowLeft, Loader2 } from 'lucide-react';

export default function ExamResults() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const [exam, setExam] = useState<Exam | null>(null);
  const [result, setResult] = useState<ExamResult | null>(null);
  const [questions, setQuestions] = useState<Map<string, Question>>(new Map());
  const [loading, setLoading] = useState(true);
  const [showReview, setShowReview] = useState(false);

  useEffect(() => {
    if (!id) return;
    (async () => {
      const ex = await StorageService.getExam(id);
      if (!ex) { navigate('/exam-builder'); return; }
      setExam(ex);

      const res = await StorageService.getExamResultByExam(id);
      if (!res) { navigate('/exam-builder'); return; }
      setResult(res);

      // Load questions for review
      const qMap = new Map<string, Question>();
      for (const qId of ex.question_ids) {
        const q = await StorageService.getQuestion(qId);
        if (q) qMap.set(qId, q);
      }
      setQuestions(qMap);
      setLoading(false);
    })();
  }, [id]);

  if (loading || !exam || !result) {
    return (
      <div className="flex items-center justify-center py-20">
        <Loader2 className="w-6 h-6 animate-spin text-primary" />
      </div>
    );
  }

  const scoreColor = result.accuracy_pct >= 80 ? 'text-status-complete' :
    result.accuracy_pct >= 50 ? 'text-status-flagged' : 'text-status-incomplete';

  return (
    <div className="space-y-6 max-w-4xl mx-auto p-4 md:p-6 lg:p-8">
      <div className="flex items-center justify-between mb-8">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Review Answers</h1>
          <p className="text-muted-foreground">{exam.name || 'Mock Exam'}</p>
        </div>
        <Button variant="outline" className="gap-2 shadow-sm bg-card hover:bg-accent" onClick={() => navigate('/exam-builder')}>
          <ArrowLeft className="w-4 h-4" /> Back to Dashboard
        </Button>
      </div>

      <div className="space-y-4">
          {exam.question_ids.map((qId, i) => {
            const q = questions.get(qId);
            if (!q) return null;
            const userAnswer = result.answers[qId];
            const isCorrect = userAnswer === q.correct_option;
            const isUnanswered = !userAnswer;

            return (
              <Card key={qId} className={`border-l-4 ${
                isUnanswered ? 'border-l-muted-foreground' :
                isCorrect ? 'border-l-status-complete' : 'border-l-status-incomplete'
              }`}>
                <CardContent className="pt-4 space-y-3">
                  <div className="flex items-start gap-2">
                    <span className="text-xs font-bold text-muted-foreground mt-0.5">Q{i + 1}.</span>
                    <p className="text-sm">{q.question}</p>
                  </div>

                  <div className="space-y-1 pl-5">
                    {(['A', 'B', 'C', 'D'] as const).map(letter => {
                      const optKey = `option_${letter.toLowerCase()}` as keyof Question;
                      const text = q[optKey] as string;
                      if (!text) return null;
                      const isUserChoice = userAnswer === letter;
                      const isCorrectOpt = q.correct_option === letter;

                      let icon = null;
                      let style = '';
                      if (isCorrectOpt) {
                        icon = <CheckCircle className="w-3.5 h-3.5 text-status-complete shrink-0" />;
                        style = 'bg-status-complete/10 border-status-complete/30';
                      } else if (isUserChoice && !isCorrectOpt) {
                        icon = <XCircle className="w-3.5 h-3.5 text-status-incomplete shrink-0" />;
                        style = 'bg-status-incomplete/10 border-status-incomplete/30';
                      }

                      return (
                        <div key={letter} className={`flex items-center gap-2 px-3 py-1.5 rounded border text-xs ${style || 'border-transparent'}`}>
                          {icon}
                          <span className="font-medium">{letter})</span>
                          <span>{text}</span>
                        </div>
                      );
                    })}
                  </div>

                  {q.explanation && (
                    <div className="pl-5 pt-1">
                      <p className="text-xs text-muted-foreground">
                        <span className="font-medium">Explanation:</span> {q.explanation}
                      </p>
                    </div>
                  )}
                </CardContent>
              </Card>
            );
          })}
        </div>
    </div>
  );
}
