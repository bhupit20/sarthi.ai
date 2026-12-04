/**
 * End-of-meeting notes for long meetings, in two steps (map, then reduce).
 * A short meeting is summed up in one request from the whole conversation,
 * as before. A long one would not fit (or would be cut), so it is split into
 * parts: the running notes already written during the call (segments.ts)
 * are reused, any stretch without notes gets its own small notes request,
 * and the final request sees every part's notes in order plus the last
 * minutes word for word. Every number and date said in hour one reaches the
 * final notes, and the request stays the same size at hour four.
 *
 * Pure, so it can be tested without AI.
 */
import type { MeetingSegment, TranscriptLine } from '../shared/types';
import { conversation } from './prompts';

/** Up to this much conversation is summed up in one request, word for word. */
export const SUMMARY_DIRECT_CHARS = 40_000;
/** A stretch without notes is split into parts of about this size for the map step. */
export const MAP_CHUNK_CHARS = 12_000;
/** The last minutes go to the final request word for word as well. */
export const SUMMARY_TAIL_CHARS = 6_000;
/** Map requests waiting to be written at the same time (rate limits). */
export const MAP_CONCURRENCY = 2;
/** Notes for a part that could not be written are replaced by a cut of its own words this long. */
export const FALLBACK_EXCERPT_CHARS = 1_500;

export interface NotesPart {
  /** Transcript lines [from, to). */
  from: number;
  to: number;
  /** Notes already written during the call, or null when the map step has to write them. */
  notes: string | null;
}

const size = (lines: TranscriptLine[]) => lines.reduce((n, l) => n + l.text.length + 8, 0);

/** Whether the meeting is short enough for one request. */
export function fitsOneRequest(transcript: TranscriptLine[]): boolean {
  return size(transcript) <= SUMMARY_DIRECT_CHARS;
}

/**
 * The parts that cover the whole transcript, oldest first: finished running
 * notes where they exist, and parts of at most MAP_CHUNK_CHARS elsewhere.
 */
export function planParts(transcript: TranscriptLine[], segments: MeetingSegment[] = []): NotesPart[] {
  const done = segments
    .filter((s) => s.status === 'done' && s.notes && s.to > s.from && s.from >= 0 && s.to <= transcript.length)
    .sort((a, b) => a.from - b.from);
  const parts: NotesPart[] = [];
  const gap = (from: number, to: number) => {
    let start = from;
    let chars = 0;
    for (let i = from; i < to; i++) {
      chars += transcript[i]!.text.length + 8;
      if (chars >= MAP_CHUNK_CHARS) {
        parts.push({ from: start, to: i + 1, notes: null });
        start = i + 1;
        chars = 0;
      }
    }
    if (start < to) parts.push({ from: start, to, notes: null });
  };
  let at = 0;
  for (const seg of done) {
    if (seg.from < at) continue; // overlaps a part already used
    gap(at, seg.from);
    parts.push({ from: seg.from, to: seg.to, notes: seg.notes });
    at = seg.to;
  }
  gap(at, transcript.length);
  return parts;
}

/** The words of a part, when its notes could not be written: its start and its end. */
export function fallbackExcerpt(lines: TranscriptLine[]): string {
  const text = conversation(lines, Number.MAX_SAFE_INTEGER);
  if (text.length <= FALLBACK_EXCERPT_CHARS) return text;
  const half = Math.floor(FALLBACK_EXCERPT_CHARS / 2);
  return `${text.slice(0, half)}\n[…]\n${text.slice(-half)}`;
}

const minute = (at: number, start: number) => Math.max(0, Math.round((at - start) / 60_000));

/** The user text of the final (reduce) request. */
export function buildReduceUser(transcript: TranscriptLine[], parts: Array<NotesPart & { notes: string }>, meetingStart: number): string {
  const blocks = parts.map((p, i) => {
    const first = transcript[p.from];
    const last = transcript[p.to - 1];
    const span = first && last ? `minutes ${minute(first.at, meetingStart)}–${minute(last.at, meetingStart)}` : '';
    return `Part ${i + 1} (${span}):\n${p.notes.trim()}`;
  });
  return `This was a long call, so it comes as notes of each part, in order. They were written from the captions during the call; treat them as what was said.

${blocks.join('\n\n')}

The last minutes of the call, word for word:
${conversation(transcript, SUMMARY_TAIL_CHARS)}`;
}
