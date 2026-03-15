import React, { useState, useEffect } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  LayoutDashboard, Upload, BookOpen, Shield, Download, Settings,
  ChevronLeft, ChevronRight, ClipboardList, BookText, Loader2, Search,
  Menu, X, MoreHorizontal, Sprout, Radar, Workflow
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { DatasetHeader } from './DatasetHeader';
import { GlobalProgressBar } from './GlobalProgressBar';
import { useDataset } from '@/contexts/DatasetContext';
import { StorageService } from '@/services/StorageService';
import { TaskQueueService } from '@/services/TaskQueueService';
import { CommandPalette } from './CommandPalette';
import { useTranslation } from 'react-i18next';
import { useIsMobile } from '@/hooks/use-mobile';

const navItems = [
  { tKey: 'sidebar.dashboard', path: '/', icon: LayoutDashboard },
  { tKey: 'sidebar.import_center', path: '/import', icon: Upload },
  { tKey: 'sidebar.question_bank', path: '/questions', icon: BookOpen },
  { tKey: 'sidebar.integrity_center', path: '/integrity', icon: Shield },
  { tKey: 'sidebar.exam_studio', path: '/exam-builder', icon: ClipboardList },
  { tKey: 'sidebar.knowledge_studio', path: '/studio', icon: BookText },
  { tKey: 'sidebar.knowledge_harvester', path: '/harvester', icon: Sprout },
  { tKey: 'sidebar.exam_intelligence', path: '/exam-intelligence', icon: Radar },
  { tKey: 'sidebar.pipeline', path: '/pipeline', icon: Workflow },
  { tKey: 'sidebar.export_center', path: '/export', icon: Download },
  { tKey: 'sidebar.settings', path: '/settings', icon: Settings },
];

// Primary items for bottom nav (most used)
const PRIMARY_NAV_INDICES = [0, 1, 2, 4, 10]; // Dashboard, Import, Questions, Exams, Settings
const SECONDARY_NAV_INDICES = [3, 5, 6, 7, 8, 9]; // Integrity, Knowledge Studio, Harvester, Exam Intelligence, Pipeline, Export

