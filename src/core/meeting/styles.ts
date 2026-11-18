/**
 * Reply styles and the owner's own rules. Both go into the stable part of the
 * prompt; the SHORT / DETAILED / SAFE format never changes.
 */
import type { ReplyStyle } from '../shared/types';

export const REPLY_STYLES: ReplyStyle[] = [
  'natural',
  'professional',
  'friendly',
  'technical',
  'business',
  'sales',
  'short',
  'detailed',
  'safe',
];

export const STYLE_LABELS: Record<ReplyStyle, string> = {
  natural: 'Natural conversation',
  professional: 'Professional',
  friendly: 'Friendly',
  technical: 'Technical expert',
  business: 'Business expert',
  sales: 'Sales & negotiation',
  short: 'Short answers',
  detailed: 'Detailed explanation',
  safe: 'Safe replies',
};

const STYLE_RULES: Record<ReplyStyle, string> = {
  natural:
    'Natural conversation: relaxed, warm, everyday spoken American English, like talking with a client I get along with.',
  professional:
    'Professional: polished, courteous and well organised. No slang. Still spoken and easy to say, never stiff or formal like a letter.',
  friendly:
    'Friendly: warm and upbeat, a little personal, and glad to help, while staying on the topic.',
  technical:
    'Technical expert: precise and confident about technical details. Name the right tools, steps and trade-offs, then put them in plain words the client can follow.',
  business:
    "Business expert: focus on the client's goals, value, cost, risk and timeline. Sound like a consultant who understands their business, not only the code.",
  sales:
    'Sales and negotiation: build value before talking about price, handle objections calmly, and end with a good question that moves things forward. Never offer a discount or a new commitment on my behalf.',
  short:
    'Short answers: keep every reply as brief as it can be while still answering. SHORT is a few words to one short sentence, DETAILED at most two short sentences, SAFE one sentence.',
  detailed:
    'Detailed explanation: DETAILED may use four or five sentences with a concrete explanation or example. SHORT stays one sentence.',
  safe:
    'Safe: all three replies stay careful. Acknowledge the point and show I understand, but commit to nothing that is not already agreed in my notes; offer to check and confirm.',
};

/** The owner's examples, offered as one-click rules in Settings. */
export const SUGGESTED_INSTRUCTIONS = [
  'Always use natural American English.',
  'Keep responses professional and conversational.',
  'Avoid unnecessary technical jargon.',
  'Never promise a delivery date without confirmation.',
  'Never commit to pricing without approval.',
  'Prefer concise and practical answers.',
];

export const INSTRUCTIONS_MAX_CHARS = 2000;

export function isReplyStyle(value: unknown): value is ReplyStyle {
  return typeof value === 'string' && (REPLY_STYLES as string[]).includes(value);
}

/** The prompt section for the chosen style and the owner's rules. */
export function styleSection(style: ReplyStyle | undefined, instructions: string | undefined): string {
  const parts = [`## How I want to sound\n${STYLE_RULES[isReplyStyle(style) ? style : 'natural']}`];
  const rules = (instructions ?? '').trim().slice(0, INSTRUCTIONS_MAX_CHARS);
  if (rules) {
    parts.push(
      `## My own rules\nAlways follow these. If one conflicts with the style above, my rule wins. Keep the three labelled replies either way.\n${rules}`,
    );
  }
  return parts.join('\n\n');
}

/** Add a suggested rule on its own line, unless it is already there. */
export function addInstruction(current: string, rule: string): string {
  if (current.split('\n').some((line) => line.replace(/^[-•*]\s*/, '').trim() === rule)) return current;
  const base = current.trimEnd();
  return base ? `${base}\n- ${rule}` : `- ${rule}`;
}
