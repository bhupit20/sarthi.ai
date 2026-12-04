import { describe, expect, it } from 'vitest';
import {
  MEETING_MEMORY_CHARS, SEGMENT_FORCE_MS, SEGMENT_MAX_CHARS, SEGMENT_MS, SEGMENT_NOTES_CHARS, SEGMENT_QUIET_MS, SEGMENT_RETRY_MS,
  buildSegmentPrompt, cleanSegmentNotes, dueSegment, meetingMemory, nextStart, parseSegmentNotes, retryDue, retryWait,
} from '../../../src/core/meeting/segments';
import type { MeetingSegment, TranscriptLine } from '../../../src/core/shared/types';

const line = (text: string, at: number, own = false): TranscriptLine => ({ speaker: own ? 'Me' : 'Client', text, at, own });
/** One line every 10 s for `minutes`, `chars` long each. */
const talk = (minutes: number, start = 0, chars = 40): TranscriptLine[] =>
  Array.from({ length: minutes * 6 }, (_, i) => line('x'.repeat(chars), start + i * 10_000));

const seg = (from: number, to: number, notes: string | null, status: MeetingSegment['status'] = 'done', startedAt = 0, endedAt = 0): MeetingSegment => ({
  id: `${from}-${to}`, from, to, startedAt, endedAt, notes, status, attempts: 0,
});

describe('when a stretch of the meeting is summed up', () => {
  it('waits for 15 minutes of conversation', () => {
    const lines = talk(14);
    expect(dueSegment(lines, [], lines.at(-1)!.at + SEGMENT_QUIET_MS)).toBeNull();
    const longer = talk(16);
    expect(dueSegment(longer, [], longer.at(-1)!.at + SEGMENT_QUIET_MS)).toEqual({ from: 0, to: longer.length });
  });

  it('sums up sooner when a lot was said', () => {
    const lines = talk(5, 0, 200);
    expect(lines.reduce((n, l) => n + l.text.length, 0)).toBeGreaterThan(SEGMENT_MAX_CHARS);
    expect(dueSegment(lines, [], lines.at(-1)!.at + SEGMENT_QUIET_MS)).not.toBeNull();
  });

  it('does not send a nearly silent stretch', () => {
    const lines = [line('Hello.', 0), line('Okay.', SEGMENT_MS + 60_000)];
    expect(dueSegment(lines, [], SEGMENT_MS + 2 * 60_000)).toBeNull();
  });

  it('waits for a pause and while an answer is being written, but not forever', () => {
    const lines = talk(16);
    const last = lines.at(-1)!.at;
    expect(dueSegment(lines, [], last + 1000)).toBeNull();
    expect(dueSegment(lines, [], last + SEGMENT_QUIET_MS, true)).toBeNull();
    expect(dueSegment(lines, [], lines[0]!.at + SEGMENT_MS + SEGMENT_FORCE_MS, true)).not.toBeNull();
  });

  it('starts the next stretch where the last one ended', () => {
    const lines = talk(40);
    const segments = [seg(0, 96, 'Topics:\n- a')];
    expect(nextStart(segments)).toBe(96);
    expect(dueSegment(lines, segments, lines.at(-1)!.at + SEGMENT_QUIET_MS)).toEqual({ from: 96, to: lines.length });
    expect(dueSegment(lines, [seg(0, lines.length, 'x')], lines.at(-1)!.at + SEGMENT_MS)).toBeNull();
  });

  it('tries a failed stretch again after a growing wait', () => {
    expect(retryWait(1)).toBe(SEGMENT_RETRY_MS[0]);
    expect(retryWait(3)).toBe(SEGMENT_RETRY_MS[2]);
    expect(retryWait(99)).toBe(SEGMENT_RETRY_MS.at(-1));
    const failed = { ...seg(0, 10, null, 'failed'), retryAt: 5000 };
    expect(retryDue([failed], 4000)).toBeNull();
    expect(retryDue([failed], 5000)).toBe(failed);
    // A stretch left pending by a crash is picked up at once.
    expect(retryDue([seg(0, 10, null, 'pending')], 0)?.status).toBe('pending');
    expect(retryDue([seg(0, 10, 'done')], 0)).toBeNull();
  });
});

