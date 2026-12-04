/**
 * Meetings to replay through the session, as plain data. A script is either
 * generated here (SIMULATED: made-up but realistic client talk, the same on
 * every run) or loaded from tests/fixtures/meetings/*.json, where anonymised
 * real transcripts can be added later in the same shape.
 */

/** What a client turn is, for scoring: should Sarthi have answered it? */
export type TurnLabel = 'question' | 'followup' | 'statement' | 'background' | 'smalltalk' | 'recall';

export interface ScriptLine {
  /** 'Me' is the owner's microphone; anything else is the call audio. */
  speaker: 'Client' | 'Me';
  text: string;
  /** Milliseconds from the start of the meeting. */
  offsetMs: number;
  /** Set on the last line of a client turn. */
  label?: TurnLabel;
  /** For a 'recall' turn: words that must reach the reply prompt (a fact said long before). */
  expect?: string[];
}

export interface MeetingScript {
  name: string;
  /** True when the script was generated rather than taken from a real meeting. */
  simulated: boolean;
  lines: ScriptLine[];
}

/** Turns that need an answer from the owner. */
export const NEEDS_ANSWER: TurnLabel[] = ['question', 'followup', 'statement', 'recall'];

function lcg(seed: number) {
  let x = seed >>> 0;
  return () => {
    x = (x * 1664525 + 1013904223) % 4294967296;
    return x / 4294967296;
  };
}

const FEATURES = ['the product filters', 'the checkout page', 'the visit reports', 'the admin dashboard', 'the mobile menu', 'the invoice export', 'the stock sync', 'the login with Google', 'the order emails', 'the search page'];
const QUESTIONS = [
  (f: string) => `How long would ${f} take to finish?`,
  (f: string) => `Can you also handle ${f} in the first version?`,
  (f: string) => `What would it cost to change ${f}?`,
  (f: string) => `Who on your side will work on ${f}?`,
  (f: string) => `Is ${f} going to work on older phones too?`,
];
const SPLIT_QUESTIONS = [
  (f: string) => [`So we looked at ${f} yesterday with the team.`, `Do you think it needs a full rebuild?`],
  (f: string) => [`We have a lot of complaints about ${f}.`, `What would you suggest we do first?`],
];
const FOLLOWUPS = ['And for mobile?', 'What about the admin side?', 'And how long for that?', 'And if we skip the testing?'];
const STATEMENTS = [
  (f: string) => `We are worried that ${f} will slow down the whole store.`,
  (f: string) => `Honestly the last agency never finished ${f} properly.`,
];
const BACKGROUND = [
  'Rahul, can you send the sheet to Priya after this call?',
  'Priya, did you get the invoice from the courier yesterday?',
  'Hold on, someone is at the door, one second.',
  'Neha, please note that down for the team meeting.',
];
const SMALLTALK = ['Okay.', 'Yeah, makes sense.', 'Right, right.', 'Can you see my screen now?', 'Mm-hmm.', 'Sorry, you were saying?'];
const OWN = [
  'Sure, I will check that and come back to you today.',
  'Yes, we can do that in the first version.',
  'Good question, let me explain how it works.',
  'That should take about a week on our side.',
];

/** The facts said early and asked about much later. */
export const FACTS = {
  budget: { say: 'Our budget for the whole store is $12,500, that is fixed from our side.', recall: 'Remind me, what budget did we agree on at the start?', expect: ['$12,500'] },
  launch: { say: 'And we really need the new store live by 3 March for the sale.', recall: 'Wait, what was the launch date we said earlier?', expect: ['3 March'] },
};

/**
 * A SIMULATED client meeting of `minutes` minutes: questions (some split
 * over two lines), follow-ups, concerns, background talk between the
 * client's own people, small talk, the owner's answers, and two facts said
 * in the first minutes that are asked about again in the last part.
 */
export function generateMeeting(minutes: number, seed = 20261204): MeetingScript {
  const random = lcg(seed);
  const pick = <T>(list: T[]): T => list[Math.floor(random() * list.length)]!;
  const lines: ScriptLine[] = [];
  let t = 20_000;
  const end = minutes * 60_000;
  const client = (text: string, label?: TurnLabel, expect?: string[]) => {
    lines.push({ speaker: 'Client', text, offsetMs: t, ...(label ? { label } : {}), ...(expect ? { expect } : {}) });
    t += 4000 + Math.floor(random() * 5000);
  };
  const me = (text: string) => {
    lines.push({ speaker: 'Me', text, offsetMs: t });
    t += 5000 + Math.floor(random() * 6000);
  };
  const recallAt = [Math.floor(end * 0.75), Math.floor(end * 0.9)];
  const recalls = [FACTS.budget, FACTS.launch];

  client(FACTS.budget.say, 'statement');
  me('Understood, I will keep the plan within that.');
  t += 60_000;
  client(FACTS.launch.say, 'statement');
  me('Okay, that works for us if we start this month.');

  let lastWasQuestion = false;
  while (t < end - 30_000) {
    if (recalls.length && t >= recallAt[2 - recalls.length]!) {
      const fact = recalls.shift()!;
      client(fact.recall, 'recall', fact.expect);
      me('Let me check my notes.');
      continue;
    }
    const r = random();
    const f = pick(FEATURES);
    if (r < 0.28) {
      client(pick(QUESTIONS)(f), 'question');
      lastWasQuestion = true;
    } else if (r < 0.36) {
      const [a, b] = pick(SPLIT_QUESTIONS)(f);
      client(a!);
      client(b!, 'question');
      lastWasQuestion = true;
    } else if (r < 0.44 && lastWasQuestion) {
      client(pick(FOLLOWUPS), 'followup');
    } else if (r < 0.52) {
      client(pick(STATEMENTS)(f), 'statement');
      lastWasQuestion = false;
    } else if (r < 0.62) {
      client(pick(BACKGROUND), 'background');
      lastWasQuestion = false;
    } else if (r < 0.8) {
      client(pick(SMALLTALK), 'smalltalk');
    } else {
      client(`We also went through ${f} with the marketing people last week and they liked it.`);
      lastWasQuestion = false;
    }
    if (random() < 0.55) me(pick(OWN));
    // A thinking pause now and then.
    if (random() < 0.15) t += 15_000 + Math.floor(random() * 30_000);
  }
  return { name: `simulated ${minutes} min`, simulated: true, lines };
}
