// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { newId, openDb, type Db } from '../../src/core/storage/db';
import { AnalyticsView } from '../../src/renderer/ui/AnalyticsView';

const MIN = 60_000;
const DAY = 24 * 60 * MIN;
const NOW = new Date(2026, 10, 19, 12).getTime();
const now = () => NOW;

describe('AnalyticsView', () => {
  let db: Db;
  beforeEach(async () => {
    db = await openDb(`analytics-${newId()}`);
    await db.saveClient({ id: 'acme', name: 'Acme Co', notes: '', importedNotes: '', meetCodes: [], createdAt: 1 });
    await db.saveClient({ id: 'beta', name: 'Beta Ltd', notes: '', importedNotes: '', meetCodes: [], createdAt: 1 });
    const meeting = (id: string, clientId: string, daysAgo: number, minutes: number) => ({
      id, clientId, meetCode: '', startedAt: NOW - daysAgo * DAY, endedAt: NOW - daysAgo * DAY + minutes * MIN, transcript: [], summary: null,
    });
    await db.saveMeeting(meeting('m1', 'acme', 2, 30));
    await db.saveMeeting(meeting('m2', 'beta', 9, 45));
    await db.saveMeeting(meeting('m3', 'acme', 70, 20));
    await db.saveReviewItem({
      id: 'p1', kind: 'commitment', clientId: 'acme', meetingId: 'm1', owner: 'me', text: 'Send the quote', due: '', status: 'done', createdAt: NOW - DAY,
    });
  });
  afterEach(cleanup);

  const kpi = (label: string) => screen.getByText(label, { selector: 'dt' }).nextElementSibling!.textContent;

  it('shows the last 4 weeks of calls, then follows the filters', async () => {
    render(<AnalyticsView db={db} now={now} />);
    expect(await screen.findByText('Beta Ltd', { selector: 'td' })).toBeTruthy();
    expect(kpi('Calls')).toBe('2');
    expect(kpi('Time on calls')).toBe('1 h 15 min');
    expect(kpi('Promises kept')).toBe('1 of 1');
    expect(screen.getAllByRole('listitem')).toHaveLength(4);
    expect(screen.getByRole('listitem', { name: /Week of 16 Nov: 1 call, 30 min/ })).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Client'), { target: { value: 'acme' } });
    expect(kpi('Calls')).toBe('1');
    expect(screen.queryByText('Beta Ltd', { selector: 'td' })).toBeNull();

    fireEvent.change(screen.getByLabelText('Dates'), { target: { value: 'all' } });
    expect(kpi('Calls')).toBe('2');
    const rows = within(screen.getByRole('table')).getAllByRole('row');
    expect(rows).toHaveLength(3);
  });

  it('says so when there are no calls in the dates', async () => {
    render(<AnalyticsView db={await openDb(`empty-${newId()}`)} now={now} />);
    expect(await screen.findByText(/No calls in these dates/)).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Export CSV' }) as HTMLButtonElement).disabled).toBe(true);
  });
});
