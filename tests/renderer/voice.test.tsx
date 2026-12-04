// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SessionState } from '../../src/core/meeting/session';
import type { VoiceState } from '../../src/core/meeting/voice';
import { LiveView, type LiveActions } from '../../src/renderer/ui/LiveView';
import { SpeakButton, VoicePanel } from '../../src/renderer/ui/VoiceRefine';

const voice = (patch: Partial<VoiceState>): VoiceState => ({
  mode: 'refine', phase: 'recording', target: 'detailed', original: 'Yes, we can add visit tracking.',
  heard: '', language: null, instruction: '', answer: '', error: null, ...patch,
});

function speak(recording = false) {
  const props = { start: vi.fn(), stop: vi.fn(), cancel: vi.fn() };
  render(<SpeakButton recording={recording} busy={false} {...props} />);
  return props;
}

describe('SpeakButton', () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('starts on press, and a quick press keeps recording', () => {
    const props = speak();
    const button = screen.getByRole('button', { name: 'Speak an instruction' });
    fireEvent.pointerDown(button, { button: 0, pointerId: 1 });
    fireEvent.pointerUp(button, { pointerId: 1 });
    expect(props.start).toHaveBeenCalled();
    expect(props.stop).not.toHaveBeenCalled();
  });

  it('works as push-to-talk when held', () => {
    vi.useFakeTimers();
    const props = speak();
    const button = screen.getByRole('button', { name: 'Speak an instruction' });
    fireEvent.pointerDown(button, { button: 0, pointerId: 1 });
    vi.advanceTimersByTime(1200);
    fireEvent.pointerUp(button, { pointerId: 1 });
    expect(props.stop).toHaveBeenCalledTimes(1);
  });

  it('shows recording clearly, stops on press, and cancels with Esc', () => {
    const props = speak(true);
    const stop = screen.getByRole('button', { name: 'Stop recording' });
    expect(stop.getAttribute('aria-pressed')).toBe('true');
    expect(stop.textContent).toContain('Stop');
    fireEvent.pointerDown(stop, { button: 0, pointerId: 1 });
    expect(props.stop).toHaveBeenCalled();
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    });
    expect(props.cancel).toHaveBeenCalled();
  });
});

describe('VoicePanel', () => {
  afterEach(cleanup);
  const handlers = () => ({ retry: vi.fn(), close: vi.fn(), copy: vi.fn() });

  it('shows the words while recording and the answer when done, with retry', () => {
    const h = handlers();
    const { rerender } = render(<VoicePanel voice={voice({ heard: 'Is answer ko' })} {...h} />);
    expect(screen.getByRole('status').textContent).toContain('Mute yourself in the call');
    expect(screen.getByText('“Is answer ko…”')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeTruthy();
    rerender(
      <VoicePanel
        voice={voice({ phase: 'done', heard: 'Is answer ko technical banao', language: 'Hinglish', instruction: 'Make it technical.', answer: 'We should first review the existing Visit module.' })}
        {...h}
      />,
    );
    expect(screen.getByText('You said · Hinglish')).toBeTruthy();
    expect(screen.getByText('Understood: Make it technical.')).toBeTruthy();
    expect(screen.getByText('Improved detailed reply')).toBeTruthy();
    expect(screen.getByText('We should first review the existing Visit module.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(h.retry).toHaveBeenCalled();
  });

  it('explains a failure and the first model download', () => {
    const h = handlers();
    const { rerender } = render(<VoicePanel voice={voice({ phase: 'error', heard: 'x y', error: 'SARTHI could not make out the words.' })} {...h} />);
    expect(screen.getByRole('alert').textContent).toContain('could not make out the words');
    rerender(<VoicePanel voice={voice({ phase: 'transcribing', preparing: true })} model={{ state: 'loading', progress: 0.42 }} {...h} />);
    expect(screen.getByRole('status').textContent).toBe('Getting the voice model ready (first time only) · 42%…');
  });
});

describe('LiveView voice placement', () => {
  afterEach(cleanup);

  it('has Speak in the bottom bar and shows the result above the replies', () => {
    const state = {
      phase: 'live', listening: true, lastClientText: 'Can you add visit tracking?', suggesting: false, quickType: null, provider: null, error: null,
      lineCount: 0, transcript: [], meeting: null, prepared: null, skipped: null, skippedWhy: null, intent: [], refining: null, style: 'natural', replyMs: null,
      sources: [], hindi: false, screen: null,
      suggestions: { short: 'Yes.', detailed: 'Yes, we can add visit tracking.', safe: 'Let me check.' },
      voice: voice({ phase: 'done', heard: 'make it technical', answer: 'We will review the Visit module first.' }),
    } as unknown as SessionState;
    const actions = { voiceStart: vi.fn(), voiceStop: vi.fn(), voiceCancel: vi.fn(), voiceRetry: vi.fn(), copy: vi.fn() } as unknown as LiveActions;
    const { container } = render(<LiveView state={state} actions={actions} />);
    const speakButton = screen.getByRole('button', { name: 'Speak an instruction' });
    expect(speakButton.closest('.actionbar')).toBeTruthy();
    const panel = screen.getByRole('article', { name: 'From what you said' });
    expect(panel.nextElementSibling?.className).toContain('reply-short');
    expect(container.querySelector('.replies')?.firstElementChild).toBe(panel);
    fireEvent.pointerDown(speakButton, { button: 0, pointerId: 1 });
    expect(actions.voiceStart).toHaveBeenCalledWith('refine', 'detailed');
  });
});
