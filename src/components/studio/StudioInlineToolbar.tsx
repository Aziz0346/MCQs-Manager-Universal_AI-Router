import React, { useState, useEffect, useRef, useCallback } from 'react';
import { PenTool, Lightbulb, Zap, HelpCircle, Tags, GraduationCap, AlignJustify, BookOpen, FileText } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import type { AITaskType } from '@/lib/types';

const TOOLBAR_ACTIONS: { taskType: AITaskType; label: string; icon: React.ReactNode }[] = [
  { taskType: 'rewrite_academic', label: 'Rewrite', icon: <GraduationCap className="w-3 h-3" /> },
  { taskType: 'expand', label: 'Expand', icon: <PenTool className="w-3 h-3" /> },
  { taskType: 'simplify', label: 'Simplify', icon: <Lightbulb className="w-3 h-3" /> },
  { taskType: 'generate_mcqs', label: 'MCQs', icon: <HelpCircle className="w-3 h-3" /> },
  { taskType: 'extract_keywords', label: 'Concepts', icon: <Tags className="w-3 h-3" /> },
  { taskType: 'summarize', label: 'Summary', icon: <AlignJustify className="w-3 h-3" /> },
];

interface StudioInlineToolbarProps {
  onAIAction: (taskType: AITaskType, selectedText?: string) => void;
  aiLoading: boolean;
  hasProviders: boolean;
}

export function StudioInlineToolbar({ onAIAction, aiLoading, hasProviders }: StudioInlineToolbarProps) {
  const [visible, setVisible] = useState(false);
  const [position, setPosition] = useState({ top: 0, left: 0 });
  const [selectedText, setSelectedText] = useState('');
  const toolbarRef = useRef<HTMLDivElement>(null);

  const handleSelectionChange = useCallback(() => {
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || !selection.toString().trim()) {
      // Small delay to allow click on toolbar buttons
      setTimeout(() => {
        const sel = window.getSelection();
        if (!sel || sel.isCollapsed) setVisible(false);
      }, 200);
      return;
    }

    const text = selection.toString().trim();
    if (text.length < 10) return; // Don't show for tiny selections

    setSelectedText(text);

    const range = selection.getRangeAt(0);
    const rect = range.getBoundingClientRect();

    setPosition({
      top: rect.top - 48,
      left: rect.left + rect.width / 2,
    });
    setVisible(true);
  }, []);

  useEffect(() => {
    document.addEventListener('selectionchange', handleSelectionChange);
    return () => document.removeEventListener('selectionchange', handleSelectionChange);
  }, [handleSelectionChange]);

  if (!visible || !hasProviders) return null;

  return (
    <div
      ref={toolbarRef}
      className={cn(
        "fixed z-50 flex items-center gap-0.5 px-1.5 py-1 rounded-xl",
        "bg-popover border border-border shadow-lg backdrop-blur-sm",
        "animate-in fade-in-0 zoom-in-95 duration-150"
      )}
      style={{
        top: `${position.top}px`,
        left: `${position.left}px`,
        transform: 'translateX(-50%)',
      }}
    >
      {TOOLBAR_ACTIONS.map(action => (
        <Button
          key={action.taskType}
          size="sm"
          variant="ghost"
          className="h-7 px-2 text-[10px] gap-1 hover:bg-primary/10 hover:text-primary"
          disabled={aiLoading}
          onClick={() => {
            onAIAction(action.taskType, selectedText);
            setVisible(false);
          }}
        >
          {action.icon}
          {action.label}
        </Button>
      ))}
    </div>
  );
}
