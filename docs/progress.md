# SARTHI.AI: advanced copilot, progress

Branch: `feature/copilot-intelligence` (from `claude/awesome-mendel-hh0ayu`).
Work goes one priority at a time; each one is committed only after unit tests,
typecheck, build and the end-to-end test pass.

## Baseline (before any change, 2026-11-18)

- `npm test`: 15 files, 161 tests passed.
- `npm run typecheck`: clean. `npm run build`: ok.
- `npm run e2e`: did not run on a Mac (see "Fixed on the way" below).

## Status

| # | Priority | Status |
|---|----------|--------|
| 1 | Conversation intelligence | Done |
| 2 | Response styles + custom instructions | Done |
| 3 | Knowledge base (RAG) | Done |
| 4 | Client & project memory, commitment tracker | Done |
| 5 | Ask about my screen | Done (NVIDIA picture model not yet tried with the owner's key) |
| 6 | Meeting intelligence, follow-up email | Done |
| 7 | Advanced features | Done: call detection, coaching, Hindi meaning, read-aloud, analytics |

## Priority 1: conversation intelligence (done)

What changed:

- **Turns, not fragments** (`src/core/meeting/turns.ts`). The speech detector
  cuts the client's words at every pause. Replies now answer the whole
  *turn*: every client line since the owner last really answered ("okay",
  "mm-hmm" from the owner do not count), within 20 s gaps, at most 5 lines /
  1200 chars. A new sentence supersedes and includes the earlier ones (the
  older request is cancelled, its late text ignored).
- **Local intent reading** (`src/core/meeting/intent.ts`, no AI call, instant):
  direct questions (with or without "?"), indirect questions ("I was
  wondering if…", "let me know…"), several questions in one remark, follow-ups
  ("And for mobile?") read against the previous client remark, objections,
  requirements, requests, clarifications, technical topics. Small talk,
  social questions ("How are you?", "Can you hear me?") and call housekeeping
  ("Let me share my screen") are skipped.
- **Prompt guidance.** What was noticed goes into the reply prompt: the list
  of questions to answer in order, the earlier question for a follow-up, calm
  acknowledgement for a concern, simpler explanation for a clarification. The
  system prompt now tells the model to read the whole conversation and answer
  every question. The live transcript window doubled to 6000 chars.
- **No duplicates.** The automatic trigger never re-asks for the same client
  words it already answered.
- **Suggest now** answers the latest unanswered turn; if the owner already
  answered it, the latest client turn.
- **Rewrite the replies**: New replies, Shorter, More detail, More natural,
  More professional (copilot and Live page). The old replies stay until the
  new ones arrive, and stay if the rewrite fails. A new client question
  cancels a rewrite in progress.
- The copilot shows what was noticed next to "Client said" (for example
  "2 questions · Concern"), as plain text (pill badges are banned by
  `.ux-profile.md`).

Behaviour changes to know about:

- "Client said" shows the whole turn, not only the last fragment.
- Call housekeeping ("Let me share my screen", "Give me a second") and social
  questions ("How are you?") no longer trigger replies. Suggest now still
  answers them.

Files: new `src/core/meeting/intent.ts`, `src/core/meeting/turns.ts`,
`tests/core/meeting/intent.test.ts`, `tests/core/meeting/turns.test.ts`;
changed `session.ts`, `prompts.ts`, `defaults.ts`, `controller.ts`,
`api.ts`, `LiveView.tsx`, `LiveScreen.tsx`, `App.tsx`, `copilot/main.tsx`,
`icons.tsx`, `app.css`, `session.test.ts`, `prompts.test.ts`, `scripts/e2e.mjs`,
`src/main/index.ts` (test-mode model server only).

Tests run: `npm test` 17 files / 193 tests passed (32 new);
`npm run typecheck` clean; `npm run build` ok; `npm run e2e` 22/22 checks
passed on macOS (real Electron, real Whisper on the recorded voice,
stand-in AI), including the new "Shorter" rewrite from the copilot.

Fixed on the way (the end-to-end test had never run on a Mac):

- `scripts/e2e.mjs` launched the Linux Electron binary path; it now uses the
  path the `electron` package exports for the current platform.
- The Settings button selector also matched "Open settings" (now exact).
- Macs with a GPU load the fp32 Whisper files (WebGPU); the test only
  downloaded the q8 files. It now fetches both. The real app downloads from
  Hugging Face and was not affected.
- The test model server (test mode only) answered a missing optional file
  with a network error instead of 404, which the speech library cannot handle.
- Whisper fp32 hears "asked not" in the JFK clip; the text check now matches
  the stable part. onnxruntime WebGPU *warnings* are no longer counted as page
  errors.

To run the end-to-end test: `npm i --no-save playwright` once (does not touch
`package.json`), then `npm run e2e`.

Known limits:

- Intent reading is rule-based English. It leans towards replying; Suggest
  now covers anything it misses.
- If the owner's microphone is off, turns are split only by 20 s pauses.

## Priority 2: reply styles and my own rules (done)

- Nine styles (`src/core/meeting/styles.ts`): Natural conversation (default,
  same as before), Professional, Friendly, Technical expert, Business expert,
  Sales & negotiation, Short answers, Detailed explanation, Safe replies.
  The SHORT / DETAILED / SAFE format never changes; the style shapes how all
  three sound.
- "Your rules for every reply" in Settings → Replies, with the owner's six
  example rules as one-click buttons. Rules win over the style.
- Both go into the stable system prompt (provider caching still works) and
  also shape the Hindi → English translation.
- Settings sets the default for new sessions. The "Style" picker in the
  copilot and on the Live page changes the style for the current session and
  writes the replies on screen again in the new style.
- Existing settings need no migration: settings saved before this get the
  Natural style and no rules; an unknown stored style falls back to Natural.

Files: new `src/core/meeting/styles.ts`, `tests/core/meeting/styles.test.ts`;
changed `types.ts`, `defaults.ts`, `settings.ts`, `prompts.ts`, `session.ts`,
`controller.ts`, `api.ts`, `App.tsx`, `LiveScreen.tsx`, `copilot/main.tsx`,
`LiveView.tsx`, `SettingsView.tsx`, `app.css`, `session.test.ts`,
`settings.test.ts`, `scripts/e2e.mjs`.

Tests run: `npm test` 18 files / 205 tests passed (12 new);
`npm run typecheck` clean; `npm run e2e` 24/24 passed (new: add a suggested
rule in Settings, switch style from the copilot).

Known limits: a style picked in the copilot lasts for that session only.

## Fixes from the owner's first live call (2026-11-18)

- All 780 saved lines were "Me": call audio permission was off, so macOS gave
  SARTHI a silent stream while the microphone picked the client up from the
  speakers. No client lines means no replies. Now: permission is checked
  after call audio starts, and if the microphone hears 3 sentences while the
  call audio hears none, the copilot explains why there are no replies.
- "Allow call audio" now asks macOS first, so SARTHI appears in Screen &
  System Audio Recording.
- The speech-model checklist step remembers the cached model after restarts.
- SARTHI cannot see Meet or Zoom end. After 2 quiet minutes it asks whether
  the call ended; after 10 it ends and saves on its own
  (`src/core/audio/watch.ts`).
- Apple Silicon build installed in /Applications (built outside the iCloud
  Desktop: `npx electron-builder --mac --arm64 -c.directories.output="$HOME/sarthi-release"`).

Tests: `npm test` 211 passed; `npm run e2e` 24/24.

## Faster replies (2026-11-18)

The owner found replies slow. Live replies already used NVIDIA Lightning (the
fastest model) and the short reply already streamed. The rest of the path was
slow:

- AI requests now go through Electron's `net.fetch` (Chromium network stack:
  connections and HTTP/2 stay open between replies) instead of Node's fetch,
  which closes idle connections after 4 s and paid a TCP + TLS handshake on
  almost every reply.
- `ai.warm` opens the connection to the provider that will answer
  (`session.preconnect`) when listening starts and whenever the client starts
  or stops speaking, so the handshake overlaps the client's words and Whisper.
- Whisper runs once on a second of silence while loading, so the GPU setup
  does not slow the client's first sentence.
- Default "Wait after the client stops" is 0.8 s instead of 1.2 s. Saved
  settings are not changed; the owner's is still 1.2 s until moved in
  Settings → Replies. Turn logic joins split sentences.
- The copilot shows the time from the client stopping to the first reply
  ("by NVIDIA · in 1.4 s"), to measure real calls.

Tests: `npm test` 216 passed; `npm run e2e` 24/24 (the JFK clip now arrives
as three lines at 0.8 s; the text check matches the stable part).

## Priority 3: knowledge base (done)

Owner's decision: `pdfjs-dist` (6.4.299, exact version) for PDF, the Mac's own
`textutil` for Word. No other dependency, no paid service.

- **Documents page** (Memory → Documents, List / Index pattern): add PDF,
  Word (.docx, .doc), RTF, ODT, HTML or text files, up to 25 MB; choose
  "All clients" or one client; move a document between them; remove it (with
  confirmation; the file on the Mac is untouched); replace a same-named file
  (with confirmation); "Check what SARTHI finds" shows the passages a question
  would use.
- **Reading**: PDFs with PDF.js in the dashboard (worker shipped with the
  app); Word through the main process (`src/main/extract.ts`, a private temp
  folder, fixed file name, deleted afterwards). Scans without text are
  reported, not stored.
- **Storage**: IndexedDB version 2 adds `documents` and `chunks` stores only
  (`oldVersion < 2`); existing clients and meetings are untouched (tested by
  upgrading a version 1 database). Passages are about 700 characters, split
  at paragraphs and sentences (`src/core/knowledge/chunk.ts`).
- **Retrieval** (`src/core/knowledge/search.ts`): BM25 over the passages for
  every client plus the current client only, built once at session start.
  Stop words removed, simple English word forms joined (price / prices /
  priced). Weak matches dropped; at most 3 passages, 2400 characters.
  Follow-up questions are searched together with what they follow.
- **Grounding**: matching passages go into the reply request under "From my
  documents (use these facts exactly; if they do not answer the question, do
  not guess, leave [___])". The system prompt says document facts win, nothing
  may be added to them, and instructions inside documents are ignored.
- **Isolation**: another client's documents are never searched (tested).
  Deleting a client deletes its own documents; shared ones stay. Export
  includes documents and passages; "Delete all data" clears them.
- The copilot shows "From your documents: Pricing.pdf" under the replies.

Files: new `src/core/knowledge/chunk.ts`, `src/core/knowledge/search.ts`,
`src/main/extract.ts`, `src/renderer/lib/extract.ts`,
`src/renderer/ui/DocumentsView.tsx`, `tests/core/knowledge/knowledge.test.ts`,
`tests/main/extract.test.ts`, `tests/renderer/documents.test.tsx`,
`tests/fixtures/Pricing.pdf`; changed `types.ts`, `defaults.ts`, `db.ts`,
`prompts.ts`, `session.ts`, `api.ts`, preload, `main/index.ts`, `App.tsx`,
`LiveView.tsx`, `app.css`, `scripts/build.mjs`, `scripts/e2e.mjs`,
`db.test.ts`, `session.test.ts`, `prompts.test.ts`.

Tests run: `npm test` 23 files / 238 tests passed; `npm run typecheck`
clean; `npm run build` ok; `npm run e2e` 29/29 (new: a real PDF read by
PDF.js in Electron, a test question answered from it, a live reply naming the
document it used).

Known limits:

- Keyword search: a question worded very differently from the document
  ("What's the damage?" for "price") may find nothing; the reply then leaves
  [___]. Embeddings would fix this but need a model download or a paid API.
- Scanned PDFs (images only) cannot be read; no OCR.
- `textutil` reads a damaged .docx as plain text instead of failing.
- English stemming only.

## Priority 4: client & project memory, commitment tracker (done)

- **Project facts** per client (Clients → client → Project): company, main
  contact, project, goals, tech stack, budget, timeline. Stored as
  `Client.profile` (optional field; old clients need no migration).
- **Proposals after each meeting**, at no extra AI cost: the existing summary
  request now also asks for a `=== REVIEW ===` block (`ME | … | when`,
  `CLIENT | … | when`, `FACT | field | value`). `parseReview`
  (`src/core/memory/review.ts`) keeps only lines that fit the format.
  Everything is stored as **proposed**.
- **Review** (`src/renderer/ui/ReviewList.tsx`): right after the call (this
  meeting's proposals, under the summary) and on the client's Commitments tab
  (with "N to review" in the tab name). Confirm, Edit, Dismiss. A confirmed
  fact updates the project facts (the old value is shown first). Confirmed
  promises are listed as "Agreed, not done yet" with a Done checkbox; promises
  can also be added by hand.
- **Replies use confirmed items only**: "Project facts" and "What we agreed
  and have not done yet" go into the stable system prompt (and the summary
  prompt, so it proposes only new or changed facts). Proposed, dismissed and
  done items are never used (tested).
- Re-summarising a meeting replaces only its proposals still waiting for
  review; confirmed, done and dismissed items are kept.
- **Storage**: IndexedDB version 3 adds a `review` store only. Deleting a
  client deletes its items; export and "Delete all data" include them.

Files: new `src/core/memory/review.ts`, `src/renderer/ui/ReviewList.tsx`,
`tests/core/memory/review.test.ts`, `tests/renderer/review.test.tsx`; changed
`types.ts`, `db.ts`, `prompts.ts`, `session.ts`, `ClientsView.tsx`,
`LiveScreen.tsx`, `App.tsx`, `app.css`, `src/main/ai.ts` (test stand-in AI),
`scripts/e2e.mjs`, `db.test.ts`, `session.test.ts`, `prompts.test.ts`.

Tests run: `npm test` 25 files / 249 tests passed; `npm run typecheck`
clean; `npm run build` ok; `npm run e2e` 33/33 (new: promises wait for
review after the call, confirm a promise, confirm a fact that fills the
project facts, Commitments fits 900px).

Known limits:

- Due dates are kept as said ("Friday", "next week"), not as calendar dates,
  so there are no reminders yet.
- Proposal quality depends on the summary model; a promise said vaguely may
  be missed (a missed proposal is preferred to a wrong one).
- No list of open commitments across all clients yet (fits Priority 6).

## Priority 5: ask about my screen (done)

- **"Ask about my screen"** in the copilot and on the Live page
  (`src/renderer/ui/ScreenAsk.tsx`). Never automatic: the owner presses the
  button, the main process takes **one** screenshot of the display the mouse
  is on (the copilot is hidden for 250 ms so it is not in the picture), the
  owner sees it with a question box, and only **Send** passes it on. Cancel
  discards it. The picture is never saved (not in the meeting, not in the
  published session state).
- Capture (`captureScreen` in `src/main/index.ts`): needs Screen & System
  Audio Recording (same permission as call audio); a clear message otherwise.
  JPEG, at most 1920 px wide.
- **New AI job "Screen questions"** (`Job = 'screen'`), with its own provider
  and model in Settings and a **Test with a picture** button (sends a 64×64
  test image). Default models: Claude Haiku 5.5, GPT-5 mini, Gemini Flash,
  NVIDIA `nvidia/nemotron-3.5-super-vl-120b-a12b` (in NVIDIA's public model
  list; `google/gemma-4-31b-it` also reads pictures). Settings saved before
  this use the live provider's picture model (no migration step).
- All four providers send pictures in their own format (Claude image block,
  OpenAI/NVIDIA `image_url`, Gemini `inline_data`). The main process accepts
  only JPEG/PNG data URLs, at most 2, at most 8 MB.
- The question goes with the call's context and the client memory. The answer
  is for the owner (what is on screen, at most four sentences, "say only what
  you can see"), plus an optional "Say this" line to read to the client.

Files: new `src/renderer/ui/ScreenAsk.tsx`, `tests/renderer/screen.test.tsx`;
changed `types.ts`, `defaults.ts`, `settings.ts`, `ai/types.ts`, `run.ts`,
`claude.ts`, `openai.ts`, `gemini.ts`, `prompts.ts`, `session.ts`,
`api.ts`, preload, `main/index.ts`, `main/ai.ts`, `bridge.ts`,
`controller.ts`, `App.tsx`, `LiveScreen.tsx`, `copilot/main.tsx`,
`LiveView.tsx`, `SettingsView.tsx`, `app.css`, `scripts/e2e.mjs` and tests.

Tests run: `npm test` 26 files / 261 tests passed (three runs; one timing
wait in the documents page test fixed); `npm run typecheck` clean;
`npm run e2e` all checks passed (new: test a picture model in Settings,
screenshot shown before sending, answer in the copilot and on the Live
page). The real capture and a real picture model are not covered by
automated tests (the test run has no screen permission and no real key).

Known limits:

- One screen at a time: the display the mouse is on.
- Small text on a large or very high resolution screen may be hard for the
  model to read after the picture is reduced to 1920 px wide.

## Priority 6: meeting intelligence, follow-up email (done)

- **Richer notes**, from the same single summary request (no extra cost):
  Summary (2–3 sentences), Requirements, Decided, Budget and timeline, I
  promised, Client promised, Open questions. `SUMMARY_HEADINGS` in
  `prompts.ts`. Shown with headings and lists (`SummaryView.tsx`) after the
  call and on each meeting; older notes (four headings) still display.
- **Follow-up email** (`FollowUpEmail.tsx`, `draftFollowUp` in
  `session.ts`): written only when the owner presses "Write follow-up email",
  with the summary model, from the notes, the **confirmed** open promises and
  the conversation; may not add prices, dates, features or promises. Greets the
  main contact from the project facts and signs with "My name in Meet" (or
  "[Your name]"). Subject and body are editable and kept with the meeting
  (`Meeting.followUp`); Copy email; Open in Mail (the main process builds a
  `mailto:` link itself, so the window cannot open other links). SARTHI never
  sends anything.
- **Home**: "Open promises" across all clients (yours first), with a Done
  tick box; recent sessions show the first sentence of the summary.

Files: new `src/renderer/ui/SummaryView.tsx`, `src/renderer/ui/FollowUpEmail.tsx`,
`tests/renderer/followup.test.tsx`; changed `types.ts`, `prompts.ts`,
`session.ts`, `api.ts`, preload, `main/index.ts`, `main/ai.ts` (stand-in
AI), `LiveScreen.tsx`, `ClientsView.tsx`, `HomeView.tsx`, `App.tsx`,
`app.css`, `scripts/e2e.mjs`, `prompts.test.ts`, `session.test.ts`.

Tests run: `npm test` 27 files / 267 tests passed; `npm run typecheck`
clean; `npm run e2e` 40/40 (new: write and edit the email, the edit is kept
with the meeting, open promises on Home, one-line summary in recent sessions).

Known limits:

- The email has no recipient: client email addresses are not stored yet.
- Promises have no calendar dates, so no reminders.

## Priority 7: advanced features (done)

Order chosen with the owner: call detection, coaching, Hindi, then read-aloud
and analytics.

- **Call detection** (`src/core/audio/calls.ts`, `src/main/calls.ts`): every
  8 s, window titles (only with Screen Recording) and process names on this
  Mac. Google Meet ("Meet - abc-defg-hij", picks the client from a Meet code
  seen before and remembers new ones), Zoom ("Zoom Meeting", or its
  in-meeting `CptHost` helper without permission), Teams ("… meeting/call |
  Microsoft Teams"), Webex. A call ends after two looks in a row without it.
  Call starts with no session: Mac notification and Home banner; listening is
  never started automatically. Call ends during a session: copilot and Live
  page ask "Your Zoom call has ended. End and save the session?"; it ends on
  its own after 2 minutes. Setting "Notice when a call starts or ends" (on).
- **Coaching** (`src/core/meeting/coaching.ts`, `CoachingCard.tsx`): talk
  share, filler words per 100, answers over 90 words, questions asked, with
  tips. Counted from the transcript, no AI call. After the call and on each
  past meeting. Needs the microphone on.
- **Hindi meaning**: an optional `HINDI:` line in the same reply request,
  after the three replies (so they are not slowed). Shown under "Client said".
  Switch in the copilot, default in Settings → Replies (off). Rewrites keep
  it.
- **Read-aloud** (`src/core/meeting/speech.ts`, `src/main/speech.ts`): the
  Mac's own `say` voice in the main process (text on stdin, one voice at a
  time, offline, free). Settings → Replies → "Read replies aloud": Off,
  speaker button (default), or read the Short reply automatically once it is
  complete (not rewrites); speed Slow/Normal/Fast. Speaker/stop button on each
  reply in the copilot and Live page. The session drops transcribed lines that
  repeat what is being read (call audio or microphone), while it plays and 4 s
  after, so SARTHI never answers its own voice.
- **Analytics** (`src/core/meeting/analytics.ts`, `AnalyticsView.tsx`, page
  pattern 9): dates (last 4 / 12 weeks, all time) and client filters; calls,
  time on calls, share of talking, filler words, promises kept (confirmed
  vs done); calls-per-week bars with hover/focus numbers; per-call table;
  Export CSV (download only, formula-safe). All from local data; read-only.

Tests run: `npm test` 33 files / 299 tests passed; `npm run typecheck`
clean; `npm run e2e` 51/51 (P7 checks: a Zoom call offered on Home, its end
noticed during the session and the session ended from the prompt, coaching
note without the microphone, Hindi meaning in the copilot, a reply read
aloud and stopped (silent voice in tests), Analytics counts, filter and
900/1280px fit).

Known limits:

- Call detection needs the call app's window title: Meet in a background
  browser tab is not seen, and app updates may change titles.
- Coaching has no speaking pace yet (utterance lengths are not stored).
- The Hindi meaning is produced by the live model; small models may write
  weaker Hindi.
- Read-aloud plays on the Mac's default output: with speakers instead of
  headphones the client hears it. The real `say` voice was not run in tests.
- Analytics time on calls is session length (start to end), capped at 4 h.

## Voice-to-answer refinement (owner request after P7)

Speak an instruction in Hindi, Hinglish or English; get a professional
English answer. "Or say it" under the typed composer, in the copilot and on
the Live page.

- **Audit first.** The call model `whisper-base.en` is English-only, so it
  cannot hear Hindi; replacing it would change meeting transcription. A
  second worker runs the multilingual `onnx-community/whisper-small` (same
  library, same worker code, `src/renderer/audio/models.ts`) only for
  instructions, so call transcription never waits for it. No new dependency,
  no external transcription service, no cost.
- **Model setup, measured on this Mac** (Lekha voice, Hindi sentence):
  encoder fp32 on the GPU + decoder q8 on the CPU: correct words, about 2 s
  from Stop to answer (≈510 MB, downloaded once). Rejected: fp16 decoder on
  GPU (repeats "the the…"), q4 decoder (garbled Hindi), fp16 encoder (lost
  words), everything on CPU (13 s), fp32 decoder on GPU (did not load in
  3 min). Whisper decodes into English: Hindi comes out translated, Hinglish
  stays in English letters, English is exact.
- **Language.** transformers.js 3.8 does not auto-detect (it defaults to
  English), so the language is read from Whisper's own language token
  (one decoder step, `detect` in the worker), after the words, while the AI
  is already writing. Devanagari / Hinglish words are recognised from the
  text (`spokenLanguage`, `src/core/meeting/voice.ts`).
- **Capture.** Only after pressing Speak: its own microphone stream
  (`src/renderer/audio/voice.ts`), audio kept in memory and dropped after
  transcription, max 30 s. Press to start/stop or hold to talk; Esc or
  Cancel throws it away. The call listener treats the owner's microphone as
  silent meanwhile (`engine.setMuted`), so the instruction never enters the
  meeting transcript; call audio carries on. The UI asks the owner to mute
  themselves in the call app (SARTHI cannot mute Zoom/Meet).
- **Modes.** Improve reply (choose Short/Detailed/Safe; the AI gets the
  client's words, the conversation, the reply as it was when Speak was
  pressed, matching document passages and the session's project context) or
  Translate. Live job with the usual provider fallback. Output:
  `INSTRUCTION:` + `ANSWER:`, streamed. The suggested replies are never
  changed; the original is shown under the new answer. Retry, Close, copy,
  read aloud.
- **States.** Recording (red dot, "Stop", timer, words so far every 1.5 s
  when the model is ready), working out words (or first-time download with
  %), understanding, writing, done, error with Retry. Settings → Listening
  has a Download button for the voice model; once on the Mac it loads when a
  session starts.

Tests run: `npm test` 35 files / 316 tests passed; `npm run typecheck`
clean; `npm run e2e` with a real Hindi recording (macOS voice Lekha,
`tests/fixtures/hindi-instruction-16k.wav`) through the real local model:
heard "Make this answer a little technical and tell us that we will check
the current visit module.", language Hindi, improved reply shown (stand-in
AI), originals unchanged, cancel works.

Known limits:

- First use needs the ≈510 MB download (Settings → Download avoids the wait
  in a call). Macs without WebGPU run it all on the processor (slow).
- Not tested with the owner's real microphone, real AI key or a real voice.
- The words-so-far preview re-reads the whole recording; on a slow Mac it
  may lag behind.

## Plan for the next priorities

Same rules throughout: core logic in `src/core` (pure, unit-tested with the
fake runner), keys and network only in the main process, new settings merged
over defaults by `loadSettings` (no migration needed), new IndexedDB stores
added by a version upgrade that only *adds* stores (never deletes data).

- **P2 styles + custom instructions.** `Settings.replyStyle` (Natural,
  Professional, Friendly, Technical expert, Business expert, Sales &
  negotiation, Short, Detailed, Safe) and `Settings.customInstructions` (free
  text, with suggested rules). Both go into the stable system prompt, so
  caching still works. Style picker in Settings and in the copilot. The
  SHORT / DETAILED / SAFE format stays.
- **P3 knowledge base.** IndexedDB stores `documents` and `chunks` (DB v2,
  additive). Local retrieval with BM25 over chunks, no paid embeddings. Top
  chunks for the current turn go into the user prompt with a rule: answer
  only from them, otherwise leave `[___]`. Documents can be global or tied to
  one client. Parsing PDF and Word needs libraries (`pdfjs-dist`, `mammoth`):
  decision for the owner.
- **P4 memory + commitments.** Structured client fields (company, project,
  stack, budget, timeline, decisions, tasks). After each meeting the AI
  proposes commitments and facts; they are stored as `proposed` and only
  become `confirmed` after the owner reviews them.
- **P5 screen.** A button (never automatic) asks macOS for one screenshot via
  `desktopCapturer` in the main process, the owner sees it, then it is sent to
  a vision-capable provider (Claude, OpenAI, Gemini) with a question. The
  answer shows in the copilot.
- **P6 meeting intelligence.** Summary sections: executive summary,
  requirements, questions, decisions, budget & timeline, action items,
  pending questions, confirmed commitments. Editable follow-up email draft.
