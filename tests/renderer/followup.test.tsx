// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { JobRequest, RunCallbacks } from '../../src/core/ai/run';
import type { SessionDeps } from '../../src/core/meeting/session';
import { DEFAULT_SETTINGS } from '../../src/core/shared/defaults';
import type { Meeting } from '../../src/core/shared/types';
import { newId, openDb } from '../../src/core/storage/db';
import { FollowUpEmail } from '../../src/renderer/ui/FollowUpEmail';
import { SummaryView, summaryHeadline } from '../../src/renderer/ui/SummaryView';

afterEach(cleanup);

describe('SummaryView', () => {
  it('shows headings, prose and lists, for new and old notes', () => {
    render(<SummaryView text={'Summary\nWe agreed on a new store.\n**Decided:**\n- Launch March 1\n- Budget $5,000\nOpen questions\n- None'} />);
    expect(screen.getAllByRole('heading').map((h) => h.textContent)).toEqual(['Summary', 'Decided', 'Open questions']);
    expect(screen.getAllByRole('listitem').map((l) => l.textContent)).toEqual(['Launch March 1', 'Budget $5,000', 'None']);
    expect(screen.getByText('We agreed on a new store.')).toBeTruthy();
  });

  it('picks a one-line headline', () => {
    expect(summaryHeadline('Summary\nWe agreed on a new store. More detail here.\nDecided\n- X')).toBe('We agreed on a new store.');
    expect(summaryHeadline('Decided\n- None\n- First version by Friday')).toBe('First version by Friday');
    expect(summaryHeadline('')).toBe('');
  });
});

describe('FollowUpEmail', () => {
  it('writes the email on request, keeps edits, and opens it in Mail without sending', async () => {
    const db = await openDb(`mail-${newId()}`);
    const client = { id: 'c', name: 'Acme', notes: '', importedNotes: '', meetCodes: [], createdAt: 1 };
    await db.saveClient(client);
    const meeting: Meeting = { id: 'm', clientId: 'c', meetCode: '', startedAt: 1, endedAt: 2, transcript: [], summary: 'Summary\nGood call.' };
    await db.saveMeeting(meeting);
    const run = (async (_job: string, _req: JobRequest, _s: unknown, cb: RunCallbacks) => {
      cb.onDelta('Subject: Thanks for today\n\nHi,\nHere are the next steps.');
    }) as SessionDeps['run'];
    const deps: SessionDeps = { db, getSettings: async () => DEFAULT_SETTINGS, getProfile: async () => ({ text: '' }), run, now: () => 5 };
    const composed: string[][] = [];
    render(<FollowUpEmail deps={deps} meeting={meeting} compose={(s, b) => composed.push([s, b])} />);

    fireEvent.click(screen.getByRole('button', { name: 'Write follow-up email' }));
    expect(((await screen.findByLabelText('Subject')) as HTMLInputElement).value).toBe('Thanks for today');
    await waitFor(async () => expect((await db.listMeetings('c'))[0]!.followUp?.subject).toBe('Thanks for today'));

    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'Hi Sarah,\nEdited.' } });
    fireEvent.blur(screen.getByLabelText('Email'));
    await waitFor(async () => expect((await db.listMeetings('c'))[0]!.followUp?.body).toBe('Hi Sarah,\nEdited.'));

    fireEvent.click(screen.getByRole('button', { name: 'Open in Mail' }));
    expect(composed).toEqual([['Thanks for today', 'Hi Sarah,\nEdited.']]);
  });
});
