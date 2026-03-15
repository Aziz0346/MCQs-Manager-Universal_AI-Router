import React, { useState, useEffect } from 'react';
import { Command } from 'cmdk';
import { useNavigate } from 'react-router-dom';
import { useDataset } from '@/contexts/DatasetContext';
import {
  Search, Calculator, Calendar, CreditCard, Settings, User, Smile,
  LayoutDashboard, Upload, BookOpen, Shield, ClipboardList, BookText, Download,
  FolderDot
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { Dialog, DialogContent } from '@/components/ui/dialog';

export function CommandPalette() {
  const [open, setOpen] = useState(false);
  const navigate = useNavigate();
  const { datasets, setActiveDatasetId } = useDataset();

  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (e.key === 'k' && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        setOpen((open) => !open);
      }
    };

    document.addEventListener('keydown', down);
    return () => document.removeEventListener('keydown', down);
  }, []);

  const runCommand = (command: () => void) => {
    setOpen(false);
    command();
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="p-0 overflow-hidden shadow-2xl border-border/50 bg-background/95 backdrop-blur-xl sm:rounded-xl sm:max-w-[600px] gap-0">
        <Command
          className="w-full bg-transparent mx-auto flex h-full flex-col overflow-hidden rounded-md text-popover-foreground"
        >
          <div className="flex items-center border-b border-border/40 px-3 hover:bg-muted/20 transition-colors">
            <Search className="mr-3 h-5 w-5 shrink-0 text-muted-foreground" />
            <Command.Input
              className="flex h-12 w-full rounded-md bg-transparent py-3 text-sm outline-none placeholder:text-muted-foreground disabled:cursor-not-allowed disabled:opacity-50"
              placeholder="Type a command or search..."
            />
          </div>
          <Command.List className="max-h-[300px] overflow-y-auto overflow-x-hidden p-2 scrollbar-thin">
            <Command.Empty className="py-6 text-center text-sm text-muted-foreground">
              No results found.
            </Command.Empty>
            
            <Command.Group heading="Navigation" className="text-xs font-semibold text-muted-foreground px-2 py-1.5 [&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1.5 [&_[cmdk-group-heading]]:text-xs [&_[cmdk-group-heading]]:font-semibold [&_[cmdk-group-heading]]:text-muted-foreground">
              {[
                { label: 'Dashboard', path: '/', icon: LayoutDashboard },
                { label: 'Import Center', path: '/import', icon: Upload },
                { label: 'Question Bank', path: '/questions', icon: BookOpen },
                { label: 'Integrity Center', path: '/integrity', icon: Shield },
                { label: 'Exam Builder', path: '/exam-builder', icon: ClipboardList },
                { label: 'Knowledge Studio', path: '/studio', icon: BookText },
                { label: 'Export Center', path: '/export', icon: Download },
                { label: 'Settings', path: '/settings', icon: Settings },
              ].map((item) => (
                <Command.Item
                  key={item.path}
                  onSelect={() => runCommand(() => navigate(item.path))}
                  className="relative flex cursor-pointer select-none items-center rounded-lg px-2 py-2.5 text-sm outline-none aria-selected:bg-accent aria-selected:text-accent-foreground data-[disabled=true]:pointer-events-none data-[disabled=true]:opacity-50 hover:bg-accent/50 transition-colors my-0.5"
                >
                  <item.icon className="mr-2.5 h-4 w-4 text-muted-foreground" />
                  <span>{item.label}</span>
                </Command.Item>
              ))}
            </Command.Group>

            <Command.Separator className="h-px bg-border/40 my-1" />

            <Command.Group heading="Switch Dataset" className="text-xs font-semibold text-muted-foreground px-2 py-1.5 [&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1.5 [&_[cmdk-group-heading]]:text-xs [&_[cmdk-group-heading]]:font-semibold [&_[cmdk-group-heading]]:text-muted-foreground">
              {datasets.map((dataset) => (
                <Command.Item
                  key={dataset.id}
                  onSelect={() => runCommand(() => {
                    setActiveDatasetId(dataset.id);
                    navigate('/'); // optionally go to dashboard
                  })}
                  className="relative flex cursor-pointer select-none items-center rounded-lg px-2 py-2.5 text-sm outline-none aria-selected:bg-accent aria-selected:text-accent-foreground data-[disabled=true]:pointer-events-none data-[disabled=true]:opacity-50 hover:bg-accent/50 transition-colors my-0.5"
                >
                  <FolderDot className="mr-2.5 h-4 w-4 text-primary/70" />
                  <span>{dataset.name}</span>
                  <span className="ml-auto text-xs text-muted-foreground/60 font-mono">
                    {dataset.summary?.total_questions || 0} Qs
                  </span>
                </Command.Item>
              ))}
            </Command.Group>

          </Command.List>
        </Command>
      </DialogContent>
    </Dialog>
  );
}
