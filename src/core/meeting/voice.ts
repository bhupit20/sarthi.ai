import { LIMITS } from '../shared/defaults';
import type { TranscriptLine } from '../shared/types';
import { conversation } from './prompts';

/**
 * Spoken instructions: the owner presses the microphone button, speaks in
 * Hindi, Hinglish or English, and gets an English answer back. The speech is
 * transcribed on this Mac; only the text goes to the AI provider.
 */

/** 'refine': change a suggested reply as I say. 'translate': put what I said into English. */
export type VoiceMode = 'refine' | 'translate';
/** Which suggested reply a spoken change applies to. */
export type VoiceTarget = 'short' | 'detailed' | 'safe';
export type SpokenLanguage = 'Hindi' | 'Hinglish' | 'English';

export type VoicePhase = 'recording' | 'transcribing' | 'thinking' | 'done' | 'error';

export interface VoiceState {
  mode: VoiceMode;
  phase: VoicePhase;
  target: VoiceTarget;
  /** The reply being changed, as it was when the owner pressed the button. Never changed. */
  original: string;
  /** What was heard: partial while recording, final after. */
  heard: string;
  /** Known a moment after the words are heard. */
  language: SpokenLanguage | null;
  /** My instruction, as the AI understood it, in English. */
  instruction: string;
  /** The new English answer. The suggested replies stay as they were. */
  answer: string;
  /** Plain English, shown with Retry. */
  error: string | null;
  /** True while the speech model downloads for the first time. */
  preparing?: boolean;
}

export const VOICE_MODES: Array<{ mode: VoiceMode; label: string }> = [
  { mode: 'refine', label: 'Improve reply' },
  { mode: 'translate', label: 'Translate' },
];

/** The longest instruction recorded at once (Whisper hears 30 seconds at a time). */
export const MAX_VOICE_MS = 30_000;
/** Shorter than this is a click, not an instruction. */
export const MIN_VOICE_MS = 400;

/** Common Hindi words written in English letters. */
const HINGLISH = new Set(
  'hai hain ho ko ki ka ke se mein main aur ya bhi nahi nahin na kya kyun kaise karo karna karenge karega karte kar banao bana bata batao bolo thoda zyada kam pehle phir abhi baad wala wali ye yeh woh wo isko usko iska uska humko hum aap tum unko mujhe jaise sirf achha accha theek thik chahiye hoga lekin matlab jo'.split(
    ' ',
  ),
);
const DEVANAGARI = /[ऀ-ॿ]/g;

/**
 * Hindi, Hinglish or English. `scores` are Whisper's language guesses; the
 * words tell Hinglish (Hindi in English letters) apart from Hindi, which the
 * model has already turned into English.
 */
export function spokenLanguage(text: string, scores?: { en: number; hi: number; ur: number } | null): SpokenLanguage {
  const letters = text.replace(/[^\p{L}]/gu, '');
  if (letters && (text.match(DEVANAGARI)?.length ?? 0) / letters.length > 0.3) return 'Hindi';
  const words = text.toLowerCase().match(/[a-z']+/g) ?? [];
  const hindiWords = words.filter((w) => HINGLISH.has(w)).length;
  if (hindiWords >= 2 && hindiWords / Math.max(1, words.length) >= 0.15) return 'Hinglish';
  const heardHindi = scores ? Math.max(scores.hi, scores.ur) > scores.en : false;
  return heardHindi ? 'Hindi' : 'English';
}

const ANSWER_RULES = `- Write natural, professional spoken English I can say to the client right now: clear, friendly and confident, with contractions and short sentences. No stiff phrases like "Kindly" or "I would be happy to assist".
- Keep every number, price, date and name exactly. Do not invent prices, dates, promises or features I did not mention.`;

export interface VoicePromptInput {
  mode: VoiceMode;
  transcript: TranscriptLine[];
  /** What the client asked or said last. */
  clientSaid: string;
  /** The suggested reply to change ('' when there is none yet). */
  original: string;
  /** Exactly what the speech model heard. */
  heard: string;
  language: SpokenLanguage | null;
  /** Matching passages from my documents, ready for the prompt. */
  knowledge?: string;
}

export function buildVoiceUser(input: VoicePromptInput): string {
  const spoken = `What I said${input.language ? ` (in ${input.language})` : ''}, as heard by speech recognition. It may have small mistakes, and Hindi may already have been turned into English:
"${input.heard}"`;
  const context = `The conversation so far:
${conversation(input.transcript, LIMITS.liveTranscriptChars)}

The client just said:
${input.clientSaid || '(nothing yet)'}${input.knowledge?.trim() ? `\n\nFrom my documents (use these facts exactly):\n${input.knowledge.trim()}` : ''}`;

  if (input.mode === 'translate') {
    return `${context}

I just said, out loud, what I want to tell the client. I may have spoken Hindi, Hinglish (Hindi in English letters) or English.
${spoken}

Translate it into English I can say to the client:
- Keep my meaning and every point, in the same order. Add no points of your own.
${ANSWER_RULES}

Reply in exactly this format, and nothing else:
ANSWER: <the English words to say>`;
  }

  const original = input.original.trim()
    ? `The suggested reply I want to change:\n${input.original.trim()}`
    : 'There is no suggested reply yet: write one from my instruction.';
  return `${context}

${original}

I gave a spoken instruction about this reply. I may have spoken Hindi, Hinglish (Hindi in English letters) or English.
${spoken}

Do this:
1. Work out what I want changed (tone, length, detail, or points to add or remove).
2. Rewrite the reply so it does that. Keep the useful content of the suggested reply unless I asked to drop it. Add the points I asked for, worded professionally, where they fit best.
${ANSWER_RULES}

Reply in exactly this format, and nothing else:
INSTRUCTION: <my instruction, in one short English sentence>
ANSWER: <the improved reply>`;
}

const unquote = (s: string) => s.replace(/^["“]([\s\S]*)["”]$/, '$1').trim();

/** Reads the reply as it streams in. Text without labels counts as the answer. */
export function parseVoiceAnswer(text: string): { instruction: string; answer: string } {
  const instruction = /INSTRUCTION:\s*([\s\S]*?)(?=\n\s*ANSWER:|$)/i.exec(text)?.[1]?.trim() ?? '';
  const answer = /ANSWER:\s*([\s\S]*)$/i.exec(text);
  if (answer) return { instruction, answer: unquote(answer[1]!.trim()) };
  const trimmed = text.trim();
  // Still waiting for the labels (or a part of one) to arrive.
  if (/^INSTRUCTION:/i.test(trimmed) || /^[A-Z]{0,12}:?$/.test(trimmed)) return { instruction, answer: '' };
  // A model that ignored the format.
  return { instruction: '', answer: unquote(trimmed) };
}
