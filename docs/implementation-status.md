# Implementation status

Updated after every step. "Done" means built and tested on this Mac; tests
named here were actually run.

| Feature | Status | Notes |
|---|---|---|
| Phase 0 audit | Done | `docs/sarthi-master-development.md` |
| Voice Speak button in bottom bar | Done | Result above the replies; e2e checked |
| 1. Project Intelligence | Mostly done | See below; details in `docs/project-intelligence.md` |
| 2. Multi-speaker awareness | Not started | |
| 3. Persistent memory | Not started | |
| 4. Client isolation | Code: done; rest not started | Code index is per client and tested; documents for "all clients" still shared |
| 5. Integration | Not started | |
| 6. Performance & QA | Not started | |
| Meeting Preparation | Done | Voice briefing + AI strategy page; see `docs/meeting-preparation.md` |
| Live timing, suggestion queue, reliability, diagnostics | Done (25 Nov 2026) | See `docs/live-reliability.md` and the section below |

## Live timing, suggestion queue, reliability and diagnostics (25 Nov 2026)

Branch `feature/live-reliability`, approved by Alan on 25 Nov. Root causes,
design and limits: `docs/live-reliability.md`.

Done and tested:
- Waiting for the end of a thought (0.7 s after a clear question, 1.7 s
  when unfinished; Quick / Balanced / Patient), one answer for a question
  that arrives in pieces; Suggest now never waits.
- An answer on screen is not replaced: new questions wait with their own
  answer (max 4); 12 s minimum reading time; Pin, Used, Dismiss, Show;
  earlier answers (20); duplicates not answered twice.
- AI recovery: classified errors, `Retry-After`, retry of the last option
  (live 1x, notes 2x), switch at once when another option exists, timeouts
  for a silent or stalled provider, the same provider's quick model after a
  slow notes model, calm messages; the meeting keeps running.
- End saves the transcript at once and writes the notes in the background.
- Audio: reconnect of call audio / microphone when a stream ends, the sound
  output changes, frames stop, or the call stays quiet while Alan is heard;
  paused audio engine resumed; Reconnect button; wall-clock line times.
- Diagnostics report (Settings → Diagnostics), numbers and codes only.

Before and after on Alan's real meetings of 23-24 Nov (195 client lines,
replayed with their real timing and a fake AI that answers in 0.7 s; local
tool, since removed):

| | Before | After |
|---|---|---|
| AI requests | 163 | 149 (66 shown, the rest waited behind the answer on screen) |
| Answers taken off the screen or replaced | 156 | 60 |
| of those, within 15 s | 105 (67%) | 11 (18%), none under 12 s |
| Median time an answer stayed on screen | 9.8 s | 35.4 s |
| 25th percentile | 4.6 s | 18.4 s |
| Reply time after the client stopped (median / 90th percentile) | 0.7 s / 0.7 s | 1.4 s / 2.4 s |

The reply is slower on purpose (the wait for the end of the thought).

NOT measured (needs a real meeting): real call-audio stability over hours,
real NVIDIA failures, memory over four hours with real audio. The 1, 2 and 4
hour tests are simulations (fake time, scripted AI failures).

## Meeting Preparation (21 Nov 2026)

Done and tested, as a separate module that does not touch the live
session, Speak or Voice-to-Answer Refinement: client + project selection,
voice briefing (Hindi, Hinglish, English; up to 5 minutes, transcribed in
30-second pieces with the existing voice model) or typed briefing,
transcript review and editing, generation through the existing AI run
path with a dedicated prompt, editable document (overview, agenda,
strategy, expected questions, questions to ask, risks, and confirmed
facts / assumptions / AI recommendations kept separate), saving and
search per client, and outcome comparison against a linked meeting
(decisions only from the meeting's own notes and Alan-confirmed items).
IndexedDB version 5 adds a `preparations` store only; preparation
context excludes documents shared with every client.

Tests run (21 Nov 2026): `npm test` 41 files / 358 tests passed;
`npm run typecheck` clean; `npm run build` ok; `npm run e2e` 73/73
(the 65 existing checks unchanged, plus 8 for this page, including a
real Hindi briefing transcription and the outcome comparison).

## Phase 1: Project Intelligence

Done and tested:
- Projects per client: create, open, delete; sources: folder (macOS dialog),
  ZIP, uploaded files, GitHub repository + branch (read-only token).
- Reading in the main process only, read-only; exclusions (secrets,
  dependencies, builds, lock files, binaries, dumps, .gitignore, owner list);
  secret values hidden before storing; frameworks detected (Laravel,
  Flutter, React, Next.js, Vue, Node.js).
- Incremental updates (content hash), deleted files removed.
- Laravel / Flutter / JS / SQL structure with file and line; app API calls
  linked to server routes.
- Search: keyword ranking with symbol and path boosts, symbol search, exact
  search; "Search the code" on the project page.
- Live replies: the client's code index is loaded at session start, best
  code per turn goes into the request with path:lines, project outline in
  the system prompt, "From your code" under the replies.
- Isolation: code read only through one client; another client's code is
  never loaded (unit-tested).

Tests run (20 Nov 2026): `npm test` 38 files / 345 tests passed;
`npm run typecheck` clean; `npm run e2e` 65/65 with a sample Laravel +
Flutter folder (`tests/fixtures/sample-project`): folder read (8 files,
.env and vendor left out), frameworks found, controller found by name with
file:line, exact search, dependencies not indexed, page fits 900/1280 px.
GitHub tested with a stand-in for GitHub's server (`tests/main/projects.test.ts`);
not yet with a real token and repository.

Not done yet:
- Meaning-based (embedding) search (local model) — keyword + symbol search
  only for now.
- Automatic re-sync (watching folders, polling GitHub); today "Update" is
  pressed by hand.
- Not yet tried on the real FacilityMate code (needs the owner's folder,
  ZIP or GitHub token).
