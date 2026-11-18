import { describe, expect, it } from 'vitest';
import { applyFact, commitmentLines, parseReview, profileLines } from '../../../src/core/memory/review';
import type { Client, ReviewItem } from '../../../src/core/shared/types';

let n = 0;
const ctx = { clientId: 'c', meetingId: 'm', now: 7, newId: () => `id${++n}` };

describe('parseReview', () => {
  it('reads promises from both sides and new facts', () => {
    const items = parseReview(
      'ME | Send the homepage mockup | Friday\n- CLIENT | Share brand assets |\n**FACT** | Tech stack | Shopify Plus, Klaviyo\nFACT | deadline | Launch before March 1',
      ctx,
    );
    expect(items.map((i) => (i.kind === 'commitment' ? [i.owner, i.text, i.due] : [i.field, i.value]))).toEqual([
      ['me', 'Send the homepage mockup', 'Friday'],
      ['client', 'Share brand assets', ''],
      ['stack', 'Shopify Plus, Klaviyo'],
      ['timeline', 'Launch before March 1'],
    ]);
    expect(items.every((i) => i.status === 'proposed' && i.clientId === 'c' && i.meetingId === 'm')).toBe(true);
    expect(items.map((i) => i.createdAt)).toEqual([7, 8, 9, 10]);
  });

  it('skips None, unknown fields, empty values, broken lines and repeats', () => {
    expect(
      parseReview('None\nFACT | favourite colour | blue\nFACT | budget | none\nME |  | Friday\nJust a sentence\nME | Send it | none\nME | send it | Monday', ctx).map(
        (i) => i.kind === 'commitment' && [i.text, i.due],
      ),
    ).toEqual([['Send it', '']]);
  });
});

describe('memory for the prompt', () => {
  const base = { clientId: 'c', meetingId: 'm', kind: 'commitment' as const, due: '' };
  const items: ReviewItem[] = [
    { ...base, id: '1', createdAt: 2, owner: 'client', text: 'Share logo', status: 'confirmed' },
    { ...base, id: '2', createdAt: 1, owner: 'me', text: 'Send mockup', due: 'Friday', status: 'confirmed' },
    { ...base, id: '3', createdAt: 3, owner: 'me', text: 'Unreviewed', status: 'proposed' },
    { ...base, id: '4', createdAt: 4, owner: 'me', text: 'Finished', status: 'done' },
    { id: '5', clientId: 'c', meetingId: 'm', createdAt: 5, kind: 'fact', field: 'budget', value: '$9', status: 'confirmed' },
  ];

  it('lists only confirmed, open commitments, oldest first', () => {
    expect(commitmentLines(items)).toBe('- I will: Send mockup (by Friday)\n- The client will: Share logo');
  });

  it('lists known project facts in a fixed order and applies a confirmed fact', () => {
    const client = { id: 'c', name: 'A', notes: '', importedNotes: '', meetCodes: [], createdAt: 1, profile: { timeline: 'March', company: 'Acme' } } as Client;
    expect(profileLines(client.profile)).toBe('- Company: Acme\n- Timeline: March');
    expect(profileLines(undefined)).toBe('');
    expect(applyFact(client, items[4] as never).profile).toEqual({ timeline: 'March', company: 'Acme', budget: '$9' });
  });
});
