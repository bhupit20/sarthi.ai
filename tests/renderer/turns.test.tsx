// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SuggestionCard } from '../../src/core/meeting/cards';
import type { SessionState } from '../../src/core/meeting/session';
import { LiveView, type LiveActions } from '../../src/renderer/ui/LiveView';

const card = (id: string, question: string): SuggestionCard => ({
  id, question, suggestions: { short: 'Sure.' }, status: 'ready', provider: null, replyMs: null, sources: [], codeSources: [],
  intent: [], prepared: null, suggesting: false, error: null, createdAt: 1,
});

const base = (patch: Partial<SessionState>): SessionState =>
  ({
    phase: 'live', listening: true, lastClientText: 'When can you start?', suggesting: false, quickType: null, provider: null, error: null,
    lineCount: 0, transcript: [], meeting: null, prepared: null, skipped: null, skippedWhy: null, intent: [], refining: null, style: 'natural',
    replyMs: null, sources: [], codeSources: [], hindi: false, screen: null, pending: [], history: [], pinned: null, currentId: 'c1',
    suggestions: { short: 'Next week.', detailed: 'We can start next week.', safe: 'Let me check.' },
    ...patch,
  }) as unknown as SessionState;

describe('LiveView turn handling', () => {
  afterEach(cleanup);

  it('shows the Skipped line with its reason and an Answer button', () => {
    const actions = { copy: vi.fn(), answerSkipped: vi.fn(), showSuggestion: vi.fn() } as unknown as LiveActions;
    render(<LiveView state={base({ skipped: 'Rahul, send the sheet.', skippedWhy: 'talking to Rahul' })} actions={actions} />);
    expect(screen.getByText(/Skipped: “Rahul, send the sheet.” · talking to Rahul/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Answer' }));
    expect(actions.answerSkipped).toHaveBeenCalled();
  });

  it('moves to the next waiting question and back to the previous answer', () => {
    const actions = { copy: vi.fn(), showSuggestion: vi.fn() } as unknown as LiveActions;
    render(<LiveView state={base({ pending: [card('n1', 'And for mobile?')], history: [card('h1', 'How much?')] })} actions={actions} />);
    fireEvent.click(screen.getByRole('button', { name: 'Next question' }));
    expect(actions.showSuggestion).toHaveBeenLastCalledWith('n1');
    fireEvent.click(screen.getByRole('button', { name: 'Previous answer' }));
    expect(actions.showSuggestion).toHaveBeenLastCalledWith('h1');
  });

  it('has no Next or Previous when there is nowhere to go', () => {
    render(<LiveView state={base({})} actions={{ copy: vi.fn(), showSuggestion: vi.fn() } as unknown as LiveActions} />);
    expect(screen.queryByRole('button', { name: 'Next question' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Previous answer' })).toBeNull();
  });
});
