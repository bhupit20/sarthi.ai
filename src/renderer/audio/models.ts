/** Speech models, kept apart from the worker so pages can name them without loading it. */

/** English call audio and the owner's microphone during the call. */
export const MODEL = 'onnx-community/whisper-base.en';
/** Understands Hindi and Hinglish as well as English (spoken instructions only). */
export const VOICE_MODEL = 'onnx-community/whisper-small';

/** Whisper's language tokens compared when guessing the spoken language. */
export const DETECT_LANGUAGES = ['en', 'hi', 'ur'] as const;
export type LanguageScores = Record<(typeof DETECT_LANGUAGES)[number], number>;

export interface TranscribeOptions {
  /** Whisper decodes into this language ('english' turns Hindi speech into English). */
  language?: string;
  /**
   * Hinglish call (multilingual model only): each utterance is written the
   * way it was said, English words in Roman letters and Hindi words in
   * Devanagari, never translated. See HINGLISH_PROMPT.
   */
  hinglish?: boolean;
}

/**
 * Whisper writes in the script of the text before it. Told only "Hindi", it
 * spells English words in Devanagari, often garbled ("Payment gateway" →
 * "अप्यम्म्न्त गेट्वे"). After this short mixed-script text (given as the
 * "previous text" Whisper continues from) it keeps English words in Roman
 * letters. It shares no key word with scripts/hindi-clips.mjs, which checks it.
 */
export const HINGLISH_PROMPT = 'आज की meeting में हम app का design, login page और delivery timeline discuss करेंगे। Client को हर Monday weekly update चाहिए।';

/**
 * The loop cap: at most this many new tokens per utterance. Whisper sometimes
 * loops on unclear audio ("आप आप आप…", "I-I-I-…"); without a cap one such
 * utterance took 13 s and held up the queue. 8 tokens a second is plenty for
 * English; a Devanagari word takes about four times as many tokens, and 8 a
 * second cut real Hindi sentences short, so Hindi gets 30.
 */
export function maxSpokenTokens(samples: number, language: 'hindi' | 'english' = 'english', rate = 16000): number {
  return Math.min(224, Math.ceil((samples / rate) * (language === 'english' ? 8 : 30)) + 16);
}

/** The language to write an utterance in, from Whisper's scores: Hindi or English (Urdu is heard as Hindi, so it is written in Hindi). */
export function spokenLanguage(scores: LanguageScores): 'hindi' | 'english' {
  return Math.max(scores.hi, scores.ur) > scores.en ? 'hindi' : 'english';
}

/**
 * The tokens Whisper starts from for one Hinglish utterance: for Hindi, the
 * prompt as previous text, then start, language, transcribe (never
 * translate), no timestamps. Only the tokens after these are the transcript.
 */
export function hinglishStart(ids: Map<string, number>, encode: (text: string) => number[], language: 'hindi' | 'english'): number[] {
  const id = (token: string) => {
    const value = ids.get(token);
    if (value === undefined) throw new Error(`This speech model has no ${token} token.`);
    return value;
  };
  const prompt = language === 'hindi' ? [id('<|startofprev|>'), ...encode(` ${HINGLISH_PROMPT}`)] : [];
  return [...prompt, id('<|startoftranscript|>'), id(language === 'hindi' ? '<|hi|>' : '<|en|>'), id('<|transcribe|>'), id('<|notimestamps|>')];
}
