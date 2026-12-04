export type ProviderId = 'claude' | 'openai' | 'gemini' | 'nvidia';
/** live: replies during the call. summary: after it. screen: questions about a screenshot (needs a model that reads images). */
export type Job = 'live' | 'summary' | 'screen';

export interface JobChoice {
  provider: ProviderId;
  model: string;
}

/** How the replies should sound. "natural" is how SARTHI always wrote. */
export type ReplyStyle =
  | 'natural'
  | 'professional'
  | 'friendly'
  | 'technical'
  | 'business'
  | 'sales'
  | 'short'
  | 'detailed'
  | 'safe';

export interface Settings {
  /** The default style for replies; the copilot can change it for one session. */
  replyStyle: ReplyStyle;
  /** The owner's own rules for every reply ("Never promise a date without checking"). */
  customInstructions: string;
  keys: Record<ProviderId, string>;
  live: JobChoice;
  summary: JobChoice;
  /** Questions about a screenshot the owner chose to share. */
  screen: JobChoice;
  fallbackOrder: ProviderId[];
  /** How long a speaker must be silent before their sentence counts as finished. */
  pauseMs: number;
  /** The owner's display name in Meet. "You" is always treated as the owner. */
  myMeetName: string;
  /** "questions": skip small talk. "everything": suggest replies for every client remark. */
  replyTo: 'questions' | 'everything';
  /** One client (a question is almost always for me) or a group call (answer only clear signals). Missing = one. */
  meetingMode?: 'one' | 'group';
  /** The owner's own Google OAuth client ID, for Drive and Calendar. Empty = not used. */
  googleClientId: string;
  /** Also transcribe the owner's microphone (shown as Me). */
  listenToMic: boolean;
  /** Notice when a Zoom, Meet, Teams or Webex call starts or ends, and offer to start or end the session. */
  detectCalls: boolean;
  /** Show the meaning of the client's words in simple Hindi, next to the replies. */
  clientInHindi: boolean;
  /**
   * The Mac reads a reply aloud: 'off', 'button' (only when the owner presses
   * the speaker button), or 'auto' (the Short reply as soon as it is written).
   */
  readAloud: ReadAloudMode;
  readAloudSpeed: ReadAloudSpeed;
  /** How long SARTHI waits for the client to finish a thought before it suggests a reply. */
  replyTiming: ReplyTiming;
}

import type { ReplyTiming } from '../meeting/turnGate';
export type { ReplyTiming };
export type ReadAloudMode = 'off' | 'button' | 'auto';
export type ReadAloudSpeed = 'slow' | 'normal' | 'fast';

export interface Profile {
  text: string;
}

export interface Client {
  id: string;
  name: string;
  notes: string;
  /** Past meeting notes pasted in by the owner (for example Gemini notes). */
  importedNotes: string;
  meetCodes: string[];
  createdAt: number;
  /** Google Drive documents already added to importedNotes. */
  importedDocIds?: string[];
  /** Key facts about the client's project, kept by the owner (and from confirmed meeting proposals). */
  profile?: ClientProfile;
  /**
   * How this client speaks on calls. 'hinglish' (experimental) transcribes
   * the call with the multilingual model: English words in Roman letters,
   * Hindi words in Devanagari, nothing translated. Missing = English.
   */
  speech?: 'english' | 'hinglish';
}

export type ProfileField = 'company' | 'contact' | 'project' | 'goals' | 'stack' | 'budget' | 'timeline';
export type ClientProfile = Partial<Record<ProfileField, string>>;

/**
 * Something SARTHI noticed in a meeting. It starts as "proposed" and only
 * counts (is used in replies, or changes the client's facts) once the owner
 * confirms it.
 */
interface ReviewBase {
  id: string;
  clientId: string;
  /** The meeting it came from ('' when the owner added it by hand). */
  meetingId: string;
  createdAt: number;
}

export interface Commitment extends ReviewBase {
  kind: 'commitment';
  /** Who promised: the owner ("me") or the client. */
  owner: 'me' | 'client';
  text: string;
  /** As said in the call ("Friday", "next week"); '' when no date was given. */
  due: string;
  status: 'proposed' | 'confirmed' | 'done' | 'dismissed';
}

export interface FactProposal extends ReviewBase {
  kind: 'fact';
  field: ProfileField;
  value: string;
  status: 'proposed' | 'confirmed' | 'dismissed';
}

export type ReviewItem = Commitment | FactProposal;

/** A document the owner added to the knowledge base. */
export interface KnowledgeDoc {
  id: string;
  /** The file name, shown to the owner and given to the AI as the source. */
  name: string;
  kind: 'pdf' | 'word' | 'text';
  /** The client it belongs to, or '' when it is for every client. */
  clientId: string;
  addedAt: number;
  chars: number;
  passages: number;
}

/** One passage of a document, the unit that is searched and sent with a reply. */
export interface KnowledgeChunk {
  id: string;
  docId: string;
  /** Copied from the document, so one client's passages are found without reading the others. */
  clientId: string;
  docName: string;
  index: number;
  text: string;
}

export interface TranscriptLine {
  speaker: string;
  text: string;
  at: number;
  own: boolean;
}

export interface Meeting {
  id: string;
  clientId: string;
  meetCode: string;
  startedAt: number;
  /** null while the meeting is running or if it never finished saving. */
  endedAt: number | null;
  transcript: TranscriptLine[];
  summary: string | null;
  /** Short English sentences from this meeting worth practising. */
  practice?: string[];
  /** The follow-up email draft, as written or edited by the owner. Never sent by SARTHI. */
  followUp?: { subject: string; body: string };
  /**
   * Running notes of the meeting so far, one per stretch of about 15
   * minutes, written in the background while the meeting runs. They give
   * live replies a memory of the whole meeting. Optional: older meetings have none.
   */
  segments?: MeetingSegment[];
}

/** Notes for one stretch of a meeting (transcript lines `from` to `to`, end exclusive). */
export interface MeetingSegment {
  id: string;
  from: number;
  to: number;
  /** Times of the first and last line in the stretch. */
  startedAt: number;
  endedAt: number;
  /** null until written. */
  notes: string | null;
  status: 'pending' | 'done' | 'failed';
  /** Failed tries so far. */
  attempts: number;
  /** Not tried again before this time (after a failure). */
  retryAt?: number;
}

export interface CaptionEvent {
  blockId: string;
  speaker: string;
  text: string;
  at: number;
}

export interface Suggestions {
  short?: string;
  detailed?: string;
  safe?: string;
  /** What the client said, in simple Hindi (only when Hindi meaning is on). */
  hindi?: string;
}

/** What the owner is sharing in Meet. "browser" means a single tab. */
export type ShareSurface = 'monitor' | 'window' | 'browser' | 'unknown';

/** Messages the content script sends to the panel over the "captions" port. */
export type ContentMessage =
  | { type: 'status'; inCall: boolean; captionsFound: boolean; meetCode: string | null; sharing: ShareSurface | null }
  | { type: 'captions'; events: CaptionEvent[] }
  | { type: 'call-ended' }
  | { type: 'markup'; html: string };

/** Messages the panel sends to the content script. */
export type PanelMessage = { type: 'get-markup' };

export const PROVIDER_IDS: ProviderId[] = ['claude', 'openai', 'gemini', 'nvidia'];

export const PROVIDER_NAMES: Record<ProviderId, string> = {
  claude: 'Claude',
  openai: 'OpenAI',
  gemini: 'Gemini',
  nvidia: 'NVIDIA',
};
