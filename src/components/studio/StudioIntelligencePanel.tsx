import React from 'react';
import {
  Sparkles, Star, BarChart3, Fingerprint, History, ChevronDown, X, Loader2,
  RotateCcw, AlertTriangle, PenTool, GraduationCap, Lightbulb, Zap,
  AlignJustify, CheckCircle, Tags, BookOpen, HelpCircle, FileText,
  Network, Play, Eye,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Progress } from '@/components/ui/progress';
import { Checkbox } from '@/components/ui/checkbox';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';
import { AI_ACTIONS, formatRelativeTime } from './useStudioState';
import { ConceptGraphService, type ConceptGraph, type ConceptNode } from '@/services/ConceptGraphService';
import { runHarvest } from '@/services/HarvestScheduler';
import { toast } from '@/hooks/use-toast';
import type { AITaskType, AIJob, ContentArtifactVersion } from '@/lib/types';
import type { SimilarityResult } from '@/services/SimilarityService';

const AI_ACTION_ICONS: Record<string, React.ReactNode> = {
  expand: <PenTool className="w-3.5 h-3.5" />,
  rewrite_academic: <GraduationCap className="w-3.5 h-3.5" />,
  simplify: <Lightbulb className="w-3.5 h-3.5" />,
  improve_clarity: <Zap className="w-3.5 h-3.5" />,
  summarize: <AlignJustify className="w-3.5 h-3.5" />,
  fix_grammar: <CheckCircle className="w-3.5 h-3.5" />,
  extract_keywords: <Tags className="w-3.5 h-3.5" />,
  to_notes: <FileText className="w-3.5 h-3.5" />,
  to_blog: <BookOpen className="w-3.5 h-3.5" />,
  generate_mcqs: <HelpCircle className="w-3.5 h-3.5" />,
};

interface StudioIntelligencePanelProps {
  datasetId?: string;
  selectedId: string | null;
  editorContent: string;
  hasProviders: boolean;
  // AI
  aiLoading: boolean;
  onAIAction: (taskType: AITaskType) => void;
  // Feedback
  feedbackJob: { jobId: string; providerId: string; taskType: AITaskType } | null;
  setFeedbackJob: (v: null) => void;
  feedbackRating: number;
  setFeedbackRating: (n: number) => void;
  feedbackEdited: boolean;
  setFeedbackEdited: (v: boolean) => void;
  submitFeedback: () => void;
  // Content health
  contentDensity: {
    wordsPerHeading: number;
    avgSentenceLength: number;
    vocabularyDiversity: number;
    readingEase: number;
    healthScore: number;
  } | null;
  // Similarity
  similarityResults: SimilarityResult[];
  setSimilarityResults: (v: SimilarityResult[]) => void;
  similarityLoading: boolean;
  showSimilarityConfirm: boolean;
  setShowSimilarityConfirm: (v: boolean) => void;
  showAllSimilarity: boolean;
  setShowAllSimilarity: (v: boolean) => void;
  displayedSimilarity: SimilarityResult[];
  // Versions
  versions: ContentArtifactVersion[];
  previewVersion: ContentArtifactVersion | null;
  setPreviewVersion: (v: ContentArtifactVersion | null) => void;
  restoreVersion: (v: ContentArtifactVersion) => void;
  // AI Jobs
  aiJobs: AIJob[];
}

