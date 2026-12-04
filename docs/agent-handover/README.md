# SARTHI.AI — handover for the next coding agent

Written 21 Nov 2026 from a full inspection of the repository at commit
`17cf6f9` (branch `feature/project-intelligence`). The owner of the product is
**Alan**. Read this file first, then the numbered files in order.

| File | What it covers |
|---|---|
| [01-overview-and-workflow.md](01-overview-and-workflow.md) | What SARTHI is, who it is for, the full user workflow |
| [02-architecture-and-files.md](02-architecture-and-files.md) | Stack, process model, folder structure, important files, IPC API, security model |
| [03-data-and-integrations.md](03-data-and-integrations.md) | IndexedDB schema and relations, settings, key storage, AI providers, Whisper, GitHub, macOS integrations |
| [04-features.md](04-features.md) | Every existing feature, how it works, and whether it is verified |
| [05-live-pipelines.md](05-live-pipelines.md) | Audio capture → Whisper → turns/intent → prompt → providers → copilot; voice refinement; read-aloud; call detection |
| [06-status-bugs-debt.md](06-status-bugs-debt.md) | Current status, unfinished work, known bugs and limits, technical debt |
| [07-setup-testing-deployment.md](07-setup-testing-deployment.md) | Local setup, configuration, tests, packaging and installing on Alan's Mac |
| [08-roadmap.md](08-roadmap.md) | Planned features with requirements and Alan's decisions |
| [09-instructions-for-next-agent.md](09-instructions-for-next-agent.md) | Priorities, rules, what must not be changed |

## Update, 4 Dec 2026 (Phase 2, checkpoint 3, uncommitted)

- End-of-meeting notes for long meetings are written from the notes of each part plus the last minutes (`src/core/meeting/notes.ts`, `summarise()` in `session.ts`).
- A client can be marked Hinglish (experimental; English is the default): the call then uses `whisper-small`, English words in Roman letters and Hindi in Devanagari via a mixed-script prompt (`HINGLISH_PROMPT`). `scripts/hindi-clips.mjs` checks it on synthetic Lekha-voice clips.
- Details and SIMULATED numbers: `docs/live-reliability.md` §8.

## Update, 4 Dec 2026 (Phase 2, checkpoint 2, uncommitted)

- Who a client turn is for is decided locally in `src/core/meeting/turnClass.ts` (`classifyTurn`); unsure turns let the model reply `SKIP: <why>`. Skipped remarks show on a Skipped line with an Answer button.
- Settings has a meeting mode (one client / group). A follow-up sends the card on screen with it. A clear waiting question is answered as soon as the owner starts speaking.
- Details and SIMULATED replay numbers: `docs/live-reliability.md` §7.

## Update, 4 Dec 2026 (Phase 2, checkpoint 1)

- Phase 1 is committed (`0b17dab`) and pushed to `feature/live-reliability`.
- Phase 2 checkpoint 1 (replay harness, 5 s save debounce, slim copilot
  updates, rolling meeting notes in `Meeting.segments`) is in the working
  tree, **uncommitted** for Allen's review. See `docs/live-reliability.md` §6.
  Next: turn classification with `SKIP:`, chunked end-of-meeting notes, the
  per-client Hindi/Hinglish option.

## Update, 4 Dec 2026 (Phase 1 reliability)

- The project now lives at `/Users/allen/Projects/sarthi.ai` (moved off the
  exFAT SSD). Branch `feature/live-reliability`; the earlier reliability work
  is committed locally (`0d5f89c`, `dbd818a`), not pushed.
- Phase 1 fixes (tab switches never end a session alone, speech-worker
  watchdog, voice-based silence rule, no cancelling of answers in flight,
  explicit Used, single-provider warning, power-save block and renderer crash
  reload) are in the working tree, **uncommitted** for Allen's review. See
  `docs/live-reliability.md` §5.
- `tests/main/projects.test.ts` (`readZip`) needs macOS `/usr/bin/ditto`; it
  fails on Linux only.

## Update, 25 Nov 2026 (read this first)

Branch `feature/live-reliability` (on top of `feature/project-intelligence`,
including the uncommitted Meeting Preparation work). It changes the live
meeting on purpose, with Alan's approval. Details and root causes:
`docs/live-reliability.md`.

- Suggestions are no longer replaced while Alan reads them. A new question
  waits in a queue with its own answer; Pin / Used / Dismiss / Show.
  Replies start 0.7 s (clear question) to 1.7 s (unfinished sentence) after
  the client stops (setting: Settings → Replies → "How long to wait before
  suggesting").
- AI failures are retried, switched to another provider or the same
  provider's quick model, and reported calmly. Only an NVIDIA key is saved,
  so there is nothing to switch to until Alan adds a second key.
- **End** saves the transcript at once and writes the notes in the
  background (`session.endNow`).
- The listening engine reconnects call audio / microphone when a stream
  ends, the sound output changes, frames stop, or the call stays quiet while
  Alan is heard. Line times now use the wall clock.
- Settings → Diagnostics shows a report of the last meetings (numbers only).
- `DEFAULT_MODELS.nvidia.summary` is now the fast Lightning model (Gemma took
  a minute or more to start and often ended in HTTP 504). Alan's saved
  setting still says Gemma until he changes it; the runner now falls back to
  the quick model after 20 s.
- Launch the dev app with `open -n -a node_modules/electron/dist/Electron.app --args .`
  (not `npm start` from a terminal): macOS grants Screen & System Audio
  Recording to the app that started the process, so a terminal launch cannot
  hear the call. The installed `SARTHI.AI.app` is the right way to run it.

## The five things to know before touching anything

1. **The live call flow must keep working exactly as it does now**: listening
   to the call audio and microphone, local Whisper transcription, automatic
   Short / Detailed / Safe replies in the floating copilot, Suggest now,
   provider fallback. Change it only with tests that prove it still works
   (`npm test` and `npm run e2e`).
2. **Voice-to-Answer Refinement is built.** It is the **Speak** button in the
   copilot's bottom bar (Hindi, Hinglish or English → improved English reply).
   Do not rebuild it. See `05-live-pipelines.md`.
3. **Project Intelligence was started from scratch and is mostly done**
   (projects, folder/ZIP/files/GitHub sources, code index, code in live
   replies). Meaning-based (embedding) search and automatic re-sync are not
   built. See `06-status-bugs-debt.md` and `docs/project-intelligence.md`.
4. **Most of the work is not on GitHub.** The remote only has
   `claude/awesome-mendel-hh0ayu` at `49b7fb5`. Branches
   `feature/copilot-intelligence` and `feature/project-intelligence` (26 commits,
   everything after packaging) exist only in Alan's local clone. Ask
   Alan to push them, or work from his local folder.
5. **Never mix clients' data and never expose secrets.** API keys and the
   GitHub token live encrypted in the Electron main process only; renderer
   windows never see them.

## Other documents in `docs/`

- `progress.md` — detailed history of priorities 1–7, speed work and voice
  refinement, with the tests run for each.
- `plan.md` — the original desktop plan and decisions.
- `sarthi-master-development.md` — Phase 0 audit and the plan for Project
  Intelligence, speakers, memory and isolation, with Alan's decisions.
- `project-intelligence.md` — Phase 1 design in detail.
- `implementation-status.md` — status table for the current brief.
- `.ux-profile.md` and `CLAUDE.md` (repo root) — UI rules and agent rules.

Note: some older documents and test fixtures use Alan's previous name in
sample text; the product owner is Alan.
