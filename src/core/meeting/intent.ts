/**
 * Reads what the client said, without asking the AI, and works out what kind
 * of reply it needs: questions (direct, indirect, several at once), concerns,
 * requirements, requests to clarify, technical topics and follow-ups to an
 * earlier question. Small talk and call housekeeping ("let me share my
 * screen") need no reply.
 *
 * It runs on every sentence the client finishes, so it must be instant and
 * must lean towards replying: a missed question costs more than an extra set
 * of replies. "Suggest now" always overrides it.
 */
import { needsReply as isNotSmallTalk } from './relevance';

export type IntentKind =
  | 'question'
  | 'request'
  | 'objection'
  | 'requirement'
  | 'clarification'
  | 'technical'
  | 'followup'
  | 'statement'
  | 'smalltalk'
  | 'procedural';

export interface Intent {
  kinds: IntentKind[];
  /** Each question the client asked, in order, as they said it. */
  questions: string[];
  needsReply: boolean;
  /** Short remark that refers back to the previous question ("And for mobile?"). */
  followUp: boolean;
}

const words = (text: string) =>
  text
    .toLowerCase()
    .replace(/[’']/g, "'")
    .split(/[^\p{L}\p{N}']+/u)
    .filter(Boolean);

/** Split into sentences, keeping the punctuation that ends each one. */
export function sentences(text: string): string[] {
  return (text.match(/[^.?!]+[.?!]*/g) ?? [])
    .map((s) => s.trim())
    .filter((s) => /[\p{L}\p{N}]/u.test(s));
}

/** Words that start a question even when the captions dropped the question mark. */
const QUESTION_START =
  /^(?:so |and |but |also |okay |ok |then |now |right |well )*(?:what|what's|whats|when|where|why|how|how's|who|whom|whose|which|can|could|would|will|won't|do|does|did|don't|doesn't|didn't|is|isn't|are|aren't|was|were|should|shall|have|has|haven't|hasn't|may|might|any idea|is there|are there)\b/i;

/** "Do you think…", "I was wondering if…": questions asked without asking. */
const INDIRECT_QUESTION =
  /\b(?:i was wondering|i'm wondering|wondering (?:if|whether|how|what|when)|(?:can|could|would) you (?:tell|explain|walk|share|send|show|give|let)|let (?:me|us) know|i'd like to know|i would like to know|i want to know|we'd like to know|tell me (?:about|how|what|when|why|more)|any (?:idea|thoughts|update)s?|do you (?:know|think|have)|curious (?:about|if|whether|how)|not sure (?:if|whether|how|what|when)|help me understand|what's your (?:take|view|opinion|thought)|i'd love to (?:hear|know))\b/i;

const REQUEST =
  /\b(?:can|could|would|will) you (?:please )?(?:send|share|add|make|change|update|fix|do|build|create|prepare|check|look|remove|move|set|schedule|book|call|email)\b|\bplease (?:send|share|add|make|change|update|fix|check|look|remove|prepare)\b|\b(?:i'd|we'd) (?:like|love) (?:you|it) to\b/i;

const OBJECTION =
  /\b(?:too (?:expensive|much|high|long|slow|late|costly|complicated)|expensive|pricey|over (?:our|the|my) budget|out of (?:our|my|the) budget|(?:not|isn't|wasn't) (?:in|within) (?:our|the) budget|not sure about|i'm not convinced|not convinced|concern(?:ed|s)?|worried|worries me|worry|don't (?:think|like|see|want)|doesn't (?:work|make sense|seem)|that's a lot|hesitant|cheaper|lower (?:price|cost|rate)|discount|competitor|another (?:agency|developer|freelancer|vendor)|someone else|(?:quoted|offered) (?:us|me) less|taking (?:too )?long|delayed|behind schedule|disappointed|not happy|unhappy|frustrat\w*|problem is|issue is|the catch)\b/i;

const REQUIREMENT =
  /\b(?:we need|i need|we want|i want|we'd like|we would like|we're looking for|i'm looking for|we require|requirement|must (?:have|be|support|work)|should (?:have|be able|support|work|include)|has to|have to be|needs to|need it to|make sure|it's important that|important for us|deadline|by (?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|next week|end of)|budget is|our budget)\b/i;

const CLARIFICATION =
  /\b(?:what do you mean|what does that mean|what did you mean|can you clarify|could you clarify|clarify|not clear|unclear|confus\w*|explain (?:that|it|this|again|what)|say that again|repeat that|come again|you mean|meaning what|in what sense|i didn't (?:get|follow|understand)|lost me)\b/i;

const TECHNICAL = new Set(
  `api apis endpoint database db sql postgres mysql mongodb server servers hosting host hosted deploy deployment
   integration integrate integrations backend frontend react next nextjs node vue angular laravel php python django
   shopify wordpress woocommerce webflow wix aws azure gcp cloud vercel netlify docker kubernetes security ssl https
   performance speed seo code coding bug bugs error errors crash stack framework plugin plugins app mobile ios android
   responsive payment payments stripe paypal checkout webhook webhooks migration migrate domain dns cms headless figma
   ui ux wireframe prototype analytics tracking gdpr login auth authentication oauth sso cache caching scalability scale
   latency uptime backup backups architecture microservices typescript javascript json csv export import automation
   zapier crm hubspot salesforce ai llm chatbot openai`
    .split(/\s+/)
    .filter(Boolean),
);

/** Call housekeeping that needs no reply from the owner. */
const PROCEDURAL =
  /^(?:(?:ok(?:ay)?|so|alright|right|um+|uh+|yeah),? )*(?:let me (?:share|pull up|open|find|grab|check|bring up|switch|turn|mute|unmute)\b|give me (?:a |one )?(?:sec(?:ond)?|minute|moment)\b|one (?:sec(?:ond)?|moment|minute)\b|just a (?:sec(?:ond)?|moment|minute)\b|hold on\b|bear with me\b|i'm back\b|sorry,? (?:about that|i was on mute|my (?:internet|connection))\b|i'm sharing\b|i'll share\b)/i;

const FOLLOW_UP_START = /^(?:and|also|plus|but|so|then|what about|how about|and what about|and how about|same for|what if|or)\b/i;
const REFERS_BACK = /\b(?:it|that|this|those|these|them|the same|as well|too|instead)\b/i;

/** A question-shaped sentence that is really small talk ("How are you?"). */
const SOCIAL_QUESTION =
  /^(?:hi|hello|hey|good (?:morning|afternoon|evening))?[ ,]*(?:how are you(?: doing)?(?: today)?|how's it going|how is it going|how have you been|how was your (?:weekend|day|week)|can you hear me(?: now| okay| ok| alright| clearly)?|can you see my screen(?: now| okay| ok| clearly)?|you there|are you there|(?:sorry,? )?(?:you were saying|what were you saying|go on|go ahead))\??$/i;

function isQuestion(sentence: string): boolean {
  const s = sentence.trim();
  if (s.endsWith('?')) return true;
  return QUESTION_START.test(s) || INDIRECT_QUESTION.test(s);
}

export function analyseIntent(text: string, previousClientText = ''): Intent {
  const remark = text.replace(/\s+/g, ' ').trim();
  if (!remark) return { kinds: [], questions: [], needsReply: false, followUp: false };

  const parts = sentences(remark);
  const all = parts.length ? parts : [remark];
  const kinds = new Set<IntentKind>();
  const questions: string[] = [];

  for (const sentence of all) {
    if (SOCIAL_QUESTION.test(sentence)) continue;
    if (isQuestion(sentence)) questions.push(sentence);
  }
  if (questions.length) kinds.add('question');
  if (REQUEST.test(remark)) kinds.add('request');
  if (OBJECTION.test(remark)) kinds.add('objection');
  if (REQUIREMENT.test(remark)) kinds.add('requirement');
  if (CLARIFICATION.test(remark)) kinds.add('clarification');
  if (words(remark).some((w) => TECHNICAL.has(w))) kinds.add('technical');

  const count = words(remark).length;
  const followUp =
    previousClientText.trim() !== '' &&
    count <= 12 &&
    (FOLLOW_UP_START.test(remark) || (questions.length > 0 && count <= 6 && REFERS_BACK.test(remark)));
  if (followUp) kinds.add('followup');

  const substantive = [...kinds].some((k) => k !== 'technical');
  if (!substantive) {
    const socialOnly = all.every((s) => SOCIAL_QUESTION.test(s));
    if (socialOnly || !isNotSmallTalk(remark)) kinds.add('smalltalk');
    else if (all.every((s) => PROCEDURAL.test(s))) kinds.add('procedural');
    else kinds.add('statement');
  }

  const needsReply = !kinds.has('smalltalk') && !kinds.has('procedural');
  return { kinds: [...kinds], questions, needsReply, followUp };
}

/** Short labels for the copilot ("2 questions", "Concern"). Empty when nothing stands out. */
export function intentLabels(intent: Intent): string[] {
  const labels: string[] = [];
  const n = intent.questions.length;
  if (n === 1) labels.push('Question');
  else if (n > 1) labels.push(`${n} questions`);
  if (intent.kinds.includes('followup')) labels.push('Follow-up');
  if (intent.kinds.includes('objection')) labels.push('Concern');
  if (intent.kinds.includes('requirement')) labels.push('Requirement');
  if (intent.kinds.includes('request')) labels.push('Request');
  if (intent.kinds.includes('clarification')) labels.push('Clarify');
  if (intent.kinds.includes('technical')) labels.push('Technical');
  return labels;
}

/** Instructions for the reply prompt, built from what was noticed. */
export function intentGuidance(intent: Intent, previousClientText: string): string {
  const lines: string[] = [];
  if (intent.questions.length > 1) {
    lines.push(
      `The client asked ${intent.questions.length} questions:\n${intent.questions.map((q, i) => `${i + 1}. ${q}`).join('\n')}\nEvery reply must answer all of them, in this order.`,
    );
  }
  if (intent.followUp && previousClientText.trim()) {
    lines.push(`This is a follow-up to what the client said before: "${previousClientText.trim()}". Read it in that context.`);
  }
  if (intent.kinds.includes('objection')) {
    lines.push('The client raised a concern or objection. Acknowledge it briefly and calmly before answering; do not get defensive and do not offer a discount or a new promise.');
  }
  if (intent.kinds.includes('clarification')) {
    lines.push('The client did not fully understand something I said. Explain it again more simply, with a concrete example if it helps.');
  }
  if (intent.kinds.includes('requirement')) {
    lines.push('The client stated a requirement. Confirm I understood it, and say what I need to check before committing to it.');
  }
  if (intent.kinds.includes('technical')) {
    lines.push('This is a technical point. Be accurate and specific, but explain it in plain words the client can follow.');
  }
  return lines.join('\n');
}
