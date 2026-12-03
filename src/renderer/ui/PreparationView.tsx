import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  compareOutcome,
  generatePreparation,
  parsePreparation,
  type Preparation,
  type PreparationDoc,
  type PreparationOutcome,
} from '../../core/preparation/preparation';
import { errorMessage, type SessionDeps } from '../../core/meeting/session';
import type { Project } from '../../core/project/indexer';
import type { Client, Meeting } from '../../core/shared/types';
import { newId } from '../../core/storage/db';
import { VOICE_MODEL } from '../audio/models';
import { Transcriber, type TranscriberStatus } from '../audio/transcriber';
import { VoiceRecorder } from '../audio/voice';
import { sarthi } from '../lib/bridge';
import { PREP_MAX_MS, transcribeBriefing } from '../lib/preparationVoice';
import { formatDate } from './format';
import { Icon } from './icons';
import { Banner, EmptyState, PageHead, useConfirm } from './ui';

/**
 * Meeting Preparation: a separate page, apart from the live session.
 * Alan picks a client and project, speaks or types a briefing, reviews the
 * words, and generates a preparation document. Nothing here touches the
 * live suggestion pipeline; the recording below is its own workflow that
 * only reuses the recorder and the voice model.
 */

const clock = (ms: number) => `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}`;

function Elapsed({ since }: { since: number }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(timer);
  }, []);
  return (
    <span aria-hidden="true">
      {clock(now - since)} of {clock(PREP_MAX_MS)}
    </span>
  );
}

const cap = (s: string) => (s ? s[0]!.toUpperCase() + s.slice(1) : s);
const listText = (items: string[]): string => items.join('\n');
const agendaText = (doc: PreparationDoc): string =>
  doc.agenda
    .map((a) => `[${cap(a.priority)}] ${a.topic}${a.explain ? ` | Explain: ${a.explain}` : ''}${a.confirm ? ` | Confirm: ${a.confirm}` : ''}`)
    .join('\n');
const questionsText = (doc: PreparationDoc): string =>
  doc.expectedQuestions.map((q) => `Q: ${q.question}${q.answer ? ` | A: ${q.answer}` : ''}`).join('\n');

