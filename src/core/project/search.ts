import { terms } from '../knowledge/search';
import type { Language } from './files';
import type { CodeSymbol } from './symbols';

/**
 * Finding code for a question: keyword ranking (BM25) over chunks of source,
 * boosted by symbol names (VisitController, visits table, VisitScreen) and
 * file paths, plus exact search for identifiers. All on this Mac.
 */

export interface CodeChunk {
  id: string;
  path: string;
  language: Language;
  /** 1-based, inclusive. */
  startLine: number;
  endLine: number;
  text: string;
}

export interface CodeHit {
  chunk: CodeChunk;
  score: number;
  /** Symbols declared inside the chunk that matched the question. */
  symbols: CodeSymbol[];
}

/** Target size of one chunk: small enough to send several, big enough to hold a function. */
const CHUNK_LINES = 60;
const CHUNK_MAX_CHARS = 2400;

/** A line that starts a new function, class or route: a good place to cut. */
const BOUNDARY = /^\s*(?:public|private|protected|static|final|abstract|async|export|class|function|def|fun|func|Route::|@override|Widget\s+build|[A-Z]\w*\s+\w+\s*\()/;

export function chunkCode(path: string, language: Language, text: string): Array<Omit<CodeChunk, 'id'>> {
  const lines = text.split(/\r?\n/);
  const out: Array<Omit<CodeChunk, 'id'>> = [];
  let start = 0;
  while (start < lines.length) {
    let end = Math.min(lines.length, start + CHUNK_LINES);
    // Prefer to end just before a declaration in the last third of the window.
    if (end < lines.length) {
      for (let i = end; i > start + Math.floor(CHUNK_LINES * 0.6); i--) {
        if (BOUNDARY.test(lines[i] ?? '') || (lines[i - 1] ?? '').trim() === '') {
          end = i;
          break;
        }
      }
    }
    let body = lines.slice(start, end).join('\n');
    if (body.length > CHUNK_MAX_CHARS) {
      // Very long lines (minified or data): cut by characters.
      let used = 0;
      let i = start;
      while (i < end && used + (lines[i]?.length ?? 0) + 1 <= CHUNK_MAX_CHARS) used += (lines[i++]?.length ?? 0) + 1;
      end = Math.max(start + 1, i);
      body = lines.slice(start, end).join('\n').slice(0, CHUNK_MAX_CHARS);
    }
    if (body.trim()) out.push({ path, language, startLine: start + 1, endLine: end, text: body });
    start = end;
  }
  return out;
}

/** Words of code: "VisitController" → visit, controller; "started_at" → start, at. */
export function codeTerms(text: string): string[] {
  const spaced = text
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .replace(/[_\-./\\:@$]+/g, ' ');
  return terms(spaced);
}

const K1 = 1.2;
const B = 0.75;

export class CodeIndex {
  private readonly docs: Array<{ chunk: CodeChunk; tf: Map<string, number>; len: number; pathTerms: Set<string> }>;
  private readonly df = new Map<string, number>();
  private readonly avgLen: number;
  private readonly symbolsByPath = new Map<string, CodeSymbol[]>();

  constructor(
    chunks: CodeChunk[],
    readonly symbols: CodeSymbol[] = [],
  ) {
    this.docs = chunks.map((chunk) => {
      const words = codeTerms(chunk.text);
      const tf = new Map<string, number>();
      for (const w of words) tf.set(w, (tf.get(w) ?? 0) + 1);
      for (const w of tf.keys()) this.df.set(w, (this.df.get(w) ?? 0) + 1);
      return { chunk, tf, len: words.length, pathTerms: new Set(codeTerms(chunk.path)) };
    });
    this.avgLen = this.docs.reduce((n, d) => n + d.len, 0) / Math.max(1, this.docs.length);
    for (const s of symbols) {
      const list = this.symbolsByPath.get(s.path) ?? [];
      list.push(s);
      this.symbolsByPath.set(s.path, list);
    }
  }

  get size(): number {
    return this.docs.length;
  }

  /** The best chunks for a question, with the symbols in them that matched. */
  search(query: string, limit = 4): CodeHit[] {
    const q = [...new Set(codeTerms(query))];
    if (!q.length || !this.docs.length) return [];
    const n = this.docs.length;
    const idf = (w: string) => {
      const df = this.df.get(w) ?? 0;
      return Math.log(1 + (n - df + 0.5) / (df + 0.5));
    };
    const scored: CodeHit[] = [];
    for (const doc of this.docs) {
      let score = 0;
      for (const w of q) {
        const f = doc.tf.get(w) ?? 0;
        if (f) score += idf(w) * ((f * (K1 + 1)) / (f + K1 * (1 - B + (B * doc.len) / (this.avgLen || 1))));
        if (doc.pathTerms.has(w)) score += idf(w) * 0.8;
      }
      if (score <= 0) continue;
      const inChunk = (this.symbolsByPath.get(doc.chunk.path) ?? []).filter(
        (s) => s.line >= doc.chunk.startLine && s.line <= doc.chunk.endLine,
      );
      const matched = inChunk.filter((s) => {
        const names = new Set(codeTerms(`${s.name} ${s.detail ?? ''}`));
        return q.some((w) => names.has(w));
      });
      // Declarations of what was asked about matter more than mentions of it.
      score *= 1 + Math.min(1.5, matched.length * 0.5);
      scored.push({ chunk: doc.chunk, score, symbols: matched });
    }
    scored.sort((a, b) => b.score - a.score);
    // At most two chunks from one file, so one big file cannot crowd out the rest.
    const perFile = new Map<string, number>();
    const out: CodeHit[] = [];
    for (const hit of scored) {
      const used = perFile.get(hit.chunk.path) ?? 0;
      if (used >= 2) continue;
      perFile.set(hit.chunk.path, used + 1);
      out.push(hit);
      if (out.length >= limit) break;
    }
    return out;
  }

  /** Symbols whose name fits the question, best first ("visit controller" → VisitController). */
  findSymbols(query: string, limit = 10): CodeSymbol[] {
    const q = new Set(codeTerms(query));
    if (!q.size) return [];
    return this.symbols
      .map((s) => {
        const words = codeTerms(s.name);
        const shared = words.filter((w) => q.has(w)).length;
        return { s, score: shared ? shared / words.length + shared : 0 };
      })
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, limit)
      .map((x) => x.s);
  }
}