describe('segment notes', () => {
  it('asks for fixed headings and exact numbers, with the stretch as plain lines', () => {
    const { system, user } = buildSegmentPrompt([line('The budget is $12,500.', 0), line('Noted.', 1, true)], { clientName: 'Acme Co', minuteFrom: 15, minuteTo: 30 });
    expect(system).toContain('Numbers and dates:');
    expect(system).toContain('exactly as spoken');
    expect(system).toContain('Acme Co');
    expect(user).toContain('Minutes 15–30');
    expect(user).toContain('Client: The budget is $12,500.');
    expect(user).toContain('Me: Noted.');
  });

  it('keeps known headings, drops "None" and cuts long notes', () => {
    const text = '**Topics:**\n- Store redesign\nDecided:\n- None\nNumbers and dates:\n- Budget $12,500\n- Launch 3 March\nOpen questions:\n- none.';
    expect(parseSegmentNotes(text)).toEqual({ Topics: ['Store redesign'], Decided: [], 'Numbers and dates': ['Budget $12,500', 'Launch 3 March'], 'Open questions': [] });
    expect(cleanSegmentNotes(text)).toBe('Topics:\n- Store redesign\nNumbers and dates:\n- Budget $12,500\n- Launch 3 March');
    expect(cleanSegmentNotes('Just some text.')).toBe('Just some text.');
    expect(cleanSegmentNotes(`Topics:\n- ${'y'.repeat(3000)}`).length).toBeLessThanOrEqual(SEGMENT_NOTES_CHARS);
  });
});

describe('the meeting memory sent with live replies', () => {
  const notes = (i: number) =>
    `Topics:\n- Topic ${i} ${'t'.repeat(60)}\nDecided:\n- Decision ${i}\nNumbers and dates:\n- Amount ${i}: $${i},000\nOpen questions:\n- Question ${i} ${'q'.repeat(60)}`;
  const many = (n: number) => Array.from({ length: n }, (_, i) => seg(i * 10, i * 10 + 10, notes(i + 1), 'done', i * SEGMENT_MS, (i + 1) * SEGMENT_MS));

  it('is empty until something was summed up, and skips failed stretches', () => {
    expect(meetingMemory([], 0)).toBe('');
    expect(meetingMemory([seg(0, 5, null, 'failed')], 0)).toBe('');
  });

  it('shows every stretch in full while it fits, labelled with its minutes', () => {
    const memory = meetingMemory(many(2), 0);
    expect(memory).toContain('Minutes 0–15:');
    expect(memory).toContain('Minutes 15–30:');
    expect(memory).toContain('Topics: Topic 1');
    expect(memory).toContain('Amount 2: $2,000');
  });

  it('never grows past its limit, and keeps the numbers and decisions of a 4-hour meeting', () => {
    const memory = meetingMemory(many(16), 0);
    expect(memory.length).toBeLessThanOrEqual(MEETING_MEMORY_CHARS);
    // The newest stretches keep their topics; older ones keep only the facts.
    expect(memory).toContain('Topic 16');
    expect(memory).not.toContain('Topic 1 ');
    expect(memory).toContain('Amount 1: $1,000');
    expect(memory).toContain('Decision 1');
  });

  it('shortens the oldest facts last of all, and says so', () => {
    const memory = meetingMemory(many(60), 0);
    expect(memory.length).toBeLessThanOrEqual(MEETING_MEMORY_CHARS);
    expect(memory.startsWith('(older notes shortened)')).toBe(true);
    expect(memory).toContain('Amount 60: $60,000');
  });
});