export function PreparationView({ deps }: { deps: SessionDeps }) {
  const { db } = deps;
  const confirm = useConfirm();
  const [clients, setClients] = useState<Client[]>([]);
  const [clientId, setClientId] = useState('');
  const [projects, setProjects] = useState<Project[]>([]);
  const [projectId, setProjectId] = useState('');
  const [title, setTitle] = useState('');
  const [scheduled, setScheduled] = useState('');
  const [briefing, setBriefing] = useState('');
  const [briefingLanguage, setBriefingLanguage] = useState('');
  const [doc, setDoc] = useState<PreparationDoc | null>(null);
  const [generating, setGenerating] = useState(false);
  const [currentId, setCurrentId] = useState<string | null>(null);
  const [createdAt, setCreatedAt] = useState(0);
  const [saved, setSaved] = useState<Preparation[]>([]);
  const [meetings, setMeetings] = useState<Meeting[]>([]);
  const [query, setQuery] = useState('');
  const [linkMeetingId, setLinkMeetingId] = useState('');
  const [outcome, setOutcome] = useState<PreparationOutcome | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // The briefing's own recorder and voice model instance. The live session
  // has its own; neither waits for the other.
  const transcriber = useMemo(
    () => new Transcriber(() => {}, sarthi().test?.modelHost, VOICE_MODEL),
    [],
  );
  const recorder = useMemo(() => new VoiceRecorder(sarthi().test?.voiceAudioUrl), []);
  const [modelStatus, setModelStatus] = useState<TranscriberStatus>(transcriber.getStatus());
  const [recording, setRecording] = useState(false);
  const [recSince, setRecSince] = useState(0);
  const [transcribing, setTranscribing] = useState(false);
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const stopTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    void db.listClients().then((all) => {
      setClients(all);
      if (all.length) setClientId((id) => id || all[0]!.id);
    });
  }, [db]);

  const reloadSaved = useCallback(async () => {
    if (!clientId) return;
    const [preps, projs, meets] = await Promise.all([
      db.listPreparations(clientId),
      db.listProjects(clientId),
      db.listMeetings(clientId),
    ]);
    setSaved(preps);
    setProjects(projs);
    setMeetings(meets.filter((m) => m.endedAt !== null));
  }, [db, clientId]);

  useEffect(() => {
    setProjectId('');
    setCurrentId(null);
    setDoc(null);
    setOutcome(null);
    setLinkMeetingId('');
    void reloadSaved();
  }, [clientId, reloadSaved]);

  const client = clients.find((c) => c.id === clientId) ?? null;

  const startRecording = async () => {
    setVoiceError(null);
    setError(null);
    try {
      await recorder.start();
    } catch {
      setVoiceError('SARTHI cannot use your microphone. In System Settings → Privacy & Security → Microphone, turn SARTHI on, then try again.');
      return;
    }
    setRecording(true);
    setRecSince(Date.now());
    void transcriber.load().then(() => setModelStatus(transcriber.getStatus())).catch(() => {});
    stopTimer.current = setTimeout(() => void stopRecording(), PREP_MAX_MS);
  };

  const stopRecording = async () => {
    if (stopTimer.current) clearTimeout(stopTimer.current);
    stopTimer.current = null;
    const audio = recorder.stop();
    setRecording(false);
    if (audio.length < 16000 * 0.4) {
      setVoiceError('That was too short. Press Record briefing, speak, then press Stop and transcribe.');
      return;
    }
    setTranscribing(true);
    setModelStatus(transcriber.getStatus());
    try {
      const { text, language } = await transcribeBriefing(transcriber, audio);
      if (!text) {
        setVoiceError('SARTHI could not make out the words. Try again, a little closer to the microphone.');
        return;
      }
      setBriefing((b) => (b.trim() ? `${b.trim()} ${text}` : text));
      setBriefingLanguage(language);
    } catch {
      setVoiceError('The words could not be worked out on this Mac. Your briefing text is unchanged.');
    } finally {
      setTranscribing(false);
      setModelStatus(transcriber.getStatus());
    }
  };

  const cancelRecording = () => {
    if (stopTimer.current) clearTimeout(stopTimer.current);
    stopTimer.current = null;
    recorder.cancel();
    setRecording(false);
  };

  const scheduledAt = scheduled ? new Date(scheduled).getTime() : null;

  const generate = async () => {
    if (!clientId) return;
    if (!briefing.trim()) {
      setError('Speak or type your briefing first.');
      return;
    }
    setError(null);
    setNotice(null);
    setGenerating(true);
    try {
      const { doc: made } = await generatePreparation(
        deps,
        { clientId, projectId, briefing: briefing.trim(), scheduledAt },
        (partial) => setDoc(partial),
      );
      setDoc(made);
      setNotice('Preparation ready. Check it, edit anything, then save it.');
    } catch (e) {
      setError(errorMessage(e) || 'Could not write the preparation. Try again.');
    } finally {
      setGenerating(false);
    }
  };

  const assemble = (): Preparation => ({
    id: currentId ?? newId(),
    clientId,
    projectId,
    title: title.trim() || `${client?.name ?? 'Client'} meeting preparation`,
    scheduledAt,
    briefing: briefing.trim(),
    briefingLanguage,
    doc,
    meetingId: outcome?.meetingId ?? '',
    outcome,
    createdAt: createdAt || deps.now(),
    updatedAt: deps.now(),
  });

  const save = async () => {
    if (!clientId || !doc) return;
    const prep = assemble();
    await db.savePreparation(prep);
    setCurrentId(prep.id);
    setCreatedAt(prep.createdAt);
    setTitle(prep.title);
    await reloadSaved();
    setNotice('Saved. You can reopen it here any time, and compare it with the meeting afterwards.');
  };

  const open = (prep: Preparation) => {
    setCurrentId(prep.id);
    setCreatedAt(prep.createdAt);
    setProjectId(prep.projectId);
    setTitle(prep.title);
    setScheduled(prep.scheduledAt ? new Date(prep.scheduledAt - new Date(prep.scheduledAt).getTimezoneOffset() * 60000).toISOString().slice(0, 16) : '');
    setBriefing(prep.briefing);
    setBriefingLanguage(prep.briefingLanguage);
    setDoc(prep.doc);
    setOutcome(prep.outcome);
    setLinkMeetingId(prep.meetingId);
    setError(null);
    setNotice(null);
  };

  const startNew = () => {
    setCurrentId(null);
    setCreatedAt(0);
    setTitle('');
    setScheduled('');
    setBriefing('');
    setBriefingLanguage('');
    setDoc(null);
    setOutcome(null);
    setLinkMeetingId('');
    setError(null);
    setNotice(null);
  };

  const remove = async (prep: Preparation) => {
    if (!(await confirm(`Delete the preparation “${prep.title}”? The briefing and document will be gone.`, 'Delete'))) return;
    await db.deletePreparation(prep.id);
    if (prep.id === currentId) startNew();
    await reloadSaved();
  };

  const compare = async () => {
    if (!doc) return;
    const meeting = meetings.find((m) => m.id === linkMeetingId);
    if (!meeting) {
      setError('Pick the meeting this preparation was for first.');
      return;
    }
    setError(null);
    try {
      const review = await db.listReview(clientId);
      const result = compareOutcome(assemble(), meeting, review, deps.now());
      setOutcome(result);
      if (currentId) {
        await db.savePreparation({ ...assemble(), meetingId: meeting.id, outcome: result });
        await reloadSaved();
      }
      setNotice('Compared. Decisions below come only from the meeting notes and what you confirmed after it.');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not compare with that meeting.');
    }
  };

  const setList =
    (key: 'objectives' | 'expectedOutcomes' | 'strategy' | 'questionsToAsk' | 'risks' | 'confirmedFacts' | 'assumptions' | 'recommendations' | 'avoidCommitting') =>
    (value: string) =>
      setDoc((d) => (d ? { ...d, [key]: value.split('\n').map((s) => s.trim()).filter(Boolean) } : d));

  const q = query.trim().toLowerCase();
  const shownSaved = q
    ? saved.filter((p) => `${p.title} ${p.briefing} ${projects.find((x) => x.id === p.projectId)?.name ?? ''}`.toLowerCase().includes(q))
    : saved;

  return (
    <div className="column">
      <PageHead
        title="Meeting Preparation"
        description="Brief SARTHI before a call, in Hindi, Hinglish or English, and get an agenda and strategy for one client. This page is separate from your live sessions: nothing here runs during a call."
        actions={
          <button className="btn" onClick={startNew}>
            <Icon name="plus" size={16} />
            New preparation
          </button>
        }
      />
      {error && (
        <Banner kind="error" onDismiss={() => setError(null)}>
          {error}
        </Banner>
      )}
      {notice && (
        <Banner kind="success" onDismiss={() => setNotice(null)}>
          {notice}
        </Banner>
      )}

      <section className="card column" aria-label="Meeting details">
        <h2 className="card-title">1. The meeting</h2>
        <div className="row">
          <div className="field grow">
            <label className="field-label" htmlFor="prep-client">
              Client
            </label>
            <select id="prep-client" aria-label="Client" value={clientId} onChange={(e) => setClientId(e.target.value)}>
              {clients.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </div>
          <div className="field grow">
            <label className="field-label" htmlFor="prep-project">
              Project
            </label>
            <select id="prep-project" aria-label="Project" value={projectId} onChange={(e) => setProjectId(e.target.value)}>
              <option value="">No project</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>
          <div className="field grow">
            <label className="field-label" htmlFor="prep-when">
              Meeting date and time (optional)
            </label>
            <input id="prep-when" aria-label="Meeting date and time" type="datetime-local" value={scheduled} onChange={(e) => setScheduled(e.target.value)} />
          </div>
        </div>
        <div className="field">
          <label className="field-label" htmlFor="prep-title">
            Preparation title
          </label>
          <input
            id="prep-title"
            aria-label="Preparation title"
            type="text"
            value={title}
            placeholder={client ? `${client.name} meeting preparation` : 'Meeting preparation'}
            onChange={(e) => setTitle(e.target.value)}
          />
        </div>
        <p className="field-help">Only this client’s meetings, facts, documents and project code are used. Documents shared with every client are not used here.</p>
      </section>

      <section className="card column" aria-label="Briefing">
        <h2 className="card-title">2. Your briefing</h2>
        <p className="field-help">
          Say what the call is about: the project, the topics, what to explain, what needs the client’s confirmation. Speak in Hindi, Hinglish or English, up to 5 minutes.
          The recording stays on this Mac and only the words are kept.
        </p>
        <div className="row">
          {!recording ? (
            <button className="btn" onClick={() => void startRecording()} disabled={transcribing}>
              <Icon name="mic" size={16} />
              Record briefing
            </button>
          ) : (
            <>
              <button className="btn btn-primary" onClick={() => void stopRecording()}>
                <span className="voice-dot" aria-hidden="true" />
                Stop and transcribe <Elapsed since={recSince} />
              </button>
              <button className="btn" onClick={cancelRecording}>
                Cancel recording
              </button>
            </>
          )}
          {transcribing && (
            <span role="status">
              {modelStatus.state === 'loading' && !modelStatus.downloaded
                ? `Getting the voice model ready (first time only)${modelStatus.progress ? ` · ${Math.round(modelStatus.progress * 100)}%` : ''}…`
                : 'Working out your words…'}
            </span>
          )}
          {briefingLanguage && !recording && <span className="muted">Heard in {briefingLanguage}</span>}
        </div>
        {voiceError && (
          <p className="field-error" role="alert">
            {voiceError}
          </p>
        )}
        <div className="field">
          <label className="field-label" htmlFor="prep-briefing">
            Your briefing
          </label>
          <textarea
            id="prep-briefing"
            aria-label="Your briefing"
            rows={6}
            value={briefing}
            placeholder="For example: Call with Adrian about the Holiday Porter feature. Explain the backend, discuss location wise scheduling, confirm working hours, and ask about reporting."
            onChange={(e) => setBriefing(e.target.value)}
          />
          <p className="field-help">Check the words and fix anything the transcription heard wrong, then generate.</p>
        </div>
        <div className="row">
          <button className="btn btn-primary" onClick={() => void generate()} disabled={generating || !clientId}>
            <Icon name="zap" size={16} />
            {generating ? 'Writing the preparation…' : 'Generate preparation'}
          </button>
        </div>
      </section>

      {doc && (
        <section className="card column" aria-label="Preparation document">
          <h2 className="card-title">3. The preparation</h2>
          <div className="field">
            <label className="field-label" htmlFor="prep-purpose">
              Meeting overview
            </label>
            <textarea id="prep-purpose" aria-label="Meeting overview" rows={2} value={doc.purpose} onChange={(e) => setDoc({ ...doc, purpose: e.target.value })} />
          </div>
          <div className="field">
            <label className="field-label" htmlFor="prep-objectives">
              Objectives
            </label>
            <textarea id="prep-objectives" aria-label="Objectives" rows={3} value={listText(doc.objectives)} onChange={(e) => setList('objectives')(e.target.value)} />
          </div>
          <div className="field">
            <label className="field-label" htmlFor="prep-outcomes">
              Expected outcomes
            </label>
            <textarea id="prep-outcomes" aria-label="Expected outcomes" rows={3} value={listText(doc.expectedOutcomes)} onChange={(e) => setList('expectedOutcomes')(e.target.value)} />
          </div>
          <div className="field">
            <label className="field-label" htmlFor="prep-agenda">
              Discussion agenda
            </label>
            <textarea
              id="prep-agenda"
              aria-label="Discussion agenda"
              rows={5}
              value={agendaText(doc)}
              onChange={(e) => setDoc({ ...doc, agenda: parsePreparation(`AGENDA:\n${e.target.value}`).agenda })}
            />
            <p className="field-help">One topic per line: [High], [Normal] or [Low], then the topic, then “| Explain: …” and “| Confirm: …”.</p>
          </div>
          <div className="field">
            <label className="field-label" htmlFor="prep-strategy">
              Meeting strategy
            </label>
            <textarea id="prep-strategy" aria-label="Meeting strategy" rows={4} value={listText(doc.strategy)} onChange={(e) => setList('strategy')(e.target.value)} />
          </div>
          <div className="field">
            <label className="field-label" htmlFor="prep-expected">
              Expected client questions
            </label>
            <textarea
              id="prep-expected"
              aria-label="Expected client questions"
              rows={4}
              value={questionsText(doc)}
              onChange={(e) => setDoc({ ...doc, expectedQuestions: parsePreparation(`EXPECTED QUESTIONS:\n${e.target.value}`).expectedQuestions })}
            />
            <p className="field-help">One per line: “Q: the question | A: a suggested answer”.</p>
          </div>
          <div className="field">
            <label className="field-label" htmlFor="prep-ask">
              Questions to ask
            </label>
            <textarea id="prep-ask" aria-label="Questions to ask" rows={3} value={listText(doc.questionsToAsk)} onChange={(e) => setList('questionsToAsk')(e.target.value)} />
          </div>
          <div className="field">
            <label className="field-label" htmlFor="prep-risks">
              Risks and dependencies
            </label>
            <textarea id="prep-risks" aria-label="Risks and dependencies" rows={3} value={listText(doc.risks)} onChange={(e) => setList('risks')(e.target.value)} />
          </div>
          <div className="profile-grid">
            <div className="field">
              <label className="field-label" htmlFor="prep-facts">
                Confirmed facts
              </label>
              <textarea id="prep-facts" aria-label="Confirmed facts" rows={4} value={listText(doc.confirmedFacts)} onChange={(e) => setList('confirmedFacts')(e.target.value)} />
              <p className="field-help">From your records for this client only.</p>
            </div>
            <div className="field">
              <label className="field-label" htmlFor="prep-assumptions">
                Assumptions
              </label>
              <textarea id="prep-assumptions" aria-label="Assumptions" rows={4} value={listText(doc.assumptions)} onChange={(e) => setList('assumptions')(e.target.value)} />
              <p className="field-help">Not verified. Do not present these as facts.</p>
            </div>
            <div className="field">
              <label className="field-label" htmlFor="prep-recommendations">
                AI recommendations
              </label>
              <textarea id="prep-recommendations" aria-label="AI recommendations" rows={4} value={listText(doc.recommendations)} onChange={(e) => setList('recommendations')(e.target.value)} />
              <p className="field-help">Advice only. Not decisions.</p>
            </div>
            <div className="field">
              <label className="field-label" htmlFor="prep-avoid">
                Commitments to avoid
              </label>
              <textarea id="prep-avoid" aria-label="Commitments to avoid" rows={4} value={listText(doc.avoidCommitting)} onChange={(e) => setList('avoidCommitting')(e.target.value)} />
            </div>
          </div>
          <div className="row">
            <button className="btn btn-primary" onClick={() => void save()}>
              <Icon name="check" size={16} />
              Save preparation
            </button>
          </div>
        </section>
      )}

      {doc && (
        <section className="card column" aria-label="After the meeting">
          <h2 className="card-title">4. After the meeting</h2>
          <p className="field-help">
            Link the saved meeting this preparation was for, and SARTHI compares what was planned with what happened. Decisions come only from the meeting
            notes and the promises you confirmed after it, never from this preparation’s suggestions.
          </p>
          <div className="row">
            <div className="field grow">
              <label className="field-label" htmlFor="prep-meeting">
                Meeting
              </label>
              <select id="prep-meeting" aria-label="Meeting to compare" value={linkMeetingId} onChange={(e) => setLinkMeetingId(e.target.value)}>
                <option value="">Pick a meeting</option>
                {meetings.map((m) => (
                  <option key={m.id} value={m.id}>
                    {formatDate(m.startedAt)}
                  </option>
                ))}
              </select>
            </div>
            <button className="btn btn-primary align-end" onClick={() => void compare()}>
              Compare with this meeting
            </button>
          </div>
          {meetings.length === 0 && <p className="muted">No finished meetings for this client yet.</p>}
          {outcome && (
            <div className="column" aria-label="Outcome comparison">
              <div className="field">
                <span className="field-label">Topics discussed</span>
                {outcome.discussed.length ? (
                  <ul>
                    {outcome.discussed.map((t) => (
                      <li key={t}>{t}</li>
                    ))}
                  </ul>
                ) : (
                  <p className="muted">None of the agenda topics were found in the meeting.</p>
                )}
              </div>
              <div className="field">
                <span className="field-label">Topics not covered</span>
                {outcome.missed.length ? (
                  <ul>
                    {outcome.missed.map((t) => (
                      <li key={t}>{t}</li>
                    ))}
                  </ul>
                ) : (
                  <p className="muted">Every agenda topic came up.</p>
                )}
              </div>
              <div className="field">
                <span className="field-label">Decisions confirmed in the meeting</span>
                {outcome.decisions.length ? (
                  <ul>
                    {outcome.decisions.map((t) => (
                      <li key={t}>{t}</li>
                    ))}
                  </ul>
                ) : (
                  <p className="muted">No decisions were recorded for this meeting.</p>
                )}
              </div>
              <div className="field">
                <span className="field-label">New requirements</span>
                {outcome.newRequirements.length ? (
                  <ul>
                    {outcome.newRequirements.map((t) => (
                      <li key={t}>{t}</li>
                    ))}
                  </ul>
                ) : (
                  <p className="muted">None recorded.</p>
                )}
              </div>
              <div className="field">
                <span className="field-label">Pending questions</span>
                {outcome.pendingQuestions.length ? (
                  <ul>
                    {outcome.pendingQuestions.map((t) => (
                      <li key={t}>{t}</li>
                    ))}
                  </ul>
                ) : (
                  <p className="muted">None recorded.</p>
                )}
              </div>
              <div className="field">
                <span className="field-label">Action items and follow-ups</span>
                {outcome.actionItems.length ? (
                  <ul>
                    {outcome.actionItems.map((t) => (
                      <li key={t}>{t}</li>
                    ))}
                  </ul>
                ) : (
                  <p className="muted">None recorded.</p>
                )}
              </div>
            </div>
          )}
        </section>
      )}

      <section className="card column" aria-label="Saved preparations">
        <h2 className="card-title">Saved preparations{client ? ` for ${client.name}` : ''}</h2>
        <div className="field search">
          <label className="field-label" htmlFor="prep-search">
            Search
          </label>
          <input id="prep-search" aria-label="Search preparations" type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Title, project or words from the briefing" />
        </div>
        {shownSaved.length === 0 ? (
          <EmptyState icon="calendar" title="No preparations yet">
            Brief a meeting above and save the preparation here, so you can reopen it before the call.
          </EmptyState>
        ) : (
          <div className="frame-list">
            {shownSaved.map((p) => (
              <div className="list-row" key={p.id}>
                <div className="list-row-main">
                  <span className="list-row-title">{p.title}</span>
                  <span className="list-row-meta">
                    {projects.find((x) => x.id === p.projectId)?.name ?? 'No project'}
                    {p.scheduledAt ? ` · ${new Date(p.scheduledAt).toLocaleString()}` : ''} · Updated {formatDate(p.updatedAt)}
                    {p.outcome ? ' · Compared with its meeting' : ''}
                  </span>
                </div>
                <button className="btn" onClick={() => open(p)}>
                  Open
                </button>
                <button className="btn btn-icon" aria-label={`Delete ${p.title}`} onClick={() => void remove(p)}>
                  <Icon name="trash" size={16} />
                </button>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
