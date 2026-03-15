import React, { useEffect, useState, useCallback, useRef, useMemo } from 'react';
import { useDataset } from '@/contexts/DatasetContext';
import { StorageService } from '@/services/StorageService';
import { ValidationService } from '@/services/ValidationService';
import { exportDatasetBundle } from '@/services/ExportBundleService';
import type { Question } from '@/lib/types';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Progress } from '@/components/ui/progress';
import { Download, Copy, AlertTriangle, Lock, FileJson, FileSpreadsheet, Shield, Loader2, Files, Merge, FileText, Plus, Trash2, Settings2, Pencil, LayoutList, Archive } from 'lucide-react';
import { EmptyState } from '@/components/EmptyState';
import { useToast } from '@/hooks/use-toast';
import JSZip from 'jszip';
import { useProgressTask } from '@/hooks/useProgressTask';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog';

type ExportProfile = 'clean' | 'audit' | 'custom';
type ExportFormat = 'json' | 'csv' | 'mcqsbundle';
type ExportScope = 'merged' | 'per-file' | 'category';

/** All possible Question fields available for custom schema mapping */
const ALL_QUESTION_FIELDS = [
  'question', 'option_a', 'option_b', 'option_c', 'option_d',
  'correct_option', 'explanation', 'subject', 'topic', 'difficulty',
  'tags', 'integrity_score', 'status', 'parser_version',
  'created_at', 'updated_at', 'source_line_start', 'source_line_end',
  'source_file', 'raw_block_text',
] as const;

export interface CustomJsonSchema {
  id: string;
  name: string;
  fields: Array<{ source: string; target: string }>;
  is_default?: boolean;
}

const DEFAULT_SCHEMA: CustomJsonSchema = {
  id: '__default__',
  name: 'MCQ Standard',
  fields: [
    { source: 'question', target: 'question' },
    { source: 'option_a', target: 'option_a' },
    { source: 'option_b', target: 'option_b' },
    { source: 'option_c', target: 'option_c' },
    { source: 'option_d', target: 'option_d' },
    { source: 'correct_option', target: 'correct_option' },
    { source: 'explanation', target: 'explanation' },
  ],
  is_default: true,
};

/** Normalize a correct_option value to a canonical single uppercase letter A-D.
 * Handles: 'A', 'a', 'option_a', 'option_b', '1','2','3','4', full answer text matching options. */
function canonicalizeAnswer(raw: any, q: Question): string {
  const t = String(raw || '').trim();
  if (!t) return '';
  // Already a single letter A-D
  if (/^[A-Da-d]$/.test(t)) return t.toUpperCase();
  // option_a / option_b / option_c / option_d
  const optNameMatch = t.match(/^option_([a-dA-D])$/i);
  if (optNameMatch) return optNameMatch[1].toUpperCase();
  // Numeric 1-4
  const numMatch = t.match(/^([1-4])$/);
  if (numMatch) return String.fromCharCode(64 + parseInt(numMatch[1]));
  // letter followed by . or ) or : "A." "B)" "A:"
  const letterDotMatch = t.match(/^([A-Da-d])[.):]/);
  if (letterDotMatch) return letterDotMatch[1].toUpperCase();
  // Parenthesized: "(B)"
  const parenMatch = t.match(/^\(([A-Da-d])\)/i);
  if (parenMatch) return parenMatch[1].toUpperCase();
  // Full-text answer: match against option values
  const tLow = t.toLowerCase();
  const pairs: [string, string][] = [
    ['A', String(q.option_a || '').toLowerCase().trim()],
    ['B', String(q.option_b || '').toLowerCase().trim()],
    ['C', String(q.option_c || '').toLowerCase().trim()],
    ['D', String(q.option_d || '').toLowerCase().trim()],
  ];
  // Exact match
  for (const [letter, opt] of pairs) { if (opt && opt === tLow) return letter; }
  // Partial: option contains answer
  for (const [letter, opt] of pairs) { if (opt && opt.includes(tLow)) return letter; }
  // Partial: answer contains option
  for (const [letter, opt] of pairs) { if (opt && opt.length > 3 && tLow.includes(opt)) return letter; }
  // Any stray letter A-D
  const stray = t.match(/\b([A-Da-d])\b/);
  if (stray) return stray[1].toUpperCase();
  return t.toUpperCase(); // return as-is; ValidationService will flag it
}

/** Clean a text field: strip citation markers, control chars, excess whitespace */
function cleanField(val: any): string {
  // eslint-disable-next-line no-control-regex
  return String(val || '')
    .replace(/\[cite_start\]/gi, '')
    .replace(/\[cite:[^\]]+\]/gi, '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '') // control chars
    .replace(/\s+/g, ' ')
    .trim();
}

/** Sanitize a question for external export: normalize answer + clean text fields */
function sanitizeForExport(q: Question): Question {
  return {
    ...q,
    question: cleanField(q.question),
    option_a: cleanField(q.option_a),
    option_b: cleanField(q.option_b),
    option_c: cleanField(q.option_c),
    option_d: cleanField(q.option_d),
    explanation: cleanField(q.explanation),
    correct_option: canonicalizeAnswer(q.correct_option || '', q),
  };
}

/** Deduplicate questions by normalized question stem, keeping the first occurrence */
function deduplicateQuestions(questions: Question[]): { unique: Question[]; removedCount: number } {
  const seen = new Set<string>();
  const unique: Question[] = [];
  let removedCount = 0;
  for (const q of questions) {
    const key = String(q.question || '').toLowerCase().trim().replace(/\s+/g, ' ');
    if (!key) { unique.push(q); continue; }
    if (seen.has(key)) { removedCount++; continue; }
    seen.add(key);
    unique.push(q);
  }
  return { unique, removedCount };
}

/** Map a question to a custom schema object */
function applySchema(q: Question, schema: CustomJsonSchema): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const { source, target } of schema.fields) {
    const val = q[source as keyof Question];
    out[target] = val ?? '';
  }
  return out;
}

