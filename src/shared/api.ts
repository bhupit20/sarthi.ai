import type { RefineKind } from '../core/meeting/prompts';
import type { DetectedCall } from '../core/audio/calls';
import type { AiStatus } from '../core/ai/types';
import type { VoiceMode, VoiceTarget } from '../core/meeting/voice';
import type { ExcludeRules } from '../core/project/files';
import type { IncomingFile } from '../core/project/indexer';
import type { Job, ProviderId, ReplyStyle, Settings } from '../core/shared/types';
import type { WireError } from './wire';

/** A streamed AI answer, sent from the main process to the window that asked. */
export interface AiEvent {
  id: string;
  type: 'provider' | 'delta' | 'done' | 'error' | 'status';
  provider?: ProviderId;
  text?: string;
  error?: WireError;
  /** A retry, a switch to another provider, or a recovery (type 'status'). */
  status?: AiStatus;
}

export interface AiRequest {
  system: string;
  user: string;
  maxTokens: number;
  /** Screenshots the owner chose to send, as JPEG data URLs. */
  images?: string[];
}

/** Settings without keys: keys never leave the main process. */
export type PublicSettings = Omit<Settings, 'keys'>;

export type CopilotAction =
  | { type: 'suggestNow' }
  | { type: 'refine'; kind: RefineKind }
  | { type: 'setStyle'; style: ReplyStyle }
  | { type: 'keepListening' }
  | { type: 'askScreen'; image: string; question: string }
  | { type: 'dismissScreen' }
  | { type: 'setHindi'; on: boolean }
  | { type: 'quickType'; text: string }
  | { type: 'reconnectCall' }
  | { type: 'pinSuggestion' }
  | { type: 'unpinSuggestion' }
  | { type: 'useSuggestion' }
  | { type: 'dismissSuggestion' }
  | { type: 'showSuggestion'; id: string }
  | { type: 'answerSkipped' }
  | { type: 'readAloud'; text: string }
  | { type: 'voiceStart'; mode: VoiceMode; target: VoiceTarget }
  | { type: 'voiceStop' }
  | { type: 'voiceCancel' }
  | { type: 'voiceRetry' }
  | { type: 'stopReading' }
  | { type: 'end' }
  | { type: 'dismissError' }
  | { type: 'openDashboard' };

export type Shortcut = 'suggest' | 'toggleCopilot';

export interface PermissionStatus {
  /** 'granted' | 'denied' | 'not-determined' | 'restricted' | 'unknown' */
  microphone: string;
  /** Screen & system audio recording, needed to hear the call. */
  screen: string;
}

