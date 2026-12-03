# Meeting Preparation

Status: done (21 Nov 2026). Plan: `docs/meeting-preparation-plan.md`.
Approved by Alan with conditions; all of them are reflected below.

## What it is

A dashboard page, "Meeting Preparation" (Calls group), separate from the
live session. Alan picks a client and one of that client's projects,
briefs SARTHI by voice (Hindi, Hinglish or English) or by typing, reviews
and edits the words, and generates a preparation document: overview,
objectives, expected outcomes, agenda (priority, what to explain, what to
confirm), strategy, expected client questions with suggested answers,
questions to ask, risks and dependencies, and four separate lists:
confirmed facts, assumptions, AI recommendations, commitments to avoid.
Every section can be edited before saving. Saved preparations are listed
per client and searchable. After the meeting, a saved meeting of the same
client can be linked and compared: topics discussed and missed, decisions,
new requirements, pending questions, action items.

## How it is built

- `src/core/preparation/preparation.ts`: types, context builder, the
  dedicated preparation prompt, the answer parser, outcome comparison.
  Pure and unit-tested; nothing in the live pipeline imports it.
- `src/renderer/lib/preparationVoice.ts`: briefing transcription. Reuses
  the existing `VoiceRecorder` and the Whisper voice model
  (`whisper-small`), in its own workflow: recordings up to 5 minutes are
  transcribed in 30-second pieces and joined. Speak and
  Voice-to-Answer Refinement are untouched, including the 30 s limit.
- `src/renderer/ui/PreparationView.tsx`: the page (master-detail
  workspace pattern, like Clients and Projects).
- Generation uses `remoteRun` with the existing "summary" job settings
  (Alan's provider, model and fallback order) and a dedicated prompt.
  The summary prompt is unchanged.

## Isolation

Context is built only from the selected client's own records: profile and
project facts, confirmed promises and facts, previous meeting summaries,
that client's documents, and the selected project's code (existing
keyword search). Documents marked for every client are deliberately NOT
used in preparations, because a preparation must never carry shared
material into one client's meeting; their live-session behaviour is
unchanged. The context builder filters by client and project again even
though the database already reads per client, and unit tests pass it
mixed data to prove nothing leaks. A proposed (unconfirmed) item is shown
to the model as "not a fact". The document's Confirmed facts section is
filled from Alan's records, replacing whatever the model wrote there.

## Outcome comparison

Decisions come only from the linked meeting's summary (its "Decided"
section) and from review items of that meeting that Alan confirmed.
A preparation's own suggestions are never shown as decisions. Linking a
meeting of another client is refused.

## Data

IndexedDB version 5 adds one store, `preparations` (keyPath `id`,
indexes `clientId`, `projectId`). Additive only: no store is changed,
dropped or rewritten. Deleting a client deletes its preparations;
`deleteAll` and the backup export include the new store. A test upgrades
a version 4 database and checks the old records survive.

## Tests (21 Nov 2026, after the change)

- `npm test`: 41 files, 358 tests passed (345 before, +13 new:
  context isolation, prompt, parser round-trip, outcome comparison,
  storage isolation, version 4 to 5 upgrade, page component flow).
- `npm run typecheck`: clean. `npm run build`: ok.
- `npm run e2e`: 73/73 checks passed, no page errors. The 65 existing
  checks all pass unchanged (live suggestions, Speak and Hindi voice
  refinement included). New checks: the page opens for a client and
  project; a Hindi briefing is transcribed on this Mac into the briefing
  box; a preparation is generated with an agenda, strategy, expected
  questions and risks; it saves and lists; the outcome comparison shows
  only decisions from the meeting itself; the page fits 900 and 1280 px.

## Limitations

- Real-world check still open: generation with a real AI key and a real
  microphone briefing (e2e uses the stand-in AI and the recorded Hindi
  fixture, like the rest of the suite).
- The first briefing in a fresh profile waits for the voice model to
  load, like the first Speak instruction does.
- Outcome topic matching is keyword based, the same approach as the
  rest of the app (no semantic search anywhere yet).
- Preparations are not linked automatically when a live session starts;
  Alan links the meeting afterwards on this page.