/** Chunked async serialization — yields to UI every 500 rows */
async function formatExportChunked(
  rawQuestions: Question[],
  profile: ExportProfile,
  format: ExportFormat,
  onProgress?: (pct: number) => void,
  customSchema?: CustomJsonSchema,
): Promise<{ content: string; removedDuplicates: number }> {
  const CHUNK = 500;
  // Sanitize + deduplicate
  const sanitized = rawQuestions.map(sanitizeForExport);
  const { unique: questions, removedCount: removedDuplicates } = deduplicateQuestions(sanitized);

  if (format === 'csv') {
    const cleanHeaders = ['question', 'option_a', 'option_b', 'option_c', 'option_d', 'correct_option', 'explanation'];
    const auditHeaders = [...cleanHeaders, 'subject', 'topic', 'difficulty', 'tags', 'integrity_score', 'status', 'parser_version', 'created_at', 'updated_at', 'source_line_start', 'source_line_end'];
    const customHeaders = customSchema ? customSchema.fields.map(f => f.target) : cleanHeaders;
    const headers = profile === 'custom' ? customHeaders : profile === 'clean' ? cleanHeaders : auditHeaders;
    const parts: string[] = [headers.join(',')];

    for (let i = 0; i < questions.length; i += CHUNK) {
      const end = Math.min(i + CHUNK, questions.length);
      for (let j = i; j < end; j++) {
        const q = questions[j];
        const mapped = profile === 'custom' && customSchema ? applySchema(q, customSchema) : q;
        const row = headers.map(h => {
          const val = (mapped as Record<string, unknown>)[h];
          const str = Array.isArray(val) ? val.join('; ') : String(val || '');
          return str.includes(',') || str.includes('"') || str.includes('\n') ? `"${str.replace(/"/g, '""')}"` : str;
        }).join(',');
        parts.push(row);
      }
      onProgress?.(Math.round((end / questions.length) * 100));
      await new Promise(r => setTimeout(r, 0));
    }
    return { content: parts.join('\n'), removedDuplicates: 0 };
  }

  // JSON — build array string in chunks
  if (profile === 'custom' && customSchema) {
    const parts: string[] = [];
    for (let i = 0; i < questions.length; i += CHUNK) {
      const end = Math.min(i + CHUNK, questions.length);
      for (let j = i; j < end; j++) {
        parts.push(JSON.stringify(applySchema(questions[j], customSchema), null, 2));
      }
      onProgress?.(Math.round((end / questions.length) * 100));
      await new Promise(r => setTimeout(r, 0));
    }
    return { content: '[\n' + parts.join(',\n') + '\n]', removedDuplicates };
  }

  if (profile === 'clean') {
    const parts: string[] = [];
    for (let i = 0; i < questions.length; i += CHUNK) {
      const end = Math.min(i + CHUNK, questions.length);
      for (let j = i; j < end; j++) {
        const q = questions[j];
        parts.push(JSON.stringify({
          question: q.question, option_a: q.option_a, option_b: q.option_b,
          option_c: q.option_c, option_d: q.option_d, correct_option: q.correct_option,
          explanation: q.explanation,
        }, null, 2));
      }
      onProgress?.(Math.round((end / questions.length) * 100));
      await new Promise(r => setTimeout(r, 0));
    }
    return { content: '[\n' + parts.join(',\n') + '\n]', removedDuplicates };
  }

  // Audit JSON
  const parts: string[] = [];
  for (let i = 0; i < questions.length; i += CHUNK) {
    const end = Math.min(i + CHUNK, questions.length);
    for (let j = i; j < end; j++) {
      parts.push(JSON.stringify(questions[j], null, 2));
    }
    onProgress?.(Math.round((end / questions.length) * 100));
    await new Promise(r => setTimeout(r, 0));
  }
  return { content: '[\n' + parts.join(',\n') + '\n]', removedDuplicates };
}

/** Sync version for small previews */
function formatExportSync(rawQuestions: Question[], profile: ExportProfile, format: ExportFormat, customSchema?: CustomJsonSchema): string {
  // Sanitize + deduplicate for preview too
  const sanitized = rawQuestions.map(sanitizeForExport);
  const { unique: questions } = deduplicateQuestions(sanitized);

  if (format === 'csv') {
    const cleanHeaders = ['question', 'option_a', 'option_b', 'option_c', 'option_d', 'correct_option', 'explanation'];
    const auditHeaders = [...cleanHeaders, 'subject', 'topic', 'difficulty', 'tags', 'integrity_score', 'status', 'parser_version', 'created_at', 'updated_at', 'source_line_start', 'source_line_end'];
    const customHeaders = customSchema ? customSchema.fields.map(f => f.target) : cleanHeaders;
    const headers = profile === 'custom' ? customHeaders : profile === 'clean' ? cleanHeaders : auditHeaders;
    const rows = questions.map(q => {
      const mapped = profile === 'custom' && customSchema ? applySchema(q, customSchema) : q;
      return headers.map(h => {
        const val = (mapped as Record<string, unknown>)[h];
        const str = Array.isArray(val) ? val.join('; ') : String(val || '');
        return str.includes(',') || str.includes('"') || str.includes('\n') ? `"${str.replace(/"/g, '""')}"` : str;
      }).join(',');
    });
    return [headers.join(','), ...rows].join('\n');
  }
  if (profile === 'custom' && customSchema) {
    return JSON.stringify(questions.map(q => applySchema(q, customSchema)), null, 2);
  }
  if (profile === 'clean') {
    const clean = questions.map(q => ({
      question: q.question, option_a: q.option_a, option_b: q.option_b,
      option_c: q.option_c, option_d: q.option_d, correct_option: q.correct_option,
      explanation: q.explanation,
    }));
    return JSON.stringify(clean, null, 2);
  }
  return JSON.stringify(questions, null, 2);
}

