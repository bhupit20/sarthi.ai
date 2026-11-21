# 9. Instructions for the next coding agent

## Must not be changed (without Alan's explicit approval and full tests)

1. **Live call flow**: `ListeningEngine` (call audio + mic, VAD, client-first
   queue), Whisper base.en transcription, `MeetingSession` reply trigger
   (turns, intent, small-talk skipping), Short / Detailed / Safe format and
   parsing, Suggest now (⌘⇧↵), copilot window and ⌘⇧Space, provider fallback
   (`runJob`), preconnect/warm-up. It must keep working **as is**.
2. **Voice-to-Answer Refinement** (Speak button, whisper-small worker,
   `VoicePanel` above the replies). Do not rebuild or move it; Alan already
   rejected two other layouts.
3. **Key handling**: keys and the GitHub token only in the main process,
   encrypted; never in renderer state, logs, prompts, docs or commits.
4. **Local-first privacy**: Whisper runs locally; raw audio is never sent to
   AI providers; no paid external services without Alan's approval.
5. **Client data isolation**: never send one client's documents, code,
   meetings or memory into another client's prompts.
6. **Database**: IndexedDB upgrades only add stores; never silently drop,
   rename or rewrite user data.
7. **Read-only GitHub**: GET requests only; never push, commit or modify.
8. Existing features listed in `04-features.md`.

## Rules Alan set for development

- Audit before coding; reuse existing infrastructure; avoid new dependencies
  unless needed (ask when they add cost, risk or size).
- Ask Alan only for decisions that significantly affect existing
  functionality, security, privacy, user data or cost; otherwise decide and
  report.
- Work on a feature branch; never overwrite uncommitted changes.
- After every task: `npm test`, `npm run typecheck`, `npm run build`,
  `npm run e2e`. Never claim a test passed unless it ran. Do not use mock data
  as proof that an integration works with real services.
- Keep `docs/implementation-status.md` and the feature docs up to date
  (what was built, files, decisions, tests and results, measured
  performance, limits).
- Report to Alan after each phase in plain, short English.
- UI: follow `.ux-profile.md` and `CLAUDE.md` (name the page pattern before
  building a page; copilot 320–420 px, dashboard 900–1280 px; sentence case;
  Lucide icons; WCAG AA; destructive actions confirmed).
- Do not install over Alan's app or change macOS settings yourself; Alan
  installs/approves. He may be on a live call.

## Priorities (in order)

0. **Get the code onto GitHub**: ask Alan to push `feature/copilot-intelligence`
   and `feature/project-intelligence` (or work in his local folder). Nothing
   after `49b7fb5` is on the remote.
1. **Try Project Intelligence on real FacilityMate code** with Alan (folder,
   ZIP or GitHub token); fix what the real code reveals (parsers, exclusions,
   speed).
2. Finish Phase 1: meaning-based search (local embeddings), automatic
   re-sync.
3. Phase 2: multi-speaker awareness + meeting modes (decisions in
   `08-roadmap.md`).
4. Phase 3: persistent memory engine + memory dashboard.
5. Phase 4: client isolation layer (incl. the "all clients" documents
   question) and automatic client selection.
6. Phases 5–6: integration, measured performance, security review.

## Dependencies between features

- Meeting timeline speakers and "addressed to Alan" depend on
  multi-speaker awareness.
- Memory engine items need the client/project model (exists) and should
  reuse the proposal/confirm flow (`review` store).
- Learning from corrections can hook into voice refinement results and typed
  corrections, but must not change how Speak works.
- Isolation applies to everything; build new stores with `clientId` and
  per-client queries from the start.

## Useful starting points in code

- Add a prompt section: `src/core/meeting/prompts.ts` (`memorySections`,
  `buildSuggestUser`), plus a test in `tests/core/meeting/prompts.test.ts`.
- Add live context: `MeetingSession.begin` (load once) and `currentTarget`
  (per turn).
- Add a store: `openDb` upgrade block (version 5) + `Db` methods + tests in
  `tests/core/storage` with fake-indexeddb.
- Add an IPC call: `src/shared/api.ts` (type + channel), `src/preload/index.ts`,
  handler in `src/main/index.ts`.
- Add a page: `src/renderer/ui/*View.tsx`, nav entry in
  `src/renderer/dashboard/App.tsx`, e2e steps in `scripts/e2e.mjs`.
- Test fake AI answers: `fakeProviders()` in `src/main/ai.ts`.

## Contact and context

The product owner is Alan. English is his second language: write UI text and
reports in short, plain English. Real call usage matters more than tests:
when in doubt, ask Alan to try it on a real call and report back.
