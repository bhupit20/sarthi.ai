/**
 * Decides, without asking the AI, whether a finished client turn is meant
 * for the owner. Every remote voice arrives as one "Client" stream, so this
 * can never know who was addressed; it uses cheap signals and says how sure
 * it is:
 *   strong  — answer it (a question to the owner, a follow-up, a concern);
 *   medium  — ask for replies, but let the model answer "SKIP:" if it is not
 *             meant for the owner (the owner then sees a Skipped line with an
 *             Answer button);
 *   none    — no answer (small talk, call housekeeping, the client talking to
 *             a colleague by name).
 * "Suggest now" and the Answer button always override it.
 */
import { analyseIntent } from './intent';

export type TurnClass = 'direct' | 'followup' | 'needs-response' | 'background' | 'smalltalk';
export type Confidence = 'strong' | 'medium' | 'none';
/** One client (questions are almost always for the owner) or a group call (stronger signals needed). */
export type MeetingMode = 'one' | 'group';

export interface TurnDecision {
  kind: TurnClass;
  confidence: Confidence;
  /** A few words for the Skipped line and diagnostics. */
  why: string;
}

/** The owner spoke this recently: a "you" question right after is for them. */
export const RECENT_OWNER_MS = 30_000;

/** Words that start a sentence followed by a comma but are not someone's name. */
const NOT_NAMES = new Set(
  `okay ok yes yeah yep no nope well so right hi hello hey thanks thank great sure look listen actually also now then
   sorry alright fine good perfect basically honestly anyway first second next finally again wait hmm um uh oh ah wow
   cool nice true exactly absolutely obviously guys everyone team folks please`.split(/\s+/).filter(Boolean),
);

/** "Rahul, can you send…": the first word is a name followed by a comma. */
function addressedName(text: string): string | null {
  const m = text.trim().match(/^(?:(?:hey|ok|okay|so|and)\s+)?([A-Z][a-z]{1,15})\s*,/);
  if (!m) return null;
  const name = m[1]!;
  return NOT_NAMES.has(name.toLowerCase()) ? null : name;
}

const mentions = (text: string, names: string[]) => names.some((n) => new RegExp(`\\b${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(text));
const YOU = /\b(?:you|your|you're|you'll|you've|you'd|yours)\b/i;

/** First and full names the owner goes by ("Bhupinder Singh" → Bhupinder, Bhupinder Singh), plus any extra. */
export function ownerNames(meetName: string, extra: string[] = []): string[] {
  const full = meetName.trim();
  const out = new Set<string>(extra.map((n) => n.trim()).filter((n) => n.length > 1));
  if (full) {
    out.add(full);
    const first = full.split(/\s+/)[0];
    if (first && first.length > 1) out.add(first);
  }
  return [...out];
}

export function classifyTurn(o: {
  /** The newest client line. */
  text: string;
  /** What the client said just before it, for follow-ups. */
  previous: string;
  names: string[];
  /** Milliseconds since the owner last spoke (null: not in this meeting). */
  sinceOwnerSpoke: number | null;
  /** An answer is on screen (a follow-up most likely refers to it). */
  cardShown: boolean;
  mode: MeetingMode;
}): TurnDecision {
  const text = o.text.trim();
  const intent = analyseIntent(text, o.previous);
  const toOwner = o.names.length > 0 && mentions(text, o.names);
  const other = addressedName(text);
  if (other && !toOwner && !o.names.some((n) => n.toLowerCase() === other.toLowerCase())) {
    return { kind: 'background', confidence: 'none', why: `talking to ${other}` };
  }
  if (toOwner) return { kind: 'direct', confidence: 'strong', why: 'your name' };
  if (intent.kinds.includes('smalltalk') || intent.kinds.includes('procedural')) {
    return { kind: 'smalltalk', confidence: 'none', why: intent.kinds.includes('procedural') ? 'call housekeeping' : 'small talk' };
  }
  const afterOwner = o.sinceOwnerSpoke !== null && o.sinceOwnerSpoke <= RECENT_OWNER_MS;
  const saysYou = YOU.test(text);
  const group = o.mode === 'group';
  if (intent.followUp) {
    return { kind: 'followup', confidence: o.cardShown || afterOwner || !group ? 'strong' : 'medium', why: 'follow-up' };
  }
  if (intent.questions.length > 0 || intent.kinds.includes('request') || intent.kinds.includes('clarification')) {
    const sure = !group || saysYou || afterOwner;
    return { kind: 'direct', confidence: sure ? 'strong' : 'medium', why: 'question' };
  }
  if (intent.kinds.includes('objection') || intent.kinds.includes('requirement')) {
    return { kind: 'needs-response', confidence: !group || saysYou ? 'strong' : 'medium', why: intent.kinds.includes('objection') ? 'concern' : 'requirement' };
  }
  // A plain statement: the model decides (one client), or nothing unless it speaks to the owner (group call).
  if (group && !saysYou && !afterOwner) return { kind: 'background', confidence: 'none', why: 'general conversation' };
  return { kind: 'needs-response', confidence: 'medium', why: 'statement' };
}
