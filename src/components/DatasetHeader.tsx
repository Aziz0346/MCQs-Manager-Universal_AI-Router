import React, { useState, useEffect } from 'react';
import { useDataset } from '@/contexts/DatasetContext';
import { StorageService } from '@/services/StorageService';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { toast } from 'sonner';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription,
} from '@/components/ui/dialog';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Plus, MoreHorizontal, Pencil, Trash2, Database } from 'lucide-react';

export function DatasetHeader() {
  const { datasets, activeDataset, setActiveDatasetId, createDataset, renameDataset, deleteDataset } = useDataset();
  const [showCreate, setShowCreate] = useState(false);
  const [showRename, setShowRename] = useState(false);
  const [showDelete, setShowDelete] = useState(false);
  const [newName, setNewName] = useState('');
  const [deleteCount, setDeleteCount] = useState(0);
  const [questionCount, setQuestionCount] = useState(0);

  useEffect(() => {
    if (activeDataset) {
      StorageService.getDatasetQuestionCount(activeDataset.id).then(setQuestionCount);
    } else {
      setQuestionCount(0);
    }
  }, [activeDataset]);

  const handleCreate = async () => {
    const trimmed = newName.trim();
    if (!trimmed) return;
    try {
      await createDataset(trimmed);
      setNewName('');
      setShowCreate(false);
      toast.success(`Dataset "${trimmed}" created`);
    } catch (err) {
      console.error('Failed to create dataset:', err);
      toast.error('Failed to create dataset. Please try again.');
    }
  };

  const handleRename = async () => {
    if (activeDataset && newName.trim()) {
      await renameDataset(activeDataset.id, newName.trim());
      setNewName('');
      setShowRename(false);
    }
  };

  const handleDeleteClick = async () => {
    if (activeDataset) {
      const count = await StorageService.getDatasetQuestionCount(activeDataset.id);
      setDeleteCount(count);
      setShowDelete(true);
    }
  };

  const handleDelete = async () => {
    if (activeDataset) {
      await deleteDataset(activeDataset.id);
      setShowDelete(false);
    }
  };

  return (
    <>
      <header className="flex flex-col md:flex-row md:items-center gap-2 md:gap-3 px-3 md:px-4 py-2 md:py-0 md:h-12 border-b bg-card shrink-0">
        {/* Top row on mobile: dataset selector + actions */}
        <div className="flex items-center gap-2 min-w-0 flex-1">
          <Database className="w-4 h-4 text-muted-foreground hidden md:block shrink-0" />
          <span className="text-xs font-medium text-muted-foreground uppercase tracking-wider hidden md:block">Dataset</span>

          {datasets.length > 0 ? (
            <Select value={activeDataset?.id || ''} onValueChange={setActiveDatasetId}>
              <SelectTrigger className="flex-1 md:flex-none md:w-48 h-8 text-sm">
                <SelectValue placeholder="Select dataset" />
              </SelectTrigger>
              <SelectContent>
                {datasets.map(d => (
                  <SelectItem key={d.id} value={d.id}>{d.name}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : (
            <span className="text-sm text-muted-foreground">No datasets</span>
          )}

          <Button variant="outline" size="sm" className="h-8 gap-1.5 shrink-0" data-create-dataset onClick={() => { setNewName(''); setShowCreate(true); }}>
            <Plus className="w-3.5 h-3.5" /> <span className="hidden sm:inline">New</span>
          </Button>

          {activeDataset && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="icon" className="h-8 w-8 shrink-0">
                  <MoreHorizontal className="w-4 h-4" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start">
                <DropdownMenuItem onClick={() => { setNewName(activeDataset.name); setShowRename(true); }}>
                  <Pencil className="w-3.5 h-3.5 mr-2" /> Rename
                </DropdownMenuItem>
                <DropdownMenuItem onClick={handleDeleteClick} className="text-destructive">
                  <Trash2 className="w-3.5 h-3.5 mr-2" /> Delete
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>

        {/* Health stats row — shown below on mobile, right-aligned on desktop */}
        {activeDataset && (
          <div className="flex items-center gap-3 md:ml-auto">
            <div className="flex items-center gap-1.5">
              <div className={`w-2 h-2 rounded-full ${
                activeDataset.health_score >= 90 ? 'bg-status-complete' :
                activeDataset.health_score >= 70 ? 'bg-status-flagged' : 'bg-status-incomplete'
              }`} />
              <span className="text-xs text-muted-foreground">Health</span>
              <span className={`text-xs font-bold ${
                activeDataset.health_score >= 90 ? 'text-status-complete' :
                activeDataset.health_score >= 70 ? 'text-status-flagged' : 'text-status-incomplete'
              }`}>
                {activeDataset.health_score}%
              </span>
            </div>
            <span className="text-xs text-muted-foreground">•</span>
            <span className="text-xs text-muted-foreground">{questionCount} questions</span>
          </div>
        )}
      </header>

      {/* Create Dialog */}
      <Dialog open={showCreate} onOpenChange={setShowCreate}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Create Dataset</DialogTitle>
            <DialogDescription>Enter a name for the new dataset.</DialogDescription>
          </DialogHeader>
          <Input value={newName} onChange={e => setNewName(e.target.value)} placeholder="e.g., Anatomy Final 2025"
            onKeyDown={e => e.key === 'Enter' && handleCreate()} autoFocus />
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="outline" onClick={() => setShowCreate(false)}>Cancel</Button>
            <Button type="button" onClick={handleCreate} disabled={!newName.trim()}>Create</Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* Rename Dialog */}
      <Dialog open={showRename} onOpenChange={setShowRename}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Rename Dataset</DialogTitle>
            <DialogDescription>Enter a new name for "{activeDataset?.name}".</DialogDescription>
          </DialogHeader>
          <Input value={newName} onChange={e => setNewName(e.target.value)} placeholder="New name"
            onKeyDown={e => e.key === 'Enter' && handleRename()} autoFocus />
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="outline" onClick={() => setShowRename(false)}>Cancel</Button>
            <Button type="button" onClick={handleRename} disabled={!newName.trim()}>Rename</Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* Delete Dialog */}
      <Dialog open={showDelete} onOpenChange={setShowDelete}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete Dataset</DialogTitle>
            <DialogDescription>
              This will permanently delete "{activeDataset?.name}" and all {deleteCount} question{deleteCount !== 1 ? 's' : ''} inside it. This cannot be undone.
            </DialogDescription>
          </DialogHeader>
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="outline" onClick={() => setShowDelete(false)}>Cancel</Button>
            <Button type="button" variant="destructive" onClick={handleDelete}>Delete Dataset</Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
