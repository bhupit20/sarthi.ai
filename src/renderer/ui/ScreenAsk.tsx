import { useState } from 'react';
import type { SessionState } from '../../core/meeting/session';
import { sarthi } from '../lib/bridge';
import { Icon } from './icons';
import { CopyButton } from './ui';

export interface ScreenAskProps {
  state: SessionState;
  askScreen(image: string, question: string): void;
  dismissScreen(): void;
  copy(text: string): void;
  /** Takes the screenshot; injected so tests need no screen. */
  capture?: () => Promise<{ image?: string; error?: string }>;
}

const DEFAULT_QUESTION = 'What should I say about this?';

/**
 * Ask about what is on the screen. Nothing happens on its own: the owner
 * takes the screenshot, sees it, and only Send passes it to the AI.
 */
export function ScreenAsk({ state, askScreen, dismissScreen, copy, capture = () => sarthi().screen.capture() }: ScreenAskProps) {
  const [preview, setPreview] = useState<string | null>(null);
  const [question, setQuestion] = useState('');
  const [taking, setTaking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const take = async () => {
    setError(null);
    setTaking(true);
    const result = await capture().catch(() => ({ error: 'SARTHI could not take a screenshot.' }) as { image?: string; error?: string });
    setTaking(false);
    if (result.image) setPreview(result.image);
    else setError(result.error ?? 'SARTHI could not take a screenshot.');
  };

  const send = () => {
    if (!preview) return;
    askScreen(preview, question.trim() || DEFAULT_QUESTION);
    setPreview(null);
    setQuestion('');
  };

  const answer = state.screen;

  return (
    <section className="screen-ask" aria-labelledby="screen-ask">
      <div className="section-head">
        <h2 className="section-label" id="screen-ask">
          Your screen
        </h2>
        {!preview && (
          <button className="btn" onClick={() => void take()} disabled={taking}>
            <Icon name="monitor" size={16} />
            {taking ? 'Taking…' : 'Ask about my screen'}
          </button>
        )}
      </div>

      {error && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}

      {preview && (
        <div className="screen-preview stack">
          <img src={preview} alt="The screenshot you are about to send" />
          <div className="field">
            <label className="field-label" htmlFor="screen-question">
              Your question
            </label>
            <textarea
              id="screen-question"
              rows={2}
              value={question}
              placeholder={DEFAULT_QUESTION}
              onChange={(e) => setQuestion(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return;
                e.preventDefault();
                send();
              }}
            />
            <span className="field-help">Only this picture and your question are sent, when you press Send. Nothing is saved.</span>
          </div>
          <div className="row">
            <button className="btn btn-primary" onClick={send}>
              Send
            </button>
            <button className="btn" onClick={() => setPreview(null)}>
              Cancel
            </button>
          </div>
        </div>
      )}

      {answer && !preview && (
        <article className="reply reply-screen" aria-live="polite">
          <div className="reply-head">
            <span className="reply-label">About your screen · “{answer.question}”</span>
            <button className="btn btn-icon" aria-label="Close the screen answer" data-tip="Close" onClick={dismissScreen}>
              <Icon name="x" size={16} />
            </button>
          </div>
          {answer.answer ? (
            <p className="reply-text screen-answer">{answer.answer}</p>
          ) : answer.busy ? (
            <p className="muted">Looking at your screen…</p>
          ) : (
            <p className="reply-text reply-empty">No answer.</p>
          )}
          {answer.say && (
            <div className="screen-say">
              <div className="reply-head">
                <span className="reply-label">Say this</span>
                <CopyButton text={answer.say} label="Copy what to say" onCopy={copy} />
              </div>
              <p className="reply-text">{answer.say}</p>
            </div>
          )}
        </article>
      )}
    </section>
  );
}
