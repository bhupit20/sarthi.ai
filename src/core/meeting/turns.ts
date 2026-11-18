/**
 * The speech detector cuts the client's words wherever they pause, so one
 * thought ("We need the store redesigned. … Can you also do mobile?") often
 * arrives as several lines. A "turn" is everything the client has said since
 * the owner last really answered: replies are written for the whole turn, so
 * a new sentence supersedes, and includes, the ones before it.
 */
import type { TranscriptLine } from '../shared/types';
import { needsReply as isNotSmallTalk } from './relevance';

/** A pause this long between two client lines starts a new turn. */
export const TURN_GAP_MS = 20_000;
export const TURN_MAX_LINES = 5;
export const TURN_MAX_CHARS = 1200;

export interface ClientTurn {
  /** Oldest first. */
  lines: TranscriptLine[];
  /** The turn as one text. */
  text: string;
  /** The newest client line in the turn. */
  newest: string;
  /** What the client said just before this turn, for reading follow-ups. */
  previous: string;
}

/** "Okay", "mm-hmm" from the owner while the client talks is not an answer. */
const isAnswer = (line: TranscriptLine) => line.own && isNotSmallTalk(line.text);

/**
 * The client's latest turn. When the owner has already answered it, this is
 * still the latest client turn, so "Suggest now" always has something to
 * answer. Empty when the client has said nothing.
 */
export function latestClientTurn(transcript: TranscriptLine[]): ClientTurn {
  let i = transcript.length - 1;
  // Skip what the owner said after the client's last words.
  while (i >= 0 && transcript[i]!.own) i--;

  const lines: TranscriptLine[] = [];
  let chars = 0;
  for (; i >= 0; i--) {
    const line = transcript[i]!;
    if (line.own) {
      if (isAnswer(line)) break;
      continue;
    }
    const later = lines[0];
    if (later && later.at - line.at > TURN_GAP_MS) break;
    if (lines.length >= TURN_MAX_LINES || (lines.length > 0 && chars + line.text.length > TURN_MAX_CHARS)) break;
    lines.unshift(line);
    chars += line.text.length + 1;
  }

  let previous = '';
  for (let j = i; j >= 0; j--) {
    if (!transcript[j]!.own) {
      previous = transcript[j]!.text;
      break;
    }
  }

  return {
    lines,
    text: lines.map((l) => l.text).join(' '),
    newest: lines[lines.length - 1]?.text ?? '',
    previous,
  };
}
