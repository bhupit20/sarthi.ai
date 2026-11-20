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
}
