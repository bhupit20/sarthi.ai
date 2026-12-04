import { describe, expect, it } from 'vitest';
import {
  ASK_END_AFTER_MS, AUTO_END_AFTER_MS, CALL_ENDED_ASK_QUIET_MS, CALL_ENDED_AUTO_END_MS, CALL_ENDED_END_QUIET_MS, MIC_ONLY_WARNING,
  callEndedAction, liveWatch, micOnlyWarning, quietAction,
} from '../../../src/core/audio/watch';

describe('micOnlyWarning', () => {
  it('warns when only the microphone hears speech while call audio is on', () => {
    expect(micOnlyWarning({ client: 0, me: MIC_ONLY_WARNING }, true)).toBe(true);
  });

  it('waits for a few sentences before warning', () => {
    expect(micOnlyWarning({ client: 0, me: MIC_ONLY_WARNING - 1 }, true)).toBeNull();
  });

  it('clears the warning once the call audio is heard', () => {
    expect(micOnlyWarning({ client: 1, me: 10 }, true)).toBe(false);
  });

  it('leaves it to the permission error when call audio did not start', () => {
    expect(micOnlyWarning({ client: 0, me: 10 }, false)).toBeNull();
  });
});

describe('quietAction', () => {
  it('does nothing during short pauses', () => {
    expect(quietAction(30_000)).toBeNull();
  });

  it('asks after a quiet spell and ends after a long one', () => {
    expect(quietAction(ASK_END_AFTER_MS)).toBe('ask');
    expect(quietAction(AUTO_END_AFTER_MS - 1)).toBe('ask');
    expect(quietAction(AUTO_END_AFTER_MS)).toBe('end');
  });
});

describe('callEndedAction (the meeting window went away)', () => {
  const t0 = 1_000_000;
  it('does nothing while the meeting window is there', () => {
    expect(callEndedAction({ endedAt: null, lastVoiceAt: 0, now: t0 + 60 * 60_000 })).toBeNull();
  });

  it('never ends a call that is still talking, however long the title is hidden (switched tabs)', () => {
    for (const minutes of [1, 2, 5, 30, 240]) {
      const now = t0 + minutes * 60_000;
      expect(callEndedAction({ endedAt: t0, lastVoiceAt: now - 5_000, now })).toBeNull();
    }
  });

  it('asks once the call and microphone are quiet too, and ends after a longer quiet', () => {
    expect(callEndedAction({ endedAt: t0, lastVoiceAt: t0, now: t0 + CALL_ENDED_ASK_QUIET_MS - 1 })).toBeNull();
    expect(callEndedAction({ endedAt: t0, lastVoiceAt: t0, now: t0 + CALL_ENDED_ASK_QUIET_MS })).toBe('ask');
    expect(callEndedAction({ endedAt: t0, lastVoiceAt: t0, now: t0 + CALL_ENDED_END_QUIET_MS - 1 })).toBe('ask');
    expect(callEndedAction({ endedAt: t0, lastVoiceAt: t0, now: t0 + CALL_ENDED_END_QUIET_MS })).toBe('end');
  });

  it('still ends a real call end promptly when it was already quiet before the window went', () => {
    const lastVoiceAt = t0 - 10 * 60_000;
    expect(callEndedAction({ endedAt: t0, lastVoiceAt, now: t0 + CALL_ENDED_AUTO_END_MS - 1 })).toBe('ask');
    expect(callEndedAction({ endedAt: t0, lastVoiceAt, now: t0 + CALL_ENDED_AUTO_END_MS })).toBe('end');
  });
});

describe('liveWatch', () => {
  const t0 = 5_000_000;
  it('measures silence from detected voice, not from transcribed lines', () => {
    // Voice was heard a moment ago even if the speech model produced no line for 20 minutes.
    expect(liveWatch({ endedAt: null, lastVoiceAt: t0 - 1000, now: t0 })).toEqual({ end: null, askCallEnded: false, quiet: false });
    expect(liveWatch({ endedAt: null, lastVoiceAt: t0 - ASK_END_AFTER_MS, now: t0 })).toEqual({ end: null, askCallEnded: false, quiet: true });
    expect(liveWatch({ endedAt: null, lastVoiceAt: t0 - AUTO_END_AFTER_MS, now: t0 }).end).toBe('silence');
  });

  it('prefers the call-ended reason when the window is gone and it is quiet', () => {
    expect(liveWatch({ endedAt: t0 - CALL_ENDED_AUTO_END_MS, lastVoiceAt: t0 - CALL_ENDED_END_QUIET_MS, now: t0 }).end).toBe('call-ended');
  });

  /**
   * SIMULATION (fake clock, scripted voice and window titles; not a real call):
   * the owner switches Chrome tabs again and again, hiding "Meet - …", while the
   * call keeps talking with ordinary pauses. The session must stay live for the
   * whole meeting, then end on its own a few minutes after the real end.
   */
  it.each([1, 2, 4])('simulated %i-hour call with repeated tab switches stays live, then ends after the real end', (hours) => {
    const step = 15_000; // the controller looks every 15 s
    const end = t0 + hours * 60 * 60_000;
    let lastVoiceAt = t0;
    let endedAt: number | null = null;
    let seed = hours;
    const random = () => ((seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296);
    for (let now = t0; now < end; now += step) {
      // Voice in most 15-second slices; pauses of up to about a minute now and then.
      if (random() < 0.7) lastVoiceAt = now;
      // The Meet tab is hidden for minutes at a time, a third of the meeting.
      if (endedAt === null && random() < 0.05) endedAt = now;
      else if (endedAt !== null && random() < 0.1) endedAt = null;
      expect(liveWatch({ endedAt, lastVoiceAt, now }).end).toBeNull();
    }
    // The call really ends: the window goes and nobody speaks.
    endedAt = end;
    let endedBy: string | null = null;
    let now = end;
    for (; now < end + 15 * 60_000 && !endedBy; now += step) endedBy = liveWatch({ endedAt, lastVoiceAt, now }).end;
    expect(endedBy).toBe('call-ended');
    expect(now - end).toBeLessThanOrEqual(CALL_ENDED_END_QUIET_MS + 2 * step);
  });
});
