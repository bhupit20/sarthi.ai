import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { REFINE_LABELS, type RefineKind } from '../../core/meeting/prompts';
import type { SessionState } from '../../core/meeting/session';
import { isReplyStyle, REPLY_STYLES, STYLE_LABELS } from '../../core/meeting/styles';
import { speakable } from '../../core/meeting/speech';
import { PROVIDER_NAMES, type ReadAloudMode, type ReplyStyle, type Suggestions } from '../../core/shared/types';
import { ScreenAsk } from './ScreenAsk';
import { SpeakButton, VoicePanel } from './VoiceRefine';
import { SuggestionQueue } from './SuggestionQueue';
import type { TranscriberStatus } from '../audio/transcriber';
import type { VoiceMode, VoiceTarget } from '../../core/meeting/voice';
import { Icon } from './icons';
import { Banner, CopyButton } from './ui';

export interface LiveActions {
  suggestNow(): void;
  /** Rewrite the replies on screen. */
  refine(kind: RefineKind): void;
  /** Change how replies sound for this session. */
  setStyle(style: ReplyStyle): void;
  quickType(rough: string): void;
  /** Ask about a screenshot the owner has looked at and chosen to send. */
  askScreen(image: string, question: string): void;
  dismissScreen(): void;
  /** Show the client's words in simple Hindi too. */
  setHindi(on: boolean): void;
  end(): void;
  copy(text: string): void;
  dismissError(): void;
  /** Read a reply aloud with the Mac's voice. */
  readAloud?(text: string): void;
  stopReading?(): void;
  /** Keep, use or dismiss the answer on screen; look at a waiting or earlier one. */
  pinSuggestion?(): void;
  unpinSuggestion?(): void;
  useSuggestion?(): void;
  dismissSuggestion?(): void;
  showSuggestion?(id: string): void;
  /** Replies for the remark on the Skipped line. */
  answerSkipped?(): void;
  /** Spoken instructions (Hindi, Hinglish or English). */
  voiceStart?(mode: VoiceMode, target: VoiceTarget): void;
  voiceStop?(): void;
  voiceCancel?(): void;
  voiceRetry?(): void;
}

/** Read-aloud in this session: off, or the text being read now ('' when quiet). */
export interface SpeechView {
  mode: ReadAloudMode;
  speaking: string;
}

function ReadAloudButton({ text, label, speech, actions }: { text: string; label: string; speech?: SpeechView; actions: LiveActions }) {
  if (!speech || speech.mode === 'off' || !actions.readAloud) return null;
  const reading = speech.speaking !== '' && speech.speaking === speakable(text);
  return reading ? (
    <button className="btn btn-icon reading" aria-label="Stop reading" data-tip="Stop reading" onClick={() => actions.stopReading?.()}>
      <Icon name="stop" size={18} />
    </button>
  ) : (
    <button className="btn btn-icon" aria-label={`Read ${label} aloud`} data-tip="Read aloud (use headphones)" onClick={() => actions.readAloud?.(text)}>
      <Icon name="volume" size={18} />
    </button>
  );
}

const REFINES: RefineKind[] = ['regenerate', 'shorter', 'detailed', 'natural', 'professional'];

const REPLIES: Array<{ key: keyof Suggestions; label: string }> = [
  { key: 'short', label: 'Short' },
  { key: 'detailed', label: 'Detailed' },
  { key: 'safe', label: 'Safe' },
];

function Writing() {
  return (
    <div className="skeleton">
      <span className="skeleton-line" />
      <span className="skeleton-line" />
      <span className="skeleton-status">Writing…</span>
    </div>
  );
}

export interface LiveViewProps {
  state: SessionState;
  actions: LiveActions;
  /** Listening status shown above everything else. */
  status?: ReactNode;
  /** Compact layout for the floating copilot. */
  compact?: boolean;
  speech?: SpeechView;
  /** The speech model for spoken instructions, and when the current one started recording. */
  voiceModel?: TranscriberStatus;
  voiceSince?: number;
}

