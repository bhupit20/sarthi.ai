/**
 * Decides when the client has finished a thought, so SARTHI answers the
 * whole question once instead of every fragment. The voice detector already
 * waits for a short pause (about 0.8 s) before it ends a line; these waits
 * come on top of that.
 *
 * Pure, so it can be tested without audio.
 */

export type ReplyTiming = 'quick' | 'balanced' | 'patient';

export const REPLY_TIMINGS: ReplyTiming[] = ['quick', 'balanced', 'patient'];

export const TIMING_LABELS: Record<ReplyTiming, string> = {
  quick: 'Quick',
  balanced: 'Balanced',
  patient: 'Patient',
};

export const TIMING_HELP: Record<ReplyTiming, string> = {
  quick: 'Answers soonest. A client who pauses mid-thought may get an early answer.',
  balanced: 'Waits a moment after a clear question, a little longer when the sentence sounds unfinished.',
  patient: 'Waits longest, so a client who thinks out loud gets one answer for the whole question.',
};

/** Extra wait after the voice detector's own pause, in milliseconds. */
export const TIMING_MS: Record<ReplyTiming, { complete: number; unfinished: number }> = {
  quick: { complete: 300, unfinished: 1000 },
  balanced: { complete: 700, unfinished: 1700 },
  patient: { complete: 1200, unfinished: 2500 },
};

/** A long monologue is answered after this long even if the speaker never stops. */
export const MAX_HOLD_MS = 12_000;

export function isReplyTiming(value: unknown): value is ReplyTiming {
  return REPLY_TIMINGS.includes(value as ReplyTiming);
}

/** Words that a finished sentence rarely ends on: the speaker is still going. */
const UNFINISHED_END = new Set(
  `and but so because or then the a an to of with if that which like um uh erm also for in on at is are was were can could would will
  should what how when where why who we i you they it my your our their this these those as than about from by into just maybe actually
  basically okay right well plus`.split(/\s+/),
);

/** After these, a question mark still means the sentence was cut off. */
const NEVER_ENDS_QUESTION = new Set(['and', 'but', 'so', 'because', 'or', 'then', 'the', 'a', 'an', 'to', 'of', 'with', 'if', 'that', 'which', 'um', 'uh', 'erm']);

export type TurnShape = 'complete' | 'unfinished';

/**
 * Does the client's turn so far sound finished? A question mark on a
 * sentence that does not end on a joining word counts as finished; a
 * sentence that stops on "and", "so", a comma or a trailing "…" does not.
 * Whisper adds a full stop even when it cuts a sentence in half, so a full
 * stop alone counts only when the sentence is long enough to stand alone.
 */
export function turnShape(text: string): TurnShape {
  const trimmed = text.replace(/\s+/g, ' ').trim();
  if (!trimmed) return 'unfinished';
  const last = trimmed.split(/(?<=[.!?])\s+/).pop() ?? trimmed;
  const words = last
    .toLowerCase()
    .replace(/[^\p{L}\p{N}'\s]/gu, '')
    .split(/\s+/)
    .filter(Boolean);
  const lastWord = words.at(-1) ?? '';
  if (!words.length) return 'unfinished';
  if (/(\.\.\.|…|[,;:–-])["')\]]*$/.test(last)) return 'unfinished';
  if (/\?["')\]]*$/.test(last)) return NEVER_ENDS_QUESTION.has(lastWord) ? 'unfinished' : 'complete';
  if (UNFINISHED_END.has(lastWord)) return 'unfinished';
  if (/[.!]["')\]]*$/.test(last) && words.length >= 4) return 'complete';
  return 'unfinished';
}

/** How long to wait, after the newest line, before answering. */
export function replyWaitMs(shape: TurnShape, timing: ReplyTiming): number {
  return shape === 'complete' ? TIMING_MS[timing].complete : TIMING_MS[timing].unfinished;
}
