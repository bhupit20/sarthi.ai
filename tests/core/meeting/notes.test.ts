import { describe, expect, it } from 'vitest';
import { FALLBACK_EXCERPT_CHARS, MAP_CHUNK_CHARS, SUMMARY_DIRECT_CHARS, buildReduceUser, fallbackExcerpt, fitsOneRequest, planParts } from '../../../src/core/meeting/notes';
import type { MeetingSegment, TranscriptLine } from '../../../src/core/shared/types';

const line = (i: number, text = `Line ${i} about the store with a few more words to make it longer than a short one.`): TranscriptLine => ({
  speaker: i % 2 ? 'Me' : 'Client', own: i % 2 === 1, text, at: 1_000_000 + i * 10_000,
});
const lines = (n: number) => Array.from({ length: n }, (_, i) => line(i));
const seg = (from: number, to: number, notes: string | null = `notes ${from}-${to}`, status: MeetingSegment['status'] = 'done'): MeetingSegment => ({
  id: `s${from}`, from, to, startedAt: 0, endedAt: 0, notes, status, attempts: 0,
});

describe('end-of-meeting notes in parts', () => {
  it('sums up a short meeting in one request', () => {
    expect(fitsOneRequest(lines(10))).toBe(true);
    expect(fitsOneRequest(lines(Math.ceil(SUMMARY_DIRECT_CHARS / 50)))).toBe(false);
  });

  it('reuses running notes and splits only the stretches without them', () => {
    const t = lines(1000);
    const parts = planParts(t, [seg(0, 100), seg(100, 250), seg(250, 300, null, 'failed'), seg(400, 500)]);
    // Covers every line once, in order.
    expect(parts[0]!.from).toBe(0);
    expect(parts.at(-1)!.to).toBe(1000);
    for (let i = 1; i < parts.length; i++) expect(parts[i]!.from).toBe(parts[i - 1]!.to);
    expect(parts.filter((p) => p.notes).map((p) => [p.from, p.to])).toEqual([[0, 100], [100, 250], [400, 500]]);
    // The failed stretch and the end are written in parts no bigger than MAP_CHUNK_CHARS.
    for (const p of parts.filter((x) => !x.notes)) {
      const chars = t.slice(p.from, p.to).reduce((n, l) => n + l.text.length + 8, 0);
      expect(chars).toBeLessThanOrEqual(MAP_CHUNK_CHARS + 200);
    }
  });

  it('ignores running notes that do not fit the transcript', () => {
    const parts = planParts(lines(50), [seg(0, 80), seg(10, 5)]);
    expect(parts.every((p) => p.notes === null)).toBe(true);
    expect(parts.at(-1)!.to).toBe(50);
  });

  it('keeps the start and the end of a part whose notes failed', () => {
    const t = lines(200);
    const text = fallbackExcerpt(t);
    expect(text.length).toBeLessThanOrEqual(FALLBACK_EXCERPT_CHARS + 10);
    expect(text).toContain('Line 0 ');
    expect(text).toContain('Line 199 ');
  });

  it('gives the final request every part in order, with minutes, and the last words', () => {
    const t = lines(400);
    const user = buildReduceUser(t, [{ from: 0, to: 90, notes: 'Numbers and dates:\n- $12,500' }, { from: 90, to: 400, notes: 'Decided:\n- Launch 3 March' }], t[0]!.at);
    expect(user).toMatch(/Part 1 \(minutes 0–15\):\nNumbers and dates:\n- \$12,500/);
    expect(user).toMatch(/Part 2 \(minutes 15–67\):/);
    expect(user.indexOf('Part 1')).toBeLessThan(user.indexOf('Part 2'));
    expect(user).toContain('Line 399 ');
    expect(user).not.toContain('Line 0 ');
  });
});
