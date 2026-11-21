# 4. Existing features

"Verified" means covered by unit tests and/or the end-to-end test that ran on
Alan's Mac with stand-in AI. "Real use" means Alan has used it on a real call
or with a real key. Anything not marked "real use" has not been confirmed in
real use.

| # | Feature | Where | Status |
|---|---|---|---|
| 1 | Live listening: call audio (client) + mic (Alan), local Whisper | `renderer/audio/engine.ts`, `asr.worker.ts` | Verified; real use (early real-call problems were fixed: permission listing, mic-only warning, auto-end) |
| 2 | Automatic Short / Detailed / Safe replies with fallback | `core/meeting/session.ts`, `prompts.ts`, `core/ai/run.ts` | Verified; real use |
| 3 | Floating copilot + global shortcuts | `renderer/copilot`, `main/index.ts` | Verified; real use |
| 4 | Conversation intelligence (turns, intent, small-talk skipping, follow-ups, multiple questions, intent chips) | `turns.ts`, `intent.ts`, `relevance.ts` | Verified |
| 5 | Refine replies (New, Shorter, More detail, More natural, More professional) | `session.refine` | Verified |
| 6 | Reply styles (9) + Alan's own rules | `styles.ts`, Settings → Replies | Verified |
| 7 | Prepared answers (shown instantly when keywords match) | `prepared.ts`, Answers page | Verified |
| 8 | Quick type: Hindi / rough English typed → English to say | `session.quickType` | Verified |
| 9 | Speed work: preconnect, warm Whisper, 0.8 s pause, "in N s" timing | `ai.warm`, worker warm-up | Verified; Alan saw speed in use (no measured report from him) |
| 10 | Knowledge base: PDF (pdf.js), Word/RTF (textutil), text; BM25 passages in replies; "From your documents" | `core/knowledge`, `DocumentsView` | Verified |
| 11 | Client memory: notes, imported notes, project facts, previous meeting summaries in the prompt | `prompts.memorySections`, `ClientsView` | Verified |
| 12 | Commitment tracker and fact proposals: proposed after each call, count only once Alan confirms; open promises on Home | `core/memory/review.ts`, `ReviewList` | Verified (with stand-in AI output) |
| 13 | Ask about my screen: screenshot shown first, sent only on Send, answer + "say" line | `ScreenAsk`, `main captureScreen` | Verified; NVIDIA picture model not tried with a real key |
| 14 | Meeting notes (7 headings), phrases to practise, follow-up email draft (editable, opened in Mail, never sent) | `SummaryView`, `FollowUpEmail` | Verified |
| 15 | Call detection (Zoom, Meet, Teams, Webex): notification, Home banner, "call ended" prompt, auto-end after 2 min | `core/audio/calls.ts`, `main/calls.ts` | Verified with simulated window titles only |
| 16 | Quiet watch: asks after 2 min of silence, ends after 10 min | `core/audio/watch.ts` | Verified |
| 17 | Mic-only warning (call audio not reaching SARTHI) | `micOnlyWarning` | Verified; real use |
| 18 | Coaching after each call (talk share, fillers per 100, long answers, questions) | `coaching.ts`, `CoachingCard` | Verified; no speaking pace |
| 19 | Hindi meaning of the client's words (one extra `HINDI:` line, same request) | `prompts`, Live view checkbox | Verified with stand-in AI |
| 20 | Read-aloud with the Mac's voice (button or auto for Short), SARTHI ignores its own voice | `main/speech.ts`, `core/meeting/speech.ts` | Verified with a silent stand-in voice; `say` checked separately |
| 21 | Analytics page (range + client filters, KPIs, calls-per-week chart, table, CSV) | `analytics.ts`, `AnalyticsView` | Verified |
| 22 | **Voice-to-Answer Refinement** (Speak button) | `VoiceRefine.tsx`, `controller.voice*`, `session.voice*`, `core/meeting/voice.ts`, `audio/voice.ts` | Verified with a real Hindi recording through the real local model and stand-in AI; **not yet tried by Alan with his own voice or a real key** |
| 23 | **Project Intelligence** (Projects page, sources, code index, code in live replies) | `core/project/*`, `main/projects.ts`, `ProjectsView`, `projectSync.ts` | Verified with a sample Laravel + Flutter folder and stand-in GitHub; **not yet tried on real FacilityMate code or a real GitHub token** |
| 24 | Settings: providers, keys, Test (incl. picture), live model list, fallback order, listening, replies, read-aloud, export/delete data | `SettingsView` | Verified |
| 25 | Unfinished meeting resume (if the window closed mid-call) | `controller.resume` | Verified |

## How the main features work (short)

**Replies.** `MeetingSession.addSpeech` → `onLine` → if it is a client line:
prepared answer match, intent of the newest sentence → `suggest({auto:true})`
unless small talk (with `replyTo: 'questions'`). `currentTarget()` collects
the client's current turn, intent guidance, top 3 document passages and top
4 code chunks. `buildSuggestUser` builds the request; the stable
`buildSystem(memory)` holds profile, prepared answers, client notes, project
facts, confirmed promises, imported notes, past summaries, project outlines,
style and rules. Output lines `SHORT:` / `DETAILED:` / `SAFE:` (+ optional
`HINDI:`) are parsed while streaming. A newer request cancels the older one
(sequence numbers).

**Summary.** `session.end()` saves the transcript, runs the `summary` job
with `buildSummaryPrompt`, splits notes / phrases / review block
(`=== REVIEW ===` lines `ME | text | when`, `CLIENT | …`, `FACT | field | value`)
and stores proposals.

**Voice refinement.** See `05-live-pipelines.md`.

**Project Intelligence.** See `docs/project-intelligence.md`: sources are
read in main (read-only, exclusions, secret redaction), indexed in the
renderer into chunks + symbols per client, searched per client turn during
calls.

## Pages (dashboard sidebar)

Calls: Home, Live session. Memory: Clients, **Projects**, Documents, Answers,
Practice, Analytics. App: Settings.