export default function ExportCenter() {
  const { activeDataset } = useDataset();
  const { toast } = useToast();
  const { startProgress, updateProgress, endProgress } = useProgressTask();
  const [questions, setQuestions] = useState<Question[]>([]);
  const [profile, setProfile] = useState<ExportProfile>('clean');
  const [format, setFormat] = useState<ExportFormat>('json');
  const [preview, setPreview] = useState('');
  const [stats, setStats] = useState({ total: 0, complete: 0, incomplete: 0, flagged: 0, duplicateCount: 0 });
  const [hash, setHash] = useState('');
  const [exporting, setExporting] = useState(false);
  const [exportProgress, setExportProgress] = useState<{ current: number; total: number; fileName: string } | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadProgress, setLoadProgress] = useState({ loaded: 0, total: 0 });
  const questionsRef = useRef<Question[]>([]);
  const [exportScope, setExportScope] = useState<ExportScope>('merged');
  const [sourceFiles, setSourceFiles] = useState<string[]>([]);
  const [selectedFile, setSelectedFile] = useState<string>('all');
  const [institutionalMode, setInstitutionalMode] = useState(false);

  // Custom schema state
  const [customSchemas, setCustomSchemas] = useState<CustomJsonSchema[]>([]);
  const [activeSchemaId, setActiveSchemaId] = useState<string>(DEFAULT_SCHEMA.id);
  const [showSchemaEditor, setShowSchemaEditor] = useState(false);
  const [editingSchema, setEditingSchema] = useState<CustomJsonSchema | null>(null);

  const activeSchema = useMemo(() => {
    if (activeSchemaId === DEFAULT_SCHEMA.id) return DEFAULT_SCHEMA;
    return customSchemas.find(s => s.id === activeSchemaId) || DEFAULT_SCHEMA;
  }, [activeSchemaId, customSchemas]);

  // Load custom schemas
  useEffect(() => {
    StorageService.getSetting('custom_export_schemas').then((val: any) => {
      if (Array.isArray(val)) setCustomSchemas(val);
    });
    StorageService.getSetting('active_export_schema_id').then((val: any) => {
      if (val) setActiveSchemaId(val);
    });
  }, []);

  const saveSchemas = async (schemas: CustomJsonSchema[]) => {
    setCustomSchemas(schemas);
    await StorageService.setSetting('custom_export_schemas', schemas);
  };

  const handleSaveSchema = async (schema: CustomJsonSchema) => {
    const existing = customSchemas.findIndex(s => s.id === schema.id);
    let updated: CustomJsonSchema[];
    if (existing >= 0) {
      updated = [...customSchemas];
      updated[existing] = schema;
    } else {
      updated = [...customSchemas, schema];
    }
    await saveSchemas(updated);
    setActiveSchemaId(schema.id);
    await StorageService.setSetting('active_export_schema_id', schema.id);
    setShowSchemaEditor(false);
    setEditingSchema(null);
    toast({ title: 'Schema saved', description: schema.name });
  };

  const handleDeleteSchema = async (id: string) => {
    const updated = customSchemas.filter(s => s.id !== id);
    await saveSchemas(updated);
    if (activeSchemaId === id) {
      setActiveSchemaId(DEFAULT_SCHEMA.id);
      await StorageService.setSetting('active_export_schema_id', DEFAULT_SCHEMA.id);
    }
  };

  useEffect(() => {
    StorageService.isInstitutionalModeEnabled().then(setInstitutionalMode).catch(() => setInstitutionalMode(false));
    if (!activeDataset) return;
    setLoading(true);
    setLoadProgress({ loaded: 0, total: 0 });
    setQuestions([]);
    setPreview('');
    setHash('');

    StorageService.getQuestionsChunked(activeDataset.id, 500, (_batch, totalLoaded) => {
      setLoadProgress(p => ({ ...p, loaded: totalLoaded }));
    }).then(qs => {
      questionsRef.current = qs;
      setQuestions(qs);

      const files = new Set<string>();
      for (const q of qs) { if (q.source_file) files.add(q.source_file); }
      const fileList = Array.from(files).sort();
      setSourceFiles(fileList);
      if (fileList.length > 1) setExportScope('per-file');

      const seen = new Map<string, number>();
      for (const q of qs) {
        if (!q.question) continue;
        const norm = q.question.toLowerCase().trim().replace(/\s+/g, ' ');
        seen.set(norm, (seen.get(norm) || 0) + 1);
      }
      let dupCount = 0;
      for (const [, count] of seen) { if (count > 1) dupCount += count; }

      setStats({
        total: qs.length,
        complete: qs.filter(q => q.status === 'complete').length,
        incomplete: qs.filter(q => q.status === 'incomplete').length,
        flagged: qs.filter(q => q.status === 'flagged').length,
        duplicateCount: dupCount,
      });
      setLoading(false);
    }).catch(err => {
      console.error('ExportCenter load failed:', err);
      toast({ title: 'Database operation failed', description: 'Try refreshing the page.', variant: 'destructive' });
      setLoading(false);
    });
  }, [activeDataset]);

  const sourceFileCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const q of questions) { counts.set(q.source_file || '', (counts.get(q.source_file || '') || 0) + 1); }
    return counts;
  }, [questions]);

  const getFilteredQuestions = useCallback(() => {
    if (exportScope === 'merged') return questionsRef.current;
    if (selectedFile === 'all') return questionsRef.current;
    return questionsRef.current.filter(q => q.source_file === selectedFile);
  }, [exportScope, selectedFile]);

  // Preview — sync, only first 50
  useEffect(() => {
    if (loading || questions.length === 0) return;
    const filtered = exportScope === 'merged' || selectedFile === 'all'
      ? questions : questions.filter(q => q.source_file === selectedFile);
    const previewSlice = filtered.slice(0, 50);
    const content = formatExportSync(previewSlice, profile, format, profile === 'custom' ? activeSchema : undefined);
    const suffix = filtered.length > 50 ? `\n\n... and ${filtered.length - 50} more questions (full content included in download)` : '';
    setPreview(content + suffix);

    crypto.subtle.digest('SHA-256', new TextEncoder().encode(content)).then(buf => {
      const arr = Array.from(new Uint8Array(buf));
      setHash(arr.map(b => b.toString(16).padStart(2, '0')).join(''));
    }).catch(() => setHash('unavailable'));
  }, [questions, profile, format, loading, exportScope, selectedFile, activeSchema]);

  const preExportCheck = async (): Promise<boolean> => {
    if (!activeDataset) return false;
    if (institutionalMode) {
      const duplicates = ValidationService.detectDuplicates(questionsRef.current);
      if (duplicates.size > 0) {
        toast({ title: 'Export blocked', description: 'Institutional Mode requires duplicate detection resolution before export.', variant: 'destructive' });
        return false;
      }
      await StorageService.createDatasetSnapshot(activeDataset.id, 'institutional-preexport');
    }
    const mismatch = questions.filter(q => q.dataset_id !== activeDataset.id);
    if (mismatch.length > 0) {
      toast({ title: 'Export blocked', description: 'Cross-dataset contamination detected. Please reload and try again.', variant: 'destructive' });
      return false;
    }
    if (activeDataset.health_score < 60) {
      const proceed = window.confirm(`This dataset has significant structural issues (health: ${activeDataset.health_score}%). Export anyway?`);
      if (!proceed) return false;
    }
    if (stats.total > 0 && stats.duplicateCount / stats.total > 0.2) {
      const proceed = window.confirm(`${stats.duplicateCount} questions (${Math.round(stats.duplicateCount / stats.total * 100)}%) are duplicates. Export anyway?`);
      if (!proceed) return false;
    }
    return true;
  };

  const downloadBlob = (content: string, fileName: string) => {
    const blob = new Blob([content], { type: format === 'csv' ? 'text/csv' : 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleDownload = async () => {
    if (!(await preExportCheck())) return;
    setExporting(true);
    startProgress('Preparing export…');
    await new Promise(r => setTimeout(r, 0));

    try {
      let totalRemoved = 0;

      if (exportScope === 'per-file' && selectedFile === 'all' && sourceFiles.length > 1) {
        const filesToExport = [...sourceFiles];
        const noSource = questionsRef.current.filter(q => !q.source_file);
        if (noSource.length > 0) filesToExport.push('__unsourced__');

        for (let i = 0; i < filesToExport.length; i++) {
          const file = filesToExport[i];
          const isUnsourced = file === '__unsourced__';
          setExportProgress({ current: i + 1, total: filesToExport.length, fileName: isUnsourced ? 'Unsourced questions' : file });
          updateProgress(Math.round(((i + 1) / filesToExport.length) * 100), `Exporting file ${i + 1} of ${filesToExport.length}…`);
          await new Promise(r => setTimeout(r, 10));

          const fileQs = isUnsourced ? noSource : questionsRef.current.filter(q => q.source_file === file);
          if (fileQs.length === 0) continue;

          const { content, removedDuplicates } = await formatExportChunked(fileQs, profile, format, undefined, profile === 'custom' ? activeSchema : undefined);
          totalRemoved += removedDuplicates;
          const baseName = isUnsourced ? 'unsourced' : file.replace(/\.[^.]+$/, '');
          downloadBlob(content, `${baseName}_${profile}_${new Date().toISOString().split('T')[0]}.${format}`);
          await new Promise(r => setTimeout(r, 300));
        }
      } else {
        setExportProgress({ current: 1, total: 1, fileName: 'Generating export...' });
        const filtered = getFilteredQuestions();
        const { content, removedDuplicates } = await formatExportChunked(filtered, profile, format, (pct) => {
          updateProgress(pct, `Serializing… ${pct}%`);
        }, profile === 'custom' ? activeSchema : undefined);
        totalRemoved = removedDuplicates;
        let baseName = activeDataset?.name || 'export';
        if (exportScope === 'per-file' && selectedFile && selectedFile !== 'all') {
          baseName = selectedFile === '__unsourced__' ? 'unsourced' : selectedFile.replace(/\.[^.]+$/, '');
        }
        downloadBlob(content, `${baseName}_${profile}_${new Date().toISOString().split('T')[0]}.${format}`);
      }

      if (activeDataset) await StorageService.logActivity(activeDataset.id, 'bulk_action', '', `Dataset exported (${format}/${profile})`);

      const dedupMsg = totalRemoved > 0 ? ` ${totalRemoved} duplicate${totalRemoved > 1 ? 's' : ''} removed automatically.` : '';
      toast({ title: 'Export complete', description: `File ready for download.${dedupMsg}` });
    } catch (err) {
      console.error('Export failed:', err);
      toast({ title: 'Export failed', description: 'An error occurred during export.', variant: 'destructive' });
    } finally {
      setExporting(false);
      setExportProgress(null);
      endProgress();
    }
  };


  const handleBundleExport = async () => {
    if (!activeDataset) return;
    setExporting(true);
    try {
      if (institutionalMode) await StorageService.createDatasetSnapshot(activeDataset.id, 'bundle-export');
      const { blob, fileName } = await exportDatasetBundle(activeDataset.id);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      a.click();
      URL.revokeObjectURL(url);
      await StorageService.logActivity(activeDataset.id, 'bulk_action', '', 'Dataset exported (.mcqsbundle)');
      toast({ title: 'Bundle exported', description: fileName });
    } catch (err) {
      toast({ title: 'Bundle export failed', variant: 'destructive' });
    } finally {
      setExporting(false);
    }
  };

  const handleCategoryZipExport = async () => {
    if (!(await preExportCheck())) return;
    setExporting(true);
    startProgress('Generating category ZIP...');
    
    try {
      const zip = new JSZip();
      const allQs = getFilteredQuestions();
      
      // Group by category (supports multi-category export)
      const categoryGroups = new Map<string, Question[]>();
      for (const q of allQs) {
        const cats = (q.categories && q.categories.length > 0)
          ? q.categories
          : [q.category?.trim() || 'Uncategorized'];
          
        for (const cat of cats) {
          const trimmedCat = cat.trim();
          if (!trimmedCat) continue;
          const group = categoryGroups.get(trimmedCat) || [];
          group.push(q);
          categoryGroups.set(trimmedCat, group);
        }
      }
      
      let i = 0;
      const categories = Array.from(categoryGroups.keys());
      
      for (const cat of categories) {
        const group = categoryGroups.get(cat)!;
        setExportProgress({ current: i + 1, total: categories.length, fileName: `${cat}.json` });
        updateProgress(Math.round(((i + 1) / categories.length) * 100), `Processing ${cat}...`);
        
        const { content } = await formatExportChunked(
          group, 
          profile, 
          'json', 
          undefined, 
          profile === 'custom' ? activeSchema : undefined
        );
        
        const safeName = cat.replace(/[^a-z0-9-_]/gi, '_').toLowerCase();
        zip.file(`${safeName}.json`, content);
        i++;
      }
      
      const zipBlob = await zip.generateAsync({ type: 'blob' });
      const zipName = `${activeDataset?.name}_categories_${new Date().toISOString().split('T')[0]}.zip`;
      
      const url = URL.createObjectURL(zipBlob);
      const a = document.createElement('a');
      a.href = url;
      a.download = zipName;
      a.click();
      URL.revokeObjectURL(url);
      
      if (activeDataset) await StorageService.logActivity(activeDataset.id, 'bulk_action', '', `Dataset exported as category ZIP`);
      toast({ title: 'ZIP Export Complete', description: `Created ${categories.length} files by category.` });
    } catch (err) {
      console.error('ZIP Export failed:', err);
      toast({ title: 'ZIP Export failed', variant: 'destructive' });
    } finally {
      setExporting(false);
      setExportProgress(null);
      endProgress();
    }
  };

  const handleCopy = async () => {
    if (!(await preExportCheck())) return;
    setExporting(true);
    startProgress('Copying to clipboard…');
    await new Promise(r => setTimeout(r, 0));
    try {
      const { content, removedDuplicates } = await formatExportChunked(getFilteredQuestions(), profile, format, (pct) => {
        updateProgress(pct, `Serializing… ${pct}%`);
      }, profile === 'custom' ? activeSchema : undefined);
      await navigator.clipboard.writeText(content);
      const dedupMsg = removedDuplicates > 0 ? ` ${removedDuplicates} duplicate${removedDuplicates > 1 ? 's' : ''} removed.` : '';
      toast({ title: 'Copied to clipboard', description: dedupMsg || undefined });
    } catch (err) {
      console.error('Copy failed:', err);
      toast({ title: 'Copy failed', description: 'An error occurred.', variant: 'destructive' });
    } finally {
      setExporting(false);
      endProgress();
    }
  };

  if (!activeDataset) {
    return (
      <EmptyState
        icon={Download}
        title="No Dataset Selected"
        subtitle="Select or create a dataset to export questions."
        actionLabel="Create Dataset"
        onAction={() => document.querySelector<HTMLButtonElement>('[data-create-dataset]')?.click()}
      />
    );
  }

  const hasIssues = stats.incomplete > 0 || stats.flagged > 0;

  if (loading) {
    return (
      <div className="space-y-6 max-w-5xl">
        <h1 className="text-lg font-semibold">Export Center</h1>
        <Card className="max-w-md mx-auto">
          <CardContent className="pt-6 space-y-4">
            <div className="flex items-center gap-3">
              <Loader2 className="w-5 h-5 animate-spin text-primary" />
              <span className="text-sm font-medium">Loading questions...</span>
            </div>
            <Progress value={loadProgress.total > 0 ? (loadProgress.loaded / loadProgress.total) * 100 : undefined} className="h-2" />
            <p className="text-xs text-muted-foreground">{loadProgress.loaded.toLocaleString()} questions loaded</p>
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="space-y-6 max-w-5xl">
      <h1 className="text-lg font-semibold">Export Center</h1>

      {/* Export overlay */}
      {exporting && (
        <div className="fixed inset-0 bg-background/80 backdrop-blur-sm z-50 flex items-center justify-center">
          <Card className="w-96">
            <CardContent className="pt-6 space-y-4 text-center">
              <Loader2 className="w-8 h-8 animate-spin mx-auto text-primary" />
              {exportProgress && exportProgress.total > 1 ? (
                <>
                  <p className="text-sm font-medium">
                    Generating file {exportProgress.current} of {exportProgress.total}
                  </p>
                  <p className="text-xs text-muted-foreground truncate max-w-[280px] mx-auto">
                    {exportProgress.fileName}
                  </p>
                  <Progress value={(exportProgress.current / exportProgress.total) * 100} className="h-2" />
                  <p className="text-[10px] text-muted-foreground">
                    {Math.round((exportProgress.current / exportProgress.total) * 100)}% complete
                  </p>
                </>
              ) : (
                <>
                  <p className="text-sm font-medium">Preparing export...</p>
                  <Progress className="h-2" />
                </>
              )}
            </CardContent>
          </Card>
        </div>
      )}

      {/* Pre-export validation */}
      {hasIssues && (
        <Card className="border-status-flagged/50">
          <CardContent className="flex items-start gap-3 pt-4 pb-4">
            <AlertTriangle className="w-5 h-5 text-status-flagged shrink-0 mt-0.5" />
            <div className="flex-1">
              <p className="text-sm font-medium">Dataset has quality issues</p>
              <p className="text-xs text-muted-foreground mt-1">
                {stats.incomplete} incomplete and {stats.flagged} flagged questions found.
                You can still export, but consider fixing these issues first.
              </p>
            </div>
          </CardContent>
        </Card>
      )}

      <div className="grid lg:grid-cols-[280px_1fr] gap-6">
        {/* Controls */}
        <div className="space-y-4">
          <Card className="border-border/40 shadow-soft-sm rounded-2xl overflow-hidden">
            <CardHeader className="pb-3 bg-muted/20 border-b border-border/40">
              <CardTitle className="text-sm font-semibold text-foreground">Export Profile</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3 pt-4">
              <button
                onClick={() => setProfile('clean')}
                disabled={exporting}
                className={`w-full text-left p-4 rounded-xl border transition-all duration-200 ${
                  profile === 'clean' ? 'border-primary/30 bg-primary/5 shadow-soft' : 'hover:bg-muted/50 border-border/40'
                }`}
              >
                <div className="flex items-center gap-2">
                  <FileJson className="w-4 h-4 text-status-complete" />
                  <span className="text-sm font-semibold">Clean Export</span>
                </div>
                <p className="text-xs text-muted-foreground mt-1.5 leading-relaxed">
                  Question content only — no scores, metadata, or internal IDs. Ready for LMS or sharing.
                </p>
              </button>
              <button
                onClick={() => setProfile('audit')}
                disabled={exporting}
                className={`w-full text-left p-4 rounded-xl border transition-all duration-200 ${
                  profile === 'audit' ? 'border-primary/30 bg-primary/5 shadow-soft' : 'hover:bg-muted/50 border-border/40'
                }`}
              >
                <div className="flex items-center gap-2">
                  <Shield className="w-4 h-4 text-status-flagged" />
                  <span className="text-sm font-semibold">Audit Export</span>
                </div>
                <p className="text-xs text-muted-foreground mt-1.5 leading-relaxed">
                  Full data including integrity scores, status, timestamps, parser version, and raw text.
                </p>
              </button>

              {/* Custom Schema Export */}
              <button
                onClick={() => setProfile('custom')}
                disabled={exporting}
                className={`w-full text-left p-4 rounded-xl border transition-all duration-200 ${
                  profile === 'custom' ? 'border-primary/30 bg-primary/5 shadow-soft' : 'hover:bg-muted/50 border-border/40'
                }`}
              >
                <div className="flex items-center gap-2">
                  <Settings2 className="w-4 h-4 text-primary" />
                  <span className="text-sm font-semibold">Custom Schema</span>
                </div>
                <p className="text-xs text-muted-foreground mt-1.5 leading-relaxed">
                  Export using your own JSON field mapping. Define once, reuse everywhere.
                </p>
              </button>

              {profile === 'custom' && (
                <div className="space-y-2 pt-2 border-t border-border/40">
                  <div className="flex items-center justify-between">
                    <Label className="text-xs font-medium text-muted-foreground">Active Schema</Label>
                    <Button
                      size="sm" variant="ghost" className="h-6 text-[10px] gap-1"
                      onClick={() => { setEditingSchema(null); setShowSchemaEditor(true); }}
                    >
                      <Plus className="w-3 h-3" /> New
                    </Button>
                  </div>

                  {/* Default schema */}
                  <button
                    onClick={() => { setActiveSchemaId(DEFAULT_SCHEMA.id); StorageService.setSetting('active_export_schema_id', DEFAULT_SCHEMA.id); }}
                    className={`w-full text-left px-3 py-2 rounded-lg text-xs transition-colors flex items-center justify-between ${
                      activeSchemaId === DEFAULT_SCHEMA.id ? 'bg-primary/10 text-primary font-medium' : 'hover:bg-muted/50 text-muted-foreground'
                    }`}
                  >
                    <span>{DEFAULT_SCHEMA.name}</span>
                    <Badge variant="secondary" className="text-[9px]">Default</Badge>
                  </button>

                  {/* User schemas */}
                  {customSchemas.map(s => (
                    <div
                      key={s.id}
                      className={`w-full text-left px-3 py-2 rounded-lg text-xs transition-colors flex items-center justify-between gap-1 ${
                        activeSchemaId === s.id ? 'bg-primary/10 text-primary font-medium' : 'hover:bg-muted/50 text-muted-foreground'
                      }`}
                    >
                      <button className="flex-1 text-left" onClick={() => { setActiveSchemaId(s.id); StorageService.setSetting('active_export_schema_id', s.id); }}>
                        {s.name}
                      </button>
                      <div className="flex gap-0.5 shrink-0">
                        <Button size="sm" variant="ghost" className="h-5 w-5 p-0" onClick={() => { setEditingSchema(s); setShowSchemaEditor(true); }}>
                          <Pencil className="w-2.5 h-2.5" />
                        </Button>
                        <Button size="sm" variant="ghost" className="h-5 w-5 p-0 text-destructive" onClick={() => handleDeleteSchema(s.id)}>
                          <Trash2 className="w-2.5 h-2.5" />
                        </Button>
                      </div>
                    </div>
                  ))}

                  {/* Preview active schema fields */}
                  <div className="text-[10px] text-muted-foreground pt-1">
                    <span className="font-medium">Fields: </span>
                    {activeSchema.fields.map(f => f.target).join(', ')}
                  </div>
                </div>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-sm font-medium text-muted-foreground">Export Scope</CardTitle>
            </CardHeader>
            <CardContent className="space-y-2">
              <button
                onClick={() => { setExportScope('merged'); setSelectedFile('all'); }}
                disabled={exporting}
                className={`w-full text-left p-3 rounded border transition-colors ${
                  exportScope === 'merged' ? 'border-primary bg-primary/5' : 'hover:bg-accent'
                }`}
              >
                <div className="flex items-center gap-2">
                  <Merge className="w-4 h-4 text-primary" />
                  <span className="text-sm font-medium">Merged Export</span>
                </div>
                <p className="text-xs text-muted-foreground mt-1">
                  All {stats.total} questions in a single file.
                </p>
              </button>

              {sourceFiles.length > 1 && (
                <button
                  onClick={() => { setExportScope('per-file'); setSelectedFile('all'); }}
                  disabled={exporting}
                  className={`w-full text-left p-3 rounded border transition-colors ${
                    exportScope === 'per-file' ? 'border-primary bg-primary/5' : 'hover:bg-accent'
                  }`}
                >
                  <div className="flex items-center gap-2">
                    <Files className="w-4 h-4 text-primary" />
                    <span className="text-sm font-medium">Per-File Export</span>
                  </div>
                  <p className="text-xs text-muted-foreground mt-1">
                    Download each source file separately ({sourceFiles.length} files).
                  </p>
                </button>
              )}

              {exportScope === 'per-file' && sourceFiles.length > 1 && (
                <div className="space-y-1.5 pt-2 border-t">
                  <p className="text-xs text-muted-foreground font-medium">Source Files</p>
                  <button
                    onClick={() => setSelectedFile('all')}
                    disabled={exporting}
                    className={`w-full text-left px-2.5 py-1.5 rounded text-xs transition-colors flex items-center gap-2 ${
                      selectedFile === 'all' ? 'bg-primary/10 text-primary font-medium' : 'hover:bg-accent text-muted-foreground'
                    }`}
                  >
                    <Files className="w-3 h-3" />
                    All files ({stats.total} questions)
                  </button>
                  {sourceFiles.map(file => (
                    <button
                      key={file}
                      onClick={() => setSelectedFile(file)}
                      disabled={exporting}
                      className={`w-full text-left px-2.5 py-1.5 rounded text-xs transition-colors flex items-center gap-2 ${
                        selectedFile === file ? 'bg-primary/10 text-primary font-medium' : 'hover:bg-accent text-muted-foreground'
                      }`}
                    >
                      <FileText className="w-3 h-3" />
                      <span className="truncate flex-1">{file}</span>
                      <Badge variant="secondary" className="text-[10px] shrink-0">{sourceFileCounts.get(file) || 0}</Badge>
                    </button>
                  ))}
                </div>
              )}

              <button
                onClick={() => setExportScope('category')}
                disabled={exporting}
                className={`w-full text-left p-3 rounded border transition-colors ${
                  exportScope === 'category' ? 'border-primary bg-primary/5' : 'hover:bg-accent'
                }`}
              >
                <div className="flex items-center gap-2">
                  <LayoutList className="w-4 h-4 text-primary" />
                  <span className="text-sm font-medium">By Category (ZIP)</span>
                </div>
                <p className="text-xs text-muted-foreground mt-1">
                  Group MCQs into separate files by category inside a ZIP.
                </p>
              </button>
            </CardContent>
          </Card>

          <Card className="border-border/40 shadow-soft-sm rounded-2xl overflow-hidden">
            <CardHeader className="pb-3 bg-muted/20 border-b border-border/40">
              <CardTitle className="text-sm font-semibold text-foreground">Format & Actions</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4 pt-4">
              <div className="flex gap-2">
                <Button
                  variant={format === 'json' ? 'default' : 'outline'}
                  size="sm" className="flex-1 gap-1.5 rounded-xl shadow-soft"
                  onClick={() => setFormat('json')}
                  disabled={exporting}
                >
                  <FileJson className="w-4 h-4" /> JSON
                </Button>
                <Button
                  variant={format === 'csv' ? 'default' : 'outline'}
                  size="sm" className="flex-1 gap-1.5 rounded-xl shadow-soft"
                  onClick={() => setFormat('csv')}
                  disabled={exporting}
                >
                  <FileSpreadsheet className="w-4 h-4" /> CSV
                </Button>
              </div>

              <div className="space-y-3 pt-2">
                <Button className="w-full gap-2 rounded-xl text-sm font-semibold shadow-soft-md" size="lg" onClick={handleDownload} disabled={questions.length === 0 || exporting || exportScope === 'category'}>
                  {exporting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />}
                  {exportScope === 'per-file' && selectedFile === 'all' && sourceFiles.length > 1
                    ? `Download ${sourceFiles.length} Files` : 'Download File'}
                </Button>
                {exportScope === 'category' && (
                  <Button className="w-full gap-2 rounded-xl text-sm font-semibold shadow-soft-md bg-status-complete hover:bg-status-complete/90" size="lg" onClick={handleCategoryZipExport} disabled={questions.length === 0 || exporting}>
                    <Archive className="w-4 h-4" /> Download Category ZIP
                  </Button>
                )}
                <Button variant="outline" className="w-full gap-2 rounded-xl" onClick={handleCopy} disabled={questions.length === 0 || exporting}>
                  {exporting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Copy className="w-4 h-4" />}
                  Copy to Clipboard
                </Button>
                <Button variant="outline" className="w-full gap-2 rounded-xl" onClick={handleBundleExport} disabled={questions.length === 0 || exporting}>
                  {exporting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Shield className="w-4 h-4 text-primary" />}
                  Export Secured Bundle (.mcqsbundle)
                </Button>
              </div>

              <div className="space-y-2 pt-4 border-t border-border/40">
                <Button variant="outline" size="sm" className="w-full gap-2 opacity-50 cursor-not-allowed rounded-xl" disabled>
                  <Lock className="w-3.5 h-3.5" /> Moodle XML (Coming Soon)
                </Button>
                <Button variant="outline" size="sm" className="w-full gap-2 opacity-50 cursor-not-allowed rounded-xl" disabled>
                  <Lock className="w-3.5 h-3.5" /> IMS QTI (Coming Soon)
                </Button>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardContent className="pt-4 space-y-2">
              <div className="flex justify-between text-xs">
                <span className="text-muted-foreground">Total</span><span className="font-medium">{stats.total}</span>
              </div>
              <div className="flex justify-between text-xs">
                <span className="text-muted-foreground">Complete</span><span className="font-medium text-status-complete">{stats.complete}</span>
              </div>
              <div className="flex justify-between text-xs">
                <span className="text-muted-foreground">Incomplete</span><span className="font-medium text-status-incomplete">{stats.incomplete}</span>
              </div>
              <div className="flex justify-between text-xs">
                <span className="text-muted-foreground">Flagged</span><span className="font-medium text-status-flagged">{stats.flagged}</span>
              </div>
            </CardContent>
          </Card>

          {hash && (
            <Card>
              <CardContent className="pt-4">
                <p className="text-xs font-medium text-muted-foreground mb-1">Export Hash (SHA-256)</p>
                <p className="text-[10px] font-mono break-all text-muted-foreground">{hash}</p>
              </CardContent>
            </Card>
          )}
        </div>

        {/* Preview */}
        <Card className="border-border/40 shadow-soft-sm rounded-2xl overflow-hidden flex flex-col">
          <CardHeader className="pb-3 bg-muted/20 border-b border-border/40">
            <div className="flex items-center justify-between">
              <CardTitle className="text-sm font-semibold text-foreground">Preview</CardTitle>
              <Badge variant="secondary" className="px-2 py-0.5 rounded-md text-xs font-mono">
                {profile === 'clean' ? 'Clean' : profile === 'custom' ? activeSchema.name : 'Audit'} · {format.toUpperCase()}
              </Badge>
            </div>
          </CardHeader>
          <CardContent className="flex-1 p-0 overflow-hidden">
            <pre className="text-xs font-mono whitespace-pre-wrap break-all h-full bg-card p-6 overflow-y-auto scrollbar-thin text-muted-foreground/80">
              {preview || 'No data to export.'}
            </pre>
          </CardContent>
        </Card>
      </div>

      {/* Schema Editor Dialog */}
      <SchemaEditorDialog
        open={showSchemaEditor}
        onOpenChange={setShowSchemaEditor}
        schema={editingSchema}
        onSave={handleSaveSchema}
      />
    </div>
  );
}

/** Inline schema editor dialog */
function SchemaEditorDialog({
  open, onOpenChange, schema, onSave,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  schema: CustomJsonSchema | null;
  onSave: (s: CustomJsonSchema) => void;
}) {
  const [name, setName] = useState('');
  const [fields, setFields] = useState<Array<{ source: string; target: string }>>([]);

  useEffect(() => {
    if (open) {
      if (schema) {
        setName(schema.name);
        setFields(schema.fields.map(f => ({ ...f })));
      } else {
        setName('');
        setFields([
          { source: 'question', target: 'question' },
          { source: 'option_a', target: 'option_a' },
          { source: 'option_b', target: 'option_b' },
          { source: 'option_c', target: 'option_c' },
          { source: 'option_d', target: 'option_d' },
          { source: 'correct_option', target: 'correct_option' },
          { source: 'explanation', target: 'explanation' },
        ]);
      }
    }
  }, [open, schema]);

  const addField = () => setFields([...fields, { source: 'question', target: '' }]);
  const removeField = (i: number) => setFields(fields.filter((_, idx) => idx !== i));
  const updateField = (i: number, key: 'source' | 'target', val: string) => {
    const updated = [...fields];
    updated[i] = { ...updated[i], [key]: val };
    setFields(updated);
  };

  const handleSave = () => {
    if (!name.trim() || fields.length === 0) return;
    const validFields = fields.filter(f => f.source && f.target.trim());
    if (validFields.length === 0) return;
    onSave({
      id: schema?.id || crypto.randomUUID(),
      name: name.trim(),
      fields: validFields.map(f => ({ source: f.source, target: f.target.trim() })),
    });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg max-h-[80vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="text-sm">{schema ? 'Edit Schema' : 'Create Custom Schema'}</DialogTitle>
        </DialogHeader>

        <div className="space-y-4">
          <div>
            <Label className="text-xs">Schema Name</Label>
            <Input value={name} onChange={e => setName(e.target.value)} placeholder="e.g. My LMS Format" className="mt-1" />
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <Label className="text-xs">Field Mappings</Label>
              <Button size="sm" variant="outline" className="h-6 text-[10px] gap-1" onClick={addField}>
                <Plus className="w-3 h-3" /> Add Field
              </Button>
            </div>
            <p className="text-[10px] text-muted-foreground">
              Map internal fields (left) to your desired output key names (right).
            </p>

            <div className="space-y-2">
              {fields.map((field, i) => (
                <div key={i} className="flex items-center gap-2">
                  <Select value={field.source} onValueChange={v => updateField(i, 'source', v)}>
                    <SelectTrigger className="h-8 text-xs flex-1">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {ALL_QUESTION_FIELDS.map(f => (
                        <SelectItem key={f} value={f} className="text-xs">{f}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <span className="text-xs text-muted-foreground">→</span>
                  <Input
                    value={field.target}
                    onChange={e => updateField(i, 'target', e.target.value)}
                    placeholder="output key"
                    className="h-8 text-xs flex-1"
                  />
                  <Button size="sm" variant="ghost" className="h-6 w-6 p-0 text-destructive shrink-0" onClick={() => removeField(i)}>
                    <Trash2 className="w-3 h-3" />
                  </Button>
                </div>
              ))}
            </div>
          </div>

          {/* Live preview */}
          {fields.filter(f => f.target.trim()).length > 0 && (
            <div>
              <Label className="text-xs text-muted-foreground">Preview output shape</Label>
              <pre className="text-[10px] font-mono bg-muted/50 p-3 rounded-lg mt-1 overflow-x-auto">
{JSON.stringify(
  Object.fromEntries(fields.filter(f => f.target.trim()).map(f => [f.target.trim(), `<${f.source}>`])),
  null, 2
)}
              </pre>
            </div>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" size="sm" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button size="sm" onClick={handleSave} disabled={!name.trim() || fields.filter(f => f.target.trim()).length === 0}>
            Save Schema
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
