import { describe, expect, it } from 'vitest';
import { analyticsCsv, computeAnalytics, formatMinutes, MAX_CALL_MINUTES, weekStart } from '../../../src/core/meeting/analytics';
import type { Client, Commitment, Meeting } from '../../../src/core/shared/types';

const MIN = 60_000;
const DAY = 24 * 60 * MIN;
// Wednesday 19 November 2026, noon local time.
const NOW = new Date(2026, 10, 19, 12).getTime();

const clients: Client[] = [
  { id: 'a', name: 'Acme', notes: '', importedNotes: '', meetCodes: [], createdAt: 0 },
  { id: 'b', name: 'Beta', notes: '', importedNotes: '', meetCodes: [], createdAt: 0 },
];

function meeting(id: string, clientId: string, startedAt: number, minutes: number | null, lines: Array<[boolean, string]> = []): Meeting {
  return {
    id,
    clientId,
    meetCode: '',
    startedAt,
    endedAt: minutes === null ? null : startedAt + minutes * MIN,
    transcript: lines.map(([own, text], i) => ({ speaker: own ? 'Me' : 'Client', own, text, at: startedAt + i * 1000 })),
    summary: null,
  };
}

function promise(id: string, clientId: string, meetingId: string, status: Commitment['status'], createdAt = NOW - DAY): Commitment {
  return { id, kind: 'commitment', clientId, meetingId, owner: 'me', text: 'Send the quote', due: '', status, createdAt };
}

describe('computeAnalytics', () => {
  const meetings = [
    meeting('m1', 'a', NOW - 2 * DAY, 30, [[false, 'What does it cost to build the store?'], [true, 'Um it costs nine hundred dollars']]),
    meeting('m2', 'b', NOW - 10 * DAY, 45),
    meeting('m3', 'a', NOW - 60 * DAY, 20),
    meeting('m4', 'a', NOW - DAY, null), // never started talking: skipped
  ];
  const review = [
    promise('p1', 'a', 'm1', 'done'),
    promise('p2', 'a', 'm1', 'confirmed'),
    promise('p3', 'a', 'm1', 'proposed'),
    { ...promise('p4', 'b', 'm2', 'confirmed'), owner: 'client' as const },
  ];

  it('counts calls, time and promises in the last weeks', () => {
    const a = computeAnalytics(meetings, clients, review, { range: 4, clientId: '' }, NOW);
    expect(a.calls).toBe(2);
    expect(a.minutes).toBe(75);
    expect(a.promisesKept).toBe(1);
    expect(a.promisesOpen).toBe(1);
    expect(a.rows.map((r) => r.id)).toEqual(['m1', 'm2']);
    expect(a.rows[0]).toMatchObject({ clientName: 'Acme', promises: 2, myShare: 43 });
    // Without the microphone there is nothing to judge.
    expect(a.rows[1]!.myShare).toBeNull();
    expect(a.myShare).toBe(43);
    expect(a.fillerRate).toBeCloseTo(16.7, 1);
  });

  it('shows one bar per week, oldest first, with empty weeks', () => {
    const a = computeAnalytics(meetings, clients, review, { range: 4, clientId: '' }, NOW);
    expect(a.weeks).toHaveLength(4);
    expect(a.weeks[3]!.start).toBe(weekStart(NOW));
    expect(a.weeks.map((w) => w.calls)).toEqual([0, 0, 1, 1]);
    expect(a.weeks[3]!.minutes).toBe(30);
  });

  it('filters by client and widens to every call', () => {
    const a = computeAnalytics(meetings, clients, review, { range: 'all', clientId: 'a' }, NOW);
    expect(a.rows.map((r) => r.id)).toEqual(['m1', 'm3']);
    expect(a.weeks.length).toBeGreaterThanOrEqual(9);
    expect(a.weeks.reduce((n, w) => n + w.calls, 0)).toBe(2);
  });

  it('caps a session left running and handles no calls at all', () => {
    const long = computeAnalytics([meeting('x', 'a', NOW - DAY, 900)], clients, [], { range: 4, clientId: '' }, NOW);
    expect(long.minutes).toBe(MAX_CALL_MINUTES);
    const none = computeAnalytics([], clients, [], { range: 'all', clientId: '' }, NOW);
    expect(none).toMatchObject({ calls: 0, minutes: 0, myShare: null, fillerRate: null });
    expect(none.weeks).toHaveLength(1);
  });

  it('uses the last heard line for a meeting that was never saved as ended', () => {
    const open = meeting('o', 'a', NOW - DAY, null, [[false, 'hi'], [false, 'there']]);
    open.transcript[1]!.at = open.startedAt + 12 * MIN;
    expect(computeAnalytics([open], clients, [], { range: 4, clientId: '' }, NOW).minutes).toBe(12);
  });
});

describe('weekStart', () => {
  it('is Monday at midnight', () => {
    const d = new Date(weekStart(NOW));
    expect(d.getDay()).toBe(1);
    expect(d.getHours()).toBe(0);
    expect(d.getDate()).toBe(16);
  });
});

describe('formatMinutes and analyticsCsv', () => {
  it('formats time', () => {
    expect(formatMinutes(45)).toBe('45 min');
    expect(formatMinutes(120)).toBe('2 h');
    expect(formatMinutes(125)).toBe('2 h 5 min');
  });

  it('writes a safe CSV', () => {
    const csv = analyticsCsv([
      { id: 'x', clientId: 'a', clientName: '=HYPERLINK("x")', startedAt: NOW, minutes: 30, myShare: null, fillerRate: 2.5, promises: 1 },
    ]);
    const [head, row] = csv.split('\n');
    expect(head).toContain('"Minutes"');
    expect(row).toBe('"2026-11-19","\'=HYPERLINK(""x"")","30","","2.5","1"');
  });
});