export function LiveView({ state, actions, status, compact = false, speech, voiceModel, voiceSince }: LiveViewProps) {
  const [rough, setRough] = useState('');
  const [roughError, setRoughError] = useState(false);
  const transcriptEnd = useRef<HTMLDivElement>(null);
  const hasReplies = REPLIES.some((r) => state.suggestions[r.key]);

  useEffect(() => {
    transcriptEnd.current?.scrollIntoView?.({ block: 'nearest' });
  }, [state.lineCount]);

  const voiceStop = useCallback(() => actions.voiceStop?.(), [actions]);
  const voiceCancel = useCallback(() => actions.voiceCancel?.(), [actions]);

  const submitRough = () => {
    const note = rough.trim();
    if (!note) {
      setRoughError(true);
      return;
    }
    actions.quickType(note);
    setRough('');
  };

  return (
    <div className={compact ? 'live live-compact' : 'live'}>
      {status}
      {state.error && (
        <Banner kind={state.errorKind === 'ai' ? 'warning' : 'error'} onDismiss={actions.dismissError}>
          {state.error}
          {state.errorKind === 'ai' && state.phase === 'live' && ' SARTHI is still listening. The next question will try again.'}
        </Banner>
      )}

      <section aria-labelledby="client-said">
        <div className="section-head">
          <h2 className="section-label" id="client-said">
            Client said
          </h2>
          {state.intent.length > 0 && <span className="section-meta">{state.intent.join(' · ')}</span>}
        </div>
        <p className="client-said">{state.lastClientText || <span className="muted">Listening…</span>}</p>
        {state.hindi && state.suggestions.hindi ? (
          <p className="client-hindi" lang="hi">
            {state.suggestions.hindi}
          </p>
        ) : state.hindi && state.suggesting ? (
          <p className="client-hindi muted">Hindi meaning comes after the replies…</p>
        ) : null}
        <label className="check check-inline">
          <input type="checkbox" checked={state.hindi} onChange={(e) => actions.setHindi(e.target.checked)} />
          <span>Hindi meaning</span>
        </label>
        {state.skipped && (
          <p className="muted skipped" role="status">
            Skipped: “{state.skipped}”{state.skippedWhy ? ` · ${state.skippedWhy}` : ' · No reply needed'}.{' '}
            {actions.answerSkipped ? (
              <button className="btn" onClick={() => actions.answerSkipped?.()}>
                Answer
              </button>
            ) : (
              'Press Alt+S if you want one.'
            )}
          </p>
        )}
      </section>

      <section aria-labelledby="say-this">
        <div className="section-head">
          <h2 className="section-label" id="say-this">
            Say this
          </h2>
          {state.provider && (hasReplies || state.suggesting) && (
            <span className="section-meta">
              by {PROVIDER_NAMES[state.provider]}
              {state.replyMs !== null && ` · in ${(state.replyMs / 1000).toFixed(1)} s`}
            </span>
          )}
        </div>
        {state.sources.length > 0 && (hasReplies || state.suggesting) && (
          <p className="sources">From your documents: {state.sources.join(', ')}</p>
        )}
        {state.codeSources?.length > 0 && (hasReplies || state.suggesting) && (
          <p className="sources" title={state.codeSources.join('\n')}>
            From your code: {state.codeSources.map((src) => src.split('/').pop()).join(', ')}
          </p>
        )}
        <div className="style-row">
          <label className="field-label" htmlFor="reply-style">
            Style
          </label>
          <select
            id="reply-style"
            value={state.style}
            onChange={(e) => {
              if (isReplyStyle(e.target.value)) actions.setStyle(e.target.value);
            }}
          >
            {REPLY_STYLES.map((style) => (
              <option key={style} value={style}>
                {STYLE_LABELS[style]}
              </option>
            ))}
          </select>
        </div>
        {state.aiNotice && (state.suggesting || state.aiNotice.kind === 'ok') && (
          <p className={state.aiNotice.kind === 'ok' ? 'ai-notice ai-notice-ok' : 'ai-notice'} role="status">
            {state.aiNotice.text}
          </p>
        )}
        <SuggestionQueue state={state} actions={actions} />
        <div className="replies">
          {state.voice && (
            <VoicePanel
              voice={state.voice}
              model={voiceModel}
              retry={() => actions.voiceRetry?.()}
              close={voiceCancel}
              copy={actions.copy}
              readAloud={(text) => <ReadAloudButton text={text} label="the improved answer" speech={speech} actions={actions} />}
            />
          )}
          {state.prepared && (
            <article className="reply reply-prepared">
              <div className="reply-head">
                <span className="reply-label">Your prepared answer</span>
                <ReadAloudButton text={state.prepared.answer} label="your prepared answer" speech={speech} actions={actions} />
                <CopyButton text={state.prepared.answer} label="Copy your prepared answer" onCopy={actions.copy} />
              </div>
              <p className="reply-text">{state.prepared.answer}</p>
            </article>
          )}
          {REPLIES.map(({ key, label }) => {
            const text = state.suggestions[key];
            return (
              <article className={`reply reply-${key}`} key={key}>
                <div className="reply-head">
                  <span className="reply-label">{label}</span>
                  {text && !state.suggesting && <ReadAloudButton text={text} label={`${label} reply`} speech={speech} actions={actions} />}
                  {text && <CopyButton text={text} label={`Copy ${label} reply`} onCopy={actions.copy} />}
                </div>
                {text ? (
                  <p className="reply-text">{text}</p>
                ) : state.suggesting ? (
                  <Writing />
                ) : (
                  <p className="reply-text reply-empty">—</p>
                )}
              </article>
            );
          })}
        </div>
        {hasReplies && (
          <div className="refine" role="group" aria-label="Change the replies">
            {REFINES.map((kind) => (
              <button
                key={kind}
                className="btn btn-refine"
                disabled={state.suggesting}
                aria-busy={state.refining === kind}
                onClick={() => actions.refine(kind)}
              >
                {kind === 'regenerate' && <Icon name="refresh" size={16} />}
                {state.refining === kind ? 'Rewriting…' : REFINE_LABELS[kind]}
              </button>
            ))}
          </div>
        )}
      </section>

      <ScreenAsk state={state} askScreen={actions.askScreen} dismissScreen={actions.dismissScreen} copy={actions.copy} />

      <section className="composer">
        <h2 className="section-label" id="own-answer">
          Your answer in Hindi or English
        </h2>
        <textarea
          rows={2}
          value={rough}
          placeholder="Type your answer in Hindi or rough English"
          aria-labelledby="own-answer"
          aria-describedby="own-answer-help"
          onChange={(e) => {
            setRough(e.target.value);
            setRoughError(false);
          }}
          onKeyDown={(e) => {
            // A Hindi keyboard uses Enter to finish a word; that must not send.
            if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return;
            e.preventDefault();
            submitRough();
          }}
        />
        <div className="composer-row">
          {roughError ? (
            <span className="field-error" id="own-answer-help" role="alert">
              Type your answer first, then translate.
            </span>
          ) : (
            <span className="field-help" id="own-answer-help">
              Enter to translate · Shift+Enter for a new line
            </span>
          )}
          <button className="btn" onClick={submitRough}>
            <Icon name="languages" size={16} />
            Translate
          </button>
        </div>
        {state.quickType && (
          <article className="reply reply-quick">
            <div className="reply-head">
              <span className="reply-label">Say this · from “{state.quickType.rough}”</span>
              {state.quickType.result && (
                <CopyButton text={state.quickType.result} label="Copy your answer" onCopy={actions.copy} />
              )}
            </div>
            {state.quickType.result ? (
              <p className="reply-text">{state.quickType.result}</p>
            ) : state.quickType.busy ? (
              <Writing />
            ) : (
              <p className="reply-text reply-empty">—</p>
            )}
          </article>
        )}
      </section>

      <div className="actionbar">
        <button className="btn btn-primary" onClick={actions.suggestNow}>
          Suggest now <kbd>⌘⇧↵</kbd>
        </button>
        {actions.voiceStart && (
          <SpeakButton
            recording={state.voice?.phase === 'recording'}
            busy={state.voice?.phase === 'transcribing' || state.voice?.phase === 'thinking'}
            since={voiceSince}
            // The Detailed reply is changed; with no replies yet, one is written from the instruction.
            start={() => actions.voiceStart?.('refine', 'detailed')}
            stop={voiceStop}
            cancel={voiceCancel}
          />
        )}
        <button className="btn" onClick={actions.end} aria-label="End meeting">
          <Icon name="stop" size={16} />
          End<span className="wide-only"> meeting</span>
        </button>
      </div>

      <details className="transcript" open>
        <summary>Conversation ({state.lineCount})</summary>
        <div className="transcript-lines">
          {state.lineCount === 0 && (
            <p className="muted">
              Nothing heard yet. When the client speaks, their words appear here a moment after they pause.
            </p>
          )}
          {state.transcript.slice(-40).map((line, i) => (
            <p key={`${line.at}-${i}`} className={line.own ? 'own' : ''}>
              <b>{line.own ? 'Me' : line.speaker}</b> <span>{line.text}</span>
            </p>
          ))}
          <div ref={transcriptEnd} />
        </div>
      </details>
    </div>
  );
}
