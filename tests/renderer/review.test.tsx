// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ReviewItem } from '../../src/core/shared/types';
import { newId, openDb, type Db } from '../../src/core/storage/db';
import { ReviewList } from '../../src/renderer/ui/ReviewList';

describe('ReviewList', () => {
  let db: Db;
  const base = { clientId: 'c', meetingId: 'm1', createdAt: 1 };
  beforeEach(async () => {
    db = await openDb(`review-${newId()}`);
    await db.saveClient({ id: 'c', name: 'Acme', notes: '', importedNotes: '', meetCodes: [], createdAt: 1, profile: { budget: '$3,000' } });
    const items: ReviewItem[] = [
      { ...base, id: 'p1', kind: 'commitment', owner: 'me', text: 'Send mockup', due: 'Friday', status: 'proposed' },
      { ...base, id: 'p2', kind: 'commitment', owner: 'client', text: 'Share logo', due: '', status: 'proposed', createdAt: 2 },
      { ...base, id: 'f1', kind: 'fact', field: 'budget', value: '$5,000', status: 'proposed', createdAt: 3 },
      { ...base, id: 'o1', meetingId: 'm0', kind: 'commitment', owner: 'me', text: 'Older promise', due: '', status: 'proposed' },
    ];
    for (const i of items) await db.saveReviewItem(i);
  });
  afterEach(cleanup);

  it('shows only this meeting after a call, with the current value of a fact', async () => {
    render(<ReviewList db={db} clientId="c" meetingId="m1" now={() => 9} />);
    expect(await screen.findByText('Budget: $5,000')).toBeTruthy();
    expect(screen.getByText('Now: $3,000')).toBeTruthy();
    expect(screen.queryByText(/Older promise/)).toBeNull();
    expect(screen.queryByText(/Agreed, not done yet/)).toBeNull();
  });

  it('edits, dismisses, confirms, marks done and adds promises', async () => {
    let waiting = -1;
    render(<ReviewList db={db} clientId="c" now={() => 9} onCount={(n) => (waiting = n)} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Edit: Send mockup' }));
    fireEvent.change(screen.getByLabelText('I will'), { target: { value: 'Send the homepage mockup' } });
    fireEvent.change(document.getElementById('due-p1')!, { target: { value: 'Monday' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Confirm: Send the homepage mockup' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Dismiss: Share logo' }));
    await waitFor(() => expect(screen.queryByText(/Share logo/)).toBeNull());
    expect(waiting).toBe(2);

    expect(await screen.findByText('I will: Send the homepage mockup')).toBeTruthy();
    expect(screen.getByText('By Monday')).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Mark done: Send the homepage mockup'));
    expect(await screen.findByText('Done (1)')).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Who'), { target: { value: 'client' } });
    fireEvent.change(screen.getByLabelText('Add a promise'), { target: { value: 'Approve the design' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    expect(await screen.findByText('Client will: Approve the design')).toBeTruthy();

    const stored = await db.listReview('c');
    expect(stored.find((i) => i.id === 'p2')!.status).toBe('dismissed');
    expect(stored.find((i) => i.id === 'p1')).toMatchObject({ status: 'done', text: 'Send the homepage mockup', due: 'Monday' });
    expect(stored.find((i) => i.kind === 'commitment' && i.text === 'Approve the design')).toMatchObject({ status: 'confirmed', owner: 'client', meetingId: '' });
  });
});
