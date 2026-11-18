import { describe, expect, it } from 'vitest';
import { coachCall } from '../../../src/core/meeting/coaching';
import type { TranscriptLine } from '../../../src/core/shared/types';

const me = (text: string): TranscriptLine => ({ speaker: 'Me', text, at: 1, own: true });
const client = (text: string): TranscriptLine => ({ speaker: 'Sarah', text, at: 1, own: false });
const filler = (n: number) => Array.from({ length: n }, (_, i) => `word${i}`).join(' ');

describe('coachCall', () => {
  it('counts talk share, questions and fillers, ignoring "like" as a verb', () => {
    const r = coachCall([
      client(filler(60)),
      me('Um, I like the idea. It was, like, basically done. You know, we can ship it.'),
      me(`${filler(40)}. What matters most to you?`),
    ]);
    expect(r.myWords).toBe(61);
    expect(r.clientWords).toBe(60);
    expect(r.talkShare).toBe(50);
    expect(r.myQuestions).toBe(1);
    expect(Object.fromEntries(r.fillers.map((f) => [f.word, f.count]))).toEqual({ um: 1, like: 1, basically: 1, 'you know': 1 });
  });

  it('gives tips only with enough of my words, and flags long answers and no questions', () => {
    expect(coachCall([me('Sure, Friday works.')]).tips).toEqual([]);
    const r = coachCall([client('How does it work?'), me(filler(100)), client('Okay.'), me(filler(30))]);
    expect(r.longAnswers).toBe(1);
    expect(r.talkShare).toBe(96);
    expect(r.tips.map((t) => t.kind)).toEqual(['improve', 'good', 'improve', 'improve']);
    expect(r.tips[0]!.text).toContain('96% of the talking');
    expect(r.tips[2]!.text).toContain('1 of your answers ran over 90 words');
    expect(r.tips[3]!.text).toContain('You asked no questions');
  });

  it('praises a balanced call with questions', () => {
    const r = coachCall([client(filler(80)), me(`${filler(60)}? And the budget? And the timeline?`)]);
    expect(r.tips.map((t) => t.kind)).toEqual(['good', 'good', 'good']);
  });
});
