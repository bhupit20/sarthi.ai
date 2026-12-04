import type { ProviderId, Suggestions } from '../shared/types';
import type { PreparedAnswer } from './prepared';
import { terms } from '../knowledge/search';

/**
 * The life of one suggested answer. An answer on screen is never replaced
 * by a newer question's answer unless the owner has moved on; newer
 * questions wait in a queue and earlier answers stay in a short history.
 */
export type CardStatus = 'processing' | 'ready' | 'displayed' | 'pinned' | 'pending' | 'used' | 'dismissed' | 'missed';

export interface SuggestionCard {
  id: string;
  /** What the client said that this answer is for. */
  question: string;
  suggestions: Suggestions;
  status: CardStatus;
  provider: ProviderId | null;
  replyMs: number | null;
  sources: string[];
  codeSources: string[];
  intent: string[];
  prepared: PreparedAnswer | null;
  /** The answer is still being written. */
  suggesting: boolean;
  /** Plain English when writing it failed. */
  error: string | null;
  createdAt: number;
}

/** Questions waiting behind the answer on screen. More push the oldest to the history as 'missed' (never lost silently). */
export const MAX_PENDING = 4;
/** Earlier answers kept for looking back. */
export const MAX_HISTORY = 20;
/** A waiting question older than this is no longer worth answering. */
export const PENDING_MAX_AGE_MS = 10 * 60_000;
/** An answer stays on screen at least this long after its replies appeared, even when the owner has already spoken. */
export const MIN_READ_MS = 12_000;
/** The same question asked again within this long is the same question. */
export const DUPLICATE_WINDOW_MS = 3 * 60_000;

const bag = (text: string) => new Set(terms(text));

/** Share of `a`'s words that also appear in `b` (0..1). */
export function containment(a: string, b: string): number {
  const x = bag(a);
  if (!x.size) return 0;
  const y = bag(b);
  let shared = 0;
  for (const w of x) if (y.has(w)) shared++;
  return shared / x.size;
}

/** The newer text only repeats what an earlier question already said. */
export function isRepeat(newer: string, earlier: string): boolean {
  return containment(newer, earlier) >= 0.85;
}

/** The newer text is the earlier one, grown: the same turn, still going. */
export function isSameTurn(earlier: string, newer: string): boolean {
  return containment(earlier, newer) >= 0.6;
}

export const hasReplies = (s: Suggestions): boolean => Boolean(s.short || s.detailed || s.safe);

/** Does the owner's spoken line repeat one of the replies (they are reading it out)? */
export function readsAloud(spoken: string, s: Suggestions): boolean {
  return [s.short, s.detailed, s.safe].some((reply) => reply && containment(spoken, reply) >= 0.5 && bag(spoken).size >= 3);
}

/** Keep `list` within `max`, dropping from the end. */
export function trim<T>(list: T[], max: number): T[] {
  return list.length > max ? list.slice(0, max) : list;
}
