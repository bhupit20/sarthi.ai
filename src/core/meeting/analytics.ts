import type { Client, Commitment, Meeting, ReviewItem } from '../shared/types';
import { coachCall } from './coaching';

/**
 * Numbers about past calls, worked out on this Mac from saved meetings and
 * promises. Pure, so the page and the tests share it.
 */

/** 4 or 12 weeks back from this week, or every saved call. */
export type AnalyticsRange = 4 | 12 | 'all';

export interface AnalyticsFilter {
  range: AnalyticsRange;
  /** '' for every client. */
  clientId: string;
}

export interface MeetingRow {
  id: string;
  clientId: string;
  clientName: string;
  startedAt: number;
  minutes: number;
  /** Share of the words that were mine, 0–100; null when the microphone was off. */
  myShare: number | null;
  /** Filler words per 100 of mine; null when the microphone was off. */
  fillerRate: number | null;
  /** My promises from this call that I confirmed. */
  promises: number;
}

export interface WeekBucket {
  /** Monday 00:00, local time. */
  start: number;
  calls: number;
  minutes: number;
}

export interface Analytics {
  calls: number;
  minutes: number;
  /** Share of the talking that was mine, over calls with the microphone on. */
  myShare: number | null;
  fillerRate: number | null;
  /** My confirmed promises in the range: kept (done) and still open. */
  promisesKept: number;
  promisesOpen: number;
  weeks: WeekBucket[];
  /** Newest first. */
  rows: MeetingRow[];
}

const DAY_MS = 24 * 60 * 60 * 1000;
const WEEK_MS = 7 * DAY_MS;
/** A call longer than this is a session left running; it is counted at this length. */
export const MAX_CALL_MINUTES = 240;
/** "All time" shows at most this many weeks in the chart. */
export const MAX_WEEKS = 52;

/** Monday 00:00 (local time) of the week that contains `at`. */
export function weekStart(at: number): number {
  const d = new Date(at);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return d.getTime();
}

/** Monday of the week `n` weeks after the week of `at` (calendar days, so daylight saving does not shift it). */
function addWeeks(at: number, n: number): number {
  const d = new Date(weekStart(at));
  d.setDate(d.getDate() + 7 * n);
  return d.getTime();
}

/** When the call ended: the saved end, else the last thing heard. Null when nothing happened. */
function endOf(m: Meeting): number | null {
  if (m.endedAt !== null) return m.endedAt;
  const last = m.transcript[m.transcript.length - 1];
  return last ? last.at : null;
}

function minutesOf(m: Meeting, end: number): number {
  return Math.min(MAX_CALL_MINUTES, Math.max(0, Math.round((end - m.startedAt) / 60_000)));
}

const isMyPromise = (item: ReviewItem): item is Commitment =>
  item.kind === 'commitment' && item.owner === 'me' && (item.status === 'confirmed' || item.status === 'done');

export function computeAnalytics(
  meetings: Meeting[],
  clients: Client[],
  review: ReviewItem[],
  filter: AnalyticsFilter,
  now: number,
): Analytics {
  const names = new Map(clients.map((c) => [c.id, c.name]));
  const thisWeek = weekStart(now);
  const from = filter.range === 'all' ? Number.NEGATIVE_INFINITY : addWeeks(now, -(filter.range - 1));
  const inScope = (clientId: string, at: number) => (!filter.clientId || clientId === filter.clientId) && at >= from && at <= now;

  const promises = review.filter((r): r is Commitment => isMyPromise(r) && inScope(r.clientId, r.createdAt));
  const promisesByMeeting = new Map<string, number>();
  for (const p of promises) if (p.meetingId) promisesByMeeting.set(p.meetingId, (promisesByMeeting.get(p.meetingId) ?? 0) + 1);

  let myWords = 0;
  let allWords = 0;
  let fillerWords = 0;
  const rows: MeetingRow[] = [];
  for (const m of meetings) {
    const end = endOf(m);
    if (end === null || !inScope(m.clientId, m.startedAt)) continue;
    const coach = coachCall(m.transcript);
    const heardMe = coach.myWords > 0;
    if (heardMe) {
      myWords += coach.myWords;
      allWords += coach.myWords + coach.clientWords;
      fillerWords += coach.fillers.reduce((n, f) => n + f.count, 0);
    }
    rows.push({
      id: m.id,
      clientId: m.clientId,
      clientName: names.get(m.clientId) ?? 'Deleted client',
      startedAt: m.startedAt,
      minutes: minutesOf(m, end),
      myShare: heardMe ? coach.talkShare : null,
      fillerRate: heardMe ? coach.fillerRate : null,
      promises: promisesByMeeting.get(m.id) ?? 0,
    });
  }
  rows.sort((a, b) => b.startedAt - a.startedAt);

  // One bar per week, oldest first; weeks without calls are shown as zero.
  const oldest = rows.length ? rows[rows.length - 1]!.startedAt : now;
  const firstWeek = filter.range === 'all' ? Math.max(weekStart(oldest), addWeeks(now, -(MAX_WEEKS - 1))) : from;
  const weeks: WeekBucket[] = [];
  for (let start = firstWeek; start <= thisWeek; start = addWeeks(start, 1)) weeks.push({ start, calls: 0, minutes: 0 });
  const byStart = new Map(weeks.map((w) => [w.start, w]));
  for (const row of rows) {
    const week = byStart.get(weekStart(row.startedAt));
    if (!week) continue;
    week.calls++;
    week.minutes += row.minutes;
  }

  return {
    calls: rows.length,
    minutes: rows.reduce((n, r) => n + r.minutes, 0),
    myShare: allWords ? Math.round((myWords / allWords) * 100) : null,
    fillerRate: myWords ? Math.round((fillerWords / myWords) * 1000) / 10 : null,
    promisesKept: promises.filter((p) => p.status === 'done').length,
    promisesOpen: promises.filter((p) => p.status === 'confirmed').length,
    weeks,
    rows,
  };
}

/** "45 min", "2 h", "2 h 5 min". */
export function formatMinutes(minutes: number): string {
  if (minutes < 60) return `${minutes} min`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m ? `${h} h ${m} min` : `${h} h`;
}

const csvCell = (value: string | number | null) => {
  const text = value === null ? '' : String(value);
  // A leading = + - @ would run as a formula in a spreadsheet; make it plain text.
  const safe = /^[=+\-@]/.test(text) ? `'${text}` : text;
  return `"${safe.replace(/"/g, '""')}"`;
};

/** The table as CSV, for a spreadsheet. Dates are local. */
export function analyticsCsv(rows: MeetingRow[]): string {
  const day = (at: number) => {
    const d = new Date(at);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };
  const head = ['Date', 'Client', 'Minutes', 'My share of talking (%)', 'Filler words per 100', 'My promises'];
  const lines = rows.map((r) => [day(r.startedAt), r.clientName, r.minutes, r.myShare, r.fillerRate, r.promises].map(csvCell).join(','));
  return [head.map(csvCell).join(','), ...lines].join('\n');
}
