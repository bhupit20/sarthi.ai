import { describe, expect, it } from 'vitest';
import { buildVoiceUser, parseVoiceAnswer, spokenLanguage } from '../../../src/core/meeting/voice';

describe('spokenLanguage', () => {
  it('reads Hindi from Devanagari', () => {
    expect(spokenLanguage('इस जवाब को थोड़ा टेक्निकल बनाओ')).toBe('Hindi');
  });

  it('reads Hinglish from Hindi words in English letters', () => {
    expect(spokenLanguage('Is answer ko thoda technical banao aur mention karo ki pehle existing Visit module check karenge.')).toBe('Hinglish');
  });

  it('uses the speech model guess when Hindi was already turned into English', () => {
    const text = 'Make this answer a little technical and say we will check the current visit module.';
    expect(spokenLanguage(text, { en: 18.4, hi: 22.4, ur: 20.3 })).toBe('Hindi');
    expect(spokenLanguage(text, { en: 24.8, hi: 19.5, ur: 17 })).toBe('English');
    expect(spokenLanguage(text)).toBe('English');
  });

  it('does not call English Hinglish because of one shared word', () => {
    expect(spokenLanguage('Make it shorter and mention the main deadline.', { en: 25, hi: 18, ur: 16 })).toBe('English');
  });
});

describe('buildVoiceUser', () => {
  const base = {
    transcript: [{ speaker: 'Client', text: 'Can we add visit tracking?', at: 1, own: false }],
    clientSaid: 'Can we add visit tracking?',
    heard: 'Is answer ko thoda technical banao',
    language: 'Hinglish' as const,
  };

  it('asks for the instruction and the improved reply, with the original and the context', () => {
    const user = buildVoiceUser({ ...base, mode: 'refine', original: 'Yes, we can add that.', knowledge: 'Visit module: logs field visits.' });
    expect(user).toContain('The suggested reply I want to change:\nYes, we can add that.');
    expect(user).toContain('(in Hinglish)');
    expect(user).toContain('"Is answer ko thoda technical banao"');
    expect(user).toContain('Client: Can we add visit tracking?');
    expect(user).toContain('Visit module: logs field visits.');
    expect(user).toContain('INSTRUCTION: <');
    expect(user).toContain('ANSWER: <the improved reply>');
  });

  it('writes a reply from the instruction when there is none yet', () => {
    expect(buildVoiceUser({ ...base, mode: 'refine', original: '' })).toContain('There is no suggested reply yet');
  });

  it('only translates in translate mode', () => {
    const user = buildVoiceUser({ ...base, mode: 'translate', original: 'ignored', language: null });
    expect(user).not.toContain('INSTRUCTION:');
    expect(user).not.toContain('ignored');
    expect(user).toContain('Keep my meaning and every point');
    expect(user).not.toContain('(in ');
  });
});

describe('parseVoiceAnswer', () => {
  it('reads both parts', () => {
    expect(parseVoiceAnswer('INSTRUCTION: Make it technical.\nANSWER: We should first review the Visit module.')).toEqual({
      instruction: 'Make it technical.',
      answer: 'We should first review the Visit module.',
    });
  });

  it('shows nothing as the answer while only the instruction or a label has arrived', () => {
    expect(parseVoiceAnswer('INSTRUCTION: Make it tech')).toEqual({ instruction: 'Make it tech', answer: '' });
    expect(parseVoiceAnswer('INSTR')).toEqual({ instruction: '', answer: '' });
    expect(parseVoiceAnswer('ANSWER: We')).toEqual({ instruction: '', answer: 'We' });
  });

  it('takes unlabelled text as the answer and drops quotation marks', () => {
    expect(parseVoiceAnswer('“We will review it first.”')).toEqual({ instruction: '', answer: 'We will review it first.' });
  });
});
