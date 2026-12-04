/**
 * Small decisions the live session makes while listening, kept pure so they
 * can be tested without audio hardware.
 */

/** Microphone utterances, with nothing from the call, before SARTHI warns. */
export const MIC_ONLY_WARNING = 3;
/** Silence before SARTHI asks whether the call has ended. */
export const ASK_END_AFTER_MS = 2 * 60_000;
/** Silence after which the meeting is ended and saved on its own. */
export const AUTO_END_AFTER_MS = 10 * 60_000;

/**
 * Should the "only hearing you through the microphone" warning show?
 * true: show it. false: clear it (the call audio works). null: leave as is.
 */
export function micOnlyWarning(heard: { client: number; me: number }, callOn: boolean): boolean | null {
  if (heard.client > 0) return false;
  if (callOn && heard.me >= MIC_ONLY_WARNING) return true;
  return null;
}

/**
 * After the call app's meeting window goes away, wait this long before the
 * session may end on its own. A missing window title alone is never enough
 * (switching Chrome tabs hides "Meet - …"): the call audio and microphone
 * must also have been quiet, see callEndedAction.
 */
export const CALL_ENDED_AUTO_END_MS = 2 * 60_000;
/** The meeting window is gone and nobody has been heard for this long: ask whether the call ended. */
export const CALL_ENDED_ASK_QUIET_MS = 30_000;
/** The meeting window is gone and nobody has been heard for this long: end and save. */
export const CALL_ENDED_END_QUIET_MS = 5 * 60_000;

/**
 * The call app's meeting window disappeared at `endedAt` (null: it is there).
 * `lastVoiceAt` is the last time voice was detected on the call audio or the
 * microphone (detected, not transcribed, so a slow or crashed speech model
 * cannot make a live call look silent).
 */
export function callEndedAction(o: { endedAt: number | null; lastVoiceAt: number; now: number }): 'end' | 'ask' | null {
  if (o.endedAt === null) return null;
  const quietFor = o.now - o.lastVoiceAt;
  if (o.now - o.endedAt >= CALL_ENDED_AUTO_END_MS && quietFor >= CALL_ENDED_END_QUIET_MS) return 'end';
  if (quietFor >= CALL_ENDED_ASK_QUIET_MS) return 'ask';
  return null;
}

/**
 * One look at the live session: should it end, ask whether the call ended,
 * or show the quiet hint? Silence is measured from detected voice.
 */
export function liveWatch(o: { endedAt: number | null; lastVoiceAt: number; now: number }): {
  end: 'call-ended' | 'silence' | null;
  askCallEnded: boolean;
  quiet: boolean;
} {
  const call = callEndedAction(o);
  if (call === 'end') return { end: 'call-ended', askCallEnded: true, quiet: true };
  const quiet = quietAction(o.now - o.lastVoiceAt);
  if (quiet === 'end') return { end: 'silence', askCallEnded: call === 'ask', quiet: true };
  return { end: null, askCallEnded: call === 'ask', quiet: quiet === 'ask' };
}

/** What to do after this much silence on both the call and the microphone. */
export function quietAction(silentMs: number): 'end' | 'ask' | null {
  if (silentMs >= AUTO_END_AFTER_MS) return 'end';
  if (silentMs >= ASK_END_AFTER_MS) return 'ask';
  return null;
}
