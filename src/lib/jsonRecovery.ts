/**
 * Industrial-grade JSON array parser with 5-layer truncation recovery.
 * Shared utility used by QuestionBank bulk processing and Pipeline processor.
 */
export function safeParseJSONArray(raw: string): any[] {
  if (!raw || !raw.trim()) return [];
  let text = raw.trim();

  // Layer 1: direct parse
  try { const r = JSON.parse(text); return Array.isArray(r) ? r : [r]; } catch {}

  // Layer 2: strip markdown fences & extract array
  text = text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  try { const r = JSON.parse(text); return Array.isArray(r) ? r : [r]; } catch {}

  // Try to extract [...] from surrounding text
  const arrMatch = text.match(/\[[\s\S]*\]/);
  if (arrMatch) {
    try { const r = JSON.parse(arrMatch[0]); return Array.isArray(r) ? r : [r]; } catch {}
  }

  // Layer 3: truncation recovery — find last complete object and close array
  const arrayStart = text.indexOf('[');
  if (arrayStart !== -1) {
    const working = text.substring(arrayStart);
    const closeBraces: number[] = [];
    let depth = 0; let inStr = false; let esc = false;
    for (let i = 0; i < working.length; i++) {
      const c = working[i];
      if (esc) { esc = false; continue; }
      if (c === '\\') { esc = true; continue; }
      if (c === '"') { inStr = !inStr; continue; }
      if (inStr) continue;
      if (c === '{') depth++;
      if (c === '}') { depth--; if (depth === 0) closeBraces.push(i); }
    }
    for (let i = closeBraces.length - 1; i >= 0; i--) {
      const candidate = working.substring(0, closeBraces[i] + 1) + ']';
      try { const r = JSON.parse(candidate); if (Array.isArray(r)) return r; } catch {}
    }
  }

  // Layer 4: regex extract individual complete objects
  const objects: any[] = [];
  const objRegex = /\{[^{}]*(?:\{[^{}]*\}[^{}]*)*\}/g;
  let m: RegExpExecArray | null;
  while ((m = objRegex.exec(text)) !== null) {
    try { objects.push(JSON.parse(m[0])); } catch {}
  }
  if (objects.length > 0) return objects;

  // Layer 5: total failure
  console.warn('safeParseJSONArray: could not recover any objects from response');
  return [];
}

/**
 * Estimate token count from text (rough: chars / 3.5)
 */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 3.5);
}
