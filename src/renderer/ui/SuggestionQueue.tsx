import { hasReplies, type CardStatus, type SuggestionCard } from '../../core/meeting/cards';
import type { SessionState } from '../../core/meeting/session';
import { Icon } from './icons';
import { CopyButton } from './ui';

export interface QueueActions {
  pinSuggestion?(): void;
  unpinSuggestion?(): void;
  useSuggestion?(): void;
  dismissSuggestion?(): void;
  showSuggestion?(id: string): void;
  copy(text: string): void;
}

const STATUS_LABEL: Partial<Record<CardStatus, string>> = {
  used: 'Used',
  dismissed: 'Dismissed',
  missed: 'Missed',
  ready: 'Earlier',
};

/** A question as one short line. */
function snippet(text: string, max = 70): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean.length > max ? `${clean.slice(0, max - 1).trimEnd()}…` : clean;
}

function cardState(card: SuggestionCard): string {
  if (card.error) return 'Could not be written';
  if (card.suggesting || !hasReplies(card.suggestions)) return 'Writing…';
  return 'Ready';
}

/**
 * What goes with the answer on screen: Pin, Used and Dismiss, a pinned
 * answer, the questions waiting behind this one, and earlier answers. The
 * answer on screen is never replaced behind the owner's back.
 */
export function SuggestionQueue({ state, actions }: { state: SessionState; actions: QueueActions }) {
  if (!actions.showSuggestion) return null;
  const shown = hasReplies(state.suggestions);
  const pinned = state.pinned;
  const pinnedText = pinned ? (pinned.suggestions.short ?? pinned.suggestions.detailed ?? pinned.suggestions.safe ?? '') : '';
  return (
    <div className="queue">
      {pinned && (
        <section className="pinned" aria-label="Pinned answer">
          <div className="reply-head">
            <span className="reply-label">
              <Icon name="pin" size={14} /> Pinned
            </span>
            {pinnedText && <CopyButton text={pinnedText} label="Copy the pinned answer" onCopy={actions.copy} />}
            <button className="btn btn-icon" aria-label="Unpin" data-tip="Unpin" onClick={() => actions.unpinSuggestion?.()}>
              <Icon name="x" size={16} />
            </button>
          </div>
          <p className="reply-text">{pinnedText || 'Writing…'}</p>
          <p className="queue-question">For: “{snippet(pinned.question)}”</p>
        </section>
      )}

      {shown && (
        <div className="queue-actions" role="group" aria-label="This answer">
          <button className="btn" onClick={() => actions.pinSuggestion?.()}>
            <Icon name="pin" size={16} />
            Pin
          </button>
          <button className="btn" onClick={() => actions.useSuggestion?.()}>
            <Icon name="check" size={16} />
            Used
          </button>
          <button className="btn" onClick={() => actions.dismissSuggestion?.()}>
            <Icon name="x" size={16} />
            Dismiss
          </button>
          {state.history.length > 0 && (
            <button className="btn" aria-label="Previous answer" data-tip="The answer before this one" onClick={() => actions.showSuggestion?.(state.history[0]!.id)}>
              ‹ Previous
            </button>
          )}
          {state.pending.length > 0 && (
            <button className="btn" aria-label="Next question" data-tip="The next waiting question" onClick={() => actions.showSuggestion?.(state.pending[0]!.id)}>
              Next ›
            </button>
          )}
        </div>
      )}

      {state.pending.length > 0 && (
        <section className="waiting" aria-label="Questions waiting">
          <p className="waiting-title" role="status">
            {state.pending.length === 1 ? '1 new question is waiting' : `${state.pending.length} new questions are waiting`}
          </p>
          <ul>
            {state.pending.map((card) => (
              <li key={card.id} className="waiting-row">
                <span className="waiting-question">“{snippet(card.question)}”</span>
                <span className="waiting-state">{cardState(card)}</span>
                <button className="btn" onClick={() => actions.showSuggestion?.(card.id)}>
                  Show
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {state.history.length > 0 && (
        <details className="earlier">
          <summary>Earlier answers ({state.history.length})</summary>
          <ul>
            {state.history.slice(0, 8).map((card) => (
              <li key={card.id} className="waiting-row">
                <span className="waiting-question">“{snippet(card.question)}”</span>
                <span className="waiting-state">{STATUS_LABEL[card.status] ?? ''}</span>
                <button className="btn" onClick={() => actions.showSuggestion?.(card.id)}>
                  Show again
                </button>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
