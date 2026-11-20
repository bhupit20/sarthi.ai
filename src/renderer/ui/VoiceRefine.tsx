import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import { MAX_VOICE_MS, VOICE_MODES, type VoiceMode, type VoiceState, type VoiceTarget } from '../../core/meeting/voice';
import type { Suggestions } from '../../core/shared/types';
import type { TranscriberStatus } from '../audio/transcriber';
import { Icon } from './icons';
import { CopyButton } from './ui';

export interface VoiceActions {
  voiceStart(mode: VoiceMode, target: VoiceTarget): void;
  voiceStop(): void;
  voiceCancel(): void;
  voiceRetry(): void;
  copy(text: string): void;
}

export interface VoiceRefineProps {
  voice: VoiceState | null;
  suggestions: Suggestions;
  actions: VoiceActions;
  /** The speech model for spoken instructions. */
  model?: TranscriberStatus;
  /** When recording started (ms). */
  since?: number;
  /** A read-aloud button for the new answer, when read-aloud is on. */
  readAloud?: (text: string) => ReactNode;
}

const TARGETS: Array<{ key: VoiceTarget; label: string }> = [
  { key: 'short', label: 'Short' },
  { key: 'detailed', label: 'Detailed' },
  { key: 'safe', label: 'Safe' },
];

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
      {clock(now - since)}
      {left < 10_000 && ` · ${Math.ceil(left / 1000)} s left`}
    </span>
  );
}

/**
 * Speak an instruction in Hindi, Hinglish or English and get an English
 * answer. Recording starts only when the owner presses the button. The
 * suggested replies are never changed; the new answer shows here, with the
 * original kept next to it.
 */
export function VoiceRefine({ voice, suggestions, actions, model, since, readAloud }: VoiceRefineProps) {
  const [mode, setMode] = useState<VoiceMode>('refine');
  // The Detailed reply is usually the one worth reworking; otherwise the first there is.
  const firstReply = suggestions.detailed ? 'detailed' : (TARGETS.find((t) => suggestions[t.key])?.key ?? 'detailed');
  const [target, setTarget] = useState<VoiceTarget | null>(null);
  const chosen = target && suggestions[target] ? target : firstReply;
  const recording = voice?.phase === 'recording';
  const working = voice?.phase === 'transcribing' || voice?.phase === 'thinking';
  const pressed = useRef<number | null>(null);

  // Esc throws away a recording in progress.
  useEffect(() => {
    if (!recording) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') actions.voiceCancel();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [recording, actions]);

  const start = () => actions.voiceStart(mode, chosen);

  // Press to start and press again to stop, or hold while speaking and let go.
  const onPointerDown = (e: PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture?.(e.pointerId);
    if (recording) {
      pressed.current = null;
      actions.voiceStop();
    } else {
      pressed.current = Date.now();
      start();
    }
  };
  const onPointerUp = () => {
    const at = pressed.current;
    pressed.current = null;
    if (at !== null && Date.now() - at > HOLD_MS) actions.voiceStop();
  };
  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (e.key !== ' ' && e.key !== 'Enter') return;
    e.preventDefault();
    if (e.repeat) return;
    if (recording) actions.voiceStop();
    else start();
  };

  const downloading = model?.state === 'loading' && !model.downloaded;
  const status = recording
    ? 'Recording. Speak now.'
    : voice?.phase === 'transcribing'
      ? voice.preparing || downloading
        ? `Getting the voice model ready (first time only)${model?.progress ? ` · ${Math.round(model.progress * 100)}%` : ''}…`
        : 'Working out your words…'
      : voice?.phase === 'thinking' && !voice.answer
        ? 'Understanding what you want…'
        : '';

  return (
    <div className="voice">
      <div className="voice-head">
        <h3 className="field-label">Or say it</h3>
        <div className="segmented" role="radiogroup" aria-label="What to do with what you say">
          {VOICE_MODES.map((m) => (
            <button
              key={m.mode}
              type="button"
              role="radio"
              aria-checked={mode === m.mode}
              className={mode === m.mode ? 'segment segment-on' : 'segment'}
              disabled={recording || working}
              onClick={() => setMode(m.mode)}
            >
              {m.label}
            </button>
          ))}
        </div>
      </div>
      <div className="voice-row">
        {mode === 'refine' && (
          <select
            aria-label="Reply to improve"
            value={chosen}
            disabled={recording || working}
            onChange={(e) => setTarget(e.target.value as VoiceTarget)}
          >
            {TARGETS.map((t) => (
              <option key={t.key} value={t.key}>
                {t.label} reply
              </option>
            ))}
          </select>
        )}
        <button
          type="button"
          className={recording ? 'btn voice-mic voice-mic-on' : 'btn voice-mic'}
          aria-pressed={recording}
          aria-label={recording ? 'Stop recording' : mode === 'refine' ? 'Speak a change to the reply' : 'Speak your answer'}
          disabled={working}
          onPointerDown={onPointerDown}
          onPointerUp={onPointerUp}
          onKeyDown={onKeyDown}
        >
          {recording ? <span className="voice-dot" aria-hidden="true" /> : <Icon name="mic" size={16} />}
          {recording ? 'Stop' : 'Speak'}
          {recording && since !== undefined && <Elapsed since={since} />}
        </button>
        {(recording || working) && (
          <button type="button" className="btn" onClick={actions.voiceCancel}>
            Cancel
          </button>
        )}
      </div>
      <p className="field-help">
        {recording
          ? 'Press Stop when you finish, or let go if you are holding the button. Esc cancels.'
          : 'Mute yourself in the call first, so the client does not hear you. Hindi, Hinglish or English. Press to start and stop, or hold while you speak.'}
      </p>

      {status && (
        <p className="voice-status" role="status">
          {recording && <span className="voice-dot" aria-hidden="true" />}
          {status}
        </p>
      )}
      {recording && voice?.heard && <p className="voice-partial">“{voice.heard}…”</p>}

      {voice && voice.phase !== 'recording' && voice.phase !== 'transcribing' && (
        <article className="reply reply-voice" aria-label="From what you said">
          {voice.heard && (
            <p className="voice-heard">
              <span className="reply-label">You said{voice.language ? ` · ${voice.language}` : ''}</span>{' '}
              <span>“{voice.heard}”</span>
            </p>
          )}
          {voice.instruction && <p className="voice-instruction">Understood: {voice.instruction}</p>}
          {voice.phase === 'error' ? (
            <p className="field-error" role="alert">
              {voice.error}
            </p>
          ) : (
            <>
              <div className="reply-head">
                <span className="reply-label">{voice.mode === 'refine' ? `Improved ${voice.target} reply` : 'Say this'}</span>
                {voice.phase === 'done' && voice.answer && readAloud?.(voice.answer)}
                {voice.phase === 'done' && voice.answer && (
                  <CopyButton text={voice.answer} label="Copy the improved answer" onCopy={actions.copy} />
                )}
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
          {voice.mode === 'refine' && voice.original && (
            <details className="voice-original">
              <summary>Original {voice.target} reply (unchanged)</summary>
              <p>{voice.original}</p>
            </details>
          )}
          {(voice.phase === 'done' || voice.phase === 'error') && (
            <div className="voice-actions">
              {voice.heard && (
                <button type="button" className="btn" onClick={actions.voiceRetry}>
                  <Icon name="refresh" size={16} />
                  Retry
                </button>
              )}
              <button type="button" className="btn" onClick={actions.voiceCancel}>
                Close
              </button>
            </div>
          )}
        </article>
      )}
    </div>
  );
}
