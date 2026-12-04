import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { CALL_APP_NAMES, type DetectedCall } from '../../core/audio/calls';
import { buildQuickTypeUser } from '../../core/meeting/prompts';
import { saveReport } from '../../core/diagnostics/store';
import { SessionController } from '../lib/controller';
import { sarthi } from '../lib/bridge';
import { AnalyticsView } from '../ui/AnalyticsView';
import { AnswersView } from '../ui/AnswersView';
import { ClientsView } from '../ui/ClientsView';
import { DocumentsView } from '../ui/DocumentsView';
import { extractText } from '../lib/extract';
import { Icon, type IconName } from '../ui/icons';
import { PracticeView } from '../ui/PracticeView';
import { PreparationView } from '../ui/PreparationView';
import { ProjectsView } from '../ui/ProjectsView';
import { ConfirmProvider } from '../ui/ui';
import { HomeView } from './HomeView';
import { LiveScreen } from './LiveScreen';
import type { Services } from './services';
import { SettingsView } from './SettingsView';

export type View = 'home' | 'live' | 'preparation' | 'clients' | 'projects' | 'documents' | 'answers' | 'practice' | 'analytics' | 'settings';

const NAV: Array<{ group: string; items: Array<{ view: View; label: string; icon: IconName }> }> = [
  {
    group: 'Calls',
    items: [
      { view: 'home', label: 'Home', icon: 'grid' },
      { view: 'live', label: 'Live session', icon: 'radio' },
      { view: 'preparation', label: 'Meeting Preparation', icon: 'calendar' },
    ],
  },
  {
    group: 'Memory',
    items: [
      { view: 'clients', label: 'Clients', icon: 'users' },
      { view: 'projects', label: 'Projects', icon: 'code' },
      { view: 'documents', label: 'Documents', icon: 'fileText' },
      { view: 'answers', label: 'Answers', icon: 'message' },
      { view: 'practice', label: 'Practice', icon: 'book' },
      { view: 'analytics', label: 'Analytics', icon: 'chart' },
    ],
  },
  { group: 'App', items: [{ view: 'settings', label: 'Settings', icon: 'settings' }] },
];

