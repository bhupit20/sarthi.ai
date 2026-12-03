# Meeting Preparation: implementation plan

Approved by Alan on 21 Nov 2026, after the baseline audit (345 unit tests,
typecheck clean, build ok, e2e 65/65 on commit d09191d,
branch feature/project-intelligence).

## Alan's conditions (all binding)

1. The live meeting flow, real-time suggestions, transcription, Speak and
   Voice-to-Answer Refinement stay exactly as they are. No edits to
   session.ts, the audio engine, the copilot, or the Speak workflow.
2. Voice briefing reuses VoiceRecorder and the Whisper voice model, in a
   separate workflow on the new page. Briefings may be longer than 30 s:
   the recording is transcribed in 30-second pieces (Whisper hears 30 s at
   a time). Speak keeps its own 30 s behaviour, untouched.
3. Generation reuses remoteRun with the existing "summary" job settings
   (provider, model, fallback), with a dedicated preparation prompt.
   The summary prompt is not modified.
4. IndexedDB version 5 adds one store only: preparations. Nothing is
   dropped, renamed or rewritten. A test upgrades a version 4 database
   and checks the old data is still there.
5. Strict client and project isolation. Preparation context reads only the
   selected client's meetings, review items, documents and code, and only
   the selected project's code. Documents marked "for every client" are
   NOT used in preparations (preparation filters them out; the existing
   live behaviour of those documents does not change).
6. Nothing is added to the live suggestion pipeline. The new page does its
   own work only when Alan opens it and presses its buttons.
7. The owner is called Alan in this app and its documentation.
8. No push to GitHub and no install or deployment without Alan's approval.

## What is built

Page pattern: master-detail workspace, like the Clients and Projects pages
(sidebar list + working card), dashboard widths 900-1280 px.

New files:
- src/core/preparation/preparation.ts: types, context builder (pure),
  preparation prompt, answer parser, outcome comparison (pure).
- src/renderer/lib/preparationVoice.ts: briefing recording transcription
  in 30-second pieces, using the existing Transcriber and VoiceRecorder.
- src/renderer/ui/PreparationView.tsx: the Meeting Preparation page.
- tests/core/preparation/preparation.test.ts
- tests/core/storage/preparations.test.ts
- tests/renderer/preparation.test.tsx

Changed files:
- src/core/storage/db.ts: version 5 store + Db methods (list, save,
  delete preparations), client-delete cascade, deleteAll, export.
- src/renderer/dashboard/App.tsx: one nav item (Meeting Preparation,
  Calls group, calendar icon) and one view branch.
- src/main/ai.ts: one new branch inside fakeProviders() only (test-only
  stand-in AI), so e2e can generate a preparation. Real providers are
  not touched.
- scripts/e2e.mjs: new steps at the end for this page.
- docs/implementation-status.md and docs/meeting-preparation.md: records.

## Workflow on the page

1. Pick a client, then one of that client's projects (or none), and an
   optional meeting date and time.
2. Speak a briefing (Hindi, Hinglish or English, up to 5 minutes) or type
   it. The words are transcribed on this Mac, shown, and can be edited.
3. Generate: one AI call with Alan's profile, the client's notes and
   project facts, confirmed promises and decisions, previous meeting
   summaries of this client only, pending review items, this client's
   own documents only, and the selected project's code evidence.
4. The preparation document has labelled sections: overview, agenda
   (priority, what to explain, what to confirm), strategy, expected
   client questions with suggested answers, questions to ask, risks and
   dependencies, and four clearly separated lists: confirmed facts,
   assumptions, AI recommendations, and commitments to avoid.
   Every section can be edited before saving.
5. Saved preparations are listed per client, searchable by client,
   project or words, and can be reopened, edited and deleted.
6. Outcome: link a saved meeting of the same client and compare. Topics
   discussed and missed come from matching the agenda against the
   meeting transcript and summary. Decisions come only from the meeting
   summary's Decided section and from review items Alan confirmed for
   that meeting. A suggestion is never shown as a decision.

## Tests

- New unit tests: prompt and context isolation (another client's data and
  shared documents never appear), parser, outcome comparison, storage
  isolation, version 4 to 5 upgrade keeping old data.
- New component test: type a briefing, generate with a stand-in AI,
  sections appear, save, reopen.
- New e2e steps: voice briefing with the recorded Hindi fixture, generate,
  save, compare with the meeting from the same e2e run, page fits.
- Full regression afterwards: npm test, npm run typecheck, npm run build,
  npm run e2e. The 65 existing e2e steps must all still pass.
