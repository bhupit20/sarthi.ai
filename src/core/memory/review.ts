import type { Client, ClientProfile, Commitment, FactProposal, ProfileField, ReviewItem } from '../shared/types';

/** The order and names of a client's project facts. */
export const PROFILE_FIELDS: { field: ProfileField; label: string; hint: string }[] = [
  { field: 'company', label: 'Company', hint: 'Acme Co, a US furniture brand' },
  { field: 'contact', label: 'Main contact', hint: 'Sarah, head of marketing' },
  { field: 'project', label: 'Project', hint: 'A new Shopify store' },
  { field: 'goals', label: 'Goals', hint: 'More online sales, a faster site' },
  { field: 'stack', label: 'Tech stack', hint: 'Shopify Plus, Klaviyo' },
  { field: 'budget', label: 'Budget', hint: '$5,000' },
  { field: 'timeline', label: 'Timeline', hint: 'Launch before March 1' },
];

export const fieldLabel = (field: ProfileField) => PROFILE_FIELDS.find((f) => f.field === field)!.label;

/** Marks the part of the after-meeting answer that lists proposals. */
export const REVIEW_MARKER = '=== REVIEW ===';

/** What the summary model is asked to add after the notes. */
export const REVIEW_INSTRUCTIONS = `After the notes, write a line with exactly ${REVIEW_MARKER} and then one line for each promise and each new project fact from this call, in this format:
ME | what I promised to do | when, as said, or empty
CLIENT | what the client promised to do | when, as said, or empty
FACT | one of: ${PROFILE_FIELDS.map((f) => f.field).join(', ')} | the value
Only list what was clearly said. Write FACT lines only for facts that are new or different from the project facts I already have. If there is nothing, write None under the marker.`;

function fieldOf(name: string): ProfileField | null {
  const key = name.toLowerCase().replace(/[^a-z]/g, '');
  for (const { field, label } of PROFILE_FIELDS) {
    if (key === field || key === label.toLowerCase().replace(/[^a-z]/g, '')) return field;
  }
  if (key === 'technology' || key === 'tools') return 'stack';
  if (key === 'deadline' || key === 'launch' || key === 'dates') return 'timeline';
  if (key === 'price' || key === 'cost') return 'budget';
  return null;
}

const tidy = (text: string) =>
  text
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^["“”']+|["“”']+$/g, '')
    .replace(/^(?:none|n\/a|empty|-|—|not (?:said|given|mentioned))\.?$/i, '')
    .trim();

/**
 * Read the REVIEW lines into proposals. Lines that do not fit the format are
 * skipped: a missed proposal is better than a wrong one.
 */
export function parseReview(
  text: string,
  ctx: { clientId: string; meetingId: string; now: number; newId(): string },
): ReviewItem[] {
  const out: ReviewItem[] = [];
  const seen = new Set<string>();
  for (const raw of text.split('\n')) {
    const line = raw.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, '').replace(/\*\*/g, '').trim();
    const parts = line.split('|').map((p) => p.trim());
    if (parts.length < 2) continue;
    const tag = parts[0]!.toUpperCase().replace(/[^A-Z]/g, '');
    if (tag === 'ME' || tag === 'CLIENT') {
      const what = tidy(parts[1]!);
      const key = `${tag}|${what.toLowerCase()}`;
      if (!what || seen.has(key)) continue;
      seen.add(key);
      const item: Commitment = {
        id: ctx.newId(), clientId: ctx.clientId, meetingId: ctx.meetingId, createdAt: ctx.now + out.length,
        kind: 'commitment', owner: tag === 'ME' ? 'me' : 'client', text: what, due: tidy(parts[2] ?? ''), status: 'proposed',
      };
      out.push(item);
    } else if (tag === 'FACT' && parts.length >= 3) {
      const field = fieldOf(parts[1]!);
      const value = tidy(parts.slice(2).join(' | '));
      const key = `FACT|${field}`;
      if (!field || !value || seen.has(key)) continue;
      seen.add(key);
      const item: FactProposal = {
        id: ctx.newId(), clientId: ctx.clientId, meetingId: ctx.meetingId, createdAt: ctx.now + out.length,
        kind: 'fact', field, value, status: 'proposed',
      };
      out.push(item);
    }
  }
  return out;
}

/** The client with a confirmed fact applied. */
export function applyFact(client: Client, fact: FactProposal): Client {
  return { ...client, profile: { ...client.profile, [fact.field]: fact.value } };
}

/** "Project facts" for the prompt; empty when none are known. */
export function profileLines(profile: ClientProfile | undefined): string {
  if (!profile) return '';
  return PROFILE_FIELDS.filter((f) => profile[f.field]?.trim())
    .map((f) => `- ${f.label}: ${profile[f.field]!.trim()}`)
    .join('\n');
}

/** Confirmed promises not yet done, for the prompt. Proposed ones are never included. */
export function commitmentLines(items: ReviewItem[]): string {
  return items
    .filter((i): i is Commitment => i.kind === 'commitment' && i.status === 'confirmed')
    .sort((a, b) => a.createdAt - b.createdAt)
    .map((c) => `- ${c.owner === 'me' ? 'I will' : 'The client will'}: ${c.text}${c.due ? ` (by ${c.due})` : ''}`)
    .join('\n');
}
