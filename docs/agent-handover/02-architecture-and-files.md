# 2. Architecture, stack and files

## Stack

| Part | Technology |
|---|---|
| App shell | Electron 39 (macOS 13+ opens; hearing call audio needs macOS 14.2+) |
| UI | React 18 + TypeScript, plain CSS (`src/renderer/ui/base.css`, `app.css`), Lucide icons inlined as SVG (`icons.tsx`), fonts Bricolage Grotesque + Hanken Grotesk |
| Bundling | esbuild (`scripts/build.mjs`) → `out/` |
| Speech to text | `@huggingface/transformers` 3.8.1 (ONNX Runtime Web, WebGPU or WASM) in Web Workers |
| Storage | IndexedDB via `idb` (renderer); encrypted JSON files via Electron `safeStorage` (main) |
| PDF reading | `pdfjs-dist` 6.4.299 (renderer worker); Word/RTF via macOS `textutil` (main) |
| Tests | Vitest (+ jsdom, fake-indexeddb, Testing Library); Playwright driving the real Electron app (`scripts/e2e.mjs`) |
| Packaging | electron-builder (DMG + ZIP, arm64 + x64), hardened runtime, `build/entitlements.mac.plist` |

All dependencies are devDependencies (bundled). No backend server.

## Process model

```
┌──────────────── Main process (Node, src/main) ────────────────┐
│ windows, global shortcuts, permissions, content protection    │
│ KeyStore (AI keys, GitHub token; encrypted with safeStorage)  │
│ AiService: all AI HTTP calls (keys never leave main)          │
│ call detection (window titles + ps), screenshots, `say` voice │
│ project readers (folder / ZIP / GitHub tarball), textutil     │
└───────▲──────────────────────── IPC (preload bridge) ─────────┘
        │  window.sarthi (src/preload/index.ts, contextIsolation)
┌───────┴─────── Dashboard window (renderer) ───────────────────┐
│ React app (Home, Live, Clients, Projects, Documents, Answers, │
│ Practice, Analytics, Settings)                                │
│ SessionController: ListeningEngine (audio) + MeetingSession   │
│ Transcriber workers: Whisper base.en (call) + small (voice)   │
│ IndexedDB 'sarthi' + 'sarthi-kv'                              │
└───────▲───────────────────────────────────────────────────────┘
        │ copilot:publish (state)   copilot:act (button presses)
┌───────┴─────── Copilot window (renderer, floating) ───────────┐
│ LiveView in compact mode; sends actions to the dashboard      │
└───────────────────────────────────────────────────────────────┘
```

- **The dashboard window owns the session.** The copilot is a mirror: it
  receives `LiveSnapshot` state through the main process and sends actions
  (`CopilotAction`) back. The dashboard keeps running when hidden
  (`backgroundThrottling: false`).
- `src/core` is pure TypeScript with no Electron imports: easy to unit-test.
- AI requests from the renderer go through `remoteRun` (`src/renderer/lib/bridge.ts`)
  → IPC `ai:start` → `AiService` in main → `runJob` with the real keys →
  streamed `ai:event` messages back.

## Folder structure

```
src/
  core/                    pure logic, unit-tested
    ai/                    providers (claude, openai, gemini incl. NVIDIA via OpenAI format), SSE parsing, runJob with fallback
    audio/                 voice detector (vad), echo filter, transcript cleanup, quiet/end timers (watch), call detection (calls), resample
    knowledge/             document chunking + BM25 search
    meeting/               session (the live meeting), prompts, intent, turns, relevance (small talk), styles, prepared answers,
                           coaching, analytics, speech (read-aloud helpers), voice (spoken instructions)
    memory/review.ts       proposals (commitments, facts) parsed from the summary
    project/               Project Intelligence: files (exclusions, secrets), symbols (Laravel/Flutter/JS/SQL), search (code index), indexer
    shared/                types, defaults (models, limits)
    storage/               IndexedDB (db.ts), key-value store (kv.ts), settings/profile (settings.ts)
  main/                    Electron main process
    index.ts               windows, protocol 'sarthi://', IPC handlers, shortcuts, permissions, screenshots, mail, notifications
    ai.ts                  AiService (+ fake providers for tests, TEST_IMAGE)
    secrets.ts             KeyStore (encrypted keys)
    calls.ts               CallWatcher
    speech.ts              Speaker (macOS `say`)
    projects.ts            readFolder / readZip / GitHub (read-only) / ApprovedFolders
    extract.ts             Word/RTF text via textutil
  preload/index.ts         exposes window.sarthi (SarthiApi)
  shared/api.ts            SarthiApi interface, IPC channel names, CopilotAction
  shared/wire.ts           error serialisation across IPC
  renderer/
    dashboard/             App.tsx (navigation, copilot actions, call banner), HomeView, LiveScreen, SettingsView, services.ts
    copilot/main.tsx       the floating window
    audio/                 engine.ts (ListeningEngine), transcriber.ts, asr.worker.ts, models.ts, voice.ts (VoiceRecorder), capture.worklet.js
    lib/                   controller.ts (SessionController), bridge.ts (remoteRun), extract.ts (PDF), projectSync.ts
    ui/                    LiveView, VoiceRefine (Speak button + panel), ScreenAsk, ListeningStatus, ClientsView, ReviewList,
                           SummaryView, FollowUpEmail, CoachingCard, DocumentsView, AnswersView, PracticeView, AnalyticsView,
                           ProjectsView, ui.tsx (Banner, EmptyState, PageHead, CopyButton, ConfirmProvider), icons.tsx, CSS
tests/                     Vitest tests mirroring src (core, main, renderer) + fixtures
  fixtures/                jfk-16k.wav (call audio), hindi-instruction-16k.wav (macOS Lekha voice), Pricing.pdf, sample-project/ (Laravel + Flutter)
scripts/build.mjs          bundles main, preload, two windows, ASR worker; copies worklet, ONNX wasm, pdf worker
scripts/e2e.mjs            end-to-end test of the real app (Playwright + Electron)
build/                     icon, entitlements
docs/                      plans, progress, status, this handover
CLAUDE.md, .ux-profile.md  agent and UI rules
```