export function AppShell({ children }: { children: React.ReactNode }) {
  const { t } = useTranslation();
  const isMobile = useIsMobile();
  const [collapsed, setCollapsed] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [questionCount, setQuestionCount] = useState(0);
  const [activeTaskCount, setActiveTaskCount] = useState(0);
  const location = useLocation();
  const navigate = useNavigate();
  const { activeDataset } = useDataset();

  useEffect(() => {
    if (!activeDataset) { setQuestionCount(0); return; }
    StorageService.getDatasetQuestionCount(activeDataset.id).then(setQuestionCount).catch(() => setQuestionCount(0));
  }, [activeDataset]);

  useEffect(() => {
    const unsub = TaskQueueService.subscribe((tasks) => {
      setActiveTaskCount(tasks.filter(t => t.status === 'pending' || t.status === 'running').length);
    });
    void TaskQueueService.startWorker();
    return unsub;
  }, []);

  // Close mobile menu on route change
  useEffect(() => {
    setMobileMenuOpen(false);
  }, [location.pathname]);

  const handleNavClick = (path: string) => {
    navigate(path);
    setMobileMenuOpen(false);
  };

  return (
    <div className="flex h-screen overflow-hidden bg-background">
      <GlobalProgressBar />
      <CommandPalette />

      {/* ── Desktop Sidebar ── */}
      <aside
        className={cn(
          'hidden md:flex flex-col transition-all duration-300 z-10 shadow-[4px_0_24px_rgba(0,0,0,0.02)]',
          'bg-sidebar text-sidebar-foreground',
          collapsed ? 'w-16' : 'w-64'
        )}
      >
        {/* Logo */}
        <div className="flex items-center gap-3 px-6 h-16">
          <div className="flex items-center justify-center w-8 h-8 rounded-lg bg-sidebar-primary text-sidebar-primary-foreground text-xs font-bold shrink-0 shadow-sm shadow-primary/20">
            M
          </div>
          {!collapsed && (
            <div className="flex flex-col">
              <span className="text-sm font-bold tracking-wide text-sidebar-accent-foreground truncate">
                MCQs Manager Pro
              </span>
              {(window as any).desktopMeta?.isDesktop && (
                <span className="text-[10px] font-medium text-sidebar-primary/80 leading-none">
                  Desktop Edition
                </span>
              )}
            </div>
          )}
        </div>

        {/* Global Search Hint */}
        {!collapsed && (
          <div className="px-5 mb-4 mt-1">
            <div className="flex items-center gap-2 w-full px-2.5 py-1.5 rounded-lg bg-sidebar-accent/50 text-sidebar-muted border border-sidebar-accent cursor-text">
              <Search className="w-3.5 h-3.5" />
              <span className="text-[11px] font-medium mr-auto">Search...</span>
              <kbd className="pointer-events-none inline-flex h-4 select-none items-center gap-1 rounded border border-sidebar-accent bg-sidebar px-1 font-mono text-[9px] font-semibold text-sidebar-muted opacity-100">
                <span className="text-[8px]">⌘</span>K
              </kbd>
            </div>
          </div>
        )}

        {/* Nav */}
        <nav className="flex-1 py-4 px-3 space-y-1 overflow-y-auto scrollbar-thin">
          {navItems.map(item => {
            const isActive = location.pathname === item.path;
            return (
              <button
                key={item.path}
                onClick={() => navigate(item.path)}
                className={cn(
                  'flex items-center gap-3 w-full rounded-xl px-3 py-2.5 text-[14px] font-medium transition-all duration-200 group',
                  isActive
                    ? 'bg-sidebar-accent text-sidebar-accent-foreground shadow-sm'
                    : 'text-sidebar-muted hover:bg-sidebar-accent/40 hover:text-sidebar-foreground hover:translate-x-1'
                )}
              >
                <item.icon className={cn("w-4 h-4 shrink-0 transition-colors", isActive ? "text-sidebar-primary" : "group-hover:text-sidebar-foreground")} />
                {!collapsed && <span className="truncate">{t(item.tKey)}</span>}
              </button>
            );
          })}
        </nav>

        {/* Collapse toggle */}
        <button
          onClick={() => setCollapsed(!collapsed)}
          className="flex items-center justify-center h-12 text-sidebar-muted hover:text-sidebar-foreground hover:bg-sidebar-accent/30 transition-all rounded-xl m-3"
        >
          {collapsed ? <ChevronRight className="w-4 h-4" /> : <ChevronLeft className="w-4 h-4" />}
        </button>
      </aside>

      {/* ── Mobile Top Bar ── */}
      {isMobile && (
        <div className="fixed top-0 left-0 right-0 z-30 flex items-center gap-2 h-12 px-3 bg-sidebar text-sidebar-foreground border-b border-sidebar-border safe-area-top">
          <div className="flex items-center justify-center w-7 h-7 rounded-lg bg-sidebar-primary text-sidebar-primary-foreground text-[10px] font-bold shrink-0">
            M
          </div>
          <span className="text-xs font-bold tracking-wide text-sidebar-accent-foreground truncate flex-1">
            MCQsMind
          </span>
          <button
            onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
            className="flex items-center justify-center w-10 h-10 rounded-lg text-sidebar-muted hover:text-sidebar-foreground hover:bg-sidebar-accent/40 transition-colors touch-target"
            aria-label="Toggle menu"
          >
            {mobileMenuOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
          </button>
        </div>
      )}

      {/* ── Mobile Overlay Menu (secondary items + search) ── */}
      {isMobile && mobileMenuOpen && (
        <>
          <div className="fixed inset-0 z-40 bg-background/80 backdrop-blur-sm" onClick={() => setMobileMenuOpen(false)} />
          <div className="fixed top-12 right-0 z-50 w-64 max-h-[calc(100vh-7rem)] bg-card border-l border-b rounded-bl-2xl shadow-lg overflow-y-auto safe-area-top">
            <nav className="py-2 px-2 space-y-0.5">
              {SECONDARY_NAV_INDICES.map(idx => {
                const item = navItems[idx];
                const isActive = location.pathname === item.path;
                return (
                  <button
                    key={item.path}
                    onClick={() => handleNavClick(item.path)}
                    className={cn(
                      'flex items-center gap-3 w-full rounded-xl px-3 py-3 text-sm font-medium transition-colors touch-target',
                      isActive
                        ? 'bg-accent text-accent-foreground'
                        : 'text-muted-foreground hover:bg-accent/50 hover:text-foreground'
                    )}
                  >
                    <item.icon className="w-4 h-4 shrink-0" />
                    <span>{t(item.tKey)}</span>
                  </button>
                );
              })}
            </nav>
          </div>
        </>
      )}

      {/* Main area */}
      <div className={cn(
        "flex-1 flex flex-col overflow-hidden relative z-0",
        isMobile && "pt-12 pb-16" // space for mobile top bar + bottom nav
      )}>
        <DatasetHeader />
        {activeTaskCount > 0 && (
          <div className="flex items-center gap-2 px-4 md:px-6 py-2 border-b bg-muted/40">
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
            <span className="text-[12px] text-muted-foreground font-medium">Task Center: {activeTaskCount} active</span>
          </div>
        )}
        <main key={location.pathname} className="flex-1 overflow-y-auto px-3 py-4 md:px-8 md:py-10 scrollbar-thin animate-in fade-in slide-in-from-bottom-2 duration-300 ease-out">
          <div className="mx-auto max-w-[1400px]">
            {children}
          </div>
        </main>
        {questionCount > 5000 && (
          <div className="flex items-center justify-center py-1 bg-muted/50 border-t">
            <span className="text-[10px] text-muted-foreground font-medium">
              Large dataset mode active — {questionCount.toLocaleString()} questions
            </span>
          </div>
        )}
      </div>

      {/* ── Mobile Bottom Navigation ── */}
      {isMobile && (
        <nav className="fixed bottom-0 left-0 right-0 z-30 flex items-stretch bg-card border-t border-border safe-area-bottom">
          {PRIMARY_NAV_INDICES.map(idx => {
            const item = navItems[idx];
            const isActive = location.pathname === item.path;
            return (
              <button
                key={item.path}
                onClick={() => handleNavClick(item.path)}
                className={cn(
                  'flex-1 flex flex-col items-center justify-center gap-0.5 py-2 min-h-[56px] touch-target transition-colors',
                  isActive
                    ? 'text-primary'
                    : 'text-muted-foreground hover:text-foreground'
                )}
                aria-label={t(item.tKey)}
              >
                <item.icon className={cn("w-5 h-5", isActive && "text-primary")} />
                <span className={cn(
                  "text-[10px] font-medium leading-tight",
                  isActive ? "text-primary" : "text-muted-foreground"
                )}>
                  {t(item.tKey).replace(' Center', '').replace(' Studio', '')}
                </span>
              </button>
            );
          })}
          {/* More button for overflow items */}
          <button
            onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
            className={cn(
              'flex-1 flex flex-col items-center justify-center gap-0.5 py-2 min-h-[56px] touch-target transition-colors',
              mobileMenuOpen ? 'text-primary' : 'text-muted-foreground hover:text-foreground'
            )}
            aria-label="More"
          >
            <MoreHorizontal className="w-5 h-5" />
            <span className="text-[10px] font-medium leading-tight">More</span>
          </button>
        </nav>
      )}
    </div>
  );
}
