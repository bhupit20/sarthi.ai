import { useEffect, useRef, useState } from 'react';
import { draftFollowUp, errorMessage, type SessionDeps } from '../../core/meeting/session';
import type { Meeting } from '../../core/shared/types';
import { sarthi } from '../lib/bridge';
import { Icon } from './icons';

export interface FollowUpEmailProps {
  deps: SessionDeps;
  meeting: Meeting;
  /** The meeting as saved after the draft was written or edited. */
  onSaved?(meeting: Meeting): void;
  /** Opens the email in the mail app; injected for tests. */
  compose?(subject: string, body: string): void;
}

/**
 * The follow-up email for one meeting: written by the AI only when asked,
 * then edited by the owner and kept with the meeting. SARTHI never sends it.
 */
export function FollowUpEmail({ deps, meeting, onSaved, compose = (s, b) => sarthi().mail.compose(s, b) }: FollowUpEmailProps) {
  const [draft, setDraft] = useState(meeting.followUp ?? null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const latest = useRef(meeting);
  const abort = useRef<AbortController | null>(null);

  useEffect(() => {
    latest.current = meeting;
  }, [meeting]);
  useEffect(() => () => abort.current?.abort(), []);

  const write = async () => {
    setError(null);
    setBusy(true);
    abort.current?.abort();
    const controller = new AbortController();
    abort.current = controller;
    try {
      const saved = await draftFollowUp(deps, latest.current, setDraft, controller.signal);
      latest.current = saved;
      setDraft(saved.followUp ?? null);
      onSaved?.(saved);
    } catch (e) {
      if (controller.signal.aborted) return;
      // An empty answer has its own message; everything else is a provider or network problem.
      const empty = e instanceof Error && e.message.startsWith('The email came back empty');
      setError(empty ? (e as Error).message : errorMessage(e) || 'Could not write the email.');
    } finally {
      if (abort.current === controller) setBusy(false);
    }
  };

  const save = async () => {
    if (!draft || busy) return;
    const saved = { ...latest.current, followUp: draft };
    latest.current = saved;
    await deps.db.saveMeeting(saved);
    onSaved?.(saved);
  };

  const copy = async () => {
    if (!draft) return;
    await navigator.clipboard?.writeText(`Subject: ${draft.subject}\n\n${draft.body}`);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  const id = `email-${meeting.id}`;

  return (
    <section className="card stack follow-up" aria-labelledby={id}>
      <div className="section-head">
        <h2 className="section-label" id={id}>
          Follow-up email
        </h2>
        {draft && !busy && (
          <button className="btn" onClick={() => void write()}>
            <Icon name="refresh" size={16} />
            Write again
          </button>
        )}
      </div>

      {!draft && !busy && (
        <div className="stack">
          <p className="muted">A short email that recaps this call and the next steps, from the notes and the promises you confirmed. You can edit it before sending it yourself.</p>
          <button className="btn btn-primary align-start" onClick={() => void write()}>
            <Icon name="zap" size={16} />
            Write follow-up email
          </button>
        </div>
      )}
      {busy && !draft?.body && <p className="muted" role="status">Writing the email…</p>}
      {error && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}

      {draft && (
        <>
          <div className="field">
            <label className="field-label" htmlFor={`${id}-subject`}>
              Subject
            </label>
            <input
              id={`${id}-subject`}
              type="text"
              value={draft.subject}
              readOnly={busy}
              onChange={(e) => setDraft({ ...draft, subject: e.target.value })}
              onBlur={() => void save()}
            />
          </div>
          <div className="field">
            <label className="field-label" htmlFor={`${id}-body`}>
              Email
            </label>
            <textarea
              id={`${id}-body`}
              className="email-body"
              rows={12}
              value={draft.body}
              readOnly={busy}
              onChange={(e) => setDraft({ ...draft, body: e.target.value })}
              onBlur={() => void save()}
            />
            <span className="field-help">Check every date and amount before you send it. Your changes are kept with this meeting.</span>
          </div>
          <div className="row">
            <button className="btn" onClick={() => void copy()} disabled={busy}>
              <Icon name={copied ? 'check' : 'copy'} size={16} />
              {copied ? 'Copied' : 'Copy email'}
            </button>
            <button className="btn" onClick={() => compose(draft.subject, draft.body)} disabled={busy}>
              <Icon name="externalLink" size={16} />
              Open in Mail
            </button>
          </div>
        </>
      )}
    </section>
  );
}
