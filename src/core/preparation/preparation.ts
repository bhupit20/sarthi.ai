import type { runJob } from '../ai/run';
import { KnowledgeIndex, formatPassages, terms } from '../knowledge/search';
import { commitmentLines, fieldLabel, profileLines } from '../memory/review';
import type { StoredChunk, StoredSymbol } from '../project/indexer';
import { CodeIndex, formatEvidence } from '../project/search';
import type { Db } from '../storage/db';
import type { Client, KnowledgeChunk, Meeting, Profile, ReviewItem, Settings } from '../shared/types';

/**
 * Meeting Preparation: Alan briefs SARTHI before a call (by voice, in Hindi,
 * Hinglish or English, or by typing) and gets a preparation document for one
 * client and one project. This module is separate from the live meeting
 * pipeline on purpose: nothing here is imported by the session, the audio
 * engine or the copilot, and nothing here runs during a call.
 *
 * Isolation rule: context is built only from the selected client's own
 * records. Documents marked for every client (clientId '') are NOT used
 * here, and code is limited to the selected project when one is chosen.
 */

export type AgendaPriority = 'high' | 'normal' | 'low';

export interface AgendaItem {
  topic: string;
  priority: AgendaPriority;
  /** What Alan needs to explain about this topic. */
  explain: string;
  /** What needs the client's confirmation. */
  confirm: string;
}

export interface ExpectedQuestion {
  question: string;
  /** A suggested answer, built only on verified context where possible. */
  answer: string;
}

/** The generated document. Every list is kept apart on purpose: confirmed
 * facts, assumptions and AI recommendations are never mixed together. */
export interface PreparationDoc {
  purpose: string;
  objectives: string[];
  expectedOutcomes: string[];
  agenda: AgendaItem[];
  strategy: string[];
  expectedQuestions: ExpectedQuestion[];
  questionsToAsk: string[];
  risks: string[];
  /** Only facts from Alan's verified records for this client. */
  confirmedFacts: string[];
  /** Things the AI inferred or could not verify. */
  assumptions: string[];
  /** The AI's advice. Not decisions, not facts. */
  recommendations: string[];
  /** Commitments Alan should not make until requirements are verified. */
  avoidCommitting: string[];
}

export interface PreparationOutcome {
  meetingId: string;
  comparedAt: number;
  /** Agenda topics the meeting actually covered. */
  discussed: string[];
  /** Agenda topics with no sign in the meeting. */
  missed: string[];
  /**
   * Only what the meeting summary recorded under "Decided", plus review
   * items of that meeting that Alan himself confirmed. A suggestion from
   * this preparation is never listed as a decision.
   */
  decisions: string[];
  newRequirements: string[];
  pendingQuestions: string[];
  actionItems: string[];
}

export interface Preparation {
  id: string;
  clientId: string;
  /** '' when no project was chosen. */
  projectId: string;
  title: string;
  /** When the meeting is planned for, if Alan gave one. */
  scheduledAt: number | null;
  /** Alan's briefing, as transcribed and then edited by him. */
  briefing: string;
  /** The spoken language of the briefing, when it was recorded. */
  briefingLanguage: string;
  doc: PreparationDoc | null;
  /** The saved meeting this preparation was for, once Alan links it. */
  meetingId: string;
  outcome: PreparationOutcome | null;
  createdAt: number;
  updatedAt: number;
}

export const emptyDoc = (): PreparationDoc => ({
  purpose: '',
  objectives: [],
  expectedOutcomes: [],
  agenda: [],
  strategy: [],
  expectedQuestions: [],
  questionsToAsk: [],
  risks: [],
  confirmedFacts: [],
  assumptions: [],
  recommendations: [],
  avoidCommitting: [],
});

/* ------------------------------------------------------------------ */
/* Context: only this client's verified records, in Alan's own words.  */
/* ------------------------------------------------------------------ */

export interface PreparationContext {
  client: Client;
  projectName: string;
  /** Ready to put in the prompt: labelled sections of verified context. */
  text: string;
  /** The same confirmed facts as a list, for the document's fact section. */
  confirmedFacts: string[];
  documentSources: string[];
  codeSources: string[];
}

export interface ContextData {
  client: Client;
  project: { id: string; name: string; description: string; frameworks: string[] } | null;
  profileText: string;
  /** Finished meetings of this client, newest first. Others are dropped. */
  pastMeetings: Meeting[];
  review: ReviewItem[];
  /** Passages as passagesFor returns them; shared ones are dropped here. */
  passages: KnowledgeChunk[];
  code: { chunks: StoredChunk[]; symbols: StoredSymbol[] };
}

