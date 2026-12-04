import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SessionState } from '../../src/core/meeting/session';
import { COPILOT_LINES, COPILOT_PUBLISH_MS, PublishThrottle, copilotView } from '../../src/renderer/lib/copilotView';
import type { Meeting, TranscriptLine } from '../../src/core/shared/types';

const lines = (n: number): TranscriptLine[] => Array.from({ length: n }, (_, i) => ({ speaker: 'Client', text: `line ${i}`, at: i, own: false }));

/** Just the parts of the session state these tests look at. */
function session(n: number, phase: SessionState['phase'] = 'live'): SessionState {
  const transcript = lines(n);
  const meeting: Meeting = { id: 'm', clientId: 'c', meetCode: '', startedAt: 0, endedAt: null, transcript, summary: null };
  return { phase, transcript, lineCount: n, meeting, suggestions: { short: 'Sure.' } } as unknown as SessionState;
}

describe('what the copilot window is sent', () => {
  it('only the last lines and never the saved meeting, after four hours as after four minutes', () => {
    const view = copilotView({ session: session(3000), clientName: 'Acme' });
    expect(view.session!.transcript).toHaveLength(COPILOT_LINES);
    expect(view.session!.transcript.at(-1)!.text).toBe('line 2999');
    expect(view.session!.lineCount).toBe(3000);
    expect(view.session!.meeting).toBeNull();
    expect(view.session!.suggestions.short).toBe('Sure.');
    expect(view.clientName).toBe('Acme');
    // The size sent no longer grows with the meeting.
    expect(JSON.stringify(view).length).toBeLessThan(JSON.stringify(copilotView({ session: session(60) })).length + 200);
  });

  it('leaves a short meeting and an empty snapshot as they are', () => {
    expect(copilotView({ session: session(5) }).session!.transcript).toHaveLength(5);
    expect(copilotView({ session: null })).toEqual({ session: null });
  });
});

describe('PublishThrottle', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('sends the first change at once and then at most one per window, always ending on the newest', () => {
    const sent: number[] = [];
    const throttle = new PublishThrottle<{ session: { phase: string }; n: number }>((v) => sent.push(v.n));
    for (let n = 1; n <= 50; n++) throttle.push({ session: { phase: 'live' }, n });
    expect(sent).toEqual([1]);
    vi.advanceTimersByTime(COPILOT_PUBLISH_MS);
    expect(sent).toEqual([1, 50]);
    vi.advanceTimersByTime(COPILOT_PUBLISH_MS * 3);
    expect(sent).toEqual([1, 50]);
    throttle.push({ session: { phase: 'live' }, n: 51 });
    expect(sent).toEqual([1, 50, 51]);
  });

  it('sends a change of phase at once (the meeting ending is never delayed)', () => {
    const sent: string[] = [];
    const throttle = new PublishThrottle<{ session: { phase: string } | null }>((v) => sent.push(v.session?.phase ?? 'none'));
    throttle.push({ session: { phase: 'live' } });
    throttle.push({ session: { phase: 'live' } });
    throttle.push({ session: { phase: 'ending' } });
    throttle.push({ session: { phase: 'ended' } });
    expect(sent).toEqual(['live', 'ending', 'ended']);
  });
});
