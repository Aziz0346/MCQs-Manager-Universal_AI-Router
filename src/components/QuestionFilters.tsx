import React, { useMemo, useCallback, useEffect, useState } from 'react';
import type { QuestionSummary, Difficulty, QuestionStatus, IntegrityFlag } from '@/lib/types';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Filter, X, ChevronDown, ChevronUp } from 'lucide-react';

export interface FilterState {
  statuses: QuestionStatus[];
  subjects: string[];
  topics: string[];
  duplicatesOnly: boolean;
  nearDuplicatesOnly: boolean;
  missingExplanation: boolean;
  missingAnswer: boolean;
  missingOptions: boolean;
  duplicateOptions: boolean;
  invalidMapping: boolean;
  emptyStem: boolean;
  difficulties: Difficulty[];
  sourceFile: string;
  scoreMin: number;
  scoreMax: number;
  examUsage: 'all' | 'used' | 'never';
}

export const DEFAULT_FILTERS: FilterState = {
  statuses: [],
  subjects: [],
  topics: [],
  duplicatesOnly: false,
  nearDuplicatesOnly: false,
  missingExplanation: false,
  missingAnswer: false,
  missingOptions: false,
  duplicateOptions: false,
  invalidMapping: false,
  emptyStem: false,
  difficulties: [],
  sourceFile: '',
  scoreMin: 0,
  scoreMax: 100,
  examUsage: 'all',
};

export function isDefaultFilter(f: FilterState): boolean {
  return (
    (f.statuses?.length ?? 0) === 0 &&
    (f.subjects?.length ?? 0) === 0 &&
    (f.topics?.length ?? 0) === 0 &&
    !f.duplicatesOnly &&
    !f.nearDuplicatesOnly &&
    !f.missingExplanation &&
    !f.missingAnswer &&
    !f.missingOptions &&
    !f.duplicateOptions &&
    !f.invalidMapping &&
    !f.emptyStem &&
    (f.difficulties?.length ?? 0) === 0 &&
    (f.sourceFile ?? '') === '' &&
    (f.scoreMin ?? 0) === 0 &&
    (f.scoreMax ?? 100) === 100 &&
    (f.examUsage ?? 'all') === 'all'
  );
}

export function applyFilters(summaries: QuestionSummary[], filters: FilterState): QuestionSummary[] {
  return summaries.filter(s => {
    const flags = s.integrity_flags || [];
    
    if (filters.statuses.length > 0 && !filters.statuses.includes(s.status)) return false;
    if (filters.subjects.length > 0 && !filters.subjects.includes(s.subject || '')) return false;
    if (filters.topics.length > 0 && !filters.topics.includes(s.topic || '')) return false;
    
    // Fix: duplicatesOnly should check BOTH group_id AND integrity flags
    if (filters.duplicatesOnly && !s.duplicate_group_id && !flags.includes('duplicate_question')) return false;
    
    if (filters.nearDuplicatesOnly && (s.near_duplicate_score == null || s.near_duplicate_score === 0)) return false;
    
    // Flags
    if (filters.missingExplanation && !flags.includes('missing_explanation')) return false;
    if (filters.missingAnswer && !flags.includes('missing_answer')) return false;
    if (filters.missingOptions && !flags.includes('missing_options')) return false;
    if (filters.duplicateOptions && !flags.includes('duplicate_options')) return false;
    if (filters.invalidMapping && !flags.includes('invalid_answer_mapping')) return false;
    if (filters.emptyStem && !flags.includes('empty_stem')) return false;
    
    if (filters.difficulties.length > 0 && !filters.difficulties.includes(s.difficulty)) return false;
    if (filters.sourceFile && s.source_file !== filters.sourceFile) return false;
    if (s.integrity_score < filters.scoreMin || s.integrity_score > filters.scoreMax) return false;
    if (filters.examUsage === 'used' && (!s.exam_usage_count || s.exam_usage_count === 0)) return false;
    if (filters.examUsage === 'never' && s.exam_usage_count && s.exam_usage_count > 0) return false;
    
    return true;
  });
}

interface QuestionFiltersProps {
  filters: FilterState;
  onChange: (f: FilterState) => void;
  availableFiles: string[];
  subjects: string[];
  topics: string[];
  filteredCount: number;
  totalCount: number;
}