/** What the preload script exposes to the windows as `window.sarthi`. */
export interface SarthiApi {
  platform: string;
  version: string;
  keys: {
    status(): Promise<Record<ProviderId, boolean>>;
    set(provider: ProviderId, key: string): Promise<WireError | null>;
  };
  ai: {
    start(id: string, job: Job, request: AiRequest, settings: PublicSettings): void;
    cancel(id: string): void;
    /** Open the connection to the provider that will answer next. */
    warm(job: Job, settings: PublicSettings): void;
    onEvent(listener: (event: AiEvent) => void): () => void;
    /** With `withImage`, also checks that the model can read a picture. */
    test(provider: ProviderId, model: string, withImage?: boolean): Promise<WireError | null>;
    models(provider: ProviderId): Promise<{ models?: string[]; error?: WireError }>;
  };
  calls: {
    /** Switch call detection on or off (window titles and app names, read on this Mac). */
    watch(enabled: boolean): void;
    /** A call started (app and Meet code) or ended (null). */
    onState(listener: (call: DetectedCall | null) => void): () => void;
    /** A Mac notification; clicking it shows the dashboard. */
    notify(title: string, body: string): void;
  };
  projects: {
    /** The macOS folder picker; the chosen folder may then be read. */
    pickFolder(): Promise<{ path: string } | null>;
    pickZip(): Promise<{ path: string; name: string } | null>;
    /** Read a source; files arrive through onBatch with the same job id. Only reads. */
    read(
      jobId: string,
      source: { kind: 'folder' | 'zip'; path: string } | { kind: 'github'; repo: string; branch: string },
      rules: ExcludeRules,
    ): Promise<{ summary?: { files: number; skipped: Record<string, number> }; error?: string }>;
    onBatch(listener: (batch: { jobId: string; files: IncomingFile[] }) => void): () => void;
    cancel(jobId: string): void;
  };
  github: {
    status(): Promise<{ connected: boolean; login?: string; error?: string }>;
    /** Checks the token with GitHub, then stores it encrypted. '' disconnects. */
    setToken(token: string): Promise<{ connected?: boolean; login?: string; error?: string }>;
    repos(): Promise<{ repos?: Array<{ fullName: string; private: boolean; defaultBranch: string }>; error?: string }>;
    branches(repo: string): Promise<{ branches?: string[]; error?: string }>;
  };
  speech: {
    /** Read text aloud with the Mac's own voice (words per minute). A new text stops the one being read. */
    say(text: string, wordsPerMinute: number): void;
    stop(): void;
    /** The text being read, or '' when the voice stopped. */
    onState(listener: (state: { text: string }) => void): () => void;
  };
  mail: {
    /** Opens a new email in the Mac's mail app with this subject and body. It is not sent. */
    compose(subject: string, body: string): void;
  };
  screen: {
    /**
     * One screenshot of the display the mouse is on, taken only when the
     * owner asks. The copilot is hidden while it is taken. Nothing is saved.
     */
    capture(): Promise<{ image?: string; width?: number; height?: number; error?: string }>;
  };
  docs: {
    /** Word, RTF and similar files, read by the Mac's own converter. */
    extractText(name: string, data: ArrayBuffer): Promise<{ text?: string; error?: string }>;
  };
  copilot: {
    show(): void;
    hide(): void;
    toggle(): void;
    /** Dashboard → copilot: the latest session state. */
    publish(state: unknown): void;
    onState(listener: (state: unknown) => void): () => void;
    /** Copilot → dashboard: what the owner pressed. */
    act(action: CopilotAction): void;
    onAction(listener: (action: CopilotAction) => void): () => void;
  };
  permissions: {
    status(): Promise<PermissionStatus>;
    requestMicrophone(): Promise<boolean>;
    openSettings(kind: 'microphone' | 'screen'): void;
  };
  onShortcut(listener: (shortcut: Shortcut) => void): () => void;
  /** Only present in automated tests. */
  test?: { callAudioUrl?: string; voiceAudioUrl?: string; modelHost?: string };
}

export const CHANNELS = {
  keysStatus: 'keys:status',
  keysSet: 'keys:set',
  aiStart: 'ai:start',
  aiCancel: 'ai:cancel',
  aiWarm: 'ai:warm',
  aiEvent: 'ai:event',
  aiTest: 'ai:test',
  aiModels: 'ai:models',
  docsExtract: 'docs:extract',
  screenCapture: 'screen:capture',
  mailCompose: 'mail:compose',
  callsWatch: 'calls:watch',
  callsState: 'calls:state',
  callsNotify: 'calls:notify',
  projectsPickFolder: 'projects:pickFolder',
  projectsPickZip: 'projects:pickZip',
  projectsRead: 'projects:read',
  projectsBatch: 'projects:batch',
  projectsCancel: 'projects:cancel',
  githubStatus: 'github:status',
  githubSetToken: 'github:setToken',
  githubRepos: 'github:repos',
  githubBranches: 'github:branches',
  speechSay: 'speech:say',
  speechStop: 'speech:stop',
  speechState: 'speech:state',
  copilotShow: 'copilot:show',
  copilotHide: 'copilot:hide',
  copilotToggle: 'copilot:toggle',
  copilotPublish: 'copilot:publish',
  copilotState: 'copilot:state',
  copilotAct: 'copilot:act',
  copilotAction: 'copilot:action',
  permStatus: 'perm:status',
  permMic: 'perm:mic',
  permOpen: 'perm:open',
  shortcut: 'shortcut',
} as const;
