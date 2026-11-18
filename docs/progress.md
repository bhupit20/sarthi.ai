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
| 3 | Knowledge base (RAG) | Next; needs a decision on the PDF parser (reply speed work done first) |
| 4 | Client & project memory, commitment tracker | Planned |
| 5 | Ask about my screen | Planned |
| 6 | Meeting intelligence, follow-up email | Planned |
| 7 | Advanced features | Later |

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
