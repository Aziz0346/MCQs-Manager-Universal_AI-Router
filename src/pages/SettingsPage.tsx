import React, { useEffect, useState, useCallback, useMemo } from 'react';
import { useDataset } from '@/contexts/DatasetContext';
import { StorageService } from '@/services/StorageService';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { Label } from '@/components/ui/label';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Separator } from '@/components/ui/separator';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { AlertTriangle, Database, Key, Plus, Trash2, RotateCcw, Shield, Activity, Zap, Lightbulb, TrendingUp, LockKeyhole, Upload, Download, Cloud, Sparkles } from 'lucide-react';
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter,
} from '@/components/ui/dialog';
import {
  Tooltip, TooltipContent, TooltipProvider, TooltipTrigger,
} from '@/components/ui/tooltip';
import {
  Collapsible, CollapsibleContent, CollapsibleTrigger,
} from '@/components/ui/collapsible';
import { getDB } from '@/lib/db';
import type { AIProviderInstance, AIProviderKey, AIPlatform, AIRotationMode, AIJob, AIJobFeedback, AIAutonomyMode, AIRiskTolerance } from '@/lib/types';
import { v4 as uuid } from 'uuid';
import { toast } from '@/hooks/use-toast';
import { TaskQueueService } from '@/services/TaskQueueService';
import { getGrowthForecast, type GrowthForecast } from '@/services/GrowthProjectionService';

const GOOGLE_CLIENT_ID = import.meta.env.VITE_GOOGLE_DRIVE_CLIENT_ID || "";
import { useGoogleLogin } from '@react-oauth/google';
import { DriveSyncEngine } from '@/services/DriveSyncEngine';
import { DriveSyncQueueService } from '@/services/DriveSyncQueueService';
import { useTranslation } from 'react-i18next';
import { useTheme, type Theme } from '@/components/ThemeProvider';

const PLATFORM_OPTIONS: { value: AIPlatform; label: string; placeholder: string }[] = [
  { value: 'google', label: 'Google Gemini', placeholder: 'gemini-2.5-flash' },
  { value: 'groq', label: 'Groq', placeholder: 'llama-3.3-70b-versatile' },
  { value: 'cerebras', label: 'Cerebras Cloud', placeholder: 'llama-3.3-70b' },
  { value: 'cloudflare', label: 'Cloudflare Workers AI', placeholder: '@cf/meta/llama-3-8b-instruct' },
  { value: 'kaggle', label: 'Kaggle GPU Workers', placeholder: 'kaggle-llama-3-gpu' },
  { value: 'huggingface', label: 'HuggingFace', placeholder: 'facebook/bart-large-mnli' },
  { value: 'openrouter', label: 'OpenRouter', placeholder: 'openai/gpt-4.1-mini' },
];

const PLATFORM_MODELS: Record<AIPlatform, string[]> = {
  google: [
    'gemini-2.5-flash',
    'gemini-2.5-pro',
  ],
  groq: [
    'llama-3.3-70b-versatile',
    'mixtral-8x7b-32768',
  ],
  cerebras: [
    'llama-3.3-70b',
    'llama-3.1-8b',
  ],
  cloudflare: [
    '@cf/meta/llama-3-8b-instruct',
    '@cf/mistral/mistral-7b-instruct-v0.1',
  ],
  kaggle: [
    'kaggle-llama-3-gpu',
  ],
  huggingface: [
    'facebook/bart-large-mnli',
  ],
  openrouter: [
    'openai/gpt-4.1-mini',
    'openai/gpt-4.1',
    'anthropic/claude-sonnet-4',
    'google/gemini-2.5-flash',
    'deepseek/deepseek-chat-v3',
  ],
  vertex: [
    'gemini-2.5-flash',
    'gemini-2.5-pro',
  ],
  self_hosted: [],
};

type AIAutonomyLevel = AIAutonomyMode;

function formatRelativeTime(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime();
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  return `${days}d ago`;
}

