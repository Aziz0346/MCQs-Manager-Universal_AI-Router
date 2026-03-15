import { useProgressTask } from '@/hooks/useProgressTask';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { Progress } from "@/components/ui/progress";
import { Badge } from "@/components/ui/badge";
import { Loader2, CheckCircle2, AlertCircle, Terminal } from "lucide-react";

export function GlobalProgressBar() {
  const { progress } = useProgressTask();

  if (!progress.active) return null;

  return (
    <Dialog open={progress.active}>
      <DialogContent className="sm:max-w-md border-primary/20 bg-card/95 backdrop-blur-md shadow-2xl overflow-hidden">
        <DialogHeader className="space-y-1">
          <DialogTitle className="flex items-center gap-2 text-xl font-bold text-primary">
            <Loader2 className="w-5 h-5 animate-spin" />
            Live AI Processing
          </DialogTitle>
          <DialogDescription className="text-sm font-medium">
            {progress.label}
          </DialogDescription>
        </DialogHeader>

        <div className="py-4 space-y-6">
          {/* Progress Stats */}
          <div className="grid grid-cols-3 gap-3">
            <div className="flex flex-col items-center p-3 rounded-xl bg-primary/5 border border-primary/10 transition-all hover:bg-primary/10">
              <span className="text-[10px] uppercase tracking-wider font-bold text-muted-foreground mb-1">Total</span>
              <span className="text-xl font-black text-primary">{progress.total || '—'}</span>
            </div>
            <div className="flex flex-col items-center p-3 rounded-xl bg-status-complete/5 border border-status-complete/10 transition-all hover:bg-status-complete/10">
              <span className="text-[10px] uppercase tracking-wider font-bold text-status-complete/70 mb-1">Success</span>
              <span className="text-xl font-black text-status-complete">{progress.succeeded || 0}</span>
            </div>
            <div className="flex flex-col items-center p-3 rounded-xl bg-status-incomplete/5 border border-status-incomplete/10 transition-all hover:bg-status-incomplete/10">
              <span className="text-[10px] uppercase tracking-wider font-bold text-status-incomplete/70 mb-1">Failed</span>
              <span className="text-xl font-black text-status-incomplete">{progress.failed || 0}</span>
            </div>
          </div>

          {/* Progress Bar Container */}
          <div className="space-y-2">
            <div className="flex justify-between items-center text-xs font-bold px-1 text-muted-foreground uppercase tracking-tighter">
              <span>Progress</span>
              <span className="text-primary">{Math.round(progress.percent)}%</span>
            </div>
            <Progress value={progress.percent} className="h-2.5 bg-muted/20" />
          </div>

          {/* Activity Log */}
          {progress.logs && progress.logs.length > 0 && (
            <div className="space-y-2">
              <div className="flex items-center gap-1.5 text-[10px] font-bold text-muted-foreground uppercase tracking-widest px-1">
                <Terminal className="w-3 h-3" />
                <span>Live Activity Logs</span>
              </div>
              <div className="rounded-lg bg-black/90 p-3 font-mono text-[11px] leading-relaxed shadow-inner border border-white/5 space-y-1.5 max-h-[120px] overflow-y-auto scrollbar-thin scrollbar-thumb-white/10">
                {progress.logs.map((log, i) => (
                  <div key={i} className="flex gap-2 animate-in fade-in slide-in-from-left-1 duration-300">
                    <span className="text-primary/50 shrink-0 font-bold select-none">{">"}</span>
                    <span className={log.toLowerCase().includes('fail') ? 'text-red-400' : 'text-emerald-400/90'}>
                      {log}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        <div className="absolute top-0 left-0 w-full h-1 bg-muted overflow-hidden">
          <div 
            className="h-full bg-gradient-to-r from-primary/40 via-primary to-primary/40 animate-pulse transition-all duration-300"
            style={{ width: `${progress.percent}%` }}
          />
        </div>
      </DialogContent>
    </Dialog>
  );
}
