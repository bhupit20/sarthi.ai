// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SessionDeps } from '../../src/core/meeting/session';
import type { Preparation } from '../../src/core/preparation/preparation';
import { PreparationView } from '../../src/renderer/ui/PreparationView';

const ANSWER = [
  'PURPOSE:',
  'To agree the Holiday Porter plan.',
  'OBJECTIVES:',
  '- Explain the backend',
  'EXPECTED OUTCOMES:',
  '- A decision on scheduling',
  'AGENDA:',
  '- [High] Holiday Porter scheduling | Explain: how location wise scheduling works | Confirm: working hours',
  'STRATEGY:',
  '- Start with scheduling',
  'EXPECTED QUESTIONS:',
  '- Q: When can it start? | A: Check first.',
  'QUESTIONS TO ASK:',
  '- Who approves the reports?',
  'RISKS AND DEPENDENCIES:',
  '- Working hours are not confirmed',
  'CONFIRMED FACTS:',
  '- Budget: $5,000',
  'ASSUMPTIONS:',
  '- Weekly reports are wanted',
  'RECOMMENDATIONS:',
  '- Ask for a named approver',
  'AVOID COMMITTING:',
  '- Do not promise a launch date',
].join('\n');

function makeDeps() {
  const saved: Preparation[] = [];
  const db = {
    listClients: async () => [{ id: 'a', name: 'Acme Co', notes: '', importedNotes: '', meetCodes: [], createdAt: 1 }],
    getClient: async () => ({ id: 'a', name: 'Acme Co', notes: '', importedNotes: '', meetCodes: [], createdAt: 1, profile: { budget: '$5,000' } }),
    listProjects: async () => [],
    listMeetings: async () => [],
    listReview: async () => [],
    passagesFor: async () => [],
    codeFor: async () => ({ chunks: [], symbols: [] }),
    listPreparations: async () => [...saved],
    savePreparation: async (p: Preparation) => {
      const i = saved.findIndex((x) => x.id === p.id);
      if (i >= 0) saved[i] = p;
      else saved.push(p);
    },
    deletePreparation: async (id: string) => {
      const i = saved.findIndex((x) => x.id === id);
      if (i >= 0) saved.splice(i, 1);
    },
  };
  const run = vi.fn(async (_job: string, _req: unknown, _settings: unknown, cb: { onDelta(t: string): void }) => {
    cb.onDelta(ANSWER);
  });
  const deps = {
    db,
    run,
    getSettings: async () => ({}),
    getProfile: async () => ({ text: 'Alan builds apps.' }),
    now: () => 5000,
  } as unknown as SessionDeps;
  return { deps, saved, run };
}

describe('PreparationView', () => {
  beforeEach(() => {
    (window as unknown as { sarthi: unknown }).sarthi = {};
  });
  afterEach(cleanup);

  it('generates a preparation from a typed briefing and saves it', async () => {
    const { deps, saved, run } = makeDeps();
    render(<PreparationView deps={deps} />);
    const briefing = await screen.findByLabelText('Your briefing');
    fireEvent.change(briefing, { target: { value: 'Call with Adrian about the Holiday Porter feature and visit reports.' } });
    fireEvent.click(screen.getByRole('button', { name: /Generate preparation/ }));
    const agenda = await screen.findByLabelText('Discussion agenda');
    await waitFor(() => expect((agenda as HTMLTextAreaElement).value).toContain('Holiday Porter scheduling'));
    expect((screen.getByLabelText('Meeting overview') as HTMLTextAreaElement).value).toContain('Holiday Porter plan');
    expect((screen.getByLabelText('Confirmed facts') as HTMLTextAreaElement).value).toContain('Budget: $5,000');
    expect((screen.getByLabelText('Assumptions') as HTMLTextAreaElement).value).toContain('Weekly reports');
    expect(run).toHaveBeenCalledWith('summary', expect.objectContaining({ maxTokens: 4096 }), expect.anything(), expect.anything());
    fireEvent.click(screen.getByRole('button', { name: /Save preparation/ }));
    await waitFor(() => expect(saved).toHaveLength(1));
    expect(saved[0]?.clientId).toBe('a');
    expect(saved[0]?.doc?.agenda[0]?.topic).toBe('Holiday Porter scheduling');
    await screen.findByText('Acme Co meeting preparation');
  });

  it('asks for a briefing before generating', async () => {
    const { deps, run } = makeDeps();
    render(<PreparationView deps={deps} />);
    await screen.findByLabelText('Your briefing');
    fireEvent.click(screen.getByRole('button', { name: /Generate preparation/ }));
    await screen.findByRole('alert');
    expect(run).not.toHaveBeenCalled();
  });
});
