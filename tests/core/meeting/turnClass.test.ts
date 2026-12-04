import { describe, expect, it } from 'vitest';
import { classifyTurn, ownerNames, type MeetingMode } from '../../../src/core/meeting/turnClass';
import { parseSkip } from '../../../src/core/meeting/prompts';

const names = ownerNames('Allen Smith');
const judge = (text: string, o: { mode?: MeetingMode; sinceOwnerSpoke?: number | null; cardShown?: boolean; previous?: string } = {}) =>
  classifyTurn({ text, previous: o.previous ?? '', names, sinceOwnerSpoke: o.sinceOwnerSpoke ?? null, cardShown: o.cardShown ?? false, mode: o.mode ?? 'one' });

describe('classifyTurn', () => {
  it('knows the names the owner goes by', () => {
    expect(ownerNames('Allen Smith')).toEqual(['Allen Smith', 'Allen']);
    expect(ownerNames('')).toEqual([]);
  });

  // Labelled turns: [text, class, confidence] in a one-client meeting.
  it.each([
    ['When can you deliver the first version?', 'direct', 'strong'],
    ['Allen, what do you think about Shopify Plus?', 'direct', 'strong'],
    ['I think Allen mentioned a staging site earlier, is that ready?', 'direct', 'strong'],
    ['And for mobile?', 'followup', 'strong'],
    ['We are worried the new theme will be slow on phones.', 'needs-response', 'strong'],
    ['We also went through the catalogue with marketing last week.', 'needs-response', 'medium'],
    ['Rahul, can you send the sheet to Priya after this call?', 'background', 'none'],
    ['Priya, did you get the invoice from the courier yesterday?', 'background', 'none'],
    ['Neha, please note that down for the team meeting.', 'background', 'none'],
    ['Okay.', 'smalltalk', 'none'],
    ['Mm-hmm.', 'smalltalk', 'none'],
    ['Hi, can you hear me okay?', 'smalltalk', 'none'],
    ['Can you see my screen now?', 'smalltalk', 'none'],
    ['Sorry, you were saying?', 'smalltalk', 'none'],
    ['Hold on, someone is at the door, one second.', 'smalltalk', 'none'],
    ['Thanks, that is all for today.', 'smalltalk', 'none'],
  ] as const)('%s → %s (%s)', (text, kind, confidence) => {
    expect(judge(text, { previous: 'How long will the catalogue take?' })).toMatchObject({ kind, confidence });
  });

  it('does not take sentence starters for names', () => {
    expect(judge('Well, can you also do the order emails?').kind).toBe('direct');
    expect(judge('Sorry, how much would that cost?').kind).toBe('direct');
    expect(judge('Actually, when could you start?').kind).toBe('direct');
  });

  it('answers a remark to someone else when it names the owner too', () => {
    expect(judge('Rahul, ask Allen when he can start.')).toMatchObject({ kind: 'direct', confidence: 'strong' });
  });

  describe('in a group call', () => {
    it('is sure about "you" questions, the owner\'s name, and questions right after the owner spoke', () => {
      expect(judge('When can you start?', { mode: 'group' }).confidence).toBe('strong');
      expect(judge('Allen, how long will it take?', { mode: 'group' }).confidence).toBe('strong');
      expect(judge('How long will it take?', { mode: 'group', sinceOwnerSpoke: 5_000 }).confidence).toBe('strong');
    });
    it('lets the model decide other questions and skips plain statements', () => {
      expect(judge('How long will the migration take?', { mode: 'group' }).confidence).toBe('medium');
      expect(judge('How long will the migration take?', { mode: 'group', sinceOwnerSpoke: 60_000 }).confidence).toBe('medium');
      expect(judge('We also went through the catalogue with marketing last week.', { mode: 'group' }).confidence).toBe('none');
    });
    it('is sure about a follow-up to the answer on screen', () => {
      expect(judge('And for mobile?', { mode: 'group', cardShown: true, previous: 'How long for the desktop store?' }).confidence).toBe('strong');
      expect(judge('And for mobile?', { mode: 'group', previous: 'How long for the desktop store?' }).confidence).toBe('medium');
    });
  });
});

describe('parseSkip', () => {
  it('reads the reason the model gave for not answering', () => {
    expect(parseSkip('SKIP: talking to a colleague')).toBe('talking to a colleague');
    expect(parseSkip('**SKIP**: chit-chat\n')).toBe('chit-chat');
    expect(parseSkip('SKIP')).toBe('');
  });
  it('leaves normal replies alone', () => {
    expect(parseSkip('SHORT: Sure.')).toBeNull();
    expect(parseSkip('Skipping the details, SHORT: Sure.')).toBeNull();
  });
});