export default function SettingsPage() {
  const { t, i18n } = useTranslation();
  const { theme, setTheme } = useTheme();
  const { activeDataset, refreshDatasets } = useDataset();
  const [dbSize, setDbSize] = useState('Calculating...');
  const [showClear, setShowClear] = useState(false);
  const [clearConfirmText, setClearConfirmText] = useState('');
  const [compactMode, setCompactMode] = useState(false);
  const [defaultExport, setDefaultExport] = useState('json-full');
  const [restoringBackup, setRestoringBackup] = useState(false);

  // Taxonomy & Concepts state
  const [taxonomyConfig, setTaxonomyConfig] = useState('');
  const [conceptDictionary, setConceptDictionary] = useState('');
  const [taxonomySaving, setTaxonomySaving] = useState(false);
  const [taxonomyTopics, setTaxonomyTopics] = useState<import('@/lib/types').TaxonomyTopic[]>([]);
  const [dailyGenLimit, setDailyGenLimit] = useState(60);

  // AI Provider state
  const [providers, setProviders] = useState<AIProviderInstance[]>([]);
  const [providerKeys, setProviderKeys] = useState<Record<string, AIProviderKey[]>>({});
  const [experimentalMode, setExperimentalMode] = useState(false);
  const [paidModeEnabled, setPaidModeEnabled] = useState(false);
  const [aiAutonomyLevel, setAiAutonomyLevel] = useState<AIAutonomyLevel>('assisted');
  const [riskTolerance, setRiskTolerance] = useState<AIRiskTolerance>('balanced');
  const [autoOptimizationEnabled, setAutoOptimizationEnabled] = useState(true);
  const [lovableAIEnabled, setLovableAIEnabled] = useState(false);
  const [taskOverrides, setTaskOverrides] = useState<Record<string, string>>({});
  const [showAddProvider, setShowAddProvider] = useState(false);
  const [showAddKey, setShowAddKey] = useState<string | null>(null);
  const [showDeleteProvider, setShowDeleteProvider] = useState<string | null>(null);
  const [keyWarningShown, setKeyWarningShown] = useState(false);

  // Health dashboard
  const [aiJobs, setAiJobs] = useState<AIJob[]>([]);
  const [routingLog, setRoutingLog] = useState<AIJob[]>([]);
  const [aiFeedback, setAiFeedback] = useState<AIJobFeedback[]>([]);
  const [budgetForecast, setBudgetForecast] = useState<{ avgDailyTokens: number; keyForecasts: Array<{ keyId: string; keyMask: string; daysLeft: number; remaining: number; budget: number }> } | null>(null);
  const [growthForecast, setGrowthForecast] = useState<GrowthForecast | null>(null);

  // New provider form
  const [newPlatform, setNewPlatform] = useState<AIPlatform>('google');
  const [newModelName, setNewModelName] = useState('');
  const [newPriority, setNewPriority] = useState(1);
  const [newRotation, setNewRotation] = useState<AIRotationMode>('failover');
  const [newExperimental, setNewExperimental] = useState(false);
  const [newApiKey, setNewApiKey] = useState('');
  const [newGcpProjectId, setNewGcpProjectId] = useState('');
  const [newGcpLocation, setNewGcpLocation] = useState('us-central1');
  const [vertexHealthStatus, setVertexHealthStatus] = useState<'idle' | 'checking' | 'ok' | 'error'>('idle');
  const [vertexHealthMessage, setVertexHealthMessage] = useState('');
  const [newCloudflareAccountId, setNewCloudflareAccountId] = useState('');
  const [newKaggleTunnelUrl, setNewKaggleTunnelUrl] = useState('');

  // Google Drive Sync State
  const [driveToken, setDriveToken] = useState<string | null>(null);
  const [syncingDrive, setSyncingDrive] = useState(false);
  const [syncProgress, setSyncProgress] = useState('');

  const loginToDrive = useGoogleLogin({
    onSuccess: (tokenResponse) => {
      setDriveToken(tokenResponse.access_token);
      DriveSyncQueueService.setToken(tokenResponse.access_token);
      toast({ title: "Drive Connected", description: "Private app folder access granted." });
    },
    onError: () => {
      toast({ title: "Auth Failed", description: "Could not link Google Drive.", variant: "destructive" });
    },
    scope: 'https://www.googleapis.com/auth/drive.appdata',
  });

  const handlePushToDrive = async () => {
    if (!driveToken) return;
    setSyncingDrive(true);
    setSyncProgress('Initializing sync...');
    const engine = new DriveSyncEngine(driveToken);
    try {
      await engine.pushLocalToDrive((msg) => setSyncProgress(msg));
      toast({ title: "Sync Complete", description: "Data successfully backed up to Google Drive." });
    } catch (err: unknown) {
      if (err instanceof Error) {
        toast({ title: "Sync Failed", description: err.message, variant: "destructive" });
      } else {
        toast({ title: "Sync Failed", description: "Unknown error occurred", variant: "destructive" });
      }
    } finally {
      setSyncingDrive(false);
      setTimeout(() => setSyncProgress(''), 3000);
    }
  };

  const handlePullFromDrive = async () => {
    if (!driveToken) return;
    setSyncingDrive(true);
    setSyncProgress('Checking for backups...');
    const engine = new DriveSyncEngine(driveToken);
    try {
      await engine.pullDriveToLocal((msg) => setSyncProgress(msg));
      toast({ title: "Restore Complete", description: "Data successfully restored from Google Drive." });
      await refreshDatasets();
      await loadProviders();
      StorageService.getDBSize().then(setDbSize);
    } catch (err: unknown) {
      if (err instanceof Error) {
        toast({ title: "Restore Failed", description: err.message, variant: "destructive" });
      } else {
        toast({ title: "Restore Failed", description: "Unknown error occurred", variant: "destructive" });
      }
    } finally {
      setSyncingDrive(false);
      setTimeout(() => setSyncProgress(''), 3000);
    }
  };

  useEffect(() => {
    StorageService.getDBSize().then(setDbSize);
  }, []);

  useEffect(() => {
    if (!showClear) setClearConfirmText('');
  }, [showClear]);

  // Load providers
  const loadProviders = useCallback(async () => {
    const all = await StorageService.getProviderInstances();
    setProviders(all);
    const keysMap: Record<string, AIProviderKey[]> = {};
    for (const p of all) {
      keysMap[p.id] = await StorageService.getProviderKeys(p.id);
    }
    setProviderKeys(keysMap);
    const exp = await StorageService.getSetting('experimental_mode');
    setExperimentalMode(!!exp);
    const paid = await StorageService.getSetting('paid_mode_enabled');
    setPaidModeEnabled(!!paid);
    const warned = await StorageService.getSetting('key_warning_shown');
    setKeyWarningShown(!!warned);
    const autonomy = await StorageService.getSetting('ai_autonomy_level');
    setAiAutonomyLevel((autonomy as AIAutonomyLevel) || 'assisted');
    const risk = await StorageService.getSetting('risk_tolerance');
    setRiskTolerance((risk as AIRiskTolerance) || 'balanced');
    const autoOpt = await StorageService.getSetting('auto_optimization_enabled');
    setAutoOptimizationEnabled(autoOpt !== false);
    const lovableAI = await StorageService.getSetting('lovable_ai_enabled');
    setLovableAIEnabled(!!lovableAI);
    const overrides = await StorageService.getSetting('ai_task_overrides');
    setTaskOverrides((overrides as Record<string, string>) || {});
    const jobs = await StorageService.getAIJobs(500);
    setAiJobs(jobs);
    const latestRoutingLog = await StorageService.getRoutingLog(25);
    setRoutingLog(latestRoutingLog);
    const feedback = await StorageService.getAllAIJobFeedback(500);
    setAiFeedback(feedback);
    // (duplicate settings loads removed — already set above)
    // Load taxonomy & concept dictionary
    const taxConfig = await StorageService.getSetting('taxonomy_config');
    setTaxonomyConfig(typeof taxConfig === 'string' ? taxConfig : '');
    const conceptDict = await StorageService.getSetting('concept_dictionary');
    setConceptDictionary(typeof conceptDict === 'string' ? conceptDict : '');
    const taxTopics = await StorageService.getSetting('taxonomy_topics');
    setTaxonomyTopics(Array.isArray(taxTopics) ? taxTopics : []);
    const genLimit = await StorageService.getSetting('daily_generation_limit');
    setDailyGenLimit(typeof genLimit === 'number' ? genLimit : 60);
  }, []);

  useEffect(() => { loadProviders(); }, [loadProviders]);

  const handleClearDataset = async () => {
    if (!activeDataset || clearConfirmText !== 'CLEAR') return;
    const db = await getDB();
    const tx = db.transaction(['questions', 'importLogs', 'activityLogs'], 'readwrite');
    let c1 = await tx.objectStore('questions').index('by-dataset').openCursor(activeDataset.id);
    while (c1) { await c1.delete(); c1 = await c1.continue(); }
    let c2 = await tx.objectStore('importLogs').index('by-dataset').openCursor(activeDataset.id);
    while (c2) { await c2.delete(); c2 = await c2.continue(); }
    let c3 = await tx.objectStore('activityLogs').index('by-dataset').openCursor(activeDataset.id);
    while (c3) { await c3.delete(); c3 = await c3.continue(); }
    await tx.done;
    const ds = await db.get('datasets', activeDataset.id);
    if (ds) { ds.health_score = 100; await db.put('datasets', ds); }
    await refreshDatasets();
    setShowClear(false);
    StorageService.getDBSize().then(setDbSize);
  };

  const handleExportFullBackup = async () => {
    try {
      const { filename, snapshot } = await StorageService.exportFullBackup();
      const blob = new Blob([JSON.stringify(snapshot, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = filename;
      anchor.click();
      URL.revokeObjectURL(url);
      toast({ title: 'Backup exported', description: filename });
    } catch (error) {
      console.error('Backup export failed', error);
      toast({ title: 'Backup export failed', description: 'Could not generate backup file.', variant: 'destructive' });
    }
  };

  const handleImportFullBackup = async (file: File | null) => {
    if (!file) return;
    setRestoringBackup(true);
    try {
      const text = await file.text();
      const snapshot = JSON.parse(text);
      await StorageService.importFullBackup(snapshot);
      await refreshDatasets();
      await loadProviders();
      StorageService.getDBSize().then(setDbSize);
      toast({ title: 'Backup restored', description: 'Database restored successfully.' });
    } catch (error) {
      console.error('Backup restore failed', error);
      toast({ title: 'Backup restore failed', description: 'Invalid backup file or restore error.', variant: 'destructive' });
    } finally {
      setRestoringBackup(false);
    }
  };

  const handleAddProvider = async () => {

    const model = newModelName.trim() || PLATFORM_OPTIONS.find(p => p.value === newPlatform)?.placeholder || '';
    const instance: AIProviderInstance = {
      id: uuid(),
      platform: newPlatform,
      model_name: model,
      priority: newPriority,
      rotation_mode: newRotation,
      active: true,
      isEnabled: newPlatform === 'kaggle' ? true : undefined,
      experimental: newExperimental,
      consecutive_failures: 0,
      gcp_project_id: newPlatform === 'vertex' ? newGcpProjectId.trim() : undefined,
      gcp_location: newPlatform === 'vertex' ? newGcpLocation.trim() : undefined,
      config: {
        accountId: newPlatform === 'cloudflare' ? newCloudflareAccountId.trim() : undefined,
        tunnelUrl: newPlatform === 'kaggle' ? newKaggleTunnelUrl.trim() : undefined,
      }
    };
    await StorageService.createProviderInstance(instance);
    // Auto-create API key if provided during provider creation
    if (newApiKey.trim()) {
      const key: AIProviderKey = {
        id: uuid(),
        provider_instance_id: instance.id,
        api_key: newApiKey.trim(),
        tokens_used: 0,
        error_count: 0,
        active: true,
      };
      await StorageService.createProviderKey(key);
    }
    await loadProviders();
    setShowAddProvider(false);
    setNewModelName('');
    setNewApiKey('');
    setNewPriority(1);
    setNewExperimental(false);
    setNewGcpProjectId('');
    setNewGcpLocation('us-central1');
    setNewCloudflareAccountId('');
    setNewKaggleTunnelUrl('');
    toast({ title: 'Provider added', description: `${newPlatform}/${model}` });
  };

  const handleDeleteProvider = async (id: string) => {
    if (id === 'builtin-vertex') {
      toast({ title: 'System Provider', description: 'Built-in providers cannot be deleted.', variant: 'destructive' });
      setShowDeleteProvider(null);
      return;
    }
    await StorageService.deleteProviderInstance(id);
    await loadProviders();
    setShowDeleteProvider(null);
    toast({ title: 'Provider deleted' });
  };

  const handleToggleProvider = async (id: string, active: boolean) => {
    if (id === 'builtin-vertex' && active) {
      const confirmed = window.confirm("Enable Premium Vertex AI? This will route tasks through your Google Cloud service account.");
      if (!confirmed) return;
    }
    await StorageService.updateProviderInstance(id, { active });
    await loadProviders();
  };

  const handleToggleKaggleEnabled = async (id: string, isEnabled: boolean) => {
    await StorageService.updateProviderInstance(id, { isEnabled });
    await loadProviders();
    if (isEnabled) {
      toast({ title: '✅ Kaggle GPU Worker Enabled', description: 'Kaggle GPU will now be utilized for bulk MCQ processing.' });
    } else {
      toast({ title: '⏸️ Kaggle GPU Worker Disabled', description: 'Kaggle GPU worker bypassed. Failover to Gemini active.' });
    }
  };

  const handleResetFailures = async (id: string) => {
    await StorageService.updateProviderInstance(id, { consecutive_failures: 0 });
    await loadProviders();
  };

  const handleAddKey = async (providerId: string) => {
    if (!newApiKey.trim()) return;
    if (!keyWarningShown) {
      await StorageService.setSetting('key_warning_shown', true);
      setKeyWarningShown(true);
    }
    const key: AIProviderKey = {
      id: uuid(),
      provider_instance_id: providerId,
      api_key: newApiKey.trim(),
      tokens_used: 0,
      error_count: 0,
      active: true,
    };
    await StorageService.createProviderKey(key);
    await loadProviders();
    setNewApiKey('');
    setShowAddKey(null);
    toast({ title: 'API key added' });
  };

  const handleToggleKey = async (id: string, active: boolean) => {
    await StorageService.updateProviderKey(id, { active });
    await loadProviders();
  };

  const handleDeleteKey = async (id: string) => {
    await StorageService.deleteProviderKey(id);
    await loadProviders();
  };

  const handleResetKeyUsage = async (id: string) => {
    await StorageService.updateProviderKey(id, { tokens_used: 0, error_count: 0 });
    await loadProviders();
  };

  const handleResetAllErrors = async (providerId: string) => {
    const keys = providerKeys[providerId] || [];
    for (const key of keys) {
      await StorageService.updateProviderKey(key.id, { error_count: 0 });
    }
    await loadProviders();
    toast({ title: 'All key errors reset' });
  };

  const handleExperimentalToggle = async (val: boolean) => {
    setExperimentalMode(val);
    await StorageService.setSetting('experimental_mode', val);
  };

  const handleAutonomyChange = async (value: string) => {
    const next = value as AIAutonomyLevel;
    setAiAutonomyLevel(next);
    await StorageService.setSetting('ai_autonomy_level', next);
  };

  const handleRiskToleranceChange = async (value: string) => {
    const next = value as AIRiskTolerance;
    setRiskTolerance(next);
    await StorageService.setSetting('risk_tolerance', next);
  };

  const handleAutoOptimizationToggle = async (value: boolean) => {
    setAutoOptimizationEnabled(value);
    await StorageService.setSetting('auto_optimization_enabled', value);
  };

  const maskKey = (key: string) => {
    if (key.length <= 8) return '••••••••';
    return `${key.slice(0, 4)}...${key.slice(-4)}`;
  };

  // ── Health Dashboard Metrics ──
  const healthMetrics = useMemo(() => {
    const activeProviders = providers.filter(p => p.active && p.consecutive_failures < 5);
    const allKeys = Object.values(providerKeys).flat();
    const activeKeys = allKeys.filter(k => k.active);
    const totalTokens = allKeys.reduce((sum, k) => sum + k.tokens_used, 0);
    const totalErrors = allKeys.reduce((sum, k) => sum + k.error_count, 0);

    // Per-provider job metrics
    const providerJobMetrics: Record<string, { total: number; completed: number; failed: number; totalTokens: number }> = {};
    for (const job of aiJobs) {
      const m = providerJobMetrics[job.provider_instance_id] || { total: 0, completed: 0, failed: 0, totalTokens: 0 };
      m.total++;
      if (job.status === 'completed') {
        m.completed++;
        m.totalTokens += job.tokens_used || 0;
      }
      if (job.status === 'failed') m.failed++;
      providerJobMetrics[job.provider_instance_id] = m;
    }

    return { activeProviders: activeProviders.length, activeKeys: activeKeys.length, totalTokens, totalErrors, providerJobMetrics };
  }, [providers, providerKeys, aiJobs]);

  // ── Budget Forecast ──
  useEffect(() => {
    const computeForecast = async () => {
      if (aiJobs.length === 0) {
        setBudgetForecast(null);
        return;
      }

      const allKeys = Object.values(providerKeys).flat();
      const shouldQueue = aiJobs.length > 200 || allKeys.length > 30;

      if (!shouldQueue) {
        const now = Date.now();
        const sevenDaysAgo = now - 7 * 24 * 60 * 60 * 1000;
        const recentByTime = aiJobs.filter(j => new Date(j.created_at).getTime() > sevenDaysAgo);
        const recentByCount = aiJobs.slice(0, 20);
        const recentJobs = recentByTime.length < recentByCount.length ? recentByTime : recentByCount;
        if (recentJobs.length === 0) {
          setBudgetForecast(null);
          return;
        }
        const totalTokensRecent = recentJobs.reduce((s, j) => s + (j.tokens_used || 0), 0);
        const oldestRecent = recentJobs[recentJobs.length - 1];
        const daySpan = Math.max(1, (now - new Date(oldestRecent.created_at).getTime()) / (24 * 60 * 60 * 1000));
        const avgDailyTokens = Math.round(totalTokensRecent / daySpan);
        const keyForecasts = allKeys
          .filter(k => k.monthly_budget_limit && k.monthly_budget_limit > 0)
          .map(k => ({
            keyId: k.id,
            keyMask: maskKey(k.api_key),
            daysLeft: Math.max(0, avgDailyTokens > 0 ? Math.round((k.monthly_budget_limit! - k.tokens_used) / avgDailyTokens) : 999),
            remaining: k.monthly_budget_limit! - k.tokens_used,
            budget: k.monthly_budget_limit!,
          }));
        setBudgetForecast({ avgDailyTokens, keyForecasts });
        return;
      }

      const task = await TaskQueueService.enqueueTask('budget_forecast', {
        aiJobs: aiJobs.map(j => ({ created_at: j.created_at, tokens_used: j.tokens_used || 0 })),
        providerKeys: allKeys.map(k => ({ id: k.id, api_key: k.api_key, tokens_used: k.tokens_used, monthly_budget_limit: k.monthly_budget_limit })),
      });
      const queued = await TaskQueueService.waitForTask<{ avgDailyTokens: number; keyForecasts: Array<{ keyId: string; daysLeft: number; remaining: number; budget: number }> }>(task.id);
      setBudgetForecast({
        avgDailyTokens: queued.avgDailyTokens,
        keyForecasts: queued.keyForecasts.map(kf => ({ ...kf, keyMask: maskKey(allKeys.find(k => k.id === kf.keyId)?.api_key || '') })),
      });
    };

    void computeForecast();
  }, [aiJobs, providerKeys]);

  useEffect(() => {
    const computeGrowth = async () => {
      const forecast = await getGrowthForecast(activeDataset?.id);
      setGrowthForecast(forecast);
    };
    void computeGrowth();
  }, [activeDataset?.id, aiJobs.length]);

  // ── Strategic Insights ──
  const strategicInsights = useMemo(() => {
    if (providers.length < 2 || aiJobs.length < 10 || aiFeedback.length < 3) return [];

    const insights: string[] = [];

    // Per-provider metrics
    const providerStats: Record<string, {
      name: string; total: number; completed: number; failed: number;
      totalTokens: number; avgRating: number; ratingCount: number;
      editCount: number; feedbackCount: number;
    }> = {};

    for (const p of providers) {
      providerStats[p.id] = {
        name: `${p.platform}/${p.model_name}`,
        total: 0, completed: 0, failed: 0, totalTokens: 0,
        avgRating: 0, ratingCount: 0, editCount: 0, feedbackCount: 0,
      };
    }

    for (const j of aiJobs) {
      const s = providerStats[j.provider_instance_id];
      if (!s) continue;
      s.total++;
      if (j.status === 'completed') { s.completed++; s.totalTokens += j.tokens_used || 0; }
      if (j.status === 'failed') s.failed++;
    }

    for (const f of aiFeedback) {
      const s = providerStats[f.provider_instance_id];
      if (!s) continue;
      s.avgRating += f.rating;
      s.ratingCount++;
      if (f.was_edited) s.editCount++;
      s.feedbackCount++;
    }

    // Finalize averages
    const activeStats = Object.values(providerStats).filter(s => s.total >= 3);
    for (const s of activeStats) {
      if (s.ratingCount > 0) s.avgRating = +(s.avgRating / s.ratingCount).toFixed(1);
    }

    // Token efficiency comparison
    const withTokens = activeStats.filter(s => s.completed > 0);
    if (withTokens.length >= 2) {
      const sorted = [...withTokens].sort((a, b) => (a.totalTokens / a.completed) - (b.totalTokens / b.completed));
      const cheapest = sorted[0];
      const costliest = sorted[sorted.length - 1];
      const cheapAvg = Math.round(cheapest.totalTokens / cheapest.completed);
      const costAvg = Math.round(costliest.totalTokens / costliest.completed);
      if (costAvg > cheapAvg * 1.3) {
        const pctMore = Math.round(((costAvg - cheapAvg) / cheapAvg) * 100);
        insights.push(`${cheapest.name} uses ${pctMore}% fewer tokens/request than ${costliest.name}`);
      }
    }

    // Edit rate
    const withFeedback = activeStats.filter(s => s.feedbackCount >= 2);
    for (const s of withFeedback) {
      const editRate = Math.round((s.editCount / s.feedbackCount) * 100);
      if (editRate > 50) {
        insights.push(`${s.name} has ${editRate}% edit rate — consider alternatives`);
      }
    }

    // Success rate
    for (const s of activeStats) {
      if (s.total >= 5) {
        const successRate = Math.round((s.completed / s.total) * 100);
        if (successRate < 70) {
          insights.push(`${s.name} has only ${successRate}% success rate`);
        }
      }
    }

    return insights.slice(0, 3);
  }, [providers, aiJobs, aiFeedback]);

  // Shared provider list renderer
  const renderProviderList = () => (
    <>
      {/* Warning banner */}
      <div className="flex items-start gap-2 p-2 rounded bg-muted/50 border">
        <Shield className="w-4 h-4 text-muted-foreground mt-0.5 shrink-0" />
        <p className="text-[10px] text-muted-foreground">
          API keys are stored locally in plain text on this machine. Only use on trusted devices.
        </p>
      </div>

      {/* Experimental Mode */}
      <div className="flex items-center justify-between">
        <div>
          <Label className="text-sm">Experimental Mode</Label>
          <p className="text-[10px] text-muted-foreground">Prefer free-tier providers when enabled</p>
        </div>
        <div className="flex items-center gap-2">
          {experimentalMode && <Badge variant="outline" className="text-[9px] h-5">Free-tier preferred</Badge>}
          <Switch checked={experimentalMode} onCheckedChange={handleExperimentalToggle} />
        </div>
      </div>

      <Separator />

      {/* Paid Mode Toggle */}
      <div className="flex items-center justify-between">
        <div>
          <Label className="text-sm">Paid Mode</Label>
          <p className="text-[10px] text-muted-foreground">When OFF, paid-tier providers (Vertex, non-experimental Google) are excluded from routing</p>
        </div>
        <div className="flex items-center gap-2">
          {paidModeEnabled && <Badge variant="outline" className="text-[9px] h-5 border-amber-400 text-amber-600">Paid active</Badge>}
          <Switch checked={paidModeEnabled} onCheckedChange={async (val) => {
            setPaidModeEnabled(val);
            await StorageService.setSetting('paid_mode_enabled', val);
          }} />
        </div>
      </div>

      <Separator />

      {/* Add Provider button */}
      <Button size="sm" variant="outline" className="w-full h-8 text-xs" onClick={() => setShowAddProvider(true)}>
        <Plus className="w-3 h-3 mr-1" /> Add Provider
      </Button>

      {/* Provider list */}
      {providers.map(provider => {
        const keys = providerKeys[provider.id] || [];
        return (
          <Collapsible key={provider.id}>
            <div className="border rounded-md">
              <CollapsibleTrigger asChild>
                <div className="flex items-center gap-2 p-2 cursor-pointer hover:bg-muted/30 transition-colors">
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="text-xs font-medium">{provider.platform}</span>
                      <span className="text-xs text-muted-foreground truncate">/ {provider.model_name}</span>
                      <Badge variant="outline" className="text-[9px] h-4 px-1">P{provider.priority}</Badge>
                      {provider.experimental && <Badge variant="secondary" className="text-[9px] h-4 px-1">exp</Badge>}
                    </div>
                    {provider.consecutive_failures > 0 && (
                      <p className="text-[10px] text-destructive mt-0.5">
                        {provider.consecutive_failures} consecutive failures
                        {provider.consecutive_failures >= 5 && ' (auto-disabled)'}
                      </p>
                    )}
                  </div>
                  <Switch
                    checked={provider.active}
                    onCheckedChange={v => handleToggleProvider(provider.id, v)}
                    onClick={e => e.stopPropagation()}
                    aria-label="Toggle provider active status"
                  />
                </div>
              </CollapsibleTrigger>
              <CollapsibleContent>
                <div className="border-t p-2 space-y-2 bg-muted/10">
                  <div className="flex items-center gap-1 text-[10px] text-muted-foreground">
                    <span>Rotation: {provider.rotation_mode}</span>
                    <span className="mx-1">·</span>
                    <span>{keys.filter(k => k.active).length}/{keys.length} keys active</span>
                  </div>
                  {provider.platform === 'vertex' && (
                    <div className="space-y-2">
                      <div className="text-[10px] text-muted-foreground">
                        Premium Tier — {keys.filter(k => k.active && k.api_key).length > 0
                          ? 'Using your Gemini API key (direct calls to Google API)'
                          : 'No API key added. Add a Gemini API key or configure the vertex-proxy edge function.'}
                      </div>
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-6 text-[10px]"
                        disabled={vertexHealthStatus === 'checking'}
                        onClick={async () => {
                          setVertexHealthStatus('checking');
                          setVertexHealthMessage('');
                          try {
                            const activeKey = keys.find(k => k.active && k.api_key);
                            if (activeKey) {
                              // Direct API health check using the user's Gemini key
                              const res = await fetch(
                                `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${activeKey.api_key}`,
                                {
                                  method: 'POST',
                                  headers: { 'Content-Type': 'application/json' },
                                  body: JSON.stringify({
                                    contents: [{ parts: [{ text: 'Reply with exactly: OK' }] }],
                                    generationConfig: { temperature: 0, maxOutputTokens: 10 },
                                  }),
                                }
                              );
                              if (res.ok) {
                                const data = await res.json();
                                const reply = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
                                setVertexHealthStatus('ok');
                                setVertexHealthMessage(`API key valid ✓ Response: "${reply.trim().slice(0, 50)}"`);
                              } else {
                                const errText = await res.text();
                                setVertexHealthStatus('error');
                                setVertexHealthMessage(`Error ${res.status}: ${errText.slice(0, 150)}`);
                              }
                            } else {
                              // Fallback: try vertex-proxy
                              const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
                              const supabaseAnonKey = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY;
                              const res = await fetch(`${supabaseUrl}/functions/v1/vertex-proxy`, {
                                method: 'POST',
                                headers: {
                                  'Content-Type': 'application/json',
                                  'Authorization': `Bearer ${supabaseAnonKey}`,
                                  'apikey': supabaseAnonKey,
                                },
                                body: JSON.stringify({
                                  model: 'gemini-2.5-flash',
                                  payload: {
                                    contents: [{ parts: [{ text: 'Reply with exactly: OK' }] }],
                                    generationConfig: { temperature: 0, maxOutputTokens: 10 },
                                  },
                                  location: 'us-central1',
                                }),
                              });
                              if (res.ok) {
                                const data = await res.json();
                                const reply = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
                                setVertexHealthStatus('ok');
                                setVertexHealthMessage(`Service account valid. Response: "${reply.trim().slice(0, 50)}"`);
                              } else {
                                const errText = await res.text();
                                setVertexHealthStatus('error');
                                setVertexHealthMessage(`Error ${res.status}: ${errText.slice(0, 150)}`);
                              }
                            }
                          } catch (err: any) {
                            setVertexHealthStatus('error');
                            setVertexHealthMessage(err.message || 'Connection failed');
                          }
                        }}
                      >
                        <Activity className="w-2.5 h-2.5 mr-1" />
                        {vertexHealthStatus === 'checking' ? 'Checking...' : 'Health Check'}
                      </Button>
                      {vertexHealthStatus === 'ok' && (
                        <p className="text-[10px] text-emerald-600">{vertexHealthMessage}</p>
                      )}
                      {vertexHealthStatus === 'error' && (
                        <p className="text-[10px] text-destructive">{vertexHealthMessage}</p>
                      )}
                    </div>
                  )}

                  {provider.consecutive_failures > 0 && (
                    <Button size="sm" variant="ghost" className="h-6 text-[10px]" onClick={() => handleResetFailures(provider.id)}>
                      <RotateCcw className="w-2.5 h-2.5 mr-1" /> Reset Failures
                    </Button>
                  )}

                  {/* Keys */}
                  {keys.map(key => (
                    <div key={key.id} className="flex items-center gap-2 text-[10px] py-1 border-t border-dashed">
                      <code className="font-mono text-muted-foreground">{maskKey(key.api_key)}</code>
                      <span className="text-muted-foreground">{key.tokens_used.toLocaleString()} tok</span>
                      {key.error_count > 0 && <span className="text-destructive">{key.error_count} err</span>}
                      <div className="flex-1" />
                      <Button size="sm" variant="ghost" className="h-5 w-5 p-0" onClick={() => handleResetKeyUsage(key.id)} aria-label="Reset token usage">
                        <RotateCcw className="w-2.5 h-2.5" />
                      </Button>
                      <Switch checked={key.active} onCheckedChange={v => handleToggleKey(key.id, v)} aria-label="Toggle key active status" />
                      <Button size="sm" variant="ghost" className="h-5 w-5 p-0 text-destructive" onClick={() => handleDeleteKey(key.id)} aria-label="Delete key">
                        <Trash2 className="w-2.5 h-2.5" />
                      </Button>
                    </div>
                  ))}

                  <div className="flex gap-1">
                    <Button size="sm" variant="outline" className="h-6 text-[10px] flex-1" onClick={() => { setShowAddKey(provider.id); setNewApiKey(''); }}>
                      <Plus className="w-2.5 h-2.5 mr-0.5" /> Add Key
                    </Button>
                    <Button size="sm" variant="ghost" className="h-6 text-[10px] text-destructive" onClick={() => setShowDeleteProvider(provider.id)}>
                      <Trash2 className="w-2.5 h-2.5 mr-0.5" /> Delete
                    </Button>
                  </div>
                </div>
              </CollapsibleContent>
            </div>
          </Collapsible>
        );
      })}

      {providers.length === 0 && (
        <p className="text-xs text-muted-foreground text-center py-2">No providers configured. Add one to enable AI features.</p>
      )}
    </>
  );

  const handleTaskOverrideChange = async (taskType: string, providerId: string) => {
    const newOverrides = { ...taskOverrides };
    if (providerId === 'auto') {
      delete newOverrides[taskType];
    } else {
      newOverrides[taskType] = providerId;
    }
    setTaskOverrides(newOverrides);
    await StorageService.setSetting('ai_task_overrides', newOverrides);
  };

  const renderStrategyPanel = () => (
    <div className="space-y-6">
      <div className="grid gap-4">
        <div className="space-y-3 pb-4 border-b">
          <h3 className="text-sm font-semibold">Tier Routing Policies</h3>
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div>
              <Label className="text-sm font-medium">AI Autonomy Level</Label>
              <p className="text-[11px] text-muted-foreground mt-0.5">Determines how much freedom the AI router has to upgrade tiers.</p>
            </div>
            <Select value={aiAutonomyLevel} onValueChange={async (v: string) => { handleAutonomyChange(v); }}>
              <SelectTrigger className="w-44 h-8 text-sm"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="manual">Manual</SelectItem>
                <SelectItem value="assisted">Assisted</SelectItem>
                <SelectItem value="autonomous">Autonomous</SelectItem>
              </SelectContent>
            </Select>
          </div>

          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div>
              <Label className="text-sm font-medium">Risk Tolerance</Label>
              <p className="text-[11px] text-muted-foreground mt-0.5">Dictates fallback behavior to Paid APIs when free options fail.</p>
            </div>
            <Select value={riskTolerance} onValueChange={async (v: AIRiskTolerance) => { setRiskTolerance(v); await StorageService.setSetting('risk_tolerance', v); }}>
              <SelectTrigger className="w-44 h-8 text-sm"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="conservative">Conservative</SelectItem>
                <SelectItem value="balanced">Balanced</SelectItem>
                <SelectItem value="aggressive">Aggressive</SelectItem>
              </SelectContent>
            </Select>
          </div>

          <div className="flex items-center justify-between">
            <div>
              <Label className="text-sm font-medium">Auto Optimization</Label>
              <p className="text-[11px] text-muted-foreground mt-0.5">Adapt routing priorities based on context length and historical success.</p>
            </div>
            <Switch checked={autoOptimizationEnabled} onCheckedChange={async (v) => { setAutoOptimizationEnabled(v); await StorageService.setSetting('auto_optimization_enabled', v); }} />
          </div>
        </div>

        <div className="space-y-3">
          <h3 className="text-sm font-semibold">Explicit Task Routing Overrides</h3>
          <p className="text-xs text-muted-foreground leading-relaxed">
            Take manual control. Select exactly which model to execute specific tasks. Overrides will strictly bypass the tier-based router.
          </p>
          <div className="grid gap-3 pt-2">
            {[
              { id: 'generate_mcqs', label: 'Generate MCQs (Extractor)' },
              { id: 'improve_mcq', label: 'Improve Question Quality' },
              { id: 'improve_clarity', label: 'Studio: Improve Clarity' },
              { id: 'rewrite_academic', label: 'Studio: Tone Matching' }
            ].map(task => (
              <div key={task.id} className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 bg-muted/30 p-2.5 rounded-lg border border-border/40">
                <Label className="text-sm font-medium">{task.label}</Label>
                <Select value={taskOverrides[task.id] || 'auto'} onValueChange={v => handleTaskOverrideChange(task.id, v)}>
                  <SelectTrigger className="w-full sm:w-56 h-8 text-xs bg-background shadow-soft-sm"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="auto" className="font-semibold text-primary">Auto-Route (Policy)</SelectItem>
                    {providers.map(p => (
                      <SelectItem key={p.id} value={p.id}>
                        {p.platform}/{p.model_name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );

  // Health Dashboard renderer
  const renderHealthDashboard = () => (
    <div className="space-y-4">
      {growthForecast && (
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-sm">Budget Forecast (30d)</CardTitle></CardHeader>
          <CardContent className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs">
            <div>Questions: <strong>{growthForecast.projectedNext30Days.questions.toLocaleString()}</strong></div>
            <div>Tokens: <strong>{growthForecast.projectedNext30Days.tokenUsage.toLocaleString()}</strong></div>
            <div>Storage: <strong>{growthForecast.projectedNext30Days.storageKB.toLocaleString()} KB</strong></div>
          </CardContent>
        </Card>
      )}
      {/* Summary Row */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
        {[
          { label: 'Active Providers', value: healthMetrics.activeProviders, icon: Zap },
          { label: 'Active Keys', value: healthMetrics.activeKeys, icon: Key },
          { label: 'Total Tokens', value: healthMetrics.totalTokens.toLocaleString(), icon: Activity },
          { label: 'Total Errors', value: healthMetrics.totalErrors, icon: AlertTriangle },
        ].map(m => (
          <div key={m.label} className="border rounded-md p-2.5 space-y-1">
            <div className="flex items-center gap-1 text-[10px] text-muted-foreground">
              <m.icon className="w-3 h-3" />
              {m.label}
            </div>
            <p className="text-lg font-bold">{m.value}</p>
          </div>
        ))}
      </div>

      {/* Budget Forecast */}
      {budgetForecast && (
        <div className="border rounded-md p-3 space-y-2">
          <div className="flex items-center gap-1.5">
            <TrendingUp className="w-3.5 h-3.5 text-muted-foreground" />
            <span className="text-xs font-semibold">Budget Forecast</span>
          </div>
          <p className="text-[10px] text-muted-foreground">
            Avg <span className="font-medium text-foreground">{budgetForecast.avgDailyTokens.toLocaleString()}</span> tokens/day
          </p>
          {budgetForecast.keyForecasts.length > 0 ? (
            <div className="space-y-1">
              {budgetForecast.keyForecasts.map(kf => (
                <div key={kf.keyId} className="flex items-center justify-between text-[10px]">
                  <code className="text-muted-foreground font-mono">{kf.keyMask}</code>
                  <span className={
                    kf.daysLeft > 20 ? 'text-emerald-600 font-medium' :
                    kf.daysLeft >= 7 ? 'text-amber-600 font-medium' :
                    'text-destructive font-medium'
                  }>
                    ~{kf.daysLeft} days left
                  </span>
                </div>
              ))}
            </div>
          ) : (
            <p className="text-[10px] text-muted-foreground">Set budget limits on keys to see forecasts</p>
          )}
        </div>
      )}

      {growthForecast && (
        <div className="border rounded-md p-3 space-y-2">
          <div className="flex items-center gap-1.5">
            <TrendingUp className="w-3.5 h-3.5 text-muted-foreground" />
            <span className="text-xs font-semibold">Growth Forecast (Next 30d)</span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-[10px]">
            <div className="rounded border p-2">
              <p className="text-muted-foreground">Questions</p>
              <p className="font-medium text-foreground">{growthForecast.projectedNext30Days.questions.toLocaleString()}</p>
            </div>
            <div className="rounded border p-2">
              <p className="text-muted-foreground">Token usage</p>
              <p className="font-medium text-foreground">{growthForecast.projectedNext30Days.tokenUsage.toLocaleString()}</p>
            </div>
            <div className="rounded border p-2">
              <p className="text-muted-foreground">Storage growth</p>
              <p className="font-medium text-foreground">{growthForecast.projectedNext30Days.storageKB.toLocaleString()} KB</p>
            </div>
          </div>
          <p className="text-[10px] text-muted-foreground">
            Based on the last {growthForecast.windowDays} days: {growthForecast.observed.questionsAdded.toLocaleString()} questions, {growthForecast.observed.tokensUsed.toLocaleString()} tokens, {growthForecast.observed.storageGrowthKB.toLocaleString()} KB content growth.
          </p>
        </div>
      )}

      {/* Strategic Insights */}
      {strategicInsights.length > 0 && (
        <div className="border rounded-md p-3 space-y-2">
          <div className="flex items-center gap-1.5">
            <Lightbulb className="w-3.5 h-3.5 text-amber-500" />
            <span className="text-xs font-semibold">Insights</span>
          </div>
          <div className="space-y-1.5">
            {strategicInsights.map((insight, i) => (
              <p key={i} className="text-[10px] text-muted-foreground leading-relaxed">
                {insight}
              </p>
            ))}
          </div>
        </div>
      )}


      {/* Routing Log */}
      <div className="border rounded-md p-3 space-y-2">
        <div className="flex items-center gap-1.5">
          <Shield className="w-3.5 h-3.5 text-muted-foreground" />
          <span className="text-xs font-semibold">Routing Log (latest 25)</span>
        </div>
        {routingLog.length === 0 ? (
          <p className="text-[10px] text-muted-foreground">No routing entries yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-[10px]">
              <thead>
                <tr className="text-left text-muted-foreground border-b">
                  <th className="py-1 pr-2 font-medium">Time</th>
                  <th className="py-1 pr-2 font-medium">Provider</th>
                  <th className="py-1 pr-2 font-medium">Task</th>
                  <th className="py-1 pr-2 font-medium">Tier</th>
                  <th className="py-1 pr-2 font-medium">Score</th>
                  <th className="py-1 pr-2 font-medium">Autonomy</th>
                  <th className="py-1 font-medium">Status</th>
                </tr>
              </thead>
              <tbody>
                {routingLog.map(job => {
                  const provider = providers.find(p => p.id === job.provider_instance_id);
                  return (
                    <tr key={job.id} className="border-b last:border-0">
                      <td className="py-1 pr-2 whitespace-nowrap">{formatRelativeTime(job.created_at)}</td>
                      <td className="py-1 pr-2">{provider ? `${provider.platform}/${provider.model_name}` : job.provider_instance_id.slice(0, 8)}</td>
                      <td className="py-1 pr-2">{job.task_type}</td>
                      <td className="py-1 pr-2">{job.routing_tier_used ?? '—'}</td>
                      <td className="py-1 pr-2">{typeof job.provider_score_at_execution === 'number' ? job.provider_score_at_execution.toFixed(2) : '—'}</td>
                      <td className="py-1 pr-2">{job.autonomy_mode ?? '—'}</td>
                      <td className="py-1">
                        <Badge variant={job.status === 'completed' ? 'secondary' : job.status === 'failed' ? 'destructive' : 'outline'} className="text-[9px] h-4 px-1">
                          {job.status}
                        </Badge>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

            {/* Per Provider */}
      {providers.map(provider => {
        const keys = providerKeys[provider.id] || [];
        const isAutoDisabled = provider.consecutive_failures >= 5;
        const isActive = provider.active && !isAutoDisabled;
        const aggTokens = keys.reduce((s, k) => s + k.tokens_used, 0);
        const aggErrors = keys.reduce((s, k) => s + k.error_count, 0);
        const jobMetrics = healthMetrics.providerJobMetrics[provider.id];
        const successRate = jobMetrics && jobMetrics.total > 0
          ? Math.round((jobMetrics.completed / jobMetrics.total) * 100)
          : null;
        const avgTokens = jobMetrics && jobMetrics.completed > 0
          ? Math.round(jobMetrics.totalTokens / jobMetrics.completed)
          : null;

        // Feedback stats for this provider
        const provFeedback = aiFeedback.filter(f => f.provider_instance_id === provider.id);
        const avgRating = provFeedback.length > 0
          ? +(provFeedback.reduce((s, f) => s + f.rating, 0) / provFeedback.length).toFixed(1)
          : null;
        const editRate = provFeedback.length > 0
          ? Math.round((provFeedback.filter(f => f.was_edited).length / provFeedback.length) * 100)
          : null;

        return (
          <Collapsible key={provider.id}>
            <div className="border rounded-md">
              <CollapsibleTrigger asChild>
                <div className="flex items-center gap-2 p-2.5 cursor-pointer hover:bg-muted/30 transition-colors">
                  <div className={`w-2 h-2 rounded-full shrink-0 ${isActive ? 'bg-emerald-500' : 'bg-destructive'}`} />
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="text-xs font-medium">{provider.platform}</span>
                      <span className="text-xs text-muted-foreground truncate">/ {provider.model_name}</span>
                      {provider.platform === 'kaggle' && (
                        <div className="flex items-center gap-2 ml-auto shrink-0 pr-1">
                          <div className="flex items-center gap-1.5">
                            <div 
                              className={`w-1.5 h-1.5 rounded-full ${provider.isEnabled ? 'bg-emerald-500 shadow-[0_0_8px_rgba(16,185,129,0.6)] animate-pulse' : 'bg-muted-foreground/40'}`} 
                            />
                            <span className="text-[10px] uppercase tracking-wider font-semibold opacity-70">
                              {provider.isEnabled ? 'Active' : 'Inactive'}
                            </span>
                          </div>
                          <Switch 
                            checked={provider.isEnabled ?? false} 
                            onCheckedChange={(v) => handleToggleKaggleEnabled(provider.id, v)}
                            className="scale-90 data-[state=checked]:bg-emerald-600"
                            onClick={(e) => e.stopPropagation()}
                          />
                        </div>
                      )}
                      <Badge variant="outline" className="text-[9px] h-4 px-1">P{provider.priority}</Badge>
                      <Badge variant="secondary" className="text-[9px] h-4 px-1">{provider.rotation_mode}</Badge>
                    </div>
                    <div className="flex items-center gap-2 mt-0.5 text-[10px] text-muted-foreground flex-wrap">
                      <span>{aggTokens.toLocaleString()} tok</span>
                      <span>·</span>
                      <span>{aggErrors} err</span>
                      <span>·</span>
                      <span>{keys.filter(k => k.active).length}/{keys.length} keys</span>
                      {successRate !== null && (
                        <>
                          <span>·</span>
                          <span className={successRate < 50 ? 'text-destructive' : ''}>{successRate}% success</span>
                        </>
                      )}
                      {avgTokens !== null && (
                        <>
                          <span>·</span>
                          <span>~{avgTokens.toLocaleString()} tok/req</span>
                        </>
                      )}
                      {avgRating !== null && (
                        <>
                          <span>·</span>
                          <span>⭐ {avgRating}</span>
                        </>
                      )}
                      {editRate !== null && (
                        <>
                          <span>·</span>
                          <span className={editRate > 50 ? 'text-amber-600' : ''}>{editRate}% edited</span>
                        </>
                      )}
                    </div>
                  </div>
                  {provider.consecutive_failures > 0 && (
                    <Badge variant={isAutoDisabled ? 'destructive' : 'outline'}
                      className={`text-[9px] h-4 px-1 ${!isAutoDisabled ? 'text-amber-600 border-amber-400' : ''}`}
                    >
                      {provider.consecutive_failures} failures{isAutoDisabled && ' (auto-disabled)'}
                    </Badge>
                  )}
                </div>
              </CollapsibleTrigger>
              <CollapsibleContent>
                <div className="border-t p-2 space-y-2 bg-muted/10">
                  <div className="flex gap-1">
                    {provider.consecutive_failures > 0 && (
                      <Button size="sm" variant="ghost" className="h-6 text-[10px]" onClick={() => handleResetFailures(provider.id)}>
                        <RotateCcw className="w-2.5 h-2.5 mr-1" /> Reset Failures
                      </Button>
                    )}
                    {aggErrors > 0 && (
                      <Button size="sm" variant="ghost" className="h-6 text-[10px]" onClick={() => handleResetAllErrors(provider.id)}>
                        <RotateCcw className="w-2.5 h-2.5 mr-1" /> Reset All Errors
                      </Button>
                    )}
                  </div>

                  {/* Keys detail */}
                  {keys.map(key => {
                    const budgetPct = key.monthly_budget_limit
                      ? (key.tokens_used / key.monthly_budget_limit) * 100
                      : 0;
                    const isOverBudget = key.monthly_budget_limit && key.tokens_used >= key.monthly_budget_limit;
                    const isNearBudget = key.monthly_budget_limit && budgetPct >= 80 && !isOverBudget;

                    return (
                      <div key={key.id} className="border rounded p-2 space-y-1.5 bg-background/50">
                        <div className="flex items-center gap-2">
                          <code className="text-[10px] font-mono text-muted-foreground">{maskKey(key.api_key)}</code>
                          <div className="flex-1" />
                          <Switch checked={key.active} onCheckedChange={v => handleToggleKey(key.id, v)} />
                        </div>
                        <div className="flex items-center gap-2 flex-wrap text-[10px] text-muted-foreground">
                          <span>{key.tokens_used.toLocaleString()} tokens</span>
                          <span>·</span>
                          <span>{key.error_count} errors</span>
                          {key.last_used_at && (
                            <>
                              <span>·</span>
                              <span>Last: {formatRelativeTime(key.last_used_at)}</span>
                            </>
                          )}
                          {key.monthly_budget_limit && (
                            <>
                              <span>·</span>
                              <span>Budget: {key.monthly_budget_limit.toLocaleString()}</span>
                            </>
                          )}
                        </div>
                        <div className="flex items-center gap-1">
                          {isOverBudget && <Badge variant="destructive" className="text-[9px] h-4">Over budget</Badge>}
                          {isNearBudget && <Badge variant="outline" className="text-[9px] h-4 text-amber-600 border-amber-400">80%+ used</Badge>}
                          <div className="flex-1" />
                          <Button size="sm" variant="ghost" className="h-5 text-[10px] px-1" onClick={() => handleResetKeyUsage(key.id)}>
                            <RotateCcw className="w-2.5 h-2.5 mr-0.5" /> Reset Usage
                          </Button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </CollapsibleContent>
            </div>
          </Collapsible>
        );
      })}

      {providers.length === 0 && (
        <p className="text-xs text-muted-foreground text-center py-4">No providers configured yet.</p>
      )}
    </div>
  );

  return (
    <div className="space-y-6 max-w-2xl">
      <h1 className="text-lg font-semibold">{t('settings.title')}</h1>

      {/* Parser */}
      <Card className="border-border/40 shadow-soft-sm rounded-2xl overflow-hidden">
        <CardHeader className="pb-3 bg-muted/20 border-b border-border/40">
          <CardTitle className="text-sm font-semibold text-foreground">Parser Configuration</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3 pt-4">
          <div className="flex items-center justify-between">
            <Label className="text-sm font-medium">Parser Version</Label>
            <span className="text-sm font-mono text-muted-foreground bg-muted/50 px-2 py-0.5 rounded-md">v1.1.0</span>
          </div>
          <p className="text-xs text-muted-foreground mt-2 leading-relaxed">Advanced sensitivity controls coming in a future update.</p>
        </CardContent>
      </Card>

      {/* Export */}
      <Card className="border-border/40 shadow-soft-sm rounded-2xl overflow-hidden">
        <CardHeader className="pb-3 bg-muted/20 border-b border-border/40">
          <CardTitle className="text-sm font-semibold text-foreground">Export Defaults</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3 pt-4">
          <div className="flex items-center justify-between">
            <Label className="text-sm font-medium">Default Export Format</Label>
            <Select value={defaultExport} onValueChange={setDefaultExport}>
              <SelectTrigger className="w-48 h-9 text-sm rounded-xl"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="json-full">Standard JSON</SelectItem>
                <SelectItem value="json-clean">Clean JSON</SelectItem>
                <SelectItem value="csv">CSV</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </CardContent>
      </Card>

      {/* Appearance & Language */}
      <Card className="border-border/40 shadow-soft-sm rounded-2xl overflow-hidden">
        <CardHeader className="pb-3 bg-muted/20 border-b border-border/40">
          <CardTitle className="text-sm font-semibold text-foreground">{t('settings.appearance')}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-5 pt-4">
          <div className="flex items-center justify-between">
            <div>
              <Label className="text-sm font-medium">{t('settings.language')}</Label>
              <p className="text-xs text-muted-foreground mt-0.5">Choose your preferred UI language.</p>
            </div>
            <Select value={i18n.language} onValueChange={(val) => i18n.changeLanguage(val)}>
              <SelectTrigger className="w-48 h-9 text-sm rounded-xl"><SelectValue placeholder={t('settings.select_language')} /></SelectTrigger>
              <SelectContent>
                <SelectItem value="en">English (US)</SelectItem>
                <SelectItem value="es">Español</SelectItem>
                <SelectItem value="ar">العربية (Arabic)</SelectItem>
              </SelectContent>
            </Select>
          </div>
          
          <Separator className="border-border/40" />

          <div className="flex items-center justify-between">
            <div>
              <Label className="text-sm font-medium">{t('settings.theme')}</Label>
              <p className="text-xs text-muted-foreground mt-0.5">Customize your visual experience.</p>
            </div>
            <Select value={theme} onValueChange={(val) => setTheme(val as Theme)}>
              <SelectTrigger className="w-48 h-9 text-sm rounded-xl"><SelectValue placeholder={t('settings.theme')} /></SelectTrigger>
              <SelectContent>
                <SelectItem value="light">{t('settings.light')}</SelectItem>
                <SelectItem value="dark">{t('settings.dark')}</SelectItem>
                <SelectItem value="system">{t('settings.system')}</SelectItem>
                <SelectItem value="high-contrast-light">{t('settings.high_contrast_light')}</SelectItem>
                <SelectItem value="high-contrast-dark">{t('settings.high_contrast_dark')}</SelectItem>
                <SelectItem value="true-black">{t('settings.true_black')}</SelectItem>
              </SelectContent>
            </Select>
          </div>
          
          <Separator className="border-border/40" />
          
          <div className="flex items-center justify-between">
            <div>
              <Label className="text-sm font-medium">Compact Mode</Label>
              <p className="text-xs text-muted-foreground mt-0.5">Reduces row height and spacing for a dense data view.</p>
            </div>
            <Switch checked={compactMode} onCheckedChange={setCompactMode} />
          </div>
        </CardContent>
      </Card>

      {/* Lovable AI Toggle */}
      <Card className={`border-border/40 shadow-soft-sm rounded-2xl overflow-hidden ${lovableAIEnabled ? 'ring-2 ring-primary/30' : ''}`}>
        <CardHeader className="pb-3 bg-muted/20 border-b border-border/40">
          <CardTitle className="text-sm font-semibold text-foreground flex items-center gap-2">
            <Sparkles className="w-4 h-4 text-primary" /> Lovable AI
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3 pt-4">
          <div className="flex items-center justify-between">
            <div>
              <Label className="text-sm font-medium">Enable Lovable AI</Label>
              <p className="text-[10px] text-muted-foreground mt-0.5">
                Route all AI actions through Lovable Cloud AI. When enabled, all other provider APIs are bypassed.
              </p>
            </div>
            <Switch
              checked={lovableAIEnabled}
              onCheckedChange={async (val) => {
                setLovableAIEnabled(val);
                await StorageService.setSetting('lovable_ai_enabled', val);
                if (val) {
                  toast({ title: 'Lovable AI enabled', description: 'All AI actions will now use Lovable Cloud AI. Other providers are bypassed.' });
                } else {
                  toast({ title: 'Lovable AI disabled', description: 'AI routing reverted to configured providers.' });
                }
              }}
            />
          </div>
          {lovableAIEnabled && (
            <div className="flex items-start gap-2 p-2 rounded bg-primary/5 border border-primary/20">
              <Sparkles className="w-4 h-4 text-primary mt-0.5 shrink-0" />
              <div className="text-[10px] text-muted-foreground">
                <p className="font-medium text-foreground mb-0.5">Active — All AI routed through Lovable Cloud</p>
                <p>Provider API keys below are preserved but not used. Disable this toggle to revert to manual provider routing.</p>
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      {/* AI Providers — Tabbed */}
      <Card className={`border-border/40 shadow-soft-sm rounded-2xl overflow-hidden ${lovableAIEnabled ? 'opacity-50 pointer-events-none' : ''}`}>
        <CardHeader className="pb-3 bg-muted/20 border-b border-border/40">
          <CardTitle className="text-sm font-semibold text-foreground flex items-center gap-2">
            <Key className="w-4 h-4 text-primary" /> AI Providers & Configuration
            {lovableAIEnabled && (
              <Badge variant="secondary" className="text-[9px] ml-auto">Bypassed — Lovable AI active</Badge>
            )}
          </CardTitle>
        </CardHeader>
        <CardContent>
          <Tabs defaultValue="providers">
            <TabsList className="w-full">
              <TabsTrigger value="providers" className="flex-1 text-xs">Providers</TabsTrigger>
              <TabsTrigger value="strategy" className="flex-1 text-xs">
                <TrendingUp className="w-3 h-3 mr-1" /> Strategy
              </TabsTrigger>
              <TabsTrigger value="health" className="flex-1 text-xs">
                <Activity className="w-3 h-3 mr-1" /> Health
              </TabsTrigger>
            </TabsList>
            <TabsContent value="providers" className="space-y-4 mt-3">
              {renderProviderList()}
            </TabsContent>
            <TabsContent value="strategy" className="mt-3">
              {renderStrategyPanel()}
            </TabsContent>
            <TabsContent value="health" className="mt-3">
              {renderHealthDashboard()}
            </TabsContent>
          </Tabs>
        </CardContent>
      </Card>

      {/* Taxonomy & Concepts */}
      <Card className="border-border/40 shadow-soft-sm rounded-2xl overflow-hidden">
        <CardHeader className="pb-3 bg-muted/20 border-b border-border/40">
          <CardTitle className="text-sm font-semibold text-foreground flex items-center gap-2">
            <Sparkles className="w-4 h-4 text-primary" /> Taxonomy & Concepts
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-5 pt-4">
          <div className="space-y-2">
            <div>
              <Label className="text-sm font-medium">Taxonomy Tree</Label>
              <p className="text-[10px] text-muted-foreground mt-0.5">
                Define your subject/topic hierarchy. Format: <code className="bg-muted px-1 rounded text-[10px]">Subject &gt; Category &gt; Topic</code> — one per line.
                This taxonomy is pre-loaded in Auto Categorize (AI) and Knowledge Harvester.
              </p>
            </div>
            <textarea
              className="w-full min-h-[120px] rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring resize-y font-mono"
              placeholder={`Biology > Genetics > DNA Replication\nBiology > Physiology > Kidney Function\nPhysics > Mechanics > Newton's Laws\nChemistry > Organic > Hydrocarbons`}
              value={taxonomyConfig}
              onChange={(e) => setTaxonomyConfig(e.target.value)}
            />
          </div>

          <Separator className="border-border/40" />

          {/* Taxonomy Topics with Target Counts */}
          <div className="space-y-2">
            <div>
              <Label className="text-sm font-medium">Topic Targets (Knowledge Harvester)</Label>
              <p className="text-[10px] text-muted-foreground mt-0.5">
                Set MCQ generation targets per topic. Topics are auto-parsed from the taxonomy tree above.
              </p>
            </div>
            <Button
              size="sm"
              variant="outline"
              className="rounded-xl text-xs"
              onClick={() => {
                const lines = taxonomyConfig.split('\n').filter(l => l.includes('>'));
                const existing = new Map(taxonomyTopics.map(t => [`${t.subject}|${t.category}|${t.topic}`, t]));
                const updated: import('@/lib/types').TaxonomyTopic[] = lines.map(line => {
                  const parts = line.split('>').map(s => s.trim());
                  if (parts.length < 3) return null;
                  const [subject, category, topic] = parts;
                  const key = `${subject}|${category}|${topic}`;
                  const existing_entry = existing.get(key);
                  return existing_entry || {
                    id: crypto.randomUUID(),
                    subject, category, topic,
                    target_mcq_count: 50,
                    current_mcq_count: 0,
                    priority: 'medium' as const,
                    status: 'active' as const,
                    keywords: [],
                  };
                }).filter(Boolean) as import('@/lib/types').TaxonomyTopic[];
                setTaxonomyTopics(updated);
              }}
            >
              Sync from Taxonomy Tree
            </Button>

            {taxonomyTopics.length > 0 && (
              <div className="overflow-x-auto border rounded-lg">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b bg-muted/30">
                      <th className="text-left py-1.5 px-2">Topic</th>
                      <th className="text-center py-1.5 px-2 w-20">Target</th>
                      <th className="text-center py-1.5 px-2 w-20">Priority</th>
                    </tr>
                  </thead>
                  <tbody>
                    {taxonomyTopics.map((t, idx) => (
                      <tr key={t.id} className="border-b last:border-0">
                        <td className="py-1 px-2 text-[11px]">{t.subject} &gt; {t.topic}</td>
                        <td className="py-1 px-2">
                          <Input
                            type="number"
                            min={1}
                            className="h-6 text-[11px] w-16 mx-auto text-center"
                            value={t.target_mcq_count}
                            onChange={e => {
                              const val = Math.max(1, Number(e.target.value) || 1);
                              setTaxonomyTopics(prev => prev.map((item, i) => i === idx ? { ...item, target_mcq_count: val } : item));
                            }}
                          />
                        </td>
                        <td className="py-1 px-2 text-center">
                          <Select
                            value={t.priority}
                            onValueChange={v => setTaxonomyTopics(prev => prev.map((item, i) => i === idx ? { ...item, priority: v as 'high' | 'medium' | 'low' } : item))}
                          >
                            <SelectTrigger className="h-6 text-[10px] w-20 mx-auto"><SelectValue /></SelectTrigger>
                            <SelectContent>
                              <SelectItem value="high">High</SelectItem>
                              <SelectItem value="medium">Medium</SelectItem>
                              <SelectItem value="low">Low</SelectItem>
                            </SelectContent>
                          </Select>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <Separator className="border-border/40" />

          {/* Daily Generation Limit */}
          <div className="flex items-center justify-between">
            <div>
              <Label className="text-sm font-medium">Daily Generation Limit</Label>
              <p className="text-[10px] text-muted-foreground mt-0.5">Max MCQs the harvester can generate per day.</p>
            </div>
            <Input
              type="number"
              min={1}
              max={500}
              className="h-8 w-20 text-sm text-center"
              value={dailyGenLimit}
              onChange={e => setDailyGenLimit(Math.max(1, Number(e.target.value) || 60))}
            />
          </div>

          <Separator className="border-border/40" />

          <div className="space-y-2">
            <div>
              <Label className="text-sm font-medium">Custom Concept Dictionary</Label>
              <p className="text-[10px] text-muted-foreground mt-0.5">
                Add custom concept terms (one per line) to extend the built-in ~200 term dictionary.
                These are used for concept tag extraction during Auto Categorize and Knowledge Harvester.
              </p>
            </div>
            <textarea
              className="w-full min-h-[80px] rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring resize-y font-mono"
              placeholder={`indus valley civilization\nmohenjo daro\nquaid-e-azam\nMS Excel formulas`}
              value={conceptDictionary}
              onChange={(e) => setConceptDictionary(e.target.value)}
            />
          </div>

          <Button
            size="sm"
            variant="default"
            className="w-full rounded-xl"
            disabled={taxonomySaving}
            onClick={async () => {
              setTaxonomySaving(true);
              try {
                await StorageService.setSetting('taxonomy_config', taxonomyConfig);
                await StorageService.setSetting('concept_dictionary', conceptDictionary);
                await StorageService.setSetting('taxonomy_topics', taxonomyTopics);
                await StorageService.setSetting('daily_generation_limit', dailyGenLimit);
                toast({ title: 'Saved', description: 'Taxonomy, concepts, and harvester settings saved.' });
              } catch {
                toast({ title: 'Save failed', variant: 'destructive' });
              } finally {
                setTaxonomySaving(false);
              }
            }}
          >
            {taxonomySaving ? 'Saving...' : 'Save Taxonomy & Concepts'}
          </Button>
        </CardContent>
      </Card>

      {/* Database */}
      <Card className="border-border/40 shadow-soft-sm rounded-2xl overflow-hidden bg-muted/10">
        <CardHeader className="pb-3 bg-muted/30 border-b border-border/40">
          <CardTitle className="text-sm font-semibold flex items-center gap-2">
            <Database className="w-4 h-4" /> Database
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4 pt-4">
          <div className="flex items-center justify-between">
            <Label className="text-sm font-medium">Storage Used</Label>
            <Badge variant="secondary" className="font-mono text-xs">{dbSize}</Badge>
          </div>
          <div className="flex items-center justify-between">
            <Label className="text-sm font-medium">Engine</Label>
            <span className="text-xs font-mono text-muted-foreground bg-card px-2 py-0.5 rounded-md border border-border/40">IndexedDB (idb)</span>
          </div>
          <Separator className="my-2 border-border/40" />
          <div className="space-y-3">
            <div>
              <p className="text-sm font-semibold">Full Backup (Versioned)</p>
              <p className="text-xs text-muted-foreground mt-0.5">Export or restore the entire local database as a versioned JSON snapshot.</p>
            </div>
            <div className="flex flex-wrap gap-3">
              <Button size="sm" variant="outline" className="rounded-xl shadow-soft" onClick={handleExportFullBackup}>
                <Download className="w-3.5 h-3.5 mr-1.5" /> Export Full Backup
              </Button>
              <label>
                <input
                  type="file"
                  accept="application/json,.json"
                  className="hidden"
                  onChange={e => void handleImportFullBackup(e.target.files?.[0] || null)}
                />
                <Button size="sm" variant="secondary" asChild disabled={restoringBackup} className="rounded-xl shadow-soft cursor-pointer">
                  <span>
                    <Upload className="w-3.5 h-3.5 mr-1.5" /> {restoringBackup ? 'Restoring…' : 'Restore Backup'}
                  </span>
                </Button>
              </label>
            </div>
          </div>
          
          <Separator className="my-2 border-border/40" />
          
          <div className="space-y-3">
            <div>
              <p className="text-sm font-semibold flex items-center gap-1.5"><Cloud className="w-4 h-4 text-emerald-500" /> Private Cloud Backup (Google Drive)</p>
              <p className="text-xs text-muted-foreground mt-0.5">Securely sync your database directly to a private hidden folder in your personal Google Drive. <strong>This is a one-way overwrite (Local → Cloud).</strong></p>
            </div>
            
            {!driveToken ? (
              <div className="bg-muted/30 border border-dashed rounded-xl p-4 text-center">
                <p className="text-xs text-muted-foreground mb-3">Connect your Google Account to enable automatic private backups.</p>
                <Button variant="default" size="sm" className="rounded-xl shadow-sm text-xs" onClick={() => loginToDrive()}>
                  Link Google Drive
                </Button>
              </div>
            ) : (
              <div className="space-y-3">
                <div className="flex items-center justify-between text-xs p-2 bg-background border rounded-lg">
                  <span className="flex items-center gap-2 font-medium text-emerald-600 dark:text-emerald-400">
                    <div className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" /> Linked to Google Drive
                  </span>
                  <Button variant="ghost" size="sm" className="h-6 text-[10px] text-destructive px-2" onClick={() => {
                    setDriveToken(null);
                    DriveSyncQueueService.setToken(null);
                  }}>Disconnect</Button>
                </div>
                
                {syncProgress && (
                  <div className="text-[10px] text-muted-foreground font-mono bg-muted/50 p-2 rounded-lg text-center border">
                    {syncProgress}
                  </div>
                )}

                <div className="flex flex-wrap gap-2">
                  <Button variant="outline" size="sm" className="rounded-xl shadow-soft text-xs flex-1 border-emerald-500/50 hover:bg-emerald-500/10" disabled={syncingDrive} onClick={handlePushToDrive}>
                    <Upload className="w-3.5 h-3.5 mr-1.5" /> Push to Drive
                  </Button>
                  <Button variant="outline" size="sm" className="rounded-xl shadow-soft text-xs flex-1 text-destructive hover:bg-destructive/10" disabled={syncingDrive} onClick={handlePullFromDrive}>
                    <Download className="w-3.5 h-3.5 mr-1.5" /> Emergency Restore
                  </Button>
                </div>
              </div>
            )}
          </div>
        </CardContent>
      </Card>

      {/* Danger Zone */}
      <Card className="border-destructive/30 bg-destructive/[0.02] shadow-soft-sm rounded-2xl overflow-hidden">
        <CardHeader className="pb-3 bg-destructive/10 border-b border-destructive/20">
          <CardTitle className="text-sm font-bold text-destructive flex items-center gap-2">
            <AlertTriangle className="w-4 h-4" /> Danger Zone
          </CardTitle>
        </CardHeader>
        <CardContent className="pt-5">
          <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
            <div className="min-w-0">
              <p className="text-sm font-semibold text-foreground">Clear Current Dataset</p>
              <p className="text-xs text-muted-foreground mt-0.5 break-words">
                Permanently removes all questions, imports, and activity from <strong className="font-medium text-foreground">{activeDataset?.name || 'No dataset selected'}</strong>.
              </p>
            </div>
            <Button variant="destructive" size="sm" className="rounded-xl shadow-soft whitespace-nowrap" onClick={() => setShowClear(true)} disabled={!activeDataset}>
              Clear All Data
            </Button>
          </div>
        </CardContent>
      </Card>

      {/* Clear Dataset Dialog */}
      <Dialog open={showClear} onOpenChange={setShowClear}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Clear Dataset</DialogTitle>
            <DialogDescription>
              This will permanently delete all questions, import logs, and activity logs from "{activeDataset?.name}". The dataset itself will remain. This cannot be undone.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label className="text-sm">Type <strong>CLEAR</strong> to confirm:</Label>
            <Input
              value={clearConfirmText}
              onChange={e => setClearConfirmText(e.target.value)}
              placeholder="Type CLEAR to confirm"
            />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowClear(false)}>Cancel</Button>
            <Button variant="destructive" onClick={handleClearDataset} disabled={clearConfirmText !== 'CLEAR'}>
              Clear All Data
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Add Provider Dialog */}
      <Dialog open={showAddProvider} onOpenChange={setShowAddProvider}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Add AI Provider</DialogTitle>
            <DialogDescription>Configure a new AI provider instance.</DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div>
              <Label className="text-xs">Platform</Label>
              <Select value={newPlatform} onValueChange={v => setNewPlatform(v as AIPlatform)}>
                <SelectTrigger className="h-8 text-sm"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {PLATFORM_OPTIONS.map(p => (
                    <SelectItem key={p.value} value={p.value}>{p.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label className="text-xs">Model Name</Label>
              <Select value={newModelName || ''} onValueChange={v => setNewModelName(v)}>
                <SelectTrigger className="h-8 text-sm">
                  <SelectValue placeholder={PLATFORM_OPTIONS.find(p => p.value === newPlatform)?.placeholder || 'Select model'} />
                </SelectTrigger>
                <SelectContent>
                  {(PLATFORM_MODELS[newPlatform] || []).map(m => (
                    <SelectItem key={m} value={m}>{m}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {newPlatform === 'vertex' && (
              <p className="text-[10px] text-muted-foreground bg-muted/50 p-2 rounded">
                <strong>Premium Tier:</strong> Add a Gemini API key for direct Google API calls (recommended), or leave keyless to use the vertex-proxy edge function with a GCP service account.
              </p>
            )}
            {newPlatform === 'cloudflare' && (
              <div>
                <Label className="text-xs">Cloudflare Account ID</Label>
                <Input
                  value={newCloudflareAccountId}
                  onChange={e => setNewCloudflareAccountId(e.target.value)}
                  placeholder="Paste your Cloudflare Account ID"
                  className="h-8 text-sm"
                />
              </div>
            )}
            {newPlatform === 'kaggle' && (
              <div>
                <Label className="text-xs">Kaggle Tunnel URL</Label>
                <Input
                  value={newKaggleTunnelUrl}
                  onChange={e => setNewKaggleTunnelUrl(e.target.value)}
                  placeholder="https://your-tunnel.ngrok-free.app"
                  className="h-8 text-sm"
                />
              </div>
            )}
            <div className="flex gap-3">
              <div className="flex-1">
                <Label className="text-xs">Priority (1 = highest)</Label>
                <Input type="number" min={1} value={newPriority} onChange={e => setNewPriority(Number(e.target.value))} className="h-8 text-sm" />
              </div>
              <div className="flex-1">
                <Label className="text-xs">Rotation Mode</Label>
                <Select value={newRotation} onValueChange={v => setNewRotation(v as AIRotationMode)}>
                  <SelectTrigger className="h-8 text-sm"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="failover">Failover</SelectItem>
                    <SelectItem value="round_robin">Round Robin</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <Switch checked={newExperimental} onCheckedChange={setNewExperimental} />
              <Label className="text-xs">Experimental (free-tier)</Label>
            </div>
            <div>
              <Label className="text-xs">API Key</Label>
              <Input
                value={newApiKey}
                onChange={e => setNewApiKey(e.target.value)}
                placeholder="sk-... or paste your API key"
                type="password"
                className="h-8 text-sm font-mono"
              />
              <p className="text-[10px] text-muted-foreground mt-1">Your key is stored locally in the browser only.</p>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowAddProvider(false)}>Cancel</Button>
            <Button onClick={handleAddProvider}>Add Provider</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Add Key Dialog */}
      <Dialog open={!!showAddKey} onOpenChange={() => setShowAddKey(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Add API Key</DialogTitle>
            <DialogDescription>Enter your API key for this provider.</DialogDescription>
          </DialogHeader>
          <Input
            value={newApiKey}
            onChange={e => setNewApiKey(e.target.value)}
            placeholder="sk-..."
            className="h-8 text-sm font-mono"
            type="password"
          />
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowAddKey(null)}>Cancel</Button>
            <Button onClick={() => showAddKey && handleAddKey(showAddKey)} disabled={!newApiKey.trim()}>Add Key</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Delete Provider Confirmation */}
      <Dialog open={!!showDeleteProvider} onOpenChange={() => setShowDeleteProvider(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete Provider</DialogTitle>
            <DialogDescription>This will delete the provider and all its API keys. This cannot be undone.</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowDeleteProvider(null)}>Cancel</Button>
            <Button variant="destructive" onClick={() => showDeleteProvider && handleDeleteProvider(showDeleteProvider)}>Delete</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
