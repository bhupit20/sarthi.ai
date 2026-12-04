import { sarthi } from '../lib/bridge';
import type { LiveSnapshot, SessionController } from '../lib/controller';
import type { SessionDeps } from '../../core/meeting/session';
import { FollowUpEmail } from '../ui/FollowUpEmail';
import { SummaryView } from '../ui/SummaryView';
import { CoachingCard } from '../ui/CoachingCard';
import { ReviewList } from '../ui/ReviewList';
import { formatDate } from '../ui/format';
import { Icon } from '../ui/icons';
import { ListeningStatus } from '../ui/ListeningStatus';
import { LiveView } from '../ui/LiveView';
import { Banner, EmptyState, PageHead } from '../ui/ui';
import type { View } from './App';

export function LiveScreen({
  controller,
  live,
  onNavigate,
  deps,
}: {
  controller: SessionController;
  live: LiveSnapshot;
  onNavigate(view: View): void;
  /** For reviewing what SARTHI noted, and the follow-up email, once the session is saved. */
  deps?: SessionDeps;
}) {
  const state = live.session;

  if (!state) {
    return (
      <div className="column">
        <PageHead title="Live session" />
        <div className="card">
          <EmptyState
            icon="radio"
            title="No session running"
            action={
              <button className="btn btn-primary" onClick={() => onNavigate('home')}>
                Start a session
              </button>
            }
          >
            Start a session from Home before your call. Replies then appear here and in the floating copilot.
          </EmptyState>
        </div>
      </div>
    );
  }

  if (state.phase === 'ended') {
    return (
      <div className="column">
        <PageHead
          title="Session saved"
          description={state.meeting ? `${live.clientName} · ${state.lineCount} lines · ${formatDate(state.meeting.startedAt)}` : undefined}
        />
        {state.error && <Banner kind={state.errorKind === 'ai' ? 'info' : 'error'}>{state.error}</Banner>}
        <section className="card">
          <h2 className="section-label">Summary</h2>
          {state.meeting?.summary ? (
            <SummaryView text={state.meeting.summary} />
          ) : state.summarising ? (
            <p className="muted" role="status">
              The meeting is saved. Writing the notes now; this can take a minute. You can start a new session without waiting.
            </p>
          ) : (
            !state.error && <p className="muted">Nothing was said, so there is no summary.</p>
          )}
        </section>
        {deps && state.meeting?.summary && (
          <ReviewList db={deps.db} clientId={state.meeting.clientId} meetingId={state.meeting.id} now={deps.now} />
        )}
        {deps && state.meeting && state.meeting.transcript.length > 0 && <FollowUpEmail deps={deps} meeting={state.meeting} />}
        {state.meeting && state.meeting.transcript.length > 0 && <CoachingCard transcript={state.meeting.transcript} />}
        {state.meeting?.practice && state.meeting.practice.length > 0 && (
          <section className="card">
            <h2 className="section-label">Phrases to practise</h2>
            <ul className="practice">
              {state.meeting.practice.map((phrase, i) => (
                <li key={i}>{phrase}</li>
              ))}
            </ul>
          </section>
        )}
        <button
          className="btn btn-primary align-start"
          onClick={() => {
            controller.clear();
            onNavigate('home');
          }}
        >
          Done
        </button>
      </div>
    );
  }

  return (
    <div className="column">
      <div className="live-head">
        <PageHead title={`Live with ${live.clientName || 'your client'}`} />
        <button className="btn" onClick={() => sarthi().copilot.show()}>
          <Icon name="externalLink" size={16} />
          Show copilot
        </button>
      </div>
      {state.phase === 'ending' && <Banner kind="info">Saving the session and writing the summary…</Banner>}
      <LiveView
        state={state}
        status={
          <ListeningStatus
            engine={live.engine}
            noFallback={live.noFallback}
            quiet={{ quiet: live.quiet === true, callEnded: live.callEnded, onEnd: () => void controller.end(), onKeep: () => controller.keepListening(), onReconnect: () => controller.reconnectCall() }}
          />
        }
        actions={{
          suggestNow: () => void controller.suggestNow(),
          refine: (kind) => controller.refine(kind),
          setStyle: (style) => controller.setStyle(style),
          askScreen: (image, question) => controller.askScreen(image, question),
          dismissScreen: () => controller.dismissScreen(),
          setHindi: (on) => controller.setHindi(on),
          quickType: (text) => controller.quickType(text),
          end: () => void controller.end(),
          copy: (text) => void navigator.clipboard?.writeText(text),
          dismissError: () => controller.dismissError(),
          pinSuggestion: () => controller.pin(),
          unpinSuggestion: () => controller.unpin(),
          useSuggestion: () => controller.markUsed(),
          dismissSuggestion: () => controller.dismissSuggestion(),
          showSuggestion: (id) => controller.showSuggestion(id),
          answerSkipped: () => controller.answerSkipped(),
          readAloud: (text) => controller.readAloud(text),
          stopReading: () => controller.stopReading(),
          voiceStart: (mode, target) => void controller.voiceStart(mode, target),
          voiceStop: () => void controller.voiceStop(),
          voiceCancel: () => controller.voiceCancel(),
          voiceRetry: () => controller.voiceRetry(),
        }}
        voiceModel={live.voiceModel}
        voiceSince={live.voiceSince}
        speech={{ mode: live.readAloud ?? 'off', speaking: live.speaking ?? '' }}
      />
    </div>
  );
}
