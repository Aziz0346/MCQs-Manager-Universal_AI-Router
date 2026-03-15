import React, { useState, useEffect, useRef } from 'react';
import {
  PenTool, Lightbulb, HelpCircle, Tags, GraduationCap, AlignJustify,
  BookOpen, FileText, Fingerprint, Zap, CheckCircle,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import type { AITaskType } from '@/lib/types';

interface Command {
  id: string;
  label: string;
  description: string;
  taskType: AITaskType;
  icon: React.ReactNode;
}

const COMMANDS: Command[] = [
  { id: 'mcqs', label: '/mcqs', description: 'Generate MCQs from content', taskType: 'generate_mcqs', icon: <HelpCircle className="w-4 h-4" /> },
  { id: 'expand', label: '/expand', description: 'Elaborate on content', taskType: 'expand', icon: <PenTool className="w-4 h-4" /> },
  { id: 'simplify', label: '/simplify', description: 'Simplify for understanding', taskType: 'simplify', icon: <Lightbulb className="w-4 h-4" /> },
  { id: 'academic', label: '/academic', description: 'Rewrite in academic style', taskType: 'rewrite_academic', icon: <GraduationCap className="w-4 h-4" /> },
  { id: 'clarity', label: '/clarity', description: 'Improve readability', taskType: 'improve_clarity', icon: <Zap className="w-4 h-4" /> },
  { id: 'summarize', label: '/summarize', description: 'Extract main points', taskType: 'summarize', icon: <AlignJustify className="w-4 h-4" /> },
  { id: 'notes', label: '/notes', description: 'Convert to study notes', taskType: 'to_notes', icon: <FileText className="w-4 h-4" /> },
  { id: 'blog', label: '/blog', description: 'Convert to blog post', taskType: 'to_blog', icon: <BookOpen className="w-4 h-4" /> },
  { id: 'concepts', label: '/concepts', description: 'Extract key concepts', taskType: 'extract_keywords', icon: <Tags className="w-4 h-4" /> },
  { id: 'grammar', label: '/grammar', description: 'Fix errors and typos', taskType: 'fix_grammar', icon: <CheckCircle className="w-4 h-4" /> },
];

interface StudioCommandPaletteProps {
  editorContent: string;
  textareaRef: React.RefObject<HTMLTextAreaElement | null>;
  onAIAction: (taskType: AITaskType, selectedText?: string) => void;
}

export function StudioCommandPalette({ editorContent, textareaRef, onAIAction }: StudioCommandPaletteProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [position, setPosition] = useState({ top: 0, left: 0 });
  const paletteRef = useRef<HTMLDivElement>(null);

  const filtered = query
    ? COMMANDS.filter(c => c.label.includes(query.toLowerCase()) || c.description.toLowerCase().includes(query.toLowerCase()))
    : COMMANDS;

  useEffect(() => {
    const textarea = textareaRef.current;
    if (!textarea) return;

    const handleInput = (e: Event) => {
      const target = e.target as HTMLTextAreaElement;
      const cursorPos = target.selectionStart;
      const textBeforeCursor = target.value.substring(0, cursorPos);

      // Check if slash was just typed at start of line or after whitespace
      const lineStart = textBeforeCursor.lastIndexOf('\n') + 1;
      const currentLine = textBeforeCursor.substring(lineStart);

      if (currentLine.startsWith('/') && !currentLine.includes(' ')) {
        setQuery(currentLine);
        setOpen(true);
        setSelectedIndex(0);

        // Position below cursor
        const rect = textarea.getBoundingClientRect();
        const lineHeight = 24;
        const lines = textBeforeCursor.split('\n').length;
        setPosition({
          top: rect.top + Math.min(lines * lineHeight, rect.height - 100),
          left: rect.left + 24,
        });
      } else {
        setOpen(false);
      }
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (!open) return;
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setSelectedIndex(i => Math.min(i + 1, filtered.length - 1));
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setSelectedIndex(i => Math.max(i - 1, 0));
      } else if (e.key === 'Enter' && open) {
        e.preventDefault();
        const cmd = filtered[selectedIndex];
        if (cmd) {
          // Remove the slash command text from the editor
          const cursorPos = textarea.selectionStart;
          const textBeforeCursor = textarea.value.substring(0, cursorPos);
          const lineStart = textBeforeCursor.lastIndexOf('\n') + 1;
          const newText = textarea.value.substring(0, lineStart) + textarea.value.substring(cursorPos);
          
          // Update content through a synthetic event
          const nativeInputValueSetter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')?.set;
          nativeInputValueSetter?.call(textarea, newText);
          textarea.dispatchEvent(new Event('input', { bubbles: true }));
          
          onAIAction(cmd.taskType);
          setOpen(false);
        }
      } else if (e.key === 'Escape') {
        setOpen(false);
      }
    };

    textarea.addEventListener('input', handleInput);
    textarea.addEventListener('keydown', handleKeyDown);
    return () => {
      textarea.removeEventListener('input', handleInput);
      textarea.removeEventListener('keydown', handleKeyDown);
    };
  }, [textareaRef, open, filtered, selectedIndex, onAIAction]);

  if (!open || filtered.length === 0) return null;

  return (
    <div
      ref={paletteRef}
      className="fixed z-50 w-64 rounded-xl border border-border bg-popover shadow-lg backdrop-blur-sm overflow-hidden animate-in fade-in-0 slide-in-from-top-2 duration-150"
      style={{ top: `${position.top}px`, left: `${position.left}px` }}
    >
      <div className="px-3 py-2 border-b border-border/50">
        <p className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider">AI Commands</p>
      </div>
      <div className="max-h-64 overflow-y-auto py-1">
        {filtered.map((cmd, i) => (
          <button
            key={cmd.id}
            className={cn(
              'w-full flex items-center gap-3 px-3 py-2 text-xs transition-colors',
              i === selectedIndex ? 'bg-primary/10 text-primary' : 'hover:bg-accent/50 text-foreground'
            )}
            onClick={() => {
              onAIAction(cmd.taskType);
              setOpen(false);
            }}
          >
            <span className="text-muted-foreground">{cmd.icon}</span>
            <div className="flex-1 text-left">
              <span className="font-mono font-medium">{cmd.label}</span>
              <p className="text-[10px] text-muted-foreground">{cmd.description}</p>
            </div>
          </button>
        ))}
      </div>
    </div>
  );
}