const MAX_PAST_MEETINGS = 5;
const MAX_SUMMARY_CHARS = 5000;

export function buildContext(data: ContextData, briefing: string): PreparationContext {
  const { client } = data;
  // Defensive filtering: even if a caller passes mixed data, another
  // client's records can never reach a preparation.
  const meetings = data.pastMeetings
    .filter((m) => m.clientId === client.id && m.endedAt !== null && m.summary?.trim())
    .slice(0, MAX_PAST_MEETINGS);
  const review = data.review.filter((i) => i.clientId === client.id);
  const ownPassages = data.passages.filter((p) => p.clientId === client.id);
  const projectId = data.project?.id ?? '';
  const chunks = data.code.chunks.filter((c) => c.clientId === client.id && (!projectId || c.projectId === projectId));
  const symbols = data.code.symbols.filter((s) => s.clientId === client.id && (!projectId || s.projectId === projectId));

  const facts: string[] = [];
  const profile = profileLines(client.profile);
  if (profile) facts.push(...profile.split('\n').map((l) => l.replace(/^-\s*/, '')));
  for (const item of review) {
    if (item.kind === 'fact' && item.status === 'confirmed') facts.push(`${fieldLabel(item.field)}: ${item.value}`);
  }
  const agreed = commitmentLines(review);
  if (agreed) facts.push(...agreed.split('\n').map((l) => l.replace(/^-\s*/, '')));
  const pending = review
    .filter((i) => i.status === 'proposed')
    .map((i) => (i.kind === 'commitment' ? `Promise (not confirmed): ${i.text}` : `Fact (not confirmed): ${fieldLabel(i.field)}: ${i.value}`));

  const docHits = new KnowledgeIndex(ownPassages).search(briefing, 3);
  const documents = formatPassages(docHits, 2000);
  const codeIndex = new CodeIndex(chunks, symbols);
  const codeHits = codeIndex.search(briefing, 4);
  const code = formatEvidence(codeHits, 2400);

  const summaries: string[] = [];
  let used = 0;
  for (const m of meetings) {
    const part = `### ${new Date(m.startedAt).toISOString().slice(0, 10)}\n${m.summary!.trim()}`;
    if (used + part.length > MAX_SUMMARY_CHARS) break;
    summaries.push(part);
    used += part.length;
  }

  const sections: string[] = [
    `## About Alan\n${data.profileText.trim() || '(nothing written yet)'}`,
    `## Client: ${client.name}`,
    ...(data.project
      ? [`## Project: ${data.project.name}${data.project.frameworks.length ? ` (${data.project.frameworks.join(', ')})` : ''}\n${data.project.description.trim() || '(no description)'}`]
      : []),
    `## Client notes\n${client.notes.trim() || '(nothing written yet)'}`,
    `## Confirmed facts and agreed promises (verified)\n${facts.length ? facts.map((f) => `- ${f}`).join('\n') : '(none recorded)'}`,
    ...(pending.length ? [`## Waiting for Alan's confirmation (NOT facts, do not rely on these)\n${pending.map((p) => `- ${p}`).join('\n')}`] : []),
    `## Previous meetings with this client\n${summaries.length ? summaries.join('\n\n') : '(no earlier meetings recorded)'}`,
    ...(documents ? [`## From this client's documents\n${documents}`] : []),
    ...(code ? [`## From this project's code (verified implementation)\n${code}`] : []),
  ];
  return {
    client,
    projectName: data.project?.name ?? '',
    text: sections.join('\n\n'),
    confirmedFacts: facts,
    documentSources: [...new Set(docHits.map((h) => h.passage.docName))],
    codeSources: [...new Set(codeHits.map((h) => `${h.chunk.path}:${h.chunk.startLine}`))],
  };
}

/** Reads everything a preparation may use, for one client and project only. */
export async function loadContextData(db: Db, clientId: string, projectId: string): Promise<ContextData> {
  const client = await db.getClient(clientId);
  if (!client) throw new Error('This client no longer exists.');
  const [meetings, review, passages, code, projects] = await Promise.all([
    db.listMeetings(clientId),
    db.listReview(clientId),
    db.passagesFor(clientId),
    db.codeFor(clientId),
    db.listProjects(clientId),
  ]);
  const project = projectId ? projects.find((p) => p.id === projectId && p.clientId === clientId) : undefined;
  return {
    client,
    project: project ? { id: project.id, name: project.name, description: project.description, frameworks: project.frameworks } : null,
    profileText: '',
    pastMeetings: meetings,
    review,
    passages,
    code,
  };
}

