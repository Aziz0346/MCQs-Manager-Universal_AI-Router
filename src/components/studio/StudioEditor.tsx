import React from 'react';
import {
  Save, Edit3, Eye, BookOpen, Maximize2, Minimize2, Copy, Keyboard, AlertTriangle,
  Eraser, Loader2, Type,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';
import { ARTIFACT_TYPES } from './useStudioState';
import { StudioInlineToolbar } from './StudioInlineToolbar';
import { StudioCommandPalette } from './StudioCommandPalette';
import type { ContentArtifactType, ContentArtifactVersion, AITaskType } from '@/lib/types';
import type { SaveState, ViewMode } from './useStudioState';
import { FileText, Plus } from 'lucide-react';

interface StudioEditorProps {
  // Selected state
  hasSelection: boolean;
  hasProviders: boolean;
  // Title / type
  editorTitle: string;
  editorType: ContentArtifactType;
  onTitleChange: (v: string) => void;
  onTypeChange: (v: ContentArtifactType) => void;
  // Content
  editorContent: string;
  onContentChange: (v: string) => void;
  textareaRef: React.RefObject<HTMLTextAreaElement | null>;
  // View
  viewMode: ViewMode;
  setViewMode: (v: ViewMode) => void;
  isFullscreen: boolean;
  setIsFullscreen: (v: boolean) => void;
  // Save
  saveState: SaveState;
  onSave: () => void;
  // Markdown
  insertMarkdown: (prefix: string, suffix: string) => void;
  stripQuestionReferences: () => void;
  // Preview
  previewVersion: ContentArtifactVersion | null;
  renderedHtml: string;
  // Stats
  wordCount: number;
  charCount: number;
  readingTime: string;
  // AI
  aiLoading: boolean;
  aiDiff: { proposed: string; taskType: AITaskType } | null;
  setAiDiff: (v: null) => void;
  applyDiff: () => void;
  onAIAction: (taskType: AITaskType, selectedText?: string) => void;
  // Copy
  onCopy: () => void;
  onShowShortcuts: () => void;
  onShowNew: () => void;
  // Typewriter
  typewriterMode: boolean;
  setTypewriterMode: (v: boolean) => void;
}

export function StudioEditor({
  hasSelection, hasProviders,
  editorTitle, editorType, onTitleChange, onTypeChange,
  editorContent, onContentChange, textareaRef,
  viewMode, setViewMode, isFullscreen, setIsFullscreen,
  saveState, onSave,
  insertMarkdown, stripQuestionReferences,
  previewVersion, renderedHtml,
  wordCount, charCount, readingTime,
  aiLoading, aiDiff, setAiDiff, applyDiff, onAIAction,
  onCopy, onShowShortcuts, onShowNew,
  typewriterMode, setTypewriterMode,
}: StudioEditorProps) {

  if (!hasSelection) {
    return (
      <div className="flex-1 flex items-center justify-center">
        <div className="text-center space-y-3 studio-card p-8">
          <div className="w-16 h-16 rounded-2xl bg-primary/5 flex items-center justify-center mx-auto studio-glow">
            <FileText className="w-8 h-8 text-primary/40" />
          </div>
          <div>
            <p className="text-sm font-medium text-foreground/80">Select or create an artifact</p>
            <p className="text-xs text-muted-foreground mt-0.5">Write notes, blogs, or articles</p>
          </div>
          <Button size="sm" variant="outline" onClick={onShowNew} className="rounded-lg">
            <Plus className="w-3.5 h-3.5 mr-1" /> New Artifact
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex-1 flex flex-col min-w-0">
      {/* No provider banner */}
      {!hasProviders && (
        <div className="flex items-center gap-2 px-4 py-2 bg-status-flagged/10 border-b border-status-flagged/20">
          <AlertTriangle className="w-4 h-4 text-status-flagged" />
          <span className="text-xs text-status-flagged font-medium">No AI providers configured — </span>
          <a href="/settings" className="text-xs text-primary underline hover:no-underline">Add API keys in Settings</a>
        </div>
      )}

      {/* Toolbar */}
      <div className="flex items-center gap-2 px-4 py-2.5 border-b border-border/50 studio-glass sticky top-0 z-10 shadow-sm">
        <Input
          value={editorTitle}
          onChange={e => onTitleChange(e.target.value)}
          className="h-8 text-sm font-semibold flex-1 border-none bg-transparent shadow-none focus-visible:ring-0 px-0"
          placeholder="Untitled"
        />
        <Select value={editorType} onValueChange={v => onTypeChange(v as ContentArtifactType)}>
          <SelectTrigger className="w-24 h-7 text-xs rounded-lg"><SelectValue /></SelectTrigger>
          <SelectContent>
            {ARTIFACT_TYPES.map(t => (
              <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>
            ))}
          </SelectContent>
        </Select>

        <div className="flex items-center gap-1 border-l border-border/30 pl-2 ml-1">
          <TooltipProvider>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button size="sm" variant="ghost" className="h-7 w-7 p-0 rounded-lg" onClick={() => {
                  if (viewMode === 'editor') setViewMode('split');
                  else if (viewMode === 'split') setViewMode('reading');
                  else setViewMode('editor');
                }}>
                  {viewMode === 'editor' && <Edit3 className="w-3.5 h-3.5" />}
                  {viewMode === 'split' && <BookOpen className="w-3.5 h-3.5" />}
                  {viewMode === 'reading' && <Eye className="w-3.5 h-3.5" />}
                </Button>
              </TooltipTrigger>
              <TooltipContent>
                {viewMode === 'editor' ? 'Split view' : viewMode === 'split' ? 'Reading mode' : 'Editor only'}
              </TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button size="sm" variant="ghost" className="h-7 w-7 p-0 rounded-lg" onClick={() => setIsFullscreen(!isFullscreen)}>
                  {isFullscreen ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
                </Button>
              </TooltipTrigger>
              <TooltipContent>Toggle fullscreen</TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button size="sm" variant={typewriterMode ? 'default' : 'ghost'} className="h-7 w-7 p-0 rounded-lg" onClick={() => setTypewriterMode(!typewriterMode)}>
                  <Type className="w-3.5 h-3.5" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>Typewriter focus mode</TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button size="sm" variant="ghost" className="h-7 w-7 p-0 rounded-lg" onClick={onCopy}>
                  <Copy className="w-3.5 h-3.5" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>Copy content</TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button size="sm" variant="ghost" className="h-7 w-7 p-0 rounded-lg" onClick={onShowShortcuts}>
                  <Keyboard className="w-3.5 h-3.5" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>Keyboard shortcuts</TooltipContent>
            </Tooltip>
          </TooltipProvider>
        </div>

        <Button size="sm" onClick={onSave} disabled={saveState === 'saved'} className="h-7 text-xs rounded-lg gap-1">
          <Save className="w-3 h-3" />
          {saveState === 'saving' ? 'Saving...' : saveState === 'unsaved' ? 'Save' : 'Saved'}
        </Button>
      </div>

      {/* Editor Area */}
      <div className="flex-1 flex min-h-0 bg-muted/10 p-4 gap-4 justify-center">
        {aiDiff ? (
          <div className="flex-1 max-w-[1200px] flex flex-col bg-card rounded-2xl shadow-soft border border-border/40 overflow-hidden">
            <div className="flex items-center gap-2 px-6 py-4 bg-primary/5 border-b border-primary/10">
              <div className="w-2 h-2 rounded-full bg-primary studio-ai-pulse" />
              <span className="text-sm font-semibold studio-gradient-text">AI Suggestion</span>
              <span className="text-xs text-muted-foreground">Review before applying</span>
              <div className="flex-1" />
              <Button size="sm" variant="outline" className="h-8 text-xs rounded-xl px-4" onClick={() => setAiDiff(null)}>Discard</Button>
              <Button size="sm" className="h-8 text-xs rounded-xl px-4" onClick={applyDiff}>Apply</Button>
            </div>
            <div className="flex-1 flex min-h-0">
              <div className="flex-1 p-6 overflow-auto border-r border-border/30 bg-background/50">
                <p className="text-xs font-semibold text-muted-foreground uppercase mb-4 tracking-wider">Current</p>
                <pre className="text-sm whitespace-pre-wrap font-mono leading-relaxed">{editorContent}</pre>
              </div>
              <div className="flex-1 p-6 overflow-auto bg-primary/[0.02]">
                <p className="text-xs font-semibold text-primary uppercase mb-4 tracking-wider">Proposed</p>
                <pre className="text-sm whitespace-pre-wrap font-mono leading-relaxed">{aiDiff.proposed}</pre>
              </div>
            </div>
          </div>
        ) : (
          <div className="w-full max-w-[720px] flex flex-col gap-4 relative">
            {/* Slash Command Palette */}
            <StudioCommandPalette
              editorContent={editorContent}
              textareaRef={textareaRef}
              onAIAction={onAIAction}
            />

            {/* Inline AI Toolbar */}
            <StudioInlineToolbar
              onAIAction={onAIAction}
              aiLoading={aiLoading}
              hasProviders={hasProviders}
            />

            {(viewMode === 'editor' || viewMode === 'split') && (
              <div className={cn(
                'flex flex-col border border-border/40 rounded-2xl shadow-soft focus-within:ring-1 focus-within:ring-primary/20 bg-card transition-shadow overflow-hidden',
                viewMode === 'split' ? 'flex-1' : 'flex-1'
              )}>
                {/* Markdown Toolbar */}
                <div className="flex items-center gap-1 p-2 border-b border-border/30 bg-muted/30">
                  <Button size="icon" variant="ghost" className="h-7 w-7 hover:bg-muted" onClick={() => insertMarkdown('**', '**')}>
                    <span className="font-bold text-xs">B</span>
                  </Button>
                  <Button size="icon" variant="ghost" className="h-7 w-7 hover:bg-muted" onClick={() => insertMarkdown('*', '*')}>
                    <span className="italic text-xs font-serif">I</span>
                  </Button>
                  <div className="w-px h-4 bg-border/50 mx-1" />
                  <Button size="icon" variant="ghost" className="h-7 w-7 hover:bg-muted" onClick={() => insertMarkdown('### ', '')}>
                    <span className="font-semibold text-[10px]">H3</span>
                  </Button>
                  <div className="w-px h-4 bg-border/50 mx-1" />
                  <Button size="icon" variant="ghost" className="h-7 w-7 hover:bg-muted" onClick={() => insertMarkdown('- ', '')}>
                    <div className="w-1 h-1 rounded-full bg-foreground" />
                  </Button>
                  <Button size="icon" variant="ghost" className="h-7 w-7 hover:bg-muted" onClick={() => insertMarkdown('1. ', '')}>
                    <span className="font-bold text-[10px]">1.</span>
                  </Button>
                  <div className="w-px h-4 bg-border/50 mx-1" />
                  <Button size="icon" variant="ghost" className="h-7 w-7 hover:bg-muted" onClick={() => insertMarkdown('> ', '')}>
                    <span className="font-serif font-bold text-xs opacity-80">"</span>
                  </Button>
                  <div className="flex-1" />
                  <TooltipProvider>
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <Button size="sm" variant="ghost" className="h-7 px-2 hover:bg-muted text-xs gap-1.5 text-muted-foreground hover:text-foreground" onClick={stripQuestionReferences}>
                          <Eraser className="w-3.5 h-3.5" />
                          Clean Q-Refs
                        </Button>
                      </TooltipTrigger>
                      <TooltipContent>Remove (Q1, Q2) references</TooltipContent>
                    </Tooltip>
                  </TooltipProvider>
                </div>
                <Textarea
                  ref={textareaRef}
                  value={previewVersion ? previewVersion.content_snapshot : editorContent}
                  onChange={e => onContentChange(e.target.value)}
                  readOnly={!!previewVersion}
                  className={cn(
                    "flex-1 resize-none border-none focus-visible:ring-0 font-mono text-sm p-6 leading-relaxed bg-transparent studio-editor-prose",
                    typewriterMode && "studio-typewriter"
                  )}
                  placeholder="Start writing in markdown... Type / for AI commands"
                />
              </div>
            )}
            {(viewMode === 'split' || viewMode === 'reading') && (
              <div className={cn(
                "border border-border/40 rounded-2xl shadow-soft bg-card overflow-auto p-8",
                viewMode === 'split' ? 'flex-1' : 'flex-1'
              )}>
                <div
                  className="prose prose-sm max-w-none dark:prose-invert text-sm leading-relaxed studio-editor-prose"
                  dangerouslySetInnerHTML={{ __html: renderedHtml }}
                />
              </div>
            )}
          </div>
        )}
      </div>

      {/* Footer */}
      <div className="flex items-center justify-between px-4 py-1.5 border-t border-border/50 studio-glass text-[10px] text-muted-foreground">
        <div className="flex items-center gap-3">
          <span>{wordCount.toLocaleString()} words</span>
          <span className="text-border">·</span>
          <span>{charCount.toLocaleString()} chars</span>
          <span className="text-border">·</span>
          <span>{readingTime}</span>
          {typewriterMode && (
            <>
              <span className="text-border">·</span>
              <span className="text-primary font-medium">Focus mode</span>
            </>
          )}
        </div>
        <div className="flex items-center gap-3">
          <span className={cn(
            'font-medium',
            saveState === 'unsaved' && 'text-status-flagged',
            saveState === 'saving' && 'text-primary',
          )}>
            {saveState === 'saved' ? '✓ Saved locally' : saveState === 'saving' ? '⏳ Saving...' : '● Unsaved'}
          </span>
          {previewVersion && (
            <>
              <span className="text-border">·</span>
              <span className="text-status-flagged font-medium">Previewing v{previewVersion.version_number}</span>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
