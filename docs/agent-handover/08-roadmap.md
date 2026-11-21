# 8. Planned features and their requirements

From Alan's brief "Intelligent Meeting Copilot, Project Intelligence &
Self-Learning Memory" (20 Nov 2026) and earlier discussions. Phase order
agreed with Alan: 0 audit (done) → 1 Project Intelligence (mostly done) →
2 Multi-speaker awareness → 3 Persistent memory → 4 Client isolation →
5 Integration → 6 Performance & QA. No feature may be skipped; order may
change if dependencies require.

## Alan's decisions already made (do not re-ask)

- **GitHub**: fine-grained **read-only token**, pasted once, stored
  encrypted in main. Never push/commit/modify repositories. (Built.)
- **Speaker separation**: a **local speaker-embedding model** through
  `@huggingface/transformers` (no new dependency, no cost, one-time
  download); names assigned/confirmed by Alan, never assumed from voice alone.
- **"Addressed to Alan" detection**: **local rules first; a small AI check on
  the live model only when the rules are unsure** (a few cents per meeting).
- **Voice instruction UI**: one **Speak** button in the always-visible
  bottom bar, result above the replies, improves the Detailed reply. (Built;
  Alan rejected per-reply mic buttons and the earlier "Or say it" section.)

## 1. Project Intelligence — remaining work

Built: see `docs/project-intelligence.md`. Remaining:
- **Meaning-based search**: local embedding model (e.g. a small sentence or
  code embedding model through transformers.js, in a worker), vectors stored
  per chunk with `clientId`, hybrid ranking with the existing BM25 + symbol
  boosts. Compute embeddings in the background after indexing, never during
  a call.
- **Automatic re-sync**: watch approved folders (fs.watch in main, debounced)
  and check GitHub branches periodically (compare commit SHA) when SARTHI is
  idle; incremental indexing already exists (`planIndex` + hashes).
- Nested `.gitignore` files; per-project framework view (routes table,
  screens, tables); cross-stack answers using `linkEndpoints` (Flutter API
  call → Laravel controller).
- Test on the real FacilityMate repository (Laravel + Flutter) with Alan.
- Live: preload relevant project context when the meeting starts (done for
  the index); every technical answer should be backed by code evidence
  (sources shown as file:line under the replies — done).

## 2. Multi-speaker awareness

- Diarization of the **call audio stream** (all remote people are mixed):
  speaker embeddings per utterance (local model), online clustering into
  stable Speaker 1/2/3 per meeting; Alan = mic stream.
- Alan names speakers (Doug, Adrian…) during or after the call; names
  remembered per client (voice prints stored per client only).
- Conversation intent classes: general discussion, direct question to Alan,
  technical requirement, opinion requested, follow-up, background
  conversation (extend `intent.ts`).
- Addressed-to-Alan: name ("Alan, …"), second person ("can your team…",
  "from your side"), recent turn-taking (who spoke last, who was asked),
  rules first, AI check if unsure.
- Smart trigger: no suggestions while Doug and Adrian talk to each other;
  keep the context; Suggest now always works.
- **Meeting modes**, switchable live: Intelligent (default), Active
  discussion (proactive suggestions), Direct question (only questions to
  Alan). Must not break today's default behaviour.

## 3. Persistent memory engine

- After each meeting, extract: summary, participants, topics, client and
  technical requirements, confirmed decisions, proposed solutions, rejected
  approaches, pending questions, commitments, follow-ups. Extend the existing
  `=== REVIEW ===` proposal flow (nothing counts until Alan confirms).
- Levels: **global** (Alan's preferences, style), **client**, **project**;
  every item with source meeting and timestamp; statuses: confirmed fact,
  approved decision, suggestion, assumption, rejected, pending, done.
- **Learning from corrections**: when Alan corrects an answer (e.g. through
  Speak or a typed correction), store a learning candidate for that
  client/project; use it after Alan confirms; temporary refinements are not
  permanent decisions.
- At meeting start: load relevant summaries, decisions, pending requirements
  (partly done: past summaries and confirmed facts/promises are in the
  system prompt).
- **Memory dashboard**: meeting history, summaries, client memory, project
  memory, decisions, requirements, corrections, learning history; search,
  edit, delete; show source and time.

## 4. Meeting history timeline

- Per meeting: time, speaker, activity ("Doug — Holiday Porter
  requirements"), transcript segments, decisions, action items; search
  across meetings of one client. Feeds the memory engine. Transcripts with
  timestamps already exist; speakers depend on phase 2.

## 5. Client isolation and automatic context switching

- Independent workspace per client: projects, files, repositories, code,
  documents, meetings, memory, participants. Several people (Adrian, Doug)
  of one organisation share one client.
- Enforce isolation in the data-access layer (not only prompts or UI): one
  access object bound to the active client; tests that try to read across
  clients (code is done this way already).
- Decide with Alan what "documents for all clients" means (today shared).
- Automatic client selection at meeting start from meeting title, Meet code
  (exists), calendar, participants; ask Alan when unsure; never silently pick
  an unrelated client. Clear caches on switch.
- New client with no data: clean workspace; clearly separate general advice
  from verified project facts.

## 6. Performance and QA

Measure real latency (client stops → first reply; Speak → answer;
retrieval time); retrieval benchmarks on FacilityMate; speaker
identification tests; isolation tests; memory accuracy; regression;
security review. Never scan a repository during a live meeting.

## Voice-based meeting preparation (idea, not specified)

Discussed as a future idea: Alan speaks in Hindi/Hinglish before a call
("tomorrow with Doug: Holiday Porter, check the Visit module…") and SARTHI
turns it into preparation notes / prepared answers for that client, reusing
the voice pipeline (whisper-small + `buildVoiceUser`-style prompt). Requires
Alan's confirmation of scope before building.

## Required documentation (from the brief)

`docs/sarthi-master-development.md` (exists), `project-intelligence.md`
(exists; covers GitHub and file indexing too), `multi-speaker-awareness.md`,
`persistent-memory-architecture.md`, `client-isolation.md`,
`meeting-history.md`, `performance-benchmarks.md`, `implementation-status.md`
(exists). Keep them updated per feature: what was built, files, decisions,
tests run and results, measured performance, limits.