/* ------------------------------------------------------------------ */
/* The preparation prompt (dedicated; the summary prompt is separate).*/
/* ------------------------------------------------------------------ */

export const PREPARATION_HEADINGS = [
  'PURPOSE',
  'OBJECTIVES',
  'EXPECTED OUTCOMES',
  'AGENDA',
  'STRATEGY',
  'EXPECTED QUESTIONS',
  'QUESTIONS TO ASK',
  'RISKS AND DEPENDENCIES',
  'CONFIRMED FACTS',
  'ASSUMPTIONS',
  'RECOMMENDATIONS',
  'AVOID COMMITTING',
] as const;

export function buildPreparationPrompt(input: {
  briefing: string;
  scheduledAt: number | null;
  context: PreparationContext;
}): { system: string; user: string } {
  const system = `You are helping me prepare for a client meeting. I am Alan, a professional who works with clients in the US. English is my second language, so write the preparation in clear, professional English I can read quickly before the call.

Write the preparation in exactly these sections, in this order, each heading on its own line ending with a colon:
${PREPARATION_HEADINGS.join(':\n')}:

How to write each section:
- PURPOSE: one or two sentences: what this meeting is for.
- OBJECTIVES: a list, one point per line starting with "- ": what I want to achieve.
- EXPECTED OUTCOMES: a list: what should be decided or agreed by the end.
- AGENDA: a list, in the order I should raise the topics. One line per topic, in exactly this format:
  - [High] <topic> | Explain: <what I need to explain> | Confirm: <what needs the client's confirmation>
  Priority is High, Normal or Low. Use the briefing's order unless the context shows a better one.
- STRATEGY: a list: what to discuss first and why, which decisions to obtain, which topics need clarification before I commit to anything.
- EXPECTED QUESTIONS: a list of questions the client is likely to ask, one per line, in exactly this format:
  - Q: <question> | A: <a short suggested answer>
  Base the answers on the verified context below wherever it answers the question. If the context does not answer it, say in the answer that I should check first, and do not invent a fact.
- QUESTIONS TO ASK: a list covering functional requirements, technical requirements, workflow, reporting, timelines and approvals, as far as they fit this meeting.
- RISKS AND DEPENDENCIES: a list: unconfirmed requirements, technical dependencies, delivery risks and missing information.
- CONFIRMED FACTS: a list copied only from the verified context below (client facts, agreed promises, previous decisions, code evidence). Nothing else may go here.
- ASSUMPTIONS: a list of everything you inferred from the briefing or that is not verified. If you are not sure a thing is true, it belongs here, not in CONFIRMED FACTS.
- RECOMMENDATIONS: a list of your advice. This is advice only, not facts and not decisions.
- AVOID COMMITTING: a list of commitments I should not make in this meeting until the requirements are verified.

Rules:
- Keep every technical term, name, number and date from the briefing and the context exactly as written.
- Never invent a price, a date, a deadline or a feature. If a detail is missing, name it under RISKS AND DEPENDENCIES or ASSUMPTIONS.
- Information from other clients is never included: everything below belongs to this one client.
- No introduction and no closing remarks. Start with "PURPOSE:".

Verified context for this client (and this project, when one is named):
${input.context.text}`;
  const when = input.scheduledAt ? `\nMeeting time: ${new Date(input.scheduledAt).toLocaleString()}` : '';
  const user = `My briefing for this meeting, in my own words. I may have spoken it in Hindi, Hinglish or English; speech recognition may have made small mistakes, and Hindi may already have been turned into English:${when}

"${input.briefing.trim()}"

Write the meeting preparation now, in the format described.`;
  return { system, user };
}

/* ------------------------------------------------------------------ */
/* Reading the AI's answer back into the document.                     */
/* ------------------------------------------------------------------ */

const HEADING_OF = new Map<string, (typeof PREPARATION_HEADINGS)[number]>(
  PREPARATION_HEADINGS.map((h) => [h, h] as const),
);

function headingOf(line: string): (typeof PREPARATION_HEADINGS)[number] | null {
  const key = line.replace(/^#+\s*/, '').replace(/[:：]\s*$/, '').trim().toUpperCase();
  return HEADING_OF.get(key) ?? null;
}

const listLines = (lines: string[]): string[] =>
  lines
    .map((l) => l.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, '').trim())
    .filter((l) => l && !/^none\.?$/i.test(l));

