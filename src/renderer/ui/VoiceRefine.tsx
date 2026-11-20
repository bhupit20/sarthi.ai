import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import { MAX_VOICE_MS, type VoiceState } from '../../core/meeting/voice';
import type { TranscriberStatus } from '../audio/transcriber';
import { Icon } from './icons';
import { CopyButton } from './ui';

/** Held longer than this, the button works as push-to-talk: letting go stops. */
const HOLD_MS = 450;

const clock = (ms: number) => `0:${String(Math.min(59, Math.floor(ms / 1000))).padStart(2, '0')}`;

function Elapsed({ since }: { since: number }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(timer);
  }, []);
  const left = Math.max(0, MAX_VOICE_MS - (now - since));
  return (
    <span className="voice-time" aria-hidden="true">
      {left < 10_000 ? `${Math.ceil(left / 1000)} s` : clock(now - since)}
    </span>
  );
}

export interface SpeakButtonProps {
  recording: boolean;
  /** An instruction is being worked on: wait for it, or cancel it in the panel. */
  busy: boolean;
  /** When recording started (ms). */
  since?: number;
  start(): void;
  stop(): void;
  cancel(): void;
}

/**
 * The Speak button in the bottom bar. Press to start and again to stop, or
 * hold while speaking and let go. Recording shows as a red dot, "Stop" and
 * the time, never by colour alone. Esc throws the recording away.
 */
export function SpeakButton({ recording, busy, since, start, stop, cancel }: SpeakButtonProps) {
  const pressed = useRef<number | null>(null);

  useEffect(() => {
    if (!recording) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') cancel();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [recording, cancel]);

  const onPointerDown = (e: PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture?.(e.pointerId);
    if (recording) {
      pressed.current = null;
      stop();
    } else {
      pressed.current = Date.now();
      start();
    }
  };
  const onPointerUp = () => {
    const at = pressed.current;
    pressed.current = null;
    if (at !== null && Date.now() - at > HOLD_MS) stop();
  };
  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (e.key !== ' ' && e.key !== 'Enter') return;
    e.preventDefault();
    if (e.repeat) return;
    if (recording) stop();
    else start();
  };

  return (
    <button
      type="button"
      className={recording ? 'btn voice-mic voice-mic-on' : 'btn voice-mic'}
      aria-pressed={recording}
      aria-label={recording ? 'Stop recording' : 'Speak an instruction'}
      title={recording ? undefined : 'Say how to change the reply, in Hindi, Hinglish or English'}
      disabled={busy && !recording}
      onPointerDown={onPointerDown}
      onPointerUp={onPointerUp}
      onKeyDown={onKeyDown}
    >
      {recording ? <span className="voice-dot" aria-hidden="true" /> : <Icon name="mic" size={16} />}
      {recording ? 'Stop' : 'Speak'}
      {recording && since !== undefined && <Elapsed since={since} />}
    </button>
  );
}

export interface VoicePanelProps {
  voice: VoiceState;
  /** The speech model for spoken instructions. */
  model?: TranscriberStatus;
  retry(): void;
  close(): void;
  copy(text: string): void;
  /** A read-aloud button for the new answer, when read-aloud is on. */
  readAloud?: (text: string) => ReactNode;
}

/**
 * What came of one spoken instruction, shown above the replies so it is
 * seen without scrolling. The replies themselves are never changed.
 */
export function VoicePanel({ voice, model, retry, close, copy, readAloud }: VoicePanelProps) {
  const downloading = model?.state === 'loading' && !model.downloaded;
  const status =
    voice.phase === 'recording'
      ? 'Listening to you. Mute yourself in the call first.'
      : voice.phase === 'transcribing'
        ? voice.preparing || downloading
          ? `Getting the voice model ready (first time only)${model?.progress ? ` · ${Math.round(model.progress * 100)}%` : ''}…`
          : 'Working out your words…'
        : voice.phase === 'thinking' && !voice.answer
          ? 'Understanding what you want…'
          : '';
  const working = voice.phase === 'recording' || voice.phase === 'transcribing' || voice.phase === 'thinking';

  return (
    <article className="reply reply-voice" aria-label="From what you said">
      {status && (
        <p className="voice-status" role="status">
          {voice.phase === 'recording' && <span className="voice-dot" aria-hidden="true" />}
          {status}
        </p>
      )}
      {voice.heard && (
        <p className="voice-heard">
          <span className="reply-label">
            {voice.phase === 'recording' ? 'Hearing' : `You said${voice.language ? ` · ${voice.language}` : ''}`}
          </span>{' '}
          <span>
            “{voice.heard}
            {voice.phase === 'recording' ? '…' : ''}”
          </span>
        </p>
      )}
      {voice.instruction && <p className="voice-instruction">Understood: {voice.instruction}</p>}
      {voice.phase === 'error' && (
        <p className="field-error" role="alert">
          {voice.error}
        </p>
      )}
      {(voice.phase === 'thinking' || voice.phase === 'done') && (
        <>
          <div className="reply-head">
            <span className="reply-label">{voice.mode === 'refine' ? `Improved ${voice.target} reply` : 'Say this'}</span>
            {voice.phase === 'done' && voice.answer && readAloud?.(voice.answer)}
            {voice.phase === 'done' && voice.answer && <CopyButton text={voice.answer} label="Copy the improved answer" onCopy={copy} />}
          </div>
          {voice.answer ? (
            <p className="reply-text">{voice.answer}</p>
          ) : (
            <div className="skeleton">
              <span className="skeleton-line" />
              <span className="skeleton-status">Writing…</span>
            </div>
          )}
        </>
      )}
      <div className="voice-actions">
        {(voice.phase === 'done' || voice.phase === 'error') && voice.heard && (
          <button type="button" className="btn" onClick={retry}>
            <Icon name="refresh" size={16} />
            Retry
          </button>
        )}
        <button type="button" className="btn" onClick={close}>
          {working ? 'Cancel' : 'Close'}
        </button>
      </div>
    </article>
  );
}