export function App({ services }: { services: Services }) {
  const [view, setView] = useState<View>('home');
  const controller = useMemo(
    () => new SessionController(services.deps, { save: (id, report) => saveReport(services.kv, id, report) }),
    [services],
  );
  const live = useSyncExternalStore(
    (fn) => controller.subscribe(fn),
    () => controller.get(),
  );
  const isLive = live.session?.phase === 'live' || live.session?.phase === 'ending';

  // The copilot window and the global shortcuts drive the same session.
  useEffect(() => {
    const api = sarthi();
    const offAction = api.copilot.onAction((action) => {
      if (action.type === 'suggestNow') void controller.suggestNow();
      else if (action.type === 'refine') controller.refine(action.kind);
      else if (action.type === 'setStyle') controller.setStyle(action.style);
      else if (action.type === 'keepListening') controller.keepListening();
      else if (action.type === 'askScreen') controller.askScreen(String(action.image), String(action.question));
      else if (action.type === 'dismissScreen') controller.dismissScreen();
      else if (action.type === 'setHindi') controller.setHindi(action.on === true);
      else if (action.type === 'quickType') controller.quickType(action.text);
      else if (action.type === 'reconnectCall') controller.reconnectCall();
      else if (action.type === 'pinSuggestion') controller.pin();
      else if (action.type === 'unpinSuggestion') controller.unpin();
      else if (action.type === 'useSuggestion') controller.markUsed();
      else if (action.type === 'dismissSuggestion') controller.dismissSuggestion();
      else if (action.type === 'showSuggestion') controller.showSuggestion(String(action.id));
      else if (action.type === 'answerSkipped') controller.answerSkipped();
      else if (action.type === 'readAloud') controller.readAloud(String(action.text));
      else if (action.type === 'stopReading') controller.stopReading();
      else if (action.type === 'voiceStart') void controller.voiceStart(action.mode, action.target);
      else if (action.type === 'voiceStop') void controller.voiceStop();
      else if (action.type === 'voiceCancel') controller.voiceCancel();
      else if (action.type === 'voiceRetry') controller.voiceRetry();
      else if (action.type === 'end') void controller.end();
      else if (action.type === 'dismissError') controller.dismissError();
    });
    const offShortcut = api.onShortcut((shortcut) => {
      if (shortcut === 'suggest') void controller.suggestNow();
    });
    controller.publishToCopilot();
    return () => {
      offAction();
      offShortcut();
    };
  }, [controller]);

  // Call detection: a call starting offers a session; a call ending asks to end it.
  const [call, setCall] = useState<DetectedCall | null>(null);
  const isLiveRef = useRef(isLive);
  isLiveRef.current = isLive;
  useEffect(() => {
    const api = sarthi();
    let previous: DetectedCall | null = null;
    const off = api.calls.onState((next) => {
      setCall(next);
      controller.callChanged(next, previous?.app);
      if (next && !previous && !isLiveRef.current) {
        api.calls.notify(`${CALL_APP_NAMES[next.app]} call started`, 'Open SARTHI and press Start listening to get replies.');
      }
      previous = next;
    });
    void services.deps.getSettings().then((s) => api.calls.watch(s.detectCalls));
    return off;
  }, [controller, services]);

  const listMeetings = useCallback(async () => (await services.deps.db.exportAll()).meetings, [services]);
  const listClients = useCallback(() => services.deps.db.listClients(), [services]);

  /** Translate and polish a prepared answer, outside any session. */
  const translate = useCallback(
    async (text: string) => {
      let english = '';
      await services.deps.run(
        'live',
        {
          system: 'I am a professional preparing answers for calls with my clients. English is my second language.',
          user: buildQuickTypeUser([], '', text),
          maxTokens: 1024,
        },
        await services.deps.getSettings(),
        { onDelta: (t) => (english += t), onProvider: () => {} },
      );
      return english;
    },
    [services],
  );

  return (
    <ConfirmProvider>
      <div className="shell">
        <aside className="sidebar" aria-label="SARTHI.AI">
          <div className="logo">
            <span className="logo-mark">
              <Icon name="headphones" size={18} />
            </span>
            <span>
              <span className="logo-name">SARTHI.AI</span>
              <span className="logo-sub">Your call copilot</span>
            </span>
          </div>
          <nav aria-label="Sections">
            {NAV.map((group) => (
              <div className="nav-group" key={group.group}>
                <span className="nav-label">{group.group}</span>
                {group.items.map((item) => (
                  <button
                    key={item.view}
                    className="nav-item"
                    aria-current={view === item.view ? 'page' : undefined}
                    onClick={() => setView(item.view)}
                  >
                    <Icon name={item.icon} size={18} />
                    <span className="grow">{item.label}</span>
                    {item.view === 'live' && isLive && <span className="live-dot" aria-label="Live" />}
                  </button>
                ))}
              </div>
            ))}
          </nav>
          <div className="side-card">
            <strong>Copilot</strong>
            <p className="field-help">
              Floating replies over any app. <kbd>⌘⇧Space</kbd> shows or hides it.
            </p>
            <button className="btn" onClick={() => sarthi().copilot.toggle()}>
              <Icon name="externalLink" size={16} />
              Show or hide copilot
            </button>
          </div>
        </aside>

        <div className="content">
          <div className="drag-strip" aria-hidden="true" />
          {view === 'home' && (
            <main>
              <HomeView
                call={isLive ? null : call}
                services={services}
                controller={controller}
                live={live}
                onNavigate={setView}
              />
            </main>
          )}
          {view === 'live' && (
            <main>
              <LiveScreen controller={controller} live={live} onNavigate={setView} deps={services.deps} />
            </main>
          )}
          {view === 'preparation' && (
            <main>
              <PreparationView deps={services.deps} />
            </main>
          )}
          {view === 'clients' && (
            <main>
              <ClientsView deps={services.deps} onStartMeeting={() => setView('home')} />
            </main>
          )}
          {view === 'projects' && (
            <main>
              <ProjectsView db={services.deps.db} api={sarthi()} />
            </main>
          )}
          {view === 'documents' && (
            <main>
              <DocumentsView db={services.deps.db} now={services.deps.now} extract={extractText} />
            </main>
          )}
          {view === 'answers' && (
            <main>
              <AnswersView kv={services.kv} translate={translate} />
            </main>
          )}
          {view === 'practice' && (
            <main>
              <PracticeView listMeetings={listMeetings} listClients={listClients} onStartMeeting={() => setView('home')} />
            </main>
          )}
          {view === 'analytics' && (
            <main>
              <AnalyticsView db={services.deps.db} now={services.deps.now} />
            </main>
          )}
          {view === 'settings' && (
            <main>
              <SettingsView services={services} controller={controller} />
            </main>
          )}
        </div>
      </div>
    </ConfirmProvider>
  );
}
