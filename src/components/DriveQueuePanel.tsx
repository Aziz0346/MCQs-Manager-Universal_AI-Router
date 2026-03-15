import React, { useState, useEffect, useCallback, useRef } from 'react';
import { useGoogleLogin } from '@react-oauth/google';
import { PipelineDaemon, type DaemonState } from '@/services/PipelineDaemon';
import { DriveJobService, type DriveFileInfo, type PipelineDriveFolder } from '@/services/DriveJobService';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { toast } from '@/hooks/use-toast';
import {
  Cloud, CloudOff, Play, Square, RefreshCw, Download, Upload,
  FileJson, Trash2, RotateCcw, Loader2, FolderOpen, Clock,
  Activity, Zap, CheckCircle2, XCircle, AlertTriangle,
} from 'lucide-react';

const FOLDER_ICONS: Record<PipelineDriveFolder, React.ReactNode> = {
  input: <Upload className="w-3.5 h-3.5" />,
  processing: <Loader2 className="w-3.5 h-3.5 animate-spin" />,
  completed: <CheckCircle2 className="w-3.5 h-3.5" />,
  failed: <XCircle className="w-3.5 h-3.5" />,
};

const FOLDER_COLORS: Record<PipelineDriveFolder, string> = {
  input: 'text-primary',
  processing: 'text-amber-500',
  completed: 'text-emerald-500',
  failed: 'text-destructive',
};

