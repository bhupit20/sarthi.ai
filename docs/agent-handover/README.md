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