## Most important files

| File | Why it matters |
|---|---|
| `src/core/meeting/session.ts` | `MeetingSession`: transcript, when to ask for replies, prompt assembly, streaming parse, refine, quick type (Hindi→English), screen questions, voice refinement, end + summary. The heart of the live experience. |
| `src/core/meeting/prompts.ts` | System prompt (stable, cacheable), reply request, summary, follow-up email, quick type, screen prompts, refine instructions, parsing helpers. |
| `src/renderer/lib/controller.ts` | `SessionController`: one live session; connects ListeningEngine → MeetingSession; quiet/call-ended handling; read-aloud; voice recording; publishes to the copilot. |
| `src/renderer/audio/engine.ts` | Captures call audio (`getDisplayMedia` audio = macOS system audio) and mic, VAD, transcription queue (client first), mute of the mic source during voice instructions. |
| `src/renderer/audio/asr.worker.ts` | Whisper in a worker; model/precision choice; language detection for voice. |
| `src/core/ai/run.ts` | Provider order and fallback (first-token timeout 4 s). |
| `src/main/ai.ts` | Where keys are added and HTTP happens; `fakeProviders` for tests. |
| `src/main/index.ts` | All IPC handlers and security-sensitive main-process code. |
| `src/core/storage/db.ts` | Database schema and every query, including client isolation of code. |
| `src/renderer/ui/LiveView.tsx` | The live UI shared by the copilot (compact) and the Live page. |

## IPC API (`window.sarthi`, defined in `src/shared/api.ts`)

| Group | Methods |
|---|---|
| `keys` | `status()`, `set(provider, key)` — keys are write-only from the UI |
| `ai` | `start(id, job, request, settings)`, `cancel(id)`, `warm(job, settings)`, `onEvent`, `test(provider, model, withImage?)`, `models(provider)` |
| `calls` | `watch(enabled)`, `onState`, `notify(title, body)` |
| `projects` | `pickFolder()`, `pickZip()`, `read(jobId, source, rules)`, `onBatch`, `cancel(jobId)` |
| `github` | `status()`, `setToken(token)`, `repos()`, `branches(repo)` |
| `speech` | `say(text, wpm)`, `stop()`, `onState` |
| `mail` | `compose(subject, body)` — main builds the `mailto:` itself |
| `screen` | `capture()` — one screenshot of the display under the mouse, copilot hidden while taken |
| `docs` | `extractText(name, data)` — Word/RTF via textutil |
| `copilot` | `show/hide/toggle`, `publish(state)`, `onState`, `act(action)`, `onAction` |
| `permissions` | `status()`, `requestMicrophone()`, `openSettings(kind)` |
| other | `onShortcut`, `platform`, `version`, `test` (only when `SARTHI_TEST=1`) |

`CopilotAction` types: suggestNow, refine, setStyle, keepListening,
askScreen, dismissScreen, setHindi, quickType, readAloud, stopReading,
voiceStart, voiceStop, voiceCancel, voiceRetry, end, dismissError,
openDashboard.

## Security model (keep it)

- `contextIsolation: true`, `nodeIntegration: false`; the renderer only gets
  the typed bridge.
- Keys and the GitHub token are stored encrypted (macOS Keychain-backed
  `safeStorage`) in `keys.json` / `github.json` in the app's user-data folder
  with mode 0600; never sent to windows, scrubbed from error messages.
- The app is served from a custom protocol `sarthi://app/` restricted to
  `out/renderer`.
- Only folders Alan picked in the macOS dialog can be read
  (`approved-folders.json`); links are never followed; project code is never
  executed.
- Windows use `setContentProtection(true)` (hidden from screen sharing where
  macOS allows).
