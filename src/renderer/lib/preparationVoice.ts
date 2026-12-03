import { cleanTranscript } from '../../core/audio/transcript';
import { spokenLanguage, type SpokenLanguage } from '../../core/meeting/voice';
import type { Transcriber } from '../audio/transcriber';

/**
 * Transcribing a meeting briefing. This is a separate workflow from the
 * Speak button: it reuses the same VoiceRecorder and the same Whisper voice
 * model, but a briefing may run for minutes, so the recording is transcribed
 * in 30-second pieces (the length Whisper hears at a time) and joined.
 * Speak keeps its own single 30-second instruction, unchanged.
 */

/** The longest briefing recorded at once. */
export const PREP_MAX_MS = 5 * 60_000;

const SAMPLE_RATE = 16000;
const CHUNK_SAMPLES = 30 * SAMPLE_RATE;

/** Copies of the recording, one per 30 seconds, in order. */
export function splitAudio(audio: Float32Array, chunkSamples: number = CHUNK_SAMPLES): Float32Array[] {
  const parts: Float32Array[] = [];
  for (let start = 0; start < audio.length; start += chunkSamples) {
    parts.push(audio.slice(start, Math.min(audio.length, start + chunkSamples)));
  }
  return parts;
}

export async function transcribeBriefing(
  transcriber: Transcriber,
  audio: Float32Array,
): Promise<{ text: string; language: SpokenLanguage }> {
  const chunks = splitAudio(audio);
  let language: SpokenLanguage = 'English';
  if (chunks.length) {
    try {
      const scores = await transcriber.detectLanguage(chunks[0]!.slice());
      language = spokenLanguage('', scores);
    } catch {
      // Language detection is a nicety; the words matter more.
    }
  }
  const parts: string[] = [];
  for (const chunk of chunks) {
    const part = cleanTranscript(await transcriber.transcribe(chunk, { language: 'english' }));
    if (part) parts.push(part);
  }
  const text = parts.join(' ').replace(/\s+/g, ' ').trim();
  // Whisper turns Hindi into English, so the words refine the guess
  // (Hinglish shows up as Hindi words in English letters).
  if (text) language = spokenLanguage(text, null) === 'English' ? language : spokenLanguage(text, null);
  return { text, language };
}
