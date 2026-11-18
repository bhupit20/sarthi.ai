import type { ReadAloudMode, ReadAloudSpeed } from '../shared/types';

/**
 * Reading a reply aloud with the Mac's own voice. Nothing leaves the Mac.
 * The words SARTHI speaks may be heard again through the call audio or the
 * microphone; `isOwnVoice` lets the session drop them.
 */

/** Words per minute for the Mac's `say` command. */
export const SPEECH_RATES: Record<ReadAloudSpeed, number> = { slow: 150, normal: 185, fast: 220 };

export const READ_ALOUD_MODES: ReadAloudMode[] = ['off', 'button', 'auto'];
export const READ_ALOUD_SPEEDS: ReadAloudSpeed[] = ['slow', 'normal', 'fast'];

export const isReadAloudMode = (value: unknown): value is ReadAloudMode => READ_ALOUD_MODES.includes(value as ReadAloudMode);
export const isReadAloudSpeed = (value: unknown): value is ReadAloudSpeed => READ_ALOUD_SPEEDS.includes(value as ReadAloudSpeed);

/** The longest text read in one go. */
export const MAX_SPOKEN_CHARS = 2000;

/** Plain words for the voice: no Markdown marks, no bullets, one line. */
export function speakable(text: string): string {
  return text
    .replace(/^\s*(?:[-*•]|\d+[.)])\s+/gm, '')
    .replace(/[*_`#>~]+/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_SPOKEN_CHARS);
}

/** How long after the voice stops its words may still arrive from the call audio. */
export const OWN_VOICE_TAIL_MS = 4000;

const words = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .split(' ')
    .filter(Boolean);

/**
 * True when a transcribed line is SARTHI's own voice heard again. Short
 * lines must be made only of spoken words; longer ones mostly.
 */
export function isOwnVoice(line: string, spoken: string): boolean {
  const heard = words(line);
  if (!heard.length) return false;
  const said = new Set(words(spoken));
  const shared = heard.filter((w) => said.has(w)).length;
  return heard.length < 4 ? shared === heard.length : shared / heard.length >= 0.6;
}
