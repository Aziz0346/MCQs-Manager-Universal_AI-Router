import React from 'react';
import { Plus, Search, Upload, ClipboardPaste, FileText, Sparkles, Loader2, CheckCircle, X as XIcon, Brain } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Skeleton } from '@/components/ui/skeleton';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { cn } from '@/lib/utils';
import { ARTIFACT_TYPES, formatRelativeTime } from './useStudioState';
import type { ContentArtifact, AIJob } from '@/lib/types';

interface StudioNavigatorProps {
  loading: boolean;
  searchQuery: string;
  setSearchQuery: (q: string) => void;
  groupedArtifacts: Record<string, ContentArtifact[]>;
  filteredArtifacts: ContentArtifact[];
  selectedId: string | null;
  setSelectedId: (id: string) => void;
  onNew: () => void;
  onImport: () => void;
  onPaste: () => void;
  onDrop: (e: React.DragEvent) => void;
  extractedConcepts: string[];
  aiJobs: AIJob[];
}

export function StudioNavigator({
  loading, searchQuery, setSearchQuery, groupedArtifacts, filteredArtifacts,
  selectedId, setSelectedId, onNew, onImport, onPaste, onDrop, extractedConcepts, aiJobs,
}: StudioNavigatorProps) {
  const [conceptsOpen, setConceptsOpen] = React.useState(true);
  const [jobsOpen, setJobsOpen] = React.useState(false);

  return (
    <div className="flex flex-col h-full studio-glass">
      {/* Header */}
      <div className="p-3 space-y-2.5 border-b border-border/30">
        <div className="flex items-center gap-1.5">
          <TooltipProvider>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button size="sm" variant="outline" className="flex-1 h-8 text-xs rounded-lg hover:shadow-sm transition-shadow" onClick={onNew}>
                  <Plus className="w-3.5 h-3.5 mr-1" /> New
                </Button>
              </TooltipTrigger>
              <TooltipContent>Create new artifact</TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button size="sm" variant="ghost" className="h-8 w-8 p-0 rounded-lg" onClick={onImport}>
                  <Upload className="w-3.5 h-3.5" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>Import file</TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button size="sm" variant="ghost" className="h-8 w-8 p-0 rounded-lg" onClick={onPaste}>
                  <ClipboardPaste className="w-3.5 h-3.5" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>Paste from clipboard</TooltipContent>
            </Tooltip>
          </TooltipProvider>
        </div>
        <div className="relative">
          <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-muted-foreground" />
          <Input
            value={searchQuery}
            onChange={e => setSearchQuery(e.target.value)}
            placeholder="Search artifacts..."
            className="h-8 text-xs pl-8 rounded-lg bg-background/50 border-border/50 focus:border-primary/30"
          />
        </div>
      </div>

      {/* Artifact List */}
      <ScrollArea className="flex-1" onDrop={onDrop} onDragOver={e => e.preventDefault()}>
        <div className="px-2 pb-2 space-y-3">
          {loading ? (
            <div className="space-y-2 px-2 pt-2">
              {[1, 2, 3].map(i => (
                <div key={i} className="space-y-1.5">
                  <Skeleton className="h-3 w-16" />
                  <Skeleton className="h-10 w-full rounded-lg" />
                </div>
              ))}
            </div>
          ) : (
            <>
              {ARTIFACT_TYPES.map(({ value, label }) => {
                const items = groupedArtifacts[value] || [];
                if (items.length === 0) return null;
                return (
                  <div key={value}>
                    <p className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider px-2 mb-1.5 mt-2">{label}</p>
                    <div className="space-y-0.5">
                      {items.map(a => (
                        <button
                          key={a.id}
                          onClick={() => setSelectedId(a.id)}
                          className={cn(
                            'w-full text-left px-3 py-2 text-xs transition-all duration-150 rounded-lg mb-0.5',
                            selectedId === a.id
                              ? 'bg-primary/10 text-primary border border-primary/30 ring-1 ring-primary/20'
                              : 'hover:bg-accent/60 border border-transparent'
                          )}
                        >
                          <p className="font-medium truncate">{a.title}</p>
                          <p className="text-[10px] text-muted-foreground mt-0.5">{formatRelativeTime(a.updated_at)}</p>
                        </button>
                      ))}
                    </div>
                  </div>
                );
              })}
              {filteredArtifacts.length === 0 && (
                <div className="text-center py-8 space-y-2">
                  <FileText className="w-8 h-8 text-muted-foreground/30 mx-auto" />
                  <p className="text-xs text-muted-foreground">No artifacts yet</p>
                  <p className="text-[10px] text-muted-foreground/70">Create one or import a file</p>
                </div>
              )}
            </>
          )}
        </div>
      </ScrollArea>

      {/* Concept Map */}
      {extractedConcepts.length > 0 && (
        <Collapsible open={conceptsOpen} onOpenChange={setConceptsOpen}>
          <div className="border-t border-border/30">
            <CollapsibleTrigger className="flex items-center gap-1.5 w-full px-3 py-2">
              <Brain className="w-3.5 h-3.5 text-primary/70" />
              <span className="text-[10px] font-semibold uppercase tracking-wider">Concepts</span>
              <Badge variant="outline" className="text-[9px] h-4 px-1.5 ml-auto rounded-full">{extractedConcepts.length}</Badge>
            </CollapsibleTrigger>
            <CollapsibleContent>
              <div className="px-3 pb-3 flex flex-wrap gap-1">
                {extractedConcepts.slice(0, 12).map(c => (
                  <Badge key={c} variant="secondary" className="text-[9px] px-1.5 py-0.5 rounded-md cursor-default capitalize">
                    {c}
                  </Badge>
                ))}
              </div>
            </CollapsibleContent>
          </div>
        </Collapsible>
      )}

      {/* Recent AI Jobs */}
      {aiJobs.length > 0 && (
        <Collapsible open={jobsOpen} onOpenChange={setJobsOpen}>
          <div className="border-t border-border/30">
            <CollapsibleTrigger className="flex items-center gap-1.5 w-full px-3 py-2">
              <Sparkles className="w-3.5 h-3.5 text-primary/70" />
              <span className="text-[10px] font-semibold uppercase tracking-wider">Recent AI Jobs</span>
              <Badge variant="outline" className="text-[9px] h-4 px-1.5 ml-auto rounded-full">{aiJobs.length}</Badge>
            </CollapsibleTrigger>
            <CollapsibleContent>
              <div className="px-3 pb-3 space-y-1">
                {aiJobs.slice(0, 10).map(job => (
                  <div key={job.id} className="flex items-center gap-2 text-[10px] py-1">
                    {job.status === 'completed' && <CheckCircle className="w-3 h-3 text-status-complete flex-shrink-0" />}
                    {job.status === 'failed' && <XIcon className="w-3 h-3 text-destructive flex-shrink-0" />}
                    {(job.status === 'running' || job.status === 'pending') && <Loader2 className="w-3 h-3 text-primary animate-spin flex-shrink-0" />}
                    <span className="truncate text-muted-foreground">{job.task_type.replace(/_/g, ' ')}</span>
                    {job.tokens_used ? (
                      <span className="text-muted-foreground/60 ml-auto flex-shrink-0">{job.tokens_used}t</span>
                    ) : null}
                  </div>
                ))}
              </div>
            </CollapsibleContent>
          </div>
        </Collapsible>
      )}
    </div>
  );
}
