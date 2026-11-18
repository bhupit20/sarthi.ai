import { describe, expect, it } from 'vitest';
import { analyseIntent, intentGuidance, intentLabels, sentences } from '../../../src/core/meeting/intent';

describe('analyseIntent', () => {
  it('finds direct questions, with or without a question mark', () => {
    expect(analyseIntent('When can you deliver the first version?')).toMatchObject({ needsReply: true, questions: ['When can you deliver the first version?'] });
    expect(analyseIntent('so how long will the migration take').kinds).toContain('question');
    expect(analyseIntent('Can you start next week').kinds).toContain('question');
  });

  it('finds indirect questions', () => {
    for (const text of [
      'I was wondering if you could handle the hosting as well.',
      'Let me know what you think about the new layout.',
      'I would like to know your rate for maintenance.',
      'Not sure whether we need a separate staging server.',
      'Any thoughts on the checkout flow.',
    ]) {
      expect(analyseIntent(text).kinds, text).toContain('question');
    }
  });

  it('splits several questions in one remark, in order', () => {
    const intent = analyseIntent('What would it cost? And how long would it take? Also, do you do hosting?');
    expect(intent.questions).toEqual(['What would it cost?', 'And how long would it take?', 'Also, do you do hosting?']);
    expect(intentLabels(intent)[0]).toBe('3 questions');
  });

  it('recognises objections, requirements, clarifications and technical talk', () => {
    expect(analyseIntent("Honestly that's a bit too expensive for us.").kinds).toContain('objection');
    expect(analyseIntent("We're a little worried about the timeline.").kinds).toContain('objection');
    expect(analyseIntent('We need it to work with our Salesforce account.').kinds).toEqual(expect.arrayContaining(['requirement', 'technical']));
    expect(analyseIntent('Sorry, what do you mean by headless?').kinds).toContain('clarification');
    expect(analyseIntent('The API keeps timing out on large orders.').kinds).toContain('technical');
  });

  it('recognises requests', () => {
    expect(analyseIntent('Could you send me the proposal by email.').kinds).toContain('request');
  });

  it('reads short remarks that refer back as follow-ups, using the earlier question', () => {
    const before = 'How much would the website cost?';
    expect(analyseIntent('And for the mobile app?', before)).toMatchObject({ followUp: true, needsReply: true });
    expect(analyseIntent('What about hosting', before).followUp).toBe(true);
    // Without an earlier remark there is nothing to follow up.
    expect(analyseIntent('And for the mobile app?').followUp).toBe(false);
    // A long new question is not a follow-up.
    expect(analyseIntent('And separately I wanted to ask you about the whole analytics and reporting setup we discussed', before).followUp).toBe(false);
  });

  it('skips small talk, social questions and call housekeeping', () => {
    for (const text of ['Okay that works for me', 'Thanks so much', 'Hi, how are you doing today?', 'Can you hear me?', 'Let me share my screen.', 'Give me one second.', 'Hold on, bear with me.']) {
      expect(analyseIntent(text).needsReply, text).toBe(false);
    }
  });

  it('still replies to ordinary statements with real content', () => {
    expect(analyseIntent('The logo looks small on the home page.')).toMatchObject({ needsReply: true, kinds: ['statement'] });
    expect(analyseIntent("I haven't checked the links yet.").needsReply).toBe(true);
  });

  it('does not let a greeting hide a real question', () => {
    const intent = analyseIntent('Hi, how are you? Did you get a chance to look at the designs?');
    expect(intent.needsReply).toBe(true);
    expect(intent.questions).toEqual(['Did you get a chance to look at the designs?']);
  });

  it('handles empty text', () => {
    expect(analyseIntent('   ')).toEqual({ kinds: [], questions: [], needsReply: false, followUp: false });
  });
});

describe('intentGuidance', () => {
  it('lists every question and asks for all of them to be answered', () => {
    const guidance = intentGuidance(analyseIntent('What would it cost? How long would it take?'), '');
    expect(guidance).toContain('1. What would it cost?');
    expect(guidance).toContain('2. How long would it take?');
    expect(guidance).toMatch(/answer all of them/);
  });

  it('carries the earlier question for a follow-up, and calms an objection', () => {
    const before = 'How much would the website cost?';
    expect(intentGuidance(analyseIntent('And for mobile?', before), before)).toContain(before);
    expect(intentGuidance(analyseIntent('That seems expensive.'), '')).toMatch(/concern/);
  });

  it('is empty for a plain single question', () => {
    expect(intentGuidance(analyseIntent('When can you start?'), '')).toBe('');
  });
});

describe('sentences', () => {
  it('keeps the ending punctuation', () => {
    expect(sentences('One. Two? Three')).toEqual(['One.', 'Two?', 'Three']);
  });
});