export function QuestionFilters({
  filters,
  onChange,
  availableFiles,
  subjects,
  topics,
  totalCount,
  filteredCount,
}: QuestionFiltersProps) {
  const [collapsed, setCollapsed] = useState(true);

  const activeFilterCount = useMemo(() => {
    let count = 0;
    if (filters.statuses.length > 0) count++;
    if (filters.subjects.length > 0) count++;
    if (filters.topics.length > 0) count++;
    if (filters.duplicatesOnly) count++;
    if (filters.nearDuplicatesOnly) count++;
    if (filters.missingExplanation) count++;
    if (filters.missingAnswer) count++;
    if (filters.missingOptions) count++;
    if (filters.duplicateOptions) count++;
    if (filters.invalidMapping) count++;
    if (filters.emptyStem) count++;
    if (filters.difficulties.length > 0) count++;
    if (filters.sourceFile) count++;
    if (filters.scoreMin > 0 || filters.scoreMax < 100) count++;
    if (filters.examUsage !== 'all') count++;
    return count;
  }, [filters]);

  const update = useCallback((partial: Partial<FilterState>) => {
    onChange({ ...filters, ...partial });
  }, [filters, onChange]);

  return (
    <div className="border rounded-md bg-card">
      <button
        onClick={() => setCollapsed(!collapsed)}
        className="flex items-center justify-between w-full px-3 py-2.5 text-xs font-medium hover:bg-accent/50 transition-colors touch-target"
      >
        <div className="flex items-center gap-1.5">
          <Filter className="w-3.5 h-3.5" />
          <span>Filters</span>
          {activeFilterCount > 0 && (
            <Badge variant="secondary" className="text-[10px] h-4 px-1.5">{activeFilterCount}</Badge>
          )}
        </div>
        <div className="flex items-center gap-2">
          <span className="text-muted-foreground">{filteredCount.toLocaleString()} / {totalCount.toLocaleString()}</span>
          {collapsed ? <ChevronDown className="w-3 h-3" /> : <ChevronUp className="w-3 h-3" />}
        </div>
      </button>

      {!collapsed && (
        <div className="px-3 pb-3 space-y-3 border-t">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2">
            {/* Subject */}
            <div>
              <p className="text-[10px] font-medium text-muted-foreground mb-1.5">Subject</p>
              <div className="max-h-32 overflow-y-auto border rounded divide-y bg-background/50">
                {subjects.map(s => (
                  <label key={s} className="flex items-center gap-1.5 px-2 py-1 text-xs cursor-pointer hover:bg-accent/30 transition-colors">
                    <Checkbox
                      checked={filters.subjects.includes(s)}
                      onCheckedChange={c => {
                        update({ subjects: c ? [...filters.subjects, s] : filters.subjects.filter(x => x !== s) });
                      }}
                    />
                    <span className="truncate">{s}</span>
                  </label>
                ))}
                {subjects.length === 0 && <p className="p-2 text-[10px] text-muted-foreground italic text-center">No subjects found</p>}
              </div>
            </div>

            {/* Topic */}
            <div>
              <p className="text-[10px] font-medium text-muted-foreground mb-1.5">Topic</p>
              <div className="max-h-32 overflow-y-auto border rounded divide-y bg-background/50">
                {topics.map(t => (
                  <label key={t} className="flex items-center gap-1.5 px-2 py-1 text-xs cursor-pointer hover:bg-accent/30 transition-colors">
                    <Checkbox
                      checked={filters.topics.includes(t)}
                      onCheckedChange={c => {
                        update({ topics: c ? [...filters.topics, t] : filters.topics.filter(x => x !== t) });
                      }}
                    />
                    <span className="truncate">{t}</span>
                  </label>
                ))}
                {topics.length === 0 && <p className="p-2 text-[10px] text-muted-foreground italic text-center">No topics found</p>}
              </div>
            </div>
          </div>

          {/* Status */}
          <div>
            <p className="text-[10px] font-medium text-muted-foreground mb-1.5">Status</p>
            <div className="flex gap-3 flex-wrap">
              {(['complete', 'flagged', 'incomplete'] as QuestionStatus[]).map(s => (
                <label key={s} className="flex items-center gap-1.5 text-xs capitalize min-h-[44px] md:min-h-0 cursor-pointer">
                  <Checkbox
                    checked={filters.statuses.includes(s)}
                    onCheckedChange={c => {
                      update({ statuses: c ? [...filters.statuses, s] : filters.statuses.filter(x => x !== s) });
                    }}
                  />
                  {s}
                </label>
              ))}
            </div>
          </div>

          {/* Flag toggles */}
          <div>
            <p className="text-[10px] font-medium text-muted-foreground mb-1.5">Flags</p>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-1.5 md:gap-y-0.5">
              <label className="flex items-center gap-1.5 text-xs min-h-[44px] md:min-h-0 cursor-pointer">
                <Checkbox checked={filters.duplicatesOnly} onCheckedChange={c => update({ duplicatesOnly: !!c })} />
                Duplicates only
              </label>
              <label className="flex items-center gap-1.5 text-xs min-h-[44px] md:min-h-0 cursor-pointer">
                <Checkbox checked={filters.nearDuplicatesOnly} onCheckedChange={c => update({ nearDuplicatesOnly: !!c })} />
                Near-duplicates
              </label>
              <label className="flex items-center gap-1.5 text-xs min-h-[44px] md:min-h-0 cursor-pointer">
                <Checkbox checked={filters.missingExplanation} onCheckedChange={c => update({ missingExplanation: !!c })} />
                No Explanation
              </label>
              <label className="flex items-center gap-1.5 text-xs min-h-[44px] md:min-h-0 cursor-pointer">
                <Checkbox checked={filters.missingAnswer} onCheckedChange={c => update({ missingAnswer: !!c })} />
                No Answer
              </label>
              <label className="flex items-center gap-1.5 text-xs min-h-[44px] md:min-h-0 cursor-pointer">
                <Checkbox checked={filters.missingOptions} onCheckedChange={c => update({ missingOptions: !!c })} />
                Missing Options
              </label>
              <label className="flex items-center gap-1.5 text-xs min-h-[44px] md:min-h-0 cursor-pointer">
                <Checkbox checked={filters.duplicateOptions} onCheckedChange={c => update({ duplicateOptions: !!c })} />
                Duo Options
              </label>
              <label className="flex items-center gap-1.5 text-xs min-h-[44px] md:min-h-0 cursor-pointer">
                <Checkbox checked={filters.invalidMapping} onCheckedChange={c => update({ invalidMapping: !!c })} />
                Invalid Mapping
              </label>
              <label className="flex items-center gap-1.5 text-xs min-h-[44px] md:min-h-0 cursor-pointer">
                <Checkbox checked={filters.emptyStem} onCheckedChange={c => update({ emptyStem: !!c })} />
                Empty Stem
              </label>
            </div>
          </div>

          {/* Difficulty */}
          <div>
            <p className="text-[10px] font-medium text-muted-foreground mb-1.5">Difficulty</p>
            <div className="flex gap-3 flex-wrap">
              {(['easy', 'medium', 'hard'] as Difficulty[]).map(d => (
                <label key={d} className="flex items-center gap-1.5 text-xs capitalize min-h-[44px] md:min-h-0 cursor-pointer">
                  <Checkbox
                    checked={filters.difficulties.includes(d)}
                    onCheckedChange={c => {
                      update({ difficulties: c ? [...filters.difficulties, d] : filters.difficulties.filter(x => x !== d) });
                    }}
                  />
                  {d}
                </label>
              ))}
            </div>
          </div>

          {/* Source file */}
          {availableFiles.length > 1 && (
            <div>
              <p className="text-[10px] font-medium text-muted-foreground mb-1.5">Source File</p>
              <Select value={filters.sourceFile || 'all'} onValueChange={v => update({ sourceFile: v === 'all' ? '' : v })}>
                <SelectTrigger className="h-7 text-xs"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All files</SelectItem>
                  {availableFiles.map(f => <SelectItem key={f} value={f}>{f}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
          )}

          {/* Score range */}
          <div>
            <p className="text-[10px] font-medium text-muted-foreground mb-1.5">Integrity Score Range</p>
            <div className="flex items-center gap-2">
              <Input
                type="number" min={0} max={100}
                value={filters.scoreMin}
                onChange={e => update({ scoreMin: Math.max(0, parseInt(e.target.value) || 0) })}
                className="h-7 text-xs w-16"
              />
              <span className="text-xs text-muted-foreground">—</span>
              <Input
                type="number" min={0} max={100}
                value={filters.scoreMax}
                onChange={e => update({ scoreMax: Math.min(100, parseInt(e.target.value) || 100) })}
                className="h-7 text-xs w-16"
              />
            </div>
          </div>

          {/* Exam usage */}
          <div>
            <p className="text-[10px] font-medium text-muted-foreground mb-1.5">Exam Usage</p>
            <Select value={filters.examUsage} onValueChange={v => update({ examUsage: v as any })}>
              <SelectTrigger className="h-7 text-xs w-40"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All</SelectItem>
                <SelectItem value="used">Used in exam</SelectItem>
                <SelectItem value="never">Never used</SelectItem>
              </SelectContent>
            </Select>
          </div>

          {/* Clear */}
          {activeFilterCount > 0 && (
            <Button variant="ghost" size="sm" className="text-xs gap-1 h-7" onClick={() => onChange(DEFAULT_FILTERS)}>
              <X className="w-3 h-3" /> Clear all filters
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