function formatBytes(bytes: number): string {
  if (bytes === 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return `${parseFloat((bytes / Math.pow(k, i)).toFixed(1))} ${sizes[i]}`;
}

function formatTimeAgo(timestamp: number | null): string {
  if (!timestamp) return 'Never';
  const secs = Math.round((Date.now() - timestamp) / 1000);
  if (secs < 5) return 'Just now';
  if (secs < 60) return `${secs}s ago`;
  if (secs < 3600) return `${Math.floor(secs / 60)}m ago`;
  return `${Math.floor(secs / 3600)}h ago`;
}

export default function DriveQueuePanel() {
  const [daemonState, setDaemonState] = useState<DaemonState>(PipelineDaemon.getState());
  const [activeFolder, setActiveFolder] = useState<PipelineDriveFolder>('input');
  const [folderFiles, setFolderFiles] = useState<Record<PipelineDriveFolder, DriveFileInfo[]>>({
    input: [], processing: [], completed: [], failed: [],
  });
  const [loading, setLoading] = useState(false);
  const [uploading, setUploading] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const refreshTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // Subscribe to daemon state changes
  useEffect(() => {
    const unsub = PipelineDaemon.subscribe(() => {
      setDaemonState(PipelineDaemon.getState());
    });
    // Refresh "time ago" display every 10s
    refreshTimerRef.current = setInterval(() => {
      setDaemonState(PipelineDaemon.getState());
    }, 10_000);
    return () => {
      unsub();
      if (refreshTimerRef.current) clearInterval(refreshTimerRef.current);
    };
  }, []);

  // Google login
  const login = useGoogleLogin({
    onSuccess: async (response) => {
      PipelineDaemon.start(response.access_token);
      toast({ title: 'Drive Connected', description: 'Pipeline daemon started.' });
      await refreshFolders();
    },
    onError: () => {
      toast({ title: 'Login Failed', description: 'Could not connect to Google Drive.', variant: 'destructive' });
    },
    scope: 'https://www.googleapis.com/auth/drive.file',
  });

  const refreshFolders = useCallback(async () => {
    const service = PipelineDaemon.getDriveService();
    if (!service) return;
    setLoading(true);
    try {
      const [input, processing, completed, failed] = await Promise.all([
        service.listFiles('input'),
        service.listFiles('processing'),
        service.listFiles('completed'),
        service.listFiles('failed'),
      ]);
      setFolderFiles({ input, processing, completed, failed });
    } catch (err) {
      console.error('Failed to refresh folders:', err);
    } finally {
      setLoading(false);
    }
  }, []);

  // Auto-refresh when daemon is running
  useEffect(() => {
    if (daemonState.status === 'running') {
      refreshFolders();
      const id = setInterval(refreshFolders, 30_000);
      return () => clearInterval(id);
    }
  }, [daemonState.status, refreshFolders]);

  const handleUploadToInput = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    const service = PipelineDaemon.getDriveService();
    if (!files || !service) return;
    setUploading(true);
    try {
      for (const file of Array.from(files)) {
        const text = await file.text();
        const data = JSON.parse(text);
        if (!Array.isArray(data)) {
          toast({ title: 'Invalid file', description: `${file.name} is not a JSON array`, variant: 'destructive' });
          continue;
        }
        await service.uploadToInput(file.name, data);
        toast({ title: 'Uploaded', description: `${file.name} → /input` });
      }
      await refreshFolders();
    } catch (err) {
      toast({ title: 'Upload failed', description: String(err), variant: 'destructive' });
    } finally {
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleRetryFile = async (file: DriveFileInfo) => {
    const service = PipelineDaemon.getDriveService();
    if (!service) return;
    try {
      await service.moveFileBetween(file.id, 'failed', 'input');
      toast({ title: 'Re-queued', description: `${file.name} moved back to /input` });
      await refreshFolders();
    } catch (err) {
      toast({ title: 'Failed', description: String(err), variant: 'destructive' });
    }
  };

  const handleDeleteFile = async (file: DriveFileInfo, folder: PipelineDriveFolder) => {
    const service = PipelineDaemon.getDriveService();
    if (!service) return;
    try {
      await service.deleteFile(file.id);
      toast({ title: 'Deleted', description: `${file.name} removed from /${folder}` });
      await refreshFolders();
    } catch (err) {
      toast({ title: 'Delete failed', description: String(err), variant: 'destructive' });
    }
  };

  const handleDownloadFile = async (file: DriveFileInfo) => {
    const service = PipelineDaemon.getDriveService();
    if (!service) return;
    try {
      const data = await service.downloadFile(file.id);
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = file.name;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      toast({ title: 'Download failed', description: String(err), variant: 'destructive' });
    }
  };

  const statusIndicator = {
    running: { icon: <Activity className="w-3.5 h-3.5 text-emerald-500" />, label: 'Running', color: 'bg-emerald-500' },
    idle: { icon: <Clock className="w-3.5 h-3.5 text-amber-500" />, label: 'Idle', color: 'bg-amber-500' },
    disconnected: { icon: <CloudOff className="w-3.5 h-3.5 text-muted-foreground" />, label: 'Not Connected', color: 'bg-muted-foreground' },
  }[daemonState.status];

  return (
    <div className="space-y-4">
      {/* ── Connection & Daemon Status ── */}
      <Card>
        <CardContent className="p-4 space-y-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-3">
              <div className={`w-2.5 h-2.5 rounded-full ${statusIndicator.color} animate-pulse`} />
              <div>
                <div className="flex items-center gap-2">
                  {statusIndicator.icon}
                  <span className="text-sm font-medium text-foreground">{statusIndicator.label}</span>
                </div>
                <p className="text-[11px] text-muted-foreground mt-0.5">
                  Last scan: {formatTimeAgo(daemonState.lastScanTime)}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2">
              {daemonState.status === 'disconnected' && (
                <Button size="sm" onClick={() => login()} className="gap-2">
                  <Cloud className="w-3.5 h-3.5" /> Connect Drive
                </Button>
              )}
              {daemonState.status === 'idle' && (
                <Button size="sm" onClick={() => {
                  const token = PipelineDaemon.getToken();
                  if (token) PipelineDaemon.start(token);
                }} className="gap-2">
                  <Play className="w-3.5 h-3.5" /> Start Daemon
                </Button>
              )}
              {daemonState.status === 'running' && (
                <Button size="sm" variant="outline" onClick={() => PipelineDaemon.stop()} className="gap-2">
                  <Square className="w-3.5 h-3.5" /> Stop
                </Button>
              )}
              {daemonState.status !== 'disconnected' && (
                <Button size="sm" variant="ghost" onClick={() => PipelineDaemon.disconnect()}>
                  <CloudOff className="w-3.5 h-3.5" />
                </Button>
              )}
            </div>
          </div>

          {/* ── Pipeline Stats ── */}
          {daemonState.status !== 'disconnected' && (
            <div className="grid grid-cols-3 gap-3">
              <div className="rounded-lg bg-muted/50 p-3 text-center">
                <p className="text-lg font-bold text-foreground">{daemonState.processedToday}</p>
                <p className="text-[10px] text-muted-foreground">Files Today</p>
              </div>
              <div className="rounded-lg bg-muted/50 p-3 text-center">
                <p className="text-lg font-bold text-foreground">{daemonState.totalMcqsProcessed.toLocaleString()}</p>
                <p className="text-[10px] text-muted-foreground">MCQs Processed</p>
              </div>
              <div className="rounded-lg bg-muted/50 p-3 text-center">
                <p className="text-lg font-bold text-foreground">{folderFiles.input.length}</p>
                <p className="text-[10px] text-muted-foreground">In Queue</p>
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      {/* ── Folder Browser ── */}
      {daemonState.status !== 'disconnected' && (
        <Card>
          <CardHeader className="pb-2">
            <div className="flex items-center justify-between">
              <CardTitle className="text-base flex items-center gap-2">
                <FolderOpen className="w-4 h-4" /> Drive Folders
              </CardTitle>
              <div className="flex items-center gap-2">
                <Button size="sm" variant="ghost" onClick={refreshFolders} disabled={loading}>
                  <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
                </Button>
                <Button size="sm" variant="outline" onClick={() => fileInputRef.current?.click()} disabled={uploading} className="gap-1.5">
                  {uploading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Upload className="w-3.5 h-3.5" />}
                  Upload to Input
                </Button>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".json"
                  multiple
                  className="hidden"
                  onChange={handleUploadToInput}
                />
              </div>
            </div>
          </CardHeader>
          <CardContent className="pt-0">
            <Tabs value={activeFolder} onValueChange={(v) => setActiveFolder(v as PipelineDriveFolder)}>
              <TabsList className="w-full">
                {(['input', 'processing', 'completed', 'failed'] as const).map(folder => (
                  <TabsTrigger key={folder} value={folder} className="flex-1 gap-1.5 text-xs capitalize">
                    <span className={FOLDER_COLORS[folder]}>{FOLDER_ICONS[folder]}</span>
                    {folder}
                    {folderFiles[folder].length > 0 && (
                      <Badge variant="secondary" className="text-[9px] h-4 px-1.5 ml-1">
                        {folderFiles[folder].length}
                      </Badge>
                    )}
                  </TabsTrigger>
                ))}
              </TabsList>

              {(['input', 'processing', 'completed', 'failed'] as const).map(folder => (
                <TabsContent key={folder} value={folder}>
                  <ScrollArea className="h-[280px]">
                    {folderFiles[folder].length === 0 ? (
                      <div className="flex flex-col items-center justify-center py-8 text-muted-foreground">
                        <FolderOpen className="w-8 h-8 mb-2 opacity-40" />
                        <p className="text-sm">No files in /{folder}</p>
                      </div>
                    ) : (
                      <div className="space-y-1">
                        {folderFiles[folder].map(file => (
                          <div
                            key={file.id}
                            className="flex items-center justify-between px-3 py-2 rounded-lg hover:bg-muted/50 transition-colors"
                          >
                            <div className="flex items-center gap-2 min-w-0 flex-1">
                              <FileJson className="w-4 h-4 text-primary shrink-0" />
                              <div className="min-w-0">
                                <p className="text-sm font-medium truncate">{file.name}</p>
                                <p className="text-[10px] text-muted-foreground">
                                  {formatBytes(file.size)} · {new Date(file.createdTime).toLocaleDateString()}
                                </p>
                              </div>
                            </div>
                            <div className="flex items-center gap-1 shrink-0">
                              {folder === 'completed' && (
                                <Button size="sm" variant="ghost" className="h-7 w-7 p-0" onClick={() => handleDownloadFile(file)}>
                                  <Download className="w-3.5 h-3.5" />
                                </Button>
                              )}
                              {folder === 'failed' && (
                                <Button size="sm" variant="ghost" className="h-7 w-7 p-0" onClick={() => handleRetryFile(file)}>
                                  <RotateCcw className="w-3.5 h-3.5" />
                                </Button>
                              )}
                              {(folder === 'processing' || folder === 'completed' || folder === 'failed') && (
                                <Button size="sm" variant="ghost" className="h-7 w-7 p-0 text-destructive hover:text-destructive" onClick={() => handleDeleteFile(file, folder)}>
                                  <Trash2 className="w-3.5 h-3.5" />
                                </Button>
                              )}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </ScrollArea>
                </TabsContent>
              ))}
            </Tabs>
          </CardContent>
        </Card>
      )}

      {/* ── Disconnected State ── */}
      {daemonState.status === 'disconnected' && (
        <Card className="border-dashed">
          <CardContent className="py-12 text-center">
            <Cloud className="w-10 h-10 mx-auto text-muted-foreground mb-3" />
            <h3 className="font-medium text-foreground">Connect Google Drive</h3>
            <p className="text-sm text-muted-foreground mt-1 max-w-md mx-auto">
              Link your Google Drive to enable autonomous MCQ processing.
              Upload JSON files to the <code className="text-xs bg-muted px-1 py-0.5 rounded">/mcq_pipeline/input/</code> folder
              and the system will process them automatically.
            </p>
            <Button className="mt-4 gap-2" onClick={() => login()}>
              <Cloud className="w-4 h-4" /> Connect Google Drive
            </Button>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
