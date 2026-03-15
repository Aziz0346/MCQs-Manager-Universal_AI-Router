import React from 'react';
import { ResizablePanelGroup, ResizablePanel, ResizableHandle } from '@/components/ui/resizable';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import { Sparkles, Fingerprint, Keyboard, ChevronLeft, ChevronRight } from 'lucide-react';
import { cn } from '@/lib/utils';
import { useStudioState, ARTIFACT_TYPES } from '@/components/studio/useStudioState';
import { StudioNavigator } from '@/components/studio/StudioNavigator';
import { StudioEditor } from '@/components/studio/StudioEditor';
import { StudioIntelligencePanel } from '@/components/studio/StudioIntelligencePanel';
import type { ContentArtifactType } from '@/lib/types';

export default function KnowledgeStudio() {
  const state = useStudioState();
  const [leftCollapsed, setLeftCollapsed] = React.useState(false);
  const [rightCollapsed, setRightCollapsed] = React.useState(false);

  return (
    <div className={cn(
      'flex h-full -m-6 overflow-hidden bg-background absolute inset-0 sm:relative sm:inset-auto studio-workspace',
      state.isFullscreen && 'fixed inset-0 z-50 m-0 bg-background'
    )}>
      <ResizablePanelGroup direction="horizontal" className="h-full">
        {/* Left Panel */}
        {!leftCollapsed && (
          <>
            <ResizablePanel defaultSize={18} minSize={14} maxSize={28} className="min-w-0">
              <StudioNavigator
                loading={state.loading}
                searchQuery={state.searchQuery}
                setSearchQuery={state.setSearchQuery}
                groupedArtifacts={state.groupedArtifacts}
                filteredArtifacts={state.filteredArtifacts}
                selectedId={state.selectedId}
                setSelectedId={state.setSelectedId}
                onNew={() => state.setShowNewDialog(true)}
                onImport={() => state.fileInputRef.current?.click()}
                onPaste={state.handlePaste}
                onDrop={state.handleDrop}
                extractedConcepts={state.extractedConcepts}
                aiJobs={state.aiJobs}
              />
            </ResizablePanel>
            <ResizableHandle withHandle />
          </>
        )}

        {/* Left collapse toggle */}
        <div className="flex items-center">
          <button
            onClick={() => setLeftCollapsed(!leftCollapsed)}
            className="w-5 flex items-center justify-center hover:bg-accent/50 transition-colors h-full"
            aria-label={leftCollapsed ? 'Expand left panel' : 'Collapse left panel'}
          >
            {leftCollapsed ? <ChevronRight className="w-3 h-3" /> : <ChevronLeft className="w-3 h-3" />}
          </button>
        </div>

        {/* Center Panel */}
        <ResizablePanel defaultSize={leftCollapsed && rightCollapsed ? 90 : 56} minSize={35}>
          <StudioEditor
            hasSelection={!!state.selectedId && !!state.selected}
            hasProviders={state.hasProviders}
            editorTitle={state.editorTitle}
            editorType={state.editorType}
            onTitleChange={state.handleTitleChange}
            onTypeChange={(v) => { state.setEditorType(v); }}
            editorContent={state.editorContent}
            onContentChange={state.handleContentChange}
            textareaRef={state.textareaRef}
            viewMode={state.viewMode}
            setViewMode={state.setViewMode}
            isFullscreen={state.isFullscreen}
            setIsFullscreen={state.setIsFullscreen}
            saveState={state.saveState}
            onSave={state.handleSave}
            insertMarkdown={state.insertMarkdown}
            stripQuestionReferences={state.stripQuestionReferences}
            previewVersion={state.previewVersion}
            renderedHtml={state.renderedHtml}
            wordCount={state.wordCount}
            charCount={state.charCount}
            readingTime={state.readingTime}
            aiLoading={state.aiLoading}
            aiDiff={state.aiDiff}
            setAiDiff={() => state.setAiDiff(null)}
            applyDiff={state.applyDiff}
            onAIAction={state.handleAIAction}
            onCopy={state.handleCopyContent}
            onShowShortcuts={() => state.setShowShortcuts(true)}
            onShowNew={() => state.setShowNewDialog(true)}
            typewriterMode={state.typewriterMode}
            setTypewriterMode={state.setTypewriterMode}
          />
        </ResizablePanel>

        {/* Right collapse toggle */}
        <div className="flex items-center">
          <button
            onClick={() => setRightCollapsed(!rightCollapsed)}
            className="w-5 flex items-center justify-center hover:bg-accent/50 transition-colors h-full"
            aria-label={rightCollapsed ? 'Expand right panel' : 'Collapse right panel'}
          >
            {rightCollapsed ? <ChevronLeft className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
          </button>
        </div>

        {/* Right Panel */}
        {!rightCollapsed && (
          <>
            <ResizableHandle withHandle />
            <ResizablePanel defaultSize={22} minSize={16} maxSize={32} className="min-w-0">
              <div className="h-full studio-glass border-l border-border/50">
              <StudioIntelligencePanel
                  datasetId={state.activeDataset?.id}
                  selectedId={state.selectedId}
                  editorContent={state.editorContent}
                  hasProviders={state.hasProviders}
                  aiLoading={state.aiLoading}
                  onAIAction={state.handleAIAction}
                  feedbackJob={state.feedbackJob}
                  setFeedbackJob={() => state.setFeedbackJob(null)}
                  feedbackRating={state.feedbackRating}
                  setFeedbackRating={state.setFeedbackRating}
                  feedbackEdited={state.feedbackEdited}
                  setFeedbackEdited={state.setFeedbackEdited}
                  submitFeedback={state.submitFeedback}
                  contentDensity={state.contentDensity}
                  similarityResults={state.similarityResults}
                  setSimilarityResults={state.setSimilarityResults}
                  similarityLoading={state.similarityLoading}
                  showSimilarityConfirm={state.showSimilarityConfirm}
                  setShowSimilarityConfirm={state.setShowSimilarityConfirm}
                  showAllSimilarity={state.showAllSimilarity}
                  setShowAllSimilarity={state.setShowAllSimilarity}
                  displayedSimilarity={state.displayedSimilarity}
                  versions={state.versions}
                  previewVersion={state.previewVersion}
                  setPreviewVersion={state.setPreviewVersion}
                  restoreVersion={state.restoreVersion}
                  aiJobs={state.aiJobs}
                />
              </div>
            </ResizablePanel>
          </>
        )}
      </ResizablePanelGroup>

      {/* Hidden file input */}
      <input ref={state.fileInputRef} type="file" accept=".md,.txt,.html,.htm" multiple className="hidden"
        onChange={e => state.handleFileImport(e.target.files)} />

      {/* ── DIALOGS ── */}

      {/* New Artifact */}
      <Dialog open={state.showNewDialog} onOpenChange={state.setShowNewDialog}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>New Artifact</DialogTitle>
            <DialogDescription>Create a new content artifact.</DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <Input
              value={state.newTitle}
              onChange={e => state.setNewTitle(e.target.value)}
              placeholder="Title"
              className="h-8 text-sm rounded-lg"
              onKeyDown={e => e.key === 'Enter' && state.handleCreate()}
              autoFocus
            />
            <Select value={state.newType} onValueChange={v => state.setNewType(v as ContentArtifactType)}>
              <SelectTrigger className="h-8 text-sm rounded-lg"><SelectValue /></SelectTrigger>
              <SelectContent>
                {ARTIFACT_TYPES.map(t => (
                  <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="outline" onClick={() => state.setShowNewDialog(false)}>Cancel</Button>
            <Button type="button" onClick={state.handleCreate} disabled={!state.newTitle.trim()}>Create</Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* Token Confirm */}
      <Dialog open={!!state.showTokenConfirm} onOpenChange={() => state.setShowTokenConfirm(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Sparkles className="w-5 h-5 text-primary" />
              Confirm AI Action
            </DialogTitle>
            <DialogDescription>
              This will use approximately <strong>{state.showTokenConfirm?.tokens.toLocaleString()}</strong> tokens.
            </DialogDescription>
          </DialogHeader>
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="outline" onClick={() => state.setShowTokenConfirm(null)}>Cancel</Button>
            <Button type="button" onClick={state.executeAIAction}>Proceed</Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* MCQ Count */}
      <Dialog open={state.showMcqDialog} onOpenChange={state.setShowMcqDialog}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Generate MCQs</DialogTitle>
            <DialogDescription>How many MCQs should the AI generate?</DialogDescription>
          </DialogHeader>
          <div className="space-y-3 pt-2">
            <Input
              type="number" min={1} max={50}
              value={state.targetMcqCount}
              onChange={e => state.setTargetMcqCount(Number(e.target.value) || 5)}
              className="h-10 text-sm rounded-lg" autoFocus
              onKeyDown={e => e.key === 'Enter' && state.confirmMcqConfig()}
            />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="outline" onClick={() => state.setShowMcqDialog(false)}>Cancel</Button>
            <Button type="button" onClick={state.confirmMcqConfig}>Next</Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* Similarity Confirm */}
      <Dialog open={state.showSimilarityConfirm} onOpenChange={state.setShowSimilarityConfirm}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Fingerprint className="w-5 h-5 text-primary" />
              Check Similarity
            </DialogTitle>
            <DialogDescription>
              Scan against all artifacts and question stems. Local analysis — no AI tokens consumed.
            </DialogDescription>
          </DialogHeader>
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="outline" onClick={() => state.setShowSimilarityConfirm(false)}>Cancel</Button>
            <Button type="button" onClick={state.executeSimilarityScan}>Proceed</Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* Shortcuts */}
      <Dialog open={state.showShortcuts} onOpenChange={state.setShowShortcuts}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Keyboard className="w-5 h-5 text-primary" />
              Keyboard Shortcuts
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-2.5 text-sm">
            {[
              { keys: 'Ctrl + S', action: 'Save artifact' },
              { keys: 'Ctrl + Enter', action: 'Run AI (Improve Clarity)' },
              { keys: 'Ctrl + Shift + F', action: 'Check similarity' },
              { keys: '/', action: 'Open AI command palette' },
            ].map(s => (
              <div key={s.keys} className="flex items-center justify-between">
                <span className="text-muted-foreground">{s.action}</span>
                <kbd className="px-2 py-0.5 text-xs font-mono bg-muted rounded-md border">{s.keys}</kbd>
              </div>
            ))}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