function parseAgenda(lines: string[]): AgendaItem[] {
  return listLines(lines).map((line) => {
    const priorityMatch = /^\[(high|normal|low)\]\s*/i.exec(line);
    const priority = (priorityMatch?.[1]?.toLowerCase() ?? 'normal') as AgendaPriority;
    const rest = priorityMatch ? line.slice(priorityMatch[0].length) : line;
    const parts = rest.split('|').map((p) => p.trim());
    const topic = (parts[0] ?? '').trim();
    const explain = (parts.find((p) => /^explain:/i.test(p)) ?? '').replace(/^explain:\s*/i, '').trim();
    const confirm = (parts.find((p) => /^confirm:/i.test(p)) ?? '').replace(/^confirm:\s*/i, '').trim();
    return { topic, priority, explain, confirm };
  }).filter((a) => a.topic);
}

function parseExpected(lines: string[]): ExpectedQuestion[] {
  return listLines(lines)
    .map((line) => {
      const parts = line.split('|').map((p) => p.trim());
      const question = (parts.find((p) => /^q:/i.test(p)) ?? parts[0] ?? '').replace(/^q:\s*/i, '').trim();
      const answer = (parts.find((p) => /^a:/i.test(p)) ?? '').replace(/^a:\s*/i, '').trim();
      return { question, answer };
    })
    .filter((q) => q.question);
}

/** Tolerant on purpose: a model that misses a heading loses that section, not the whole document. */
export function parsePreparation(text: string): PreparationDoc {
  const sections = new Map<string, string[]>();
  let current: string | null = null;
  for (const raw of text.split('\n')) {
    const heading = headingOf(raw);
    if (heading) {
      current = heading;
      if (!sections.has(current)) sections.set(current, []);
      continue;
    }
    if (current) sections.get(current)!.push(raw);
  }
  const doc = emptyDoc();
  if (sections.size === 0) {
    // A model that ignored the format: keep its words as the purpose.
    doc.purpose = text.trim();
    return doc;
  }
  const get = (h: string) => sections.get(h) ?? [];
  doc.purpose = get('PURPOSE').join(' ').replace(/^-\s*/, '').trim();
  doc.objectives = listLines(get('OBJECTIVES'));
  doc.expectedOutcomes = listLines(get('EXPECTED OUTCOMES'));
  doc.agenda = parseAgenda(get('AGENDA'));
  doc.strategy = listLines(get('STRATEGY'));
  doc.expectedQuestions = parseExpected(get('EXPECTED QUESTIONS'));
  doc.questionsToAsk = listLines(get('QUESTIONS TO ASK'));
  doc.risks = listLines(get('RISKS AND DEPENDENCIES'));
  doc.confirmedFacts = listLines(get('CONFIRMED FACTS'));
  doc.assumptions = listLines(get('ASSUMPTIONS'));
  doc.recommendations = listLines(get('RECOMMENDATIONS'));
  doc.avoidCommitting = listLines(get('AVOID COMMITTING'));
  return doc;
}

/** The document back into the same headed text, so Alan can edit it as text per section and it can be shown or copied whole. */
export function preparationToText(doc: PreparationDoc): string {
  const list = (items: string[]) => (items.length ? items.map((i) => `- ${i}`).join('\n') : '- None');
  return [
    `PURPOSE:\n${doc.purpose || 'None'}`,
    `OBJECTIVES:\n${list(doc.objectives)}`,
    `EXPECTED OUTCOMES:\n${list(doc.expectedOutcomes)}`,
    `AGENDA:\n${doc.agenda.length ? doc.agenda.map((a) => `- [${a.priority[0]!.toUpperCase()}${a.priority.slice(1)}] ${a.topic}${a.explain ? ` | Explain: ${a.explain}` : ''}${a.confirm ? ` | Confirm: ${a.confirm}` : ''}`).join('\n') : '- None'}`,
    `STRATEGY:\n${list(doc.strategy)}`,
    `EXPECTED QUESTIONS:\n${doc.expectedQuestions.length ? doc.expectedQuestions.map((q) => `- Q: ${q.question}${q.answer ? ` | A: ${q.answer}` : ''}`).join('\n') : '- None'}`,
    `QUESTIONS TO ASK:\n${list(doc.questionsToAsk)}`,
    `RISKS AND DEPENDENCIES:\n${list(doc.risks)}`,
    `CONFIRMED FACTS:\n${list(doc.confirmedFacts)}`,
    `ASSUMPTIONS:\n${list(doc.assumptions)}`,
    `RECOMMENDATIONS:\n${list(doc.recommendations)}`,
    `AVOID COMMITTING:\n${list(doc.avoidCommitting)}`,
  ].join('\n\n');
}

/* ------------------------------------------------------------------ */
/* Generation: one AI call through the existing run path (summary job */
/* settings: provider, model and fallback order are Alan's own).       */
/* ------------------------------------------------------------------ */

