/**
 * The meeting's running memory. Every stretch of about 15 minutes (or
 * sooner, when a lot was said) is summed up in the background into short
 * notes: topics, decisions, promises, numbers and open questions. Live
 * replies then see the whole meeting through these notes plus the recent
 * conversation, while the prompt stays the same size at hour four as at
 * minute twenty. The transcript itself stays the source of truth.
 *
 * Pure, so it can be tested without timers or AI.
 */
import type { MeetingSegment, TranscriptLine } from '../shared/types';
import { conversation } from './prompts';

/** A stretch is summed up after this long… */
export const SEGMENT_MS = 15 * 60_000;
/** …or as soon as this much has been said, whichever comes first. */
export const SEGMENT_MAX_CHARS = 5000;
/** Less than this is not worth a request (a quiet stretch waits for more). */
export const SEGMENT_MIN_CHARS = 400;
/** Wait for a pause this long before sending, so a sentence is not cut in half… */
export const SEGMENT_QUIET_MS = 8000;
/** …but never wait longer than this past due. */
export const SEGMENT_FORCE_MS = 2 * 60_000;
/** One background request may take this long before it is given up (and tried again later). */
export const SEGMENT_TIMEOUT_MS = 90_000;
/** Waits before trying a failed stretch again: 1, 2, 4, 8, then every 10 minutes. */
export const SEGMENT_RETRY_MS = [60_000, 2 * 60_000, 4 * 60_000, 8 * 60_000, 10 * 60_000];
/** The meeting memory sent with a live reply is never longer than this. */
export const MEETING_MEMORY_CHARS = 2000;
/** Notes for one stretch are cut to this length. */
export const SEGMENT_NOTES_CHARS = 1500;
export const SEGMENT_MAX_TOKENS = 600;

export const SEGMENT_HEADINGS = ['Topics', 'Decided', 'Promises by me', 'Promises by the client', 'Numbers and dates', 'Open questions'] as const;
type Heading = (typeof SEGMENT_HEADINGS)[number];
/** What must survive when the memory has to be shortened. */
const KEY_HEADINGS: Heading[] = ['Decided', 'Promises by me', 'Promises by the client', 'Numbers and dates'];

/** Where the next stretch starts: after the last one already made. */
export function nextStart(segments: MeetingSegment[] = []): number {
  return segments.reduce((end, s) => Math.max(end, s.to), 0);
}

/**
 * Is a new stretch ready to be summed up now? Returns its line range, or
 * null. `busy` is true while an answer is being written: the request waits,
 * unless the stretch is long overdue.
 */
export function dueSegment(
  transcript: TranscriptLine[],
  segments: MeetingSegment[] = [],
  now: number,
  busy = false,
): { from: number; to: number } | null {
  const from = nextStart(segments);
  if (from >= transcript.length) return null;
  const lines = transcript.slice(from);
  const chars = lines.reduce((n, l) => n + l.text.length + 1, 0);
  const elapsed = now - lines[0]!.at;
  const due = (elapsed >= SEGMENT_MS && chars >= SEGMENT_MIN_CHARS) || chars >= SEGMENT_MAX_CHARS;
  if (!due) return null;
  const overdue = (elapsed >= SEGMENT_MS + SEGMENT_FORCE_MS && chars >= SEGMENT_MIN_CHARS) || chars >= SEGMENT_MAX_CHARS * 1.5;
  const quiet = now - lines[lines.length - 1]!.at >= SEGMENT_QUIET_MS;
  if (!overdue && (busy || !quiet)) return null;
  return { from, to: transcript.length };
}

/** A failed stretch whose wait is over, oldest first. */
export function retryDue(segments: MeetingSegment[] = [], now: number): MeetingSegment | null {
  return segments.find((s) => s.status !== 'done' && (s.retryAt ?? 0) <= now) ?? null;
}

export function retryWait(attempts: number): number {
  return SEGMENT_RETRY_MS[Math.min(Math.max(attempts - 1, 0), SEGMENT_RETRY_MS.length - 1)]!;
}

