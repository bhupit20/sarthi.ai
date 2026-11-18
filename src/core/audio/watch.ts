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

/** After the call app's meeting ends, wait this long for the owner before ending the session. */
export const CALL_ENDED_AUTO_END_MS = 2 * 60_000;

/** What to do after this much silence on both the call and the microphone. */
export function quietAction(silentMs: number): 'end' | 'ask' | null {
  if (silentMs >= AUTO_END_AFTER_MS) return 'end';
  if (silentMs >= ASK_END_AFTER_MS) return 'ask';
  return null;
}
