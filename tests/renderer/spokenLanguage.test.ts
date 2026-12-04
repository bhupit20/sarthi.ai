import { describe, expect, it } from 'vitest';
import { HINGLISH_PROMPT, hinglishStart, maxSpokenTokens, spokenLanguage } from '../../src/renderer/audio/models';

describe('spokenLanguage', () => {
  it('writes Hindi (and Urdu-sounding Hindi) in Hindi, and English in English', () => {
    expect(spokenLanguage({ en: -2, hi: 5, ur: 1 })).toBe('hindi');
    expect(spokenLanguage({ en: 1, hi: 0, ur: 3 })).toBe('hindi');
    expect(spokenLanguage({ en: 6, hi: 2, ur: 1 })).toBe('english');
  });
  it('prefers English on a tie (the call model language)', () => {
    expect(spokenLanguage({ en: 1, hi: 1, ur: 0 })).toBe('english');
  });
});

describe('maxSpokenTokens', () => {
  it('allows about 8 tokens a second for English, never more than Whisper can write', () => {
    expect(maxSpokenTokens(16000 * 5)).toBe(56);
    expect(maxSpokenTokens(16000 * 60)).toBe(224);
    expect(maxSpokenTokens(0)).toBe(16);
  });
  it('allows enough for a Hindi sentence in Devanagari (8 a second cut them short)', () => {
    expect(maxSpokenTokens(16000 * 3.2, 'hindi')).toBe(112);
    expect(maxSpokenTokens(16000 * 30, 'hindi')).toBe(224);
  });
});

describe('hinglishStart', () => {
  const ids = new Map(['<|startofprev|>', '<|startoftranscript|>', '<|hi|>', '<|en|>', '<|transcribe|>', '<|notimestamps|>'].map((t, i) => [t, 100 + i]));
  const encode = (text: string) => [...text.trim()].slice(0, 3).map((_, i) => i + 1);

  it('puts the mixed-script prompt before a Hindi utterance and always transcribes', () => {
    expect(hinglishStart(ids, encode, 'hindi')).toEqual([100, 1, 2, 3, 101, 102, 104, 105]);
  });
  it('writes an English utterance as plain English, with no prompt', () => {
    expect(hinglishStart(ids, encode, 'english')).toEqual([101, 103, 104, 105]);
  });
  it('fails clearly on a model without language tokens', () => {
    expect(() => hinglishStart(new Map(), encode, 'english')).toThrow('no <|startoftranscript|> token');
  });
  it('keeps English words in Roman letters in the prompt', () => {
    expect(HINGLISH_PROMPT).toMatch(/[a-z]+ [\u0900-\u097F]/i);
    expect(HINGLISH_PROMPT).toMatch(/[\u0900-\u097F]/);
  });
});