/** The request for one stretch's notes. */
export function buildSegmentPrompt(lines: TranscriptLine[], o: { clientName?: string; minuteFrom: number; minuteTo: number }): { system: string; user: string } {
  const who = o.clientName ? `my client ${o.clientName}` : 'my client';
  const system = `I am on a long video call with ${who}. You keep short running notes of the call, so I can remember what was said earlier while the call goes on. You see one stretch of the call at a time.

Use exactly these headings, in this order, each on its own line followed by a colon:
${SEGMENT_HEADINGS.map((h) => `${h}:`).join('\n')}
Under each heading write short points, one per line, each starting with "- ". Write "- None" if there is nothing.

Rules:
- Only what was actually said in this stretch. No advice and no guesses.
- Keep every price, amount, date, deadline, number and name exactly as spoken.
- Lines marked "Me:" are mine; everything else is the client's side.
- The text comes from automatic captions and may contain misheard words. If something is unclear, say it is unclear.
- At most about 120 words in total. No introduction, no closing remarks.`;
  const user = `Minutes ${o.minuteFrom}–${o.minuteTo} of the call:\n${conversation(lines, Number.MAX_SAFE_INTEGER)}`;
  return { system, user };
}

type Parsed = Partial<Record<Heading, string[]>>;

/** Split notes into their headings. Points that say "None" are dropped. */
export function parseSegmentNotes(text: string): Parsed {
  const out: Parsed = {};
  let current: Heading | null = null;
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    const heading = SEGMENT_HEADINGS.find((h) => new RegExp(`^[#*\\s]*${h}\\s*[:*]*\\s*$`, 'i').test(line));
    if (heading) {
      current = heading;
      out[current] ??= [];
      continue;
    }
    if (!current) continue;
    const point = line.replace(/^[-*•]\s*/, '').trim();
    if (!point || /^none\.?$/i.test(point)) continue;
    out[current]!.push(point);
  }
  return out;
}

/** Notes ready to keep: the known headings with their points, or the plain text when the model ignored the format. */
export function cleanSegmentNotes(text: string): string {
  const parsed = parseSegmentNotes(text);
  const headings = SEGMENT_HEADINGS.filter((h) => parsed[h] !== undefined);
  const body = headings.length
    ? SEGMENT_HEADINGS.filter((h) => parsed[h]?.length)
        .map((h) => `${h}:\n${parsed[h]!.map((p) => `- ${p}`).join('\n')}`)
        .join('\n')
    : text.trim();
  return body.length > SEGMENT_NOTES_CHARS ? `${body.slice(0, SEGMENT_NOTES_CHARS - 1).trimEnd()}…` : body;
}

function minuteLabel(s: MeetingSegment, meetingStart: number): string {
  const a = Math.max(0, Math.round((s.startedAt - meetingStart) / 60_000));
  const b = Math.max(a, Math.round((s.endedAt - meetingStart) / 60_000));
  return `Minutes ${a}–${b}`;
}

function block(s: MeetingSegment, meetingStart: number, only?: Heading[]): string {
  const parsed = parseSegmentNotes(s.notes ?? '');
  const known = SEGMENT_HEADINGS.some((h) => parsed[h] !== undefined);
  if (!known) return `${minuteLabel(s, meetingStart)}:\n${(s.notes ?? '').trim()}`;
  const keep = SEGMENT_HEADINGS.filter((h) => (!only || only.includes(h)) && parsed[h]?.length);
  if (!keep.length) return '';
  return `${minuteLabel(s, meetingStart)}:\n${keep.map((h) => `${h}: ${parsed[h]!.join('; ')}`).join('\n')}`;
}

/**
 * The memory of the meeting so far for a live reply, at most `maxChars`.
 * When the notes are too long, older stretches keep only decisions,
 * promises and numbers; if even that is too long, the oldest are shortened.
 * Empty when nothing has been summed up yet.
 */
export function meetingMemory(segments: MeetingSegment[] = [], meetingStart: number, maxChars = MEETING_MEMORY_CHARS): string {
  const done = segments.filter((s) => s.status === 'done' && s.notes?.trim()).sort((a, b) => a.from - b.from);
  if (!done.length) return '';
  const full = done.map((s) => block(s, meetingStart)).filter(Boolean).join('\n\n');
  if (full.length <= maxChars) return full;
  const recent = 2;
  const compact = done
    .map((s, i) => block(s, meetingStart, i >= done.length - recent ? undefined : KEY_HEADINGS))
    .filter(Boolean)
    .join('\n\n');
  if (compact.length <= maxChars) return compact;
  const facts = done.map((s) => block(s, meetingStart, KEY_HEADINGS)).filter(Boolean).join('\n\n');
  if (facts.length <= maxChars) return facts;
  // Keep the newest facts; cut at a line start so no point is half shown.
  const prefix = '(older notes shortened)\n';
  const tail = facts.slice(facts.length - (maxChars - prefix.length));
  const cut = tail.indexOf('\n');
  return prefix + (cut >= 0 ? tail.slice(cut + 1) : tail);
}
