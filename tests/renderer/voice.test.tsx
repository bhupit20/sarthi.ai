// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { VoiceState } from '../../src/core/meeting/voice';
import { VoiceRefine, type VoiceActions } from '../../src/renderer/ui/VoiceRefine';

const suggestions = { short: 'Yes.', detailed: 'Yes, we can add visit tracking.' };

function setup(voice: VoiceState | null) {
  const actions: VoiceActions = { voiceStart: vi.fn(), voiceStop: vi.fn(), voiceCancel: vi.fn(), voiceRetry: vi.fn(), copy: vi.fn() };
  const view = render(<VoiceRefine voice={voice} suggestions={suggestions} actions={actions} />);
  return { actions, view };
}

const voice = (patch: Partial<VoiceState>): VoiceState => ({
  mode: 'refine', phase: 'recording', target: 'detailed', original: 'Yes, we can add visit tracking.',
  heard: '', language: null, instruction: '', answer: '', error: null, ...patch,
});

describe('VoiceRefine', () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('starts on press with the chosen mode and reply, and a quick press keeps recording', () => {
    const { actions } = setup(null);
    fireEvent.change(screen.getByLabelText('Reply to improve'), { target: { value: 'short' } });
    const mic = screen.getByRole('button', { name: 'Speak a change to the reply' });
    fireEvent.pointerDown(mic, { button: 0, pointerId: 1 });
    fireEvent.pointerUp(mic, { pointerId: 1 });
    expect(actions.voiceStart).toHaveBeenCalledWith('refine', 'short');
    expect(actions.voiceStop).not.toHaveBeenCalled();
  });

  it('works as push-to-talk when held', () => {
    vi.useFakeTimers();
    const { actions } = setup(null);
    fireEvent.click(screen.getByRole('radio', { name: 'Translate' }));
    const mic = screen.getByRole('button', { name: 'Speak your answer' });
    fireEvent.pointerDown(mic, { button: 0, pointerId: 1 });
    vi.advanceTimersByTime(1200);
    fireEvent.pointerUp(mic, { pointerId: 1 });
    expect(actions.voiceStart).toHaveBeenCalledWith('translate', 'detailed');
    expect(actions.voiceStop).toHaveBeenCalledTimes(1);
  });

  it('shows recording clearly, stops on press, and cancels with Esc', () => {
    const { actions } = setup(voice({ heard: 'Is answer ko' }));
    expect(screen.getByRole('status').textContent).toContain('Recording');
    expect(screen.getByText('“Is answer ko…”')).toBeTruthy();
    const stop = screen.getByRole('button', { name: 'Stop recording' });
    expect(stop.getAttribute('aria-pressed')).toBe('true');
    fireEvent.pointerDown(stop, { button: 0, pointerId: 1 });
    expect(actions.voiceStop).toHaveBeenCalled();
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    });
    expect(actions.voiceCancel).toHaveBeenCalled();
  });

  it('shows the new answer next to the unchanged original, with retry', () => {
    const { actions } = setup(
      voice({ phase: 'done', heard: 'Is answer ko technical banao', language: 'Hinglish', instruction: 'Make it technical.', answer: 'We should first review the existing Visit module.' }),
    );
    expect(screen.getByText('You said · Hinglish')).toBeTruthy();
    expect(screen.getByText('Understood: Make it technical.')).toBeTruthy();
    expect(screen.getByText('Improved detailed reply')).toBeTruthy();
    expect(screen.getByText('We should first review the existing Visit module.')).toBeTruthy();
    expect(screen.getByText('Original detailed reply (unchanged)')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(actions.voiceRetry).toHaveBeenCalled();
  });

  it('explains a failure and the first model download', () => {
    setup(voice({ phase: 'error', error: 'SARTHI could not make out the words. Press the microphone and try again.' }));
    expect(screen.getByRole('alert').textContent).toContain('could not make out the words');
    cleanup();
    render(
      <VoiceRefine
        voice={voice({ phase: 'transcribing', preparing: true })}
        suggestions={suggestions}
        actions={{ voiceStart: vi.fn(), voiceStop: vi.fn(), voiceCancel: vi.fn(), voiceRetry: vi.fn(), copy: vi.fn() }}
        model={{ state: 'loading', progress: 0.42 }}
      />,
    );
    expect(screen.getByRole('status').textContent).toBe('Getting the voice model ready (first time only) · 42%…');
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeTruthy();
  });
});
