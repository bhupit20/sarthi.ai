import { CALL_QUIET_HELP, CALL_STOPPED_HELP, MIC_STOPPED_HELP, type EngineStatus } from '../audio/engine';
import { sarthi } from '../lib/bridge';
import { Banner } from './ui';

type ChipState = 'on' | 'wait' | 'error' | 'off';

function Chip({ label, state, text }: { label: string; state: ChipState; text: string }) {
  return (
    <span className={`chip chip-${state}`} role="status">
      <span className="chip-dot" aria-hidden="true" />
      {label}: {text}
    </span>
  );
}

const STREAM: Record<EngineStatus['call'], { state: ChipState; text: string }> = {
  off: { state: 'off', text: 'off' },
  starting: { state: 'wait', text: 'starting' },
  on: { state: 'on', text: 'listening' },
  error: { state: 'error', text: 'not allowed' },
};

/** What SARTHI can hear right now, with a way to fix it. */
export interface QuietPrompt {
  /** Nobody has spoken for a while. */
  quiet: boolean;
  /** The call app's meeting ended ("Zoom"); asked before the quiet question. */
  callEnded?: string;
  onEnd(): void;
  onKeep(): void;
  /** Connect the call audio again. */
  onReconnect?(): void;
}

export function ListeningStatus({
  engine,
  compact = false,
  quiet,
  noFallback,
}: {
  engine: EngineStatus;
  compact?: boolean;
  quiet?: QuietPrompt;
  /** Only one AI provider has a key: the warning to show. */
  noFallback?: string;
}) {
  const model = engine.model;
  const modelText =
    model.state === 'ready'
      ? 'ready'
      : model.restarting
        ? 'restarting'
        : model.state === 'loading'
        ? model.progress > 0 && model.progress < 1
          ? `downloading ${Math.round(model.progress * 100)}%`
          : 'loading'
        : model.state === 'error'
          ? 'failed'
          : 'not loaded';
  const modelState: ChipState = model.state === 'ready' ? 'on' : model.state === 'error' ? 'error' : model.state === 'loading' ? 'wait' : 'off';
  return (
    <div className="stack">
      <div className="chips">
        <Chip
          label="Call"
          state={engine.callError === CALL_STOPPED_HELP ? 'wait' : STREAM[engine.call].state}
          text={engine.callError === CALL_STOPPED_HELP ? 'reconnecting' : STREAM[engine.call].text}
        />
        <Chip
          label="Mic"
          state={engine.micError === MIC_STOPPED_HELP ? 'wait' : STREAM[engine.mic].state}
          text={engine.micError === MIC_STOPPED_HELP ? 'reconnecting' : STREAM[engine.mic].text}
        />
        {!compact && <Chip label="Speech model" state={modelState} text={modelText} />}
        {compact && noFallback && (
          <span className="chip chip-wait" role="status" title={noFallback}>
            <span className="chip-dot" aria-hidden="true" />
            AI: no backup
          </span>
        )}
      </div>
      {!compact && noFallback && <Banner kind="info">{noFallback}</Banner>}
      {quiet?.callEnded ? (
        <div className="banner banner-info quiet-prompt" role="status">
          <span>Your {quiet.callEnded} call has ended. End and save the session? If nobody speaks, SARTHI does it on its own in a few minutes.</span>
          <span className="row">
            <button className="btn btn-primary" onClick={quiet.onEnd}>
              End meeting
            </button>
            <button className="btn" onClick={quiet.onKeep}>
              Still on the call
            </button>
          </span>
        </div>
      ) : null}
      {quiet?.quiet && !quiet.callEnded && (
        <Banner kind="info">
          <span>No one has spoken for 2 minutes. Has the call ended? SARTHI ends and saves the session after 10 quiet minutes.</span>
          <span className="row">
            <button className="btn btn-primary" onClick={quiet.onEnd}>
              End meeting
            </button>
            <button className="btn" onClick={quiet.onKeep}>
              Still on the call
            </button>
          </span>
        </Banner>
      )}
      {engine.callError && (
        <Banner kind={engine.callError === CALL_STOPPED_HELP || engine.callError === CALL_QUIET_HELP ? 'info' : 'warning'}>
          <span>{engine.callError}</span>
          <span className="row">
            {engine.callError === CALL_STOPPED_HELP || engine.callError === CALL_QUIET_HELP ? (
              quiet?.onReconnect && (
                <button className="btn" onClick={quiet.onReconnect}>
                  Reconnect call audio
                </button>
              )
            ) : (
              <button className="btn" onClick={() => sarthi().permissions.openSettings('screen')}>
                Open System Settings
              </button>
            )}
          </span>
        </Banner>
      )}
      {engine.micError && (
        <Banner kind={engine.micError === MIC_STOPPED_HELP ? 'info' : 'warning'}>
          <span>{engine.micError}</span>
          {engine.micError !== MIC_STOPPED_HELP && (
            <span className="row">
              <button className="btn" onClick={() => sarthi().permissions.openSettings('microphone')}>
                Open System Settings
              </button>
            </span>
          )}
        </Banner>
      )}
      {model.state === 'error' && (
        <Banner kind="error">
          The speech model could not be loaded: {model.error}. Check the internet connection for the first download, then
          start again.
        </Banner>
      )}
    </div>
  );
}
