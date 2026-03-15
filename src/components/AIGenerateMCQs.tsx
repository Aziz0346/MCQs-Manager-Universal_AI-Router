import React, { useState } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from '@/components/ui/dialog';
import { Progress } from '@/components/ui/progress';
import { Sparkles, Loader2, BookOpen, FileText, Zap } from 'lucide-react';
import { useToast } from '@/hooks/use-toast';
import { StorageService } from '@/services/StorageService';
import { AIRouterService } from '@/services/AIRouterService';
import { ValidationService, computeQuestionHash, computeStemHash, computeOptionsHash } from '@/services/ValidationService';
import type { Question, Difficulty } from '@/lib/types';
import { v4 as uuid } from 'uuid';

interface AIGenerateMCQsProps {
  datasetId: string;
  onComplete: () => void;
  refreshHealthScore: () => Promise<void>;
}

type GenerateMode = 'topic' | 'content';

export function AIGenerateMCQs({ datasetId, onComplete, refreshHealthScore }: AIGenerateMCQsProps) {
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<GenerateMode>('topic');
  const [subject, setSubject] = useState('');
  const [topic, setTopic] = useState('');
  const [content, setContent] = useState('');
  const [count, setCount] = useState('10');
  const [difficulty, setDifficulty] = useState<string>('mixed');
  const [generating, setGenerating] = useState(false);
  const [progress, setProgress] = useState(0);

  const handleGenerate = async () => {
    setGenerating(true);
    setProgress(10);

    try {
      const difficultyInstruction = difficulty === 'mixed'
        ? 'Difficulty: Generate a mix of easy, medium, and hard questions. Set the "difficulty" field accordingly for each.'
        : `Difficulty: All questions should be "${difficulty}" level.`;

      const metadataInstruction = `
IMPORTANT: For EACH question, you MUST include these metadata fields:
- "subject": The subject area (e.g., "${subject || 'Biology'}", "${subject || 'Political Science'}")
- "topics": An array of 1-3 specific topics tested (e.g., ["Cell Division", "Mitosis"])
- "category": A high-level grouping category (e.g., "Molecular Biology", "Political Theory")
- "difficulty": One of "easy", "medium", or "hard"
- "tags": An array of 2-5 keyword tags for searchability (e.g., ["DNA", "replication", "enzymes"])`;

      const prompt = mode === 'topic'
        ? `Generate ${count} high-quality MCQs for the following topic:
Subject: ${subject}
Topic: ${topic || 'General'}
${difficultyInstruction}
${metadataInstruction}
Format: Return exactly ${count} items in the specified JSON array format.`
        : `Generate ${count} high-quality MCQs based on the following content:
${content}
${difficultyInstruction}
${metadataInstruction}
Format: Return exactly ${count} items in the specified JSON array format.`;

      const questions = await AIRouterService.executeAITask<Record<string, any>[]>('generate_mcqs', prompt, {
        isPremiumMode: false,
        allowHighTokenRequest: mode === 'content' && content.length > 5000,
      });
      
      setProgress(60);

      if (!questions || !Array.isArray(questions) || questions.length === 0) {
        throw new Error('No questions generated');
      }

      // Save questions with full metadata
      const allExisting = await StorageService.getQuestions(datasetId);
      setProgress(75);

      const scoredQuestions: Question[] = questions.map((q) => {
        const full: Partial<Question> = {
          id: uuid(),
          dataset_id: datasetId,
          question: q.question || '',
          option_a: q.option_a || '',
          option_b: q.option_b || '',
          option_c: q.option_c || '',
          option_d: q.option_d || '',
          correct_option: q.correct_option || 'A',
          explanation: q.explanation || '',
          subject: q.subject || subject || '',
          topic: Array.isArray(q.topics) && q.topics.length > 0 ? q.topics[0] : (q.topic || topic || ''),
          topics: Array.isArray(q.topics) ? q.topics : [],
          category: q.category || '',
          paper_info: '',
          source_subject: q.subject || subject || '',
          difficulty: (['easy', 'medium', 'hard'].includes(q.difficulty) ? q.difficulty : 'medium') as Difficulty,
          tags: Array.isArray(q.tags) ? q.tags : [],
          status: 'complete',
          integrity_score: 100,
          raw_block_text: '',
          source_line_start: 0,
          source_line_end: 0,
          parser_version: 'lovable-ai-generate-v1',
          source_file: `ai-generated-${mode}`,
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

      await StorageService.addQuestions(scoredQuestions);
      setProgress(90);

      await StorageService.addImportLog({
        id: uuid(),
        dataset_id: datasetId,
        file_name: mode === 'topic' ? `AI Generated: ${subject || 'General'} / ${topic || 'Various'}` : 'AI Generated from Content',
        format: 'ai-generate',
        total_detected: scoredQuestions.length,
        flagged_count: scoredQuestions.filter(q => q.status !== 'complete').length,
        duplicate_count: 0,
        confidence_score: 95,
        raw_content: mode === 'topic' ? `Subject: ${subject}, Topic: ${topic}` : content.slice(0, 500),
        extraction_engine: 'lovable-ai-generate-v1',
        timestamp: new Date().toISOString(),
        file_health_score: 95,
        file_duplicate_count: 0,
      });

      await StorageService.logActivity(
        datasetId, 'import', '',
        `AI generated ${scoredQuestions.length} MCQs with full metadata (${mode} mode)`
      );

      await refreshHealthScore();
      setProgress(100);

      toast({
        title: `${scoredQuestions.length} MCQs generated!`,
        description: `All questions include subject, topics, category, difficulty, tags, and explanations.`,
      });

      setOpen(false);
      resetForm();
      onComplete();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unknown error';
      toast({ title: 'Generation failed', description: msg, variant: 'destructive' });
    } finally {
      setGenerating(false);
      setProgress(0);
    }
  };

  const resetForm = () => {
    setSubject('');
    setTopic('');
    setContent('');
    setCount('10');
    setDifficulty('mixed');
    setMode('topic');
  };

  return (
    <>
      <Button
        variant="outline"
        size="sm"
        className="gap-1.5 text-xs"
        onClick={() => setOpen(true)}
      >
        <Sparkles className="w-3.5 h-3.5" />
        AI Generate MCQs
      </Button>

      <Dialog open={open} onOpenChange={(v) => { if (!generating) setOpen(v); }}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Sparkles className="w-5 h-5 text-primary" />
              AI Generate MCQs
            </DialogTitle>
            <DialogDescription>
              Generate MCQs with full metadata using Lovable AI
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 py-2">
            {/* Mode Toggle */}
            <div className="inline-flex bg-muted/50 p-1 rounded-lg w-full">
              <button
                onClick={() => setMode('topic')}
                className={`flex-1 flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-all ${
                  mode === 'topic' ? 'bg-background shadow-sm text-foreground' : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                <BookOpen className="w-3.5 h-3.5" /> By Topic / Subject
              </button>
              <button
                onClick={() => setMode('content')}
                className={`flex-1 flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-all ${
                  mode === 'content' ? 'bg-background shadow-sm text-foreground' : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                <FileText className="w-3.5 h-3.5" /> From Content
              </button>
            </div>

            {mode === 'topic' ? (
              <div className="space-y-3">
                <div>
                  <label className="text-xs font-medium text-muted-foreground mb-1 block">Subject</label>
                  <Input
                    placeholder="e.g., Biology, Computer Science, History..."
                    value={subject}
                    onChange={(e) => setSubject(e.target.value)}
                    className="h-9 text-sm"
                  />
                </div>
                <div>
                  <label className="text-xs font-medium text-muted-foreground mb-1 block">Topic (optional)</label>
                  <Input
                    placeholder="e.g., Cell Division, Data Structures, World War II..."
                    value={topic}
                    onChange={(e) => setTopic(e.target.value)}
                    className="h-9 text-sm"
                  />
                </div>
              </div>
            ) : (
              <div>
                <label className="text-xs font-medium text-muted-foreground mb-1 block">Paste your content</label>
                <Textarea
                  placeholder="Paste notes, textbook excerpts, articles, or any educational content..."
                  value={content}
                  onChange={(e) => setContent(e.target.value)}
                  className="min-h-[150px] text-sm"
                />
                <p className="text-[10px] text-muted-foreground mt-1">
                  {content.length.toLocaleString()} characters
                </p>
              </div>
            )}

            {/* Count + Difficulty */}
            <div className="flex gap-3">
              <div className="flex-1">
                <label className="text-xs font-medium text-muted-foreground mb-1 block">Number of MCQs</label>
                <Input
                  type="number"
                  min={1}
                  max={50}
                  value={count}
                  onChange={(e) => setCount(e.target.value)}
                  className="h-9 text-sm"
                />
              </div>
              <div className="flex-1">
                <label className="text-xs font-medium text-muted-foreground mb-1 block">Difficulty</label>
                <Select value={difficulty} onValueChange={setDifficulty}>
                  <SelectTrigger className="h-9 text-sm">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="mixed">Mixed</SelectItem>
                    <SelectItem value="easy">Easy</SelectItem>
                    <SelectItem value="medium">Medium</SelectItem>
                    <SelectItem value="hard">Hard</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>

            {/* Metadata Preview */}
            <Card className="border-primary/20 bg-primary/5">
              <CardContent className="py-3 px-4">
                <p className="text-[11px] font-medium text-primary mb-2 flex items-center gap-1">
                  <Zap className="w-3 h-3" /> Auto-populated metadata
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {['Subject', 'Topics[]', 'Category', 'Difficulty', 'Tags[]', 'Explanation'].map(field => (
                    <Badge key={field} variant="secondary" className="text-[10px] bg-primary/10 text-primary border-primary/20">
                      {field}
                    </Badge>
                  ))}
                </div>
              </CardContent>
            </Card>

            {generating && (
              <div className="space-y-2">
                <div className="flex items-center gap-2">
                  <Loader2 className="w-4 h-4 animate-spin text-primary" />
                  <span className="text-xs text-muted-foreground">Generating MCQs with AI...</span>
                </div>
                <Progress value={progress} className="h-1.5" />
              </div>
            )}
          </div>

          <DialogFooter>
            <Button variant="ghost" size="sm" onClick={() => setOpen(false)} disabled={generating}>
              Cancel
            </Button>
            <Button
              size="sm"
              className="gap-1.5"
              onClick={handleGenerate}
              disabled={generating || (mode === 'topic' ? !subject.trim() : !content.trim())}
            >
              {generating ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Sparkles className="w-3.5 h-3.5" />
              )}
              Generate {count} MCQs
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
