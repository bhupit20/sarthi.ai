import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { generateMeeting, type MeetingScript } from '../../support/meetingScript';
import { SUMMARY_DIRECT_CHARS } from '../../../src/core/meeting/notes';
import { formatMetrics, replayMeeting, type ReplayMetrics } from '../../support/replay';

/**
 * Replays whole meetings through the session and logs the numbers that
 * matter in a live call (run alone: `npm run replay`). The generated
 * meetings are SIMULATED; anonymised real transcripts dropped into
 * tests/fixtures/meetings/ are replayed too. The thresholds below are the
 * current behaviour, so a change that makes things worse fails here.
 */

const fixtures = join(__dirname, '../../fixtures/meetings');
const loaded: MeetingScript[] = readdirSync(fixtures)
  .filter((f) => f.endsWith('.json'))
  .map((f) => JSON.parse(readFileSync(join(fixtures, f), 'utf8')) as MeetingScript);

const results: ReplayMetrics[] = [];

describe('meeting replay', () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] }));
  afterEach(() => vi.useRealTimers());

  it.each(loaded.map((s) => [s.name, s] as const))('replays %s', async (_name, script) => {
    const m = await replayMeeting(script);
    results.push(m);
    console.log(formatMetrics(m));
    expect(m.endedByItself).toBe(false);
    expect(m.savedLines).toBe(m.keptLines);
    expect(m.recalled).toBe(m.recallQuestions);
  }, 60_000);

  it.each([
    [60, '1 hour'],
    [120, '2 hours'],
    [240, '4 hours'],
  ])('replays a SIMULATED %i-minute meeting (%s)', async (minutes) => {
    const m = await replayMeeting(generateMeeting(minutes));
    results.push(m);
    console.log(formatMetrics(m));
    // Never ends by itself, and every line heard is saved.
    expect(m.endedByItself).toBe(false);
    expect(m.savedLines).toBe(m.keptLines);
    // Far fewer AI requests than client lines; every question that needs an answer gets one.
    expect(m.requestsPerClientLine).toBeLessThan(0.9);
    expect(m.answered / m.needsAnswer).toBeGreaterThanOrEqual(0.9);
    // Talk to colleagues and small talk almost never get an answer card of their own (checkpoint 1: 39–47%).
    expect(m.answeredNoise / m.noise).toBeLessThanOrEqual(0.1);
    // Answers stay on screen long enough to read.
    expect(m.replacedUnder15s).toBe(0);
    // The meeting is summed up as it goes, and facts from the first minutes still reach the prompt hours later.
    expect(m.segmentsDone).toBeGreaterThanOrEqual(Math.floor(minutes / 15) - 1);
    expect(m.recalled).toBe(m.recallQuestions);
    // The prompt stays the same size however long the meeting runs (recent conversation + bounded notes + instructions).
    expect(m.maxLivePromptChars).toBeLessThan(10_000);
    // End-of-meeting notes: the final request stays small however long the meeting, and still carries the early facts.
    // (A meeting under SUMMARY_DIRECT_CHARS still goes word for word in one request.)
    expect(m.finalNotesPromptChars ?? 0).toBeLessThan((m.fullConversationChars ?? 0) > SUMMARY_DIRECT_CHARS ? 15_000 : SUMMARY_DIRECT_CHARS + 15_000);
    expect(m.finalNotesFacts).toBe(2);
  }, 180_000);

  it('keeps the prompt size flat from 1 to 4 hours', () => {
    const simulated = results.filter((r) => r.name.startsWith('simulated'));
    if (simulated.length < 3) return;
    const sizes = simulated.map((r) => r.maxLivePromptChars);
    expect(Math.max(...sizes) - Math.min(...sizes)).toBeLessThan(2500);
  });
});