/** Every line containing `needle` exactly (case-sensitive), as path:line. */
export function findExact(files: Array<{ path: string; text: string }>, needle: string, limit = 20): Array<{ path: string; line: number; text: string }> {
  const out: Array<{ path: string; line: number; text: string }> = [];
  if (!needle.trim()) return out;
  for (const file of files) {
    const lines = file.text.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      if (!lines[i]!.includes(needle)) continue;
      out.push({ path: file.path, line: i + 1, text: lines[i]!.trim().slice(0, 200) });
      if (out.length >= limit) return out;
    }
  }
  return out;
}

/**
 * The code evidence for the prompt: each chunk under its file and lines,
 * within a character budget, so the answer can cite path:line.
 */
export function formatEvidence(hits: CodeHit[], maxChars: number): string {
  const parts: string[] = [];
  let used = 0;
  for (const hit of hits) {
    const head = `${hit.chunk.path}:${hit.chunk.startLine}-${hit.chunk.endLine}${hit.symbols.length ? ` (${hit.symbols.map((s) => `${s.kind} ${s.name}`).join(', ')})` : ''}`;
    const room = maxChars - used - head.length - 12;
    if (room < 200) break;
    const body = hit.chunk.text.length > room ? `${hit.chunk.text.slice(0, room)}\n…` : hit.chunk.text;
    const part = `${head}\n\`\`\`${hit.chunk.language}\n${body}\n\`\`\``;
    parts.push(part);
    used += part.length + 2;
  }
  return parts.join('\n\n');
}

/** "app/Http/Controllers/VisitController.php:42" for each hit, for showing under the replies. */
export function evidenceSources(hits: CodeHit[]): string[] {
  return [...new Set(hits.map((h) => `${h.chunk.path}:${h.symbols[0]?.line ?? h.chunk.startLine}`))];
}
