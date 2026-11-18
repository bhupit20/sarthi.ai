import type { TranscriptLine } from '../shared/types';

/**
 * Speaking tips after a call, worked out from the transcript on this Mac.
 * No AI call: plain counts, so it costs nothing and is the same every time.
 */

export interface CoachingReport {
  myWords: number;
  clientWords: number;
  /** Share of the words spoken that were mine, 0–100. */
  talkShare: number;
  fillers: { word: string; count: number }[];
  /** Filler words per 100 of my words. */
  fillerRate: number;
  /** My turns of more than LONG_ANSWER_WORDS words. */
  longAnswers: number;
  myQuestions: number;
  tips: { kind: 'good' | 'improve'; text: string }[];
}

export const LONG_ANSWER_WORDS = 90;
/** Below this many of my words there is too little to judge. */
export const MIN_WORDS_FOR_TIPS = 60;

/** Fillers matched as whole words or phrases. "like" has its own rule below. */
const PLAIN_FILLERS = ['um', 'uh', 'erm', 'hmm', 'you know', 'basically', 'actually', 'literally', 'i mean', 'kind of', 'sort of'];

const words = (text: string) => text.toLowerCase().match(/[\p{L}\p{N}']+/gu) ?? [];

/** Filler words in one line. "like" counts only between pauses ("it was, like, slow"), not as a verb ("I like it"). */
function fillersIn(text: string): Map<string, number> {
  const found = new Map<string, number>();
  // Punctuation becomes a marked pause so "like" between pauses can be told apart.
  const lower = ` ${text.toLowerCase().replace(/[^\p{L}\p{N}' ]+/gu, ' , ')} `;
  const add = (word: string, count: number) => count && found.set(word, (found.get(word) ?? 0) + count);
  for (const filler of PLAIN_FILLERS) {
    add(filler, lower.match(new RegExp(`(?<![\\p{L}'])${filler.replace(' ', '\\s+')}(?![\\p{L}'])`, 'gu'))?.length ?? 0);
  }
  add('like', lower.match(/,\s*like\s*,/g)?.length ?? 0);
  return found;
}

export function coachCall(transcript: TranscriptLine[]): CoachingReport {
  let myWords = 0;
  let clientWords = 0;
  let myQuestions = 0;
  let longAnswers = 0;
  let turn = 0;
  const fillerCounts = new Map<string, number>();

  for (const line of transcript) {
    const count = words(line.text).length;
    if (!line.own) {
      clientWords += count;
      if (turn > LONG_ANSWER_WORDS) longAnswers++;
      turn = 0;
      continue;
    }
    myWords += count;
    turn += count;
    myQuestions += (line.text.match(/\?/g) ?? []).length;
    for (const [word, n] of fillersIn(line.text)) fillerCounts.set(word, (fillerCounts.get(word) ?? 0) + n);
  }
  if (turn > LONG_ANSWER_WORDS) longAnswers++;

  const total = myWords + clientWords;
  const talkShare = total ? Math.round((myWords / total) * 100) : 0;
  const fillers = [...fillerCounts].map(([word, count]) => ({ word, count })).sort((a, b) => b.count - a.count);
  const fillerTotal = fillers.reduce((n, f) => n + f.count, 0);
  const fillerRate = myWords ? Math.round((fillerTotal / myWords) * 1000) / 10 : 0;

  const tips: CoachingReport['tips'] = [];
  if (myWords >= MIN_WORDS_FOR_TIPS) {
    if (talkShare > 65) {
      tips.push({ kind: 'improve', text: `You did ${talkShare}% of the talking. Ask a question and let the client speak more; clients decide when they feel heard.` });
    } else if (talkShare < 20) {
      tips.push({ kind: 'improve', text: `You did only ${talkShare}% of the talking. Give fuller answers; the Detailed reply is a good place to start.` });
    } else {
      tips.push({ kind: 'good', text: `Good balance: you did ${talkShare}% of the talking.` });
    }
    if (fillerRate >= 3) {
      const top = fillers.slice(0, 3).map((f) => `“${f.word}” (${f.count})`).join(', ');
      tips.push({ kind: 'improve', text: `About ${fillerRate} filler words per 100: ${top}. A short pause sounds more confident than a filler.` });
    } else {
      tips.push({ kind: 'good', text: 'Few filler words. Clear and confident.' });
    }
    if (longAnswers > 0) {
      tips.push({
        kind: 'improve',
        text: `${longAnswers} of your answers ran over ${LONG_ANSWER_WORDS} words. Give the short answer first, then ask if they want the details.`,
      });
    }
    if (myQuestions === 0) {
      tips.push({ kind: 'improve', text: 'You asked no questions. One question like “What matters most to you here?” keeps the client talking.' });
    } else if (myQuestions >= 3) {
      tips.push({ kind: 'good', text: `You asked ${myQuestions} questions. That keeps the client involved.` });
    }
  }
  return { myWords, clientWords, talkShare, fillers, fillerRate, longAnswers, myQuestions, tips };
}