export interface PreparationDeps {
  db: Db;
  run: typeof runJob;
  getSettings(): Promise<Settings>;
  getProfile(): Promise<Profile>;
  now(): number;
}

export async function generatePreparation(
  deps: PreparationDeps,
  input: { clientId: string; projectId: string; briefing: string; scheduledAt: number | null },
  onText: (doc: PreparationDoc) => void = () => {},
  signal?: AbortSignal,
): Promise<{ doc: PreparationDoc; context: PreparationContext }> {
  const data = await loadContextData(deps.db, input.clientId, input.projectId);
  data.profileText = (await deps.getProfile()).text;
  const context = buildContext(data, input.briefing);
  const { system, user } = buildPreparationPrompt({ briefing: input.briefing, scheduledAt: input.scheduledAt, context });
  const settings = await deps.getSettings();
  let text = '';
  await deps.run('summary', { system, user, maxTokens: 4096, signal }, settings, {
    onDelta: (t) => {
      text += t;
      onText(parsePreparation(text));
    },
    onProvider: () => {},
  });
  const doc = parsePreparation(text);
  if (!doc.purpose && doc.agenda.length === 0) throw new Error('The preparation came back empty. Try again.');
  // The fact section is Alan's record, not the model's: replace whatever the
  // model wrote there with the verified facts the context was built from.
  if (context.confirmedFacts.length) doc.confirmedFacts = context.confirmedFacts;
  return { doc, context };
}

/* ------------------------------------------------------------------ */
/* Outcome: what the linked meeting actually did with the plan.       */
/* ------------------------------------------------------------------ */

const SUMMARY_SECTIONS = ['Summary', 'Requirements', 'Decided', 'Budget and timeline', 'I promised', 'Client promised', 'Open questions'];

/** The "- " lines under one heading of a meeting summary (the summary format is fixed by the summary prompt). */
export function summarySection(summary: string | null, heading: string): string[] {
  if (!summary) return [];
  const out: string[] = [];
  let inside = false;
  for (const raw of summary.split('\n')) {
    const line = raw.trim();
    const isHeading = SUMMARY_SECTIONS.find((h) => h.toLowerCase() === line.replace(/:$/, '').toLowerCase());
    if (isHeading) {
      inside = isHeading === heading;
      continue;
    }
    if (inside && line.startsWith('-')) {
      const item = line.replace(/^-\s*/, '').trim();
      if (item && !/^none\.?$/i.test(item)) out.push(item);
    }
  }
  return out;
}

const contentTerms = (text: string): Set<string> => new Set(terms(text));

/** A topic counts as discussed when most of its key words appear in what was said or summarised. */
function topicDiscussed(topic: string, haystack: Set<string>): boolean {
  const wanted = [...contentTerms(topic)];
  if (wanted.length === 0) return false;
  const found = wanted.filter((w) => haystack.has(w)).length;
  return wanted.length <= 2 ? found === wanted.length : found / wanted.length >= 0.5;
}

export function compareOutcome(
  prep: Preparation,
  meeting: Meeting,
  review: ReviewItem[],
  now: number,
): PreparationOutcome {
  if (meeting.clientId !== prep.clientId) throw new Error('That meeting belongs to another client.');
  const said = meeting.transcript.map((l) => l.text).join('\n');
  const haystack = contentTerms(`${said}\n${meeting.summary ?? ''}`);
  const agenda = prep.doc?.agenda ?? [];
  const discussed = agenda.filter((a) => topicDiscussed(a.topic, haystack)).map((a) => a.topic);
  const missed = agenda.filter((a) => !topicDiscussed(a.topic, haystack)).map((a) => a.topic);

  const decisions = new Set<string>(summarySection(meeting.summary, 'Decided'));
  for (const item of review) {
    if (item.clientId !== prep.clientId || item.meetingId !== meeting.id || item.status !== 'confirmed') continue;
    if (item.kind === 'commitment') decisions.add(`${item.owner === 'me' ? 'Alan will' : 'The client will'}: ${item.text}${item.due ? ` (by ${item.due})` : ''}`);
  }
  return {
    meetingId: meeting.id,
    comparedAt: now,
    discussed,
    missed,
    decisions: [...decisions],
    newRequirements: summarySection(meeting.summary, 'Requirements'),
    pendingQuestions: summarySection(meeting.summary, 'Open questions'),
    actionItems: [
      ...summarySection(meeting.summary, 'I promised').map((t) => `Alan: ${t}`),
      ...summarySection(meeting.summary, 'Client promised').map((t) => `Client: ${t}`),
    ],
  };
}
