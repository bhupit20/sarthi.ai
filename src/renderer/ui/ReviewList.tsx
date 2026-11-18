import { useCallback, useEffect, useState } from 'react';
import { applyFact, fieldLabel } from '../../core/memory/review';
import type { Client, Commitment, ReviewItem } from '../../core/shared/types';
import { newId, type Db } from '../../core/storage/db';
import { Icon } from './icons';
import { EmptyState } from './ui';

export interface ReviewListProps {
  db: Db;
  clientId: string;
  /** Only this meeting's proposals (the after-meeting screen). */
  meetingId?: string;
  now(): number;
  /** Called after a confirmed fact changed the client. */
  onClientChange?(client: Client): void;
  /** How many proposals wait for review, after every change. */
  onCount?(waiting: number): void;
}

const who = (c: Commitment) => (c.owner === 'me' ? 'I will' : 'Client will');

/**
 * The owner reviews what SARTHI noted. Proposals do nothing until confirmed:
 * a confirmed promise is used in later replies, a confirmed fact updates the
 * client's project facts.
 */
export function ReviewList({ db, clientId, meetingId, now, onClientChange, onCount }: ReviewListProps) {
  const [items, setItems] = useState<ReviewItem[]>([]);
  const [client, setClient] = useState<Client | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState({ text: '', due: '' });
  const [adding, setAdding] = useState({ owner: 'me' as Commitment['owner'], text: '', due: '' });

  const reload = useCallback(async () => {
    const [list, c] = await Promise.all([db.listReview(clientId), db.getClient(clientId)]);
    const shown = meetingId === undefined ? list : list.filter((i) => i.meetingId === meetingId);
    setItems(shown);
    setClient(c ?? null);
    onCount?.(shown.filter((i) => i.status === 'proposed').length);
  }, [db, clientId, meetingId, onCount]);
  useEffect(() => {
    void reload();
  }, [reload]);

  const save = async (item: ReviewItem) => {
    await db.saveReviewItem(item);
    await reload();
  };

  const confirmItem = async (item: ReviewItem) => {
    if (item.kind === 'fact') {
      const fresh = await db.getClient(clientId);
      if (!fresh) return;
      const updated = applyFact(fresh, item);
      await db.saveClient(updated);
      onClientChange?.(updated);
    }
    await save({ ...item, status: 'confirmed' } as ReviewItem);
  };

  const startEdit = (item: ReviewItem) => {
    setEditing(item.id);
    setDraft(item.kind === 'fact' ? { text: item.value, due: '' } : { text: item.text, due: item.due });
  };
  const finishEdit = async (item: ReviewItem) => {
    const text = draft.text.trim();
    if (!text) return;
    setEditing(null);
    await save(item.kind === 'fact' ? { ...item, value: text } : { ...item, text, due: draft.due.trim() });
  };

  const add = async () => {
    const text = adding.text.trim();
    if (!text) return;
    const item: Commitment = {
      id: newId(), clientId, meetingId: '', createdAt: now(), kind: 'commitment',
      owner: adding.owner, text, due: adding.due.trim(), status: 'confirmed',
    };
    setAdding({ owner: adding.owner, text: '', due: '' });
    await save(item);
  };

  const proposed = items.filter((i) => i.status === 'proposed');
  const open = items.filter((i): i is Commitment => i.kind === 'commitment' && i.status === 'confirmed');
  const done = items.filter((i): i is Commitment => i.kind === 'commitment' && i.status === 'done');
  const afterMeeting = meetingId !== undefined;
  const headId = `review-${afterMeeting ? 'meeting' : 'client'}`;

  const describe = (item: ReviewItem) =>
    item.kind === 'fact' ? (
      <>
        <span className="list-row-title">
          {fieldLabel(item.field)}: {item.value}
        </span>
        <span className="list-row-meta">{client?.profile?.[item.field] ? `Now: ${client.profile[item.field]}` : 'New project fact'}</span>
      </>
    ) : (
      <>
        <span className="list-row-title">
          {who(item)}: {item.text}
        </span>
        <span className="list-row-meta">{item.due ? `By ${item.due}` : 'No date given'}</span>
      </>
    );

  const editor = (item: ReviewItem) => (
    <div className="review-edit">
      <div className="field grow">
        <label className="field-label" htmlFor={`edit-${item.id}`}>
          {item.kind === 'fact' ? fieldLabel(item.field) : who(item)}
        </label>
        <input id={`edit-${item.id}`} type="text" value={draft.text} onChange={(e) => setDraft({ ...draft, text: e.target.value })} autoFocus />
      </div>
      {item.kind === 'commitment' && (
        <div className="field">
          <label className="field-label" htmlFor={`due-${item.id}`}>
            By when
          </label>
          <input id={`due-${item.id}`} type="text" value={draft.due} onChange={(e) => setDraft({ ...draft, due: e.target.value })} />
        </div>
      )}
      <div className="row align-end">
        <button className="btn btn-primary" onClick={() => void finishEdit(item)} disabled={!draft.text.trim()}>
          Save
        </button>
        <button className="btn" onClick={() => setEditing(null)}>
          Cancel
        </button>
      </div>
    </div>
  );

  return (
    <div className="stack">
      <section className="frame" aria-labelledby={headId}>
        <div className="frame-head">
          <h2 className="section-label" id={headId}>
            To review ({proposed.length})
          </h2>
          <span className="section-meta">Nothing here is used until you confirm it</span>
        </div>
        {proposed.length === 0 ? (
          <EmptyState icon="check" title={afterMeeting ? 'Nothing to review from this call' : 'Nothing to review'}>
            {afterMeeting
              ? 'SARTHI found no promises or new project facts in this call.'
              : 'After each meeting, promises and new project facts appear here for you to confirm.'}
          </EmptyState>
        ) : (
          <ul className="frame-list" aria-label="To review">
            {proposed.map((item) => (
              <li key={item.id}>
                {editing === item.id ? (
                  editor(item)
                ) : (
                  <div className="list-row list-row-static review-row">
                    <span className="list-row-main">{describe(item)}</span>
                    <span className="row review-actions">
                      <button className="btn btn-primary" aria-label={`Confirm: ${item.kind === 'fact' ? fieldLabel(item.field) : item.text}`} onClick={() => void confirmItem(item)}>
                        <Icon name="check" size={16} />
                        Confirm
                      </button>
                      <button className="btn" aria-label={`Edit: ${item.kind === 'fact' ? fieldLabel(item.field) : item.text}`} onClick={() => startEdit(item)}>
                        Edit
                      </button>
                      <button
                        className="btn"
                        aria-label={`Dismiss: ${item.kind === 'fact' ? fieldLabel(item.field) : item.text}`}
                        onClick={() => void save({ ...item, status: 'dismissed' } as ReviewItem)}
                      >
                        Dismiss
                      </button>
                    </span>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      {!afterMeeting && (
        <section className="frame" aria-labelledby="review-open">
          <div className="frame-head">
            <h2 className="section-label" id="review-open">
              Agreed, not done yet ({open.length})
            </h2>
            <span className="section-meta">Replies keep to these</span>
          </div>
          {open.length > 0 && (
            <ul className="frame-list" aria-label="Agreed, not done yet">
              {open.map((item) => (
                <li key={item.id}>
                  {editing === item.id ? (
                    editor(item)
                  ) : (
                    <div className="list-row list-row-static review-row">
                      <input
                        type="checkbox"
                        className="review-check"
                        aria-label={`Mark done: ${item.text}`}
                        checked={false}
                        onChange={() => void save({ ...item, status: 'done' })}
                      />
                      <span className="list-row-main">{describe(item)}</span>
                      <span className="row review-actions">
                        <button className="btn" aria-label={`Edit: ${item.text}`} onClick={() => startEdit(item)}>
                          Edit
                        </button>
                      </span>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
          <div className="review-add">
            <div className="field">
              <label className="field-label" htmlFor="add-owner">
                Who
              </label>
              <select id="add-owner" value={adding.owner} onChange={(e) => setAdding({ ...adding, owner: e.target.value as Commitment['owner'] })}>
                <option value="me">I will</option>
                <option value="client">Client will</option>
              </select>
            </div>
            <div className="field grow">
              <label className="field-label" htmlFor="add-text">
                Add a promise
              </label>
              <input
                id="add-text"
                type="text"
                value={adding.text}
                placeholder="Send the homepage mockup"
                onChange={(e) => setAdding({ ...adding, text: e.target.value })}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void add();
                }}
              />
            </div>
            <div className="field">
              <label className="field-label" htmlFor="add-due">
                By when
              </label>
              <input id="add-due" type="text" value={adding.due} placeholder="Friday" onChange={(e) => setAdding({ ...adding, due: e.target.value })} />
            </div>
            <button className="btn align-end" onClick={() => void add()} disabled={!adding.text.trim()}>
              <Icon name="plus" size={16} />
              Add
            </button>
          </div>
        </section>
      )}

      {!afterMeeting && done.length > 0 && (
        <details className="card">
          <summary>Done ({done.length})</summary>
          <ul className="done-list">
            {done.map((item) => (
              <li key={item.id}>
                <label>
                  <input type="checkbox" checked onChange={() => void save({ ...item, status: 'confirmed' })} />
                  {who(item)}: {item.text}
                </label>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
