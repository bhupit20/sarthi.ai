/**
 * Lightweight diagnostics for long meetings: counts, timings and a short
 * event trail, kept in memory and summarised in a report. It records what
 * happened and how long it took, never what was said: event data is limited
 * to numbers, booleans and short codes ("nvidia", "timeout"), so no
 * conversation text, client name or key can end up in it.
 */

export type DiagValue = number | boolean | string;
export type DiagData = Record<string, DiagValue>;

export interface DiagSink {
  event(type: string, data?: DiagData): void;
  /** A duration in milliseconds under a name, for percentiles in the report. */
  timing(name: string, ms: number): void;
}

export interface DiagEvent {
  /** Milliseconds since the session started. */
  t: number;
  type: string;
  data?: DiagData;
}

export interface TimingSummary {
  n: number;
  p50: number;
  p95: number;
  max: number;
}

export interface DiagReport {
  startedAt: number;
  uptimeMs: number;
  counts: Record<string, number>;
  timings: Record<string, TimingSummary>;
  memory: { firstMb: number | null; lastMb: number | null; maxMb: number | null; samples: number };
  /** The most recent events, oldest first. */
  events: DiagEvent[];
  /** Events that were dropped from the trail because it is capped. */
  droppedEvents: number;
}

const MAX_EVENTS = 300;
const MAX_TIMINGS_PER_NAME = 600;
/** A text value in an event is cut to this length: codes, not sentences. */
const MAX_TEXT = 40;

/** Never keep anything that could be a sentence, a key or a name: short codes only. */
function clean(data?: DiagData): DiagData | undefined {
  if (!data) return undefined;
  const out: DiagData = {};
  for (const [key, value] of Object.entries(data)) {
    if (typeof value === 'string') out[key] = /^[\w.:-]{1,40}$/.test(value) ? value.slice(0, MAX_TEXT) : '[text]';
    else if (typeof value === 'number') out[key] = Number.isFinite(value) ? Math.round(value * 10) / 10 : 0;
    else out[key] = Boolean(value);
  }
  return out;
}

function summarise(values: number[]): TimingSummary {
  const sorted = [...values].sort((a, b) => a - b);
  const at = (p: number) => sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))] ?? 0;
  return { n: sorted.length, p50: Math.round(at(50)), p95: Math.round(at(95)), max: Math.round(sorted.at(-1) ?? 0) };
}

export class Diagnostics implements DiagSink {
  private startedAt: number;
  private events: DiagEvent[] = [];
  private dropped = 0;
  private counts = new Map<string, number>();
  private timings = new Map<string, number[]>();
  private memory: number[] = [];

  constructor(private readonly now: () => number = () => Date.now()) {
    this.startedAt = now();
  }

  /** Start a fresh record (a new meeting). */
  reset(): void {
    this.startedAt = this.now();
    this.events = [];
    this.dropped = 0;
    this.counts.clear();
    this.timings.clear();
    this.memory = [];
  }

  event(type: string, data?: DiagData): void {
    this.counts.set(type, (this.counts.get(type) ?? 0) + 1);
    this.events.push({ t: this.now() - this.startedAt, type, data: clean(data) });
    if (this.events.length > MAX_EVENTS) {
      this.events.shift();
      this.dropped++;
    }
  }

  timing(name: string, ms: number): void {
    if (!Number.isFinite(ms) || ms < 0) return;
    const list = this.timings.get(name) ?? [];
    list.push(ms);
    // Keep the newest samples; a four-hour meeting must not grow this without limit.
    if (list.length > MAX_TIMINGS_PER_NAME) list.shift();
    this.timings.set(name, list);
  }

  /** Memory in use by this window, in bytes (sampled about once a minute). */
  sampleMemory(bytes: number): void {
    if (Number.isFinite(bytes) && bytes > 0) this.memory.push(bytes / (1024 * 1024));
    if (this.memory.length > 600) this.memory.shift();
  }

  report(): DiagReport {
    const mb = (n: number | undefined) => (n === undefined ? null : Math.round(n));
    return {
      startedAt: this.startedAt,
      uptimeMs: this.now() - this.startedAt,
      counts: Object.fromEntries([...this.counts].sort(([a], [b]) => a.localeCompare(b))),
      timings: Object.fromEntries([...this.timings].map(([name, values]) => [name, summarise(values)]).sort(([a], [b]) => String(a).localeCompare(String(b)))),
      memory: { firstMb: mb(this.memory[0]), lastMb: mb(this.memory.at(-1)), maxMb: mb(this.memory.length ? Math.max(...this.memory) : undefined), samples: this.memory.length },
      events: [...this.events],
      droppedEvents: this.dropped,
    };
  }
}

const minutes = (ms: number) => (ms / 60_000).toFixed(1);

/** The report as plain text, to read or paste. */
export function formatReport(report: DiagReport): string {
  const lines: string[] = [];
  lines.push(`SARTHI session report — started ${new Date(report.startedAt).toLocaleString('en-GB')}, ran ${minutes(report.uptimeMs)} min`);
  lines.push('');
  const timingNames: Record<string, string> = {
    'stt.queue': 'Waiting for transcription',
    'stt.transcribe': 'Transcription',
    'turn.wait': 'Waiting for the client to finish',
    'suggest.firstReply': 'Reply on screen after the client stopped',
    'suggest.total': 'Reply fully written',
    'ai.firstToken': 'AI first word',
  };
  lines.push('Timings (milliseconds)');
  const names = Object.keys(report.timings);
  if (!names.length) lines.push('  none recorded');
  for (const name of names) {
    const t = report.timings[name]!;
    lines.push(`  ${(timingNames[name] ?? name).padEnd(42)} n=${t.n}  median ${t.p50}  slowest 5% ${t.p95}  max ${t.max}`);
  }
  lines.push('');
  lines.push('Counts');
  const counts = Object.entries(report.counts);
  if (!counts.length) lines.push('  none recorded');
  for (const [name, n] of counts) lines.push(`  ${name.padEnd(34)} ${n}`);
  lines.push('');
  const m = report.memory;
  lines.push(m.samples ? `Memory of this window: start ${m.firstMb} MB, latest ${m.lastMb} MB, highest ${m.maxMb} MB (${m.samples} samples)` : 'Memory: not sampled');
  lines.push('');
  lines.push(`Recent events${report.droppedEvents ? ` (the ${report.droppedEvents} oldest were dropped)` : ''}`);
  for (const e of report.events.slice(-60)) {
    const data = e.data ? ' ' + Object.entries(e.data).map(([k, v]) => `${k}=${v}`).join(' ') : '';
    lines.push(`  +${minutes(e.t).padStart(6)} min  ${e.type}${data}`);
  }
  return lines.join('\n');
}