export function StudioIntelligencePanel({
  datasetId,
  selectedId, editorContent, hasProviders,
  aiLoading, onAIAction,
  feedbackJob, setFeedbackJob, feedbackRating, setFeedbackRating, feedbackEdited, setFeedbackEdited, submitFeedback,
  contentDensity,
  similarityResults, setSimilarityResults, similarityLoading,
  showSimilarityConfirm, setShowSimilarityConfirm,
  showAllSimilarity, setShowAllSimilarity, displayedSimilarity,
  versions, previewVersion, setPreviewVersion, restoreVersion,
  aiJobs,
}: StudioIntelligencePanelProps) {
  const [similarityOpen, setSimilarityOpen] = React.useState(true);
  const [jobHistoryOpen, setJobHistoryOpen] = React.useState(false);

  // Concept Graph state — lazy loaded
  const [graphOpen, setGraphOpen] = React.useState(false);
  const [graph, setGraph] = React.useState<ConceptGraph | null>(null);
  const [graphLoading, setGraphLoading] = React.useState(false);
  const [selectedConcept, setSelectedConcept] = React.useState<string | null>(null);
  const [generatingCluster, setGeneratingCluster] = React.useState(false);

  // Lazy load graph when panel opens
  React.useEffect(() => {
    if (!graphOpen || !datasetId || graph) return;
    setGraphLoading(true);
    ConceptGraphService.buildGraph(datasetId)
      .then(g => setGraph(g))
      .catch(() => {})
      .finally(() => setGraphLoading(false));
  }, [graphOpen, datasetId, graph]);

  const clusters = React.useMemo(() => {
    if (!graph) return [];
    return ConceptGraphService.getConceptClusters(graph).slice(0, 10);
  }, [graph]);

  const uncovered = React.useMemo(() => {
    if (!graph) return [];
    return ConceptGraphService.getUncoveredConcepts(graph).slice(0, 20);
  }, [graph]);

  const relatedConcepts = React.useMemo(() => {
    if (!graph || !selectedConcept) return [];
    return ConceptGraphService.getRelatedConcepts(graph, selectedConcept, 2).slice(0, 12);
  }, [graph, selectedConcept]);

  const handleGenerateFromCluster = async (concepts: ConceptNode[]) => {
    if (generatingCluster) return;
    setGeneratingCluster(true);
    try {
      const content = concepts.map(c => c.concept).join(', ');
      await runHarvest(datasetId!, { content, targetCount: concepts.length * 3 });
      toast({ title: 'Generation started', description: `Generating MCQs for ${concepts.length} concepts` });
    } catch (err) {
      toast({ title: 'Generation failed', variant: 'destructive' });
    } finally {
      setGeneratingCluster(false);
    }
  };

  if (!selectedId) return null;

  const healthScoreColor = (score: number) => {
    if (score >= 80) return 'text-status-complete';
    if (score >= 50) return 'text-status-flagged';
    return 'text-status-incomplete';
  };

  const densityColor = (value: number, greenMin: number, greenMax: number) => {
    if (value >= greenMin && value <= greenMax) return 'text-status-complete';
    return 'text-status-flagged';
  };

  return (
    <ScrollArea className="flex-1">
      {/* AI Actions */}
      <div className="p-3 space-y-2.5 border-b border-border/30">
        <div className="flex items-center gap-1.5">
          <div className="w-1.5 h-1.5 rounded-full bg-primary" />
          <span className="text-xs font-semibold">AI Actions</span>
          {aiLoading && <Loader2 className="w-3 h-3 text-primary animate-spin ml-auto" />}
        </div>
        <div className="grid grid-cols-2 gap-1.5">
          {AI_ACTIONS.map(action => (
            <TooltipProvider key={action.taskType}>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    size="sm"
                    variant="outline"
                    className={cn(
                      'h-8 text-[10px] justify-start gap-1.5 transition-all duration-150',
                      'hover:border-primary/30 hover:bg-primary/5 hover:text-primary',
                      aiLoading && 'opacity-50'
                    )}
                    disabled={aiLoading || !editorContent.trim() || !hasProviders}
                    onClick={() => onAIAction(action.taskType)}
                  >
                    {AI_ACTION_ICONS[action.taskType] || <Sparkles className="w-3.5 h-3.5" />}
                    {action.label}
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="left">
                  <p>{action.description}</p>
                  {action.shortcut && <p className="text-[10px] text-muted-foreground mt-0.5">{action.shortcut}</p>}
                </TooltipContent>
              </Tooltip>
            </TooltipProvider>
          ))}
        </div>

        {/* Similarity button */}
        <TooltipProvider>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                size="sm"
                variant="outline"
                className="w-full h-8 text-[10px] justify-start gap-1.5 rounded-lg hover:shadow-sm hover:border-primary/20 hover:bg-primary/5"
                disabled={!editorContent.trim() || similarityLoading || aiLoading}
                onClick={() => setShowSimilarityConfirm(true)}
              >
                <Fingerprint className="w-3.5 h-3.5" />
                {similarityLoading ? 'Scanning...' : 'Check Similarity'}
              </Button>
            </TooltipTrigger>
            <TooltipContent side="left">
              <p>Scan for duplicate content</p>
              <p className="text-[10px] text-muted-foreground mt-0.5">Ctrl+Shift+F</p>
            </TooltipContent>
          </Tooltip>
        </TooltipProvider>

        {aiLoading && (
          <div className="flex items-center gap-2 px-2 py-1.5 rounded-lg bg-primary/5">
            <div className="w-1.5 h-1.5 rounded-full bg-primary studio-ai-pulse" />
            <span className="text-[10px] text-primary font-medium">Processing AI request...</span>
          </div>
        )}
      </div>

      {/* Feedback */}
      {feedbackJob && (
        <div className="p-3 border-b border-border/30 space-y-2 bg-primary/[0.03]">
          <div className="flex items-center gap-1.5">
            <Star className="w-3.5 h-3.5 text-primary" />
            <span className="text-[10px] font-semibold">Rate AI Output</span>
            <button className="ml-auto text-[10px] text-muted-foreground hover:text-foreground transition-colors" onClick={() => setFeedbackJob(null)}>Dismiss</button>
          </div>
          <div className="flex items-center gap-1">
            {[1, 2, 3, 4, 5].map(n => (
              <button key={n} onClick={() => setFeedbackRating(n)} className={cn(
                'p-0.5 rounded-md transition-all duration-150',
                feedbackRating >= n ? 'text-status-flagged scale-110' : 'text-muted-foreground/30 hover:text-muted-foreground/60 hover:scale-105'
              )}>
                <Star className="w-4 h-4" fill={feedbackRating >= n ? 'currentColor' : 'none'} />
              </button>
            ))}
          </div>
          <label className="flex items-center gap-1.5 text-[10px] text-muted-foreground cursor-pointer">
            <Checkbox checked={feedbackEdited} onCheckedChange={(v) => setFeedbackEdited(!!v)} className="h-3 w-3" />
            I had to significantly edit this
          </label>
          <Button size="sm" className="w-full h-7 text-[10px] rounded-lg" disabled={feedbackRating === 0} onClick={submitFeedback}>
            Submit Feedback
          </Button>
        </div>
      )}

      {/* Content Health */}
      {contentDensity && editorContent.length > 50 && (
        <div className="p-3 border-b border-border/30 space-y-2">
          <div className="flex items-center gap-1.5">
            <BarChart3 className="w-3.5 h-3.5 text-muted-foreground" />
            <span className="text-[10px] font-semibold">Content Health</span>
            <span className={cn('text-[10px] font-bold ml-auto', healthScoreColor(contentDensity.healthScore))}>
              {contentDensity.healthScore}%
            </span>
          </div>
          <Progress value={contentDensity.healthScore} className="h-1.5 rounded-full" />
          <div className="space-y-1.5 text-[10px]">
            <div className="flex justify-between items-center">
              <span className="text-muted-foreground">Words/heading</span>
              <span className={densityColor(contentDensity.wordsPerHeading, 50, 200)}>{contentDensity.wordsPerHeading}</span>
            </div>
            <div className="flex justify-between items-center">
              <span className="text-muted-foreground">Avg sentence</span>
              <span className={densityColor(contentDensity.avgSentenceLength, 10, 25)}>{contentDensity.avgSentenceLength} words</span>
            </div>
            <div className="flex justify-between items-center">
              <span className="text-muted-foreground">Vocab diversity</span>
              <span className={contentDensity.vocabularyDiversity > 0.4 ? 'text-status-complete' : contentDensity.vocabularyDiversity < 0.3 ? 'text-status-flagged' : 'text-muted-foreground'}>
                {contentDensity.vocabularyDiversity}
              </span>
            </div>
            <div className="flex justify-between items-center">
              <span className="text-muted-foreground">Reading Ease</span>
              <span className={contentDensity.readingEase >= 60 ? 'text-status-complete' : contentDensity.readingEase >= 40 ? 'text-status-flagged' : 'text-status-incomplete'}>
                {contentDensity.readingEase} / 100
              </span>
            </div>
            {/* Health suggestions */}
            {contentDensity.avgSentenceLength > 25 && (
              <p className="text-[9px] text-status-flagged mt-1">⚠ Sentences too long — consider splitting</p>
            )}
            {contentDensity.vocabularyDiversity < 0.3 && (
              <p className="text-[9px] text-status-flagged">⚠ Low vocabulary diversity — use more varied terms</p>
            )}
            {contentDensity.wordsPerHeading > 300 && (
              <p className="text-[9px] text-status-flagged">⚠ Add more headings to improve structure</p>
            )}
          </div>
        </div>
      )}

      {/* Concept Graph */}
      {datasetId && (
        <Collapsible open={graphOpen} onOpenChange={setGraphOpen}>
          <div className="p-3 border-b border-border/30">
            <CollapsibleTrigger className="flex items-center gap-1.5 w-full">
              <Network className="w-3.5 h-3.5 text-muted-foreground" />
              <span className="text-xs font-semibold">Concept Graph</span>
              {graph && <Badge variant="outline" className="text-[9px] h-4 px-1.5 ml-1 rounded-full">{graph.size}</Badge>}
              <ChevronDown className={cn('w-3 h-3 ml-auto text-muted-foreground transition-transform', graphOpen && 'rotate-180')} />
            </CollapsibleTrigger>
            <CollapsibleContent>
              {graphLoading ? (
                <div className="flex items-center gap-2 py-3 justify-center">
                  <Loader2 className="w-3 h-3 animate-spin text-muted-foreground" />
                  <span className="text-[10px] text-muted-foreground">Building graph...</span>
                </div>
              ) : graph ? (
                <div className="mt-2 space-y-3">
                  {/* Clusters */}
                  {clusters.length > 0 && (
                    <div className="space-y-1.5">
                      <p className="text-[10px] font-semibold text-muted-foreground uppercase">Clusters</p>
                      {clusters.slice(0, 5).map((cluster, ci) => (
                        <div key={ci} className="p-2 rounded-lg border border-border/30 bg-background/50 space-y-1.5">
                          <div className="flex flex-wrap gap-1">
                            {cluster.slice(0, 6).map(node => (
                              <button
                                key={node.concept}
                                onClick={() => setSelectedConcept(selectedConcept === node.concept ? null : node.concept)}
                                className={cn(
                                  'text-[9px] px-1.5 py-0.5 rounded-full border transition-all',
                                  selectedConcept === node.concept
                                    ? 'bg-primary/10 border-primary/30 text-primary'
                                    : 'border-border/50 hover:border-primary/20 hover:bg-accent/30'
                                )}
                              >
                                {node.concept} <span className="text-muted-foreground/60">({node.frequency})</span>
                              </button>
                            ))}
                            {cluster.length > 6 && (
                              <span className="text-[9px] text-muted-foreground px-1">+{cluster.length - 6}</span>
                            )}
                          </div>
                          <Button
                            size="sm" variant="ghost"
                            className="h-5 text-[9px] w-full hover:bg-primary/5"
                            disabled={generatingCluster}
                            onClick={() => handleGenerateFromCluster(cluster)}
                          >
                            <Play className="w-2.5 h-2.5 mr-1" />
                            Generate from cluster
                          </Button>
                        </div>
                      ))}
                    </div>
                  )}

                  {/* Related concepts for selected */}
                  {selectedConcept && relatedConcepts.length > 0 && (
                    <div className="space-y-1">
                      <p className="text-[10px] font-semibold text-muted-foreground uppercase">
                        Related to "{selectedConcept}"
                      </p>
                      <div className="flex flex-wrap gap-1">
                        {relatedConcepts.map(node => (
                          <Badge key={node.concept} variant="secondary" className="text-[9px] h-4 px-1.5 rounded-full">
                            {node.concept} ({node.frequency})
                          </Badge>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Uncovered concepts */}
                  {uncovered.length > 0 && (
                    <div className="space-y-1">
                      <p className="text-[10px] font-semibold text-muted-foreground uppercase">Uncovered Concepts</p>
                      <div className="flex flex-wrap gap-1">
                        {uncovered.slice(0, 10).map(node => (
                          <button
                            key={node.concept}
                            className="text-[9px] px-1.5 py-0.5 rounded-full border border-status-flagged/30 text-status-flagged hover:bg-status-flagged/5 transition-colors"
                            disabled={generatingCluster}
                            onClick={() => handleGenerateFromCluster([node])}
                          >
                            {node.concept}
                          </button>
                        ))}
                        {uncovered.length > 10 && (
                          <span className="text-[9px] text-muted-foreground px-1">+{uncovered.length - 10} more</span>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              ) : null}
            </CollapsibleContent>
          </div>
        </Collapsible>
      )}

      {/* Similarity Results */}
      {similarityResults.length > 0 && (
        <Collapsible open={similarityOpen} onOpenChange={setSimilarityOpen}>
          <div className="p-3 border-b border-border/30">
            <CollapsibleTrigger className="flex items-center gap-1.5 w-full">
              <Fingerprint className="w-3.5 h-3.5 text-muted-foreground" />
              <span className="text-xs font-semibold">Similarity</span>
              <Badge variant="outline" className="text-[9px] h-4 px-1.5 ml-1 rounded-full">{similarityResults.length}</Badge>
              <ChevronDown className={cn('w-3 h-3 ml-auto text-muted-foreground transition-transform', similarityOpen && 'rotate-180')} />
              <Button size="sm" variant="ghost" className="h-5 w-5 p-0" onClick={(e) => { e.stopPropagation(); setSimilarityResults([]); }}>
                <X className="w-2.5 h-2.5" />
              </Button>
            </CollapsibleTrigger>
            <CollapsibleContent>
              <div className="mt-2 space-y-1.5">
                {displayedSimilarity.map(r => (
                  <div key={r.matchId} className="p-2 rounded-lg border border-border/30 bg-background/50 space-y-1 hover:shadow-sm transition-shadow">
                    <div className="flex items-center gap-1.5">
                      <span className="text-[10px] font-medium truncate flex-1">{r.matchTitle}</span>
                      <Badge variant="secondary" className="text-[9px] h-4 px-1.5 rounded-full">{r.matchType}</Badge>
                      <span className={cn(
                        'text-[10px] font-bold',
                        r.similarity >= 0.85 ? 'text-destructive' : r.similarity >= 0.70 ? 'text-status-flagged' : 'text-muted-foreground'
                      )}>
                        {Math.round(r.similarity * 100)}%
                      </span>
                    </div>
                    {r.overlappingSegments[0] && (
                      <p className="text-[9px] text-muted-foreground truncate italic">"{r.overlappingSegments[0]}"</p>
                    )}
                  </div>
                ))}
                {similarityResults.length > 10 && !showAllSimilarity && (
                  <Button size="sm" variant="ghost" className="w-full h-6 text-[10px] rounded-lg" onClick={() => setShowAllSimilarity(true)}>
                    Show all {similarityResults.length} results
                  </Button>
                )}
              </div>
            </CollapsibleContent>
          </div>
        </Collapsible>
      )}

      {/* AI Job History */}
      {aiJobs.length > 0 && (
        <Collapsible open={jobHistoryOpen} onOpenChange={setJobHistoryOpen}>
          <div className="p-3 border-b border-border/30">
            <CollapsibleTrigger className="flex items-center gap-1.5 w-full">
              <Sparkles className="w-3.5 h-3.5 text-muted-foreground" />
              <span className="text-xs font-semibold">AI Job History</span>
              <Badge variant="outline" className="text-[9px] h-4 px-1.5 ml-1 rounded-full">{aiJobs.length}</Badge>
              <ChevronDown className={cn('w-3 h-3 ml-auto text-muted-foreground transition-transform', jobHistoryOpen && 'rotate-180')} />
            </CollapsibleTrigger>
            <CollapsibleContent>
              <div className="mt-2 space-y-1">
                {aiJobs.slice(0, 15).map(job => (
                  <div key={job.id} className="flex items-center gap-2 px-2 py-1.5 rounded-lg text-[10px] hover:bg-accent/30 transition-colors">
                    {job.status === 'completed' && <CheckCircle className="w-3 h-3 text-status-complete flex-shrink-0" />}
                    {job.status === 'failed' && <X className="w-3 h-3 text-destructive flex-shrink-0" />}
                    {(job.status === 'running' || job.status === 'pending') && <Loader2 className="w-3 h-3 text-primary animate-spin flex-shrink-0" />}
                    <span className="truncate capitalize">{job.task_type.replace(/_/g, ' ')}</span>
                    <span className="text-muted-foreground/50 ml-auto flex-shrink-0">
                      {job.tokens_used ? `${job.tokens_used}t` : ''}
                    </span>
                    <span className="text-muted-foreground/40 flex-shrink-0">{formatRelativeTime(job.created_at)}</span>
                  </div>
                ))}
              </div>
            </CollapsibleContent>
          </div>
        </Collapsible>
      )}

      {/* Version History */}
      <div className="p-3">
        <div className="flex items-center gap-1.5 mb-2">
          <History className="w-3.5 h-3.5 text-muted-foreground" />
          <span className="text-xs font-semibold">Version History</span>
          {versions.length > 200 && (
            <Badge variant="outline" className="text-[9px] h-4 ml-auto rounded-full">
              <AlertTriangle className="w-2 h-2 mr-0.5" /> {versions.length}
            </Badge>
          )}
        </div>
        <div className="space-y-1">
          {versions.length === 0 ? (
            <p className="text-[10px] text-muted-foreground text-center py-3">No versions yet</p>
          ) : (
            versions.map(v => (
              <div
                key={v.id}
                className={cn(
                  'flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-xs cursor-pointer transition-all duration-150',
                  previewVersion?.id === v.id
                    ? 'bg-primary/10 border border-primary/20 shadow-sm'
                    : 'hover:bg-accent/50 border border-transparent'
                )}
                onClick={() => setPreviewVersion(previewVersion?.id === v.id ? null : v)}
              >
                <div className={cn(
                  'w-2 h-2 rounded-full flex-shrink-0',
                  v.created_by === 'ai' ? 'bg-primary' : 'bg-muted-foreground/30'
                )} />
                <span className="font-mono text-[10px] text-muted-foreground">v{v.version_number}</span>
                <Badge variant={v.created_by === 'ai' ? 'default' : 'secondary'} className="text-[9px] h-4 px-1.5 rounded-full">
                  {v.created_by}
                </Badge>
                <span className="text-[10px] text-muted-foreground ml-auto">{formatRelativeTime(v.created_at)}</span>
                {previewVersion?.id === v.id && (
                  <Button size="sm" variant="ghost" className="h-5 w-5 p-0" onClick={e => { e.stopPropagation(); restoreVersion(v); }}>
                    <RotateCcw className="w-2.5 h-2.5" />
                  </Button>
                )}
              </div>
            ))
          )}
        </div>
      </div>
    </ScrollArea>
  );
}
