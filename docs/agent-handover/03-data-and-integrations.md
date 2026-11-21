# 3. Data, schema and integrations

There is no server and no REST API of SARTHI's own. "APIs" here means the
internal IPC bridge (see `02-architecture-and-files.md`) and the external
services SARTHI calls.

## Storage locations (on Alan's Mac)

| What | Where | Notes |
|---|---|---|
| Clients, meetings, documents, proposals, projects, code index | IndexedDB database **`sarthi`** (renderer, dashboard origin `sarthi://app`) | Schema below |
| Settings, profile, prepared answers | IndexedDB key-value database **`sarthi-kv`** (`src/core/storage/kv.ts`), keys `settings`, `profile`, `prepared` | Settings are merged over `DEFAULT_SETTINGS` on load (`loadSettings`), so new settings need no migration |
| AI provider keys | `~/Library/Application Support/SARTHI.AI/keys.json` | Encrypted per value with `safeStorage`; mode 0600 |
| GitHub token | same folder, `github.json` | Same encryption |
| Folders allowed to be read | same folder, `approved-folders.json` | Plain list of absolute paths Alan picked |
| Whisper models | Chromium Cache Storage `transformers-cache` | Downloaded from Hugging Face once |

Never print, log or copy the contents of `keys.json` or `github.json`.

## IndexedDB `sarthi` (version 4, `src/core/storage/db.ts`)

Upgrades only **add** stores; nothing is ever dropped or rewritten. Rule for
future work: never perform a destructive migration silently.

| Store (key) | Indexes | Record type (`src/core/shared/types.ts`, `src/core/project/indexer.ts`) |
|---|---|---|
| `clients` (id) | — | `Client { id, name, notes, importedNotes, meetCodes[], createdAt, importedDocIds?, profile?: {company, contact, project, goals, stack, budget, timeline} }` |
| `meetings` (id) | clientId | `Meeting { id, clientId, meetCode, startedAt, endedAt \| null, transcript: TranscriptLine[] {speaker, text, at, own}, summary, practice?, followUp? {subject, body} }` |
| `documents` (id) | clientId | `KnowledgeDoc { id, name, kind pdf\|word\|text, clientId ('' = every client), addedAt, chars, passages }` |
| `chunks` (id) | docId, clientId | `KnowledgeChunk { id, docId, clientId, docName, index, text }` |
| `review` (id) | clientId, meetingId | `Commitment { kind 'commitment', owner me\|client, text, due, status proposed\|confirmed\|done\|dismissed }` or `FactProposal { kind 'fact', field, value, status }`, both with `id, clientId, meetingId, createdAt` |
| `projects` (id) | clientId | `Project { id, clientId (required), name, description, frameworks[], exclude {dirs[], patterns[]}, sources: ProjectSource[], createdAt }` |
| `projectFiles` (id = `projectId:sourceId:path`) | clientId, projectId, source [projectId, sourceId] | `StoredFile { projectId, clientId, sourceId, path, language, hash, size, text (secrets hidden) }` |
| `codeChunks` (id) | clientId, projectId, source, fileId | `StoredChunk { path, language, startLine, endLine, text, projectId, clientId, sourceId, fileId }` |
| `codeSymbols` (id) | clientId, projectId, source, fileId | `StoredSymbol { kind, name, path, line, detail?, projectId, clientId, sourceId, fileId }` |

`ProjectSource { id, kind folder|zip|files|github, label, folderPath?, repo?, branch?, status new|indexing|ready|error, error?, syncedAt, files, symbols, skipped }`.

Relationships: a **client** has many meetings, documents (plus documents for
every client), review items and projects. A project has many sources; each
source has many files; each file has many chunks and symbols. `deleteClient`
cascades to all of them (documents for every client stay).

Key queries: `passagesFor(clientId)` (this client's passages + shared ones),
`codeFor(clientId)` (this client's code only, filtered twice),
`projectFiles(clientId, projectId)` (empty for another client's project),
`sourceHashes` + `applyIndex` (incremental indexing), `replaceProposals`,
`exportAll` (JSON backup without keys and without code text), `deleteAll`.

## Settings (`Settings` in `types.ts`, defaults in `defaults.ts`)

`replyStyle`, `customInstructions`, `keys` (placeholders in the renderer;
real keys in main), `live` / `summary` / `screen` = `{provider, model}`,
`fallbackOrder`, `pauseMs` (default 800, capped at 1200 for live),
`myMeetName`, `replyTo` (`questions` = skip small talk | `everything`),
`googleClientId` (unused), `listenToMic`, `detectCalls`, `clientInHindi`,
`readAloud` (`off` | `button` | `auto`), `readAloudSpeed`.

Prompt size limits (`LIMITS`): transcript 6,000 chars, documents 2,400,
project code 3,200, profile 4,000, client notes 4,000, imported notes 12,000,
past summaries 6,000 (last 5).

## AI providers (`src/core/ai`)

| Provider | Format | Default models (live / summary / screen) |
|---|---|---|
| Claude | Anthropic Messages, SSE | `claude-haiku-5-5` / `claude-opus-5-5` / `claude-haiku-5-5` |
| OpenAI | Chat Completions, SSE | `gpt-5-nano` / `gpt-5-mini` / `gpt-5-mini` (not confirmed against docs; use Test) |
| Gemini | streamGenerateContent | `gemini-flash-latest` (all) |
| NVIDIA | OpenAI-compatible (build.nvidia.com) | `nvidia/nemotron-3.5-lightning-30b-a3b` / `google/gemma-4-31b-it` / `nvidia/nemotron-3.5-super-vl-120b-a12b` |

Jobs: `live` (replies, refine, quick type, voice), `summary` (notes, email),
`screen` (screenshots). `runJob` tries the job's provider, then
`fallbackOrder`, skipping providers without a key; switches if the first
token takes over 4 s (when another provider is left) or on error; no
fallback once text has been shown. `warm()` preconnects to the provider when
a session starts and whenever the client starts speaking. Images go as
Claude image blocks, OpenAI/NVIDIA `image_url`, Gemini `inline_data`.

Tests never call real providers: `SARTHI_TEST=1` makes `AiService` use
`fakeProviders()` (`src/main/ai.ts`), which return canned text per prompt
type.

## Speech models (Whisper via transformers.js)

| Use | Model | Precision | Size |
|---|---|---|---|
| Call audio and mic (English) | `onnx-community/whisper-base.en` | WebGPU fp32, or WASM q8 | ~80–300 MB |
| Spoken instructions (Hindi/Hinglish/English) | `onnx-community/whisper-small` | encoder fp32 on WebGPU + decoder q8 on WASM (CPU q8 only if no WebGPU) | ~510 MB |

Each runs in its own worker (`asr.worker.ts`), so the call queue never
waits for voice instructions. The voice model decodes with
`language: 'english'` (Hindi comes out already translated; Hinglish stays in
Latin letters); the spoken language is read from Whisper's own language
token via one hand-run decoder step (`detect`), because transformers.js 3.8
does not auto-detect. Models load from `huggingface.co` on first use; in
tests they are served locally from `e2e-out/models` through `sarthi://app/__models__/`.

## GitHub (read-only)

`src/main/projects.ts`. Fine-grained token with **Contents: Read-only**,
checked with `GET /user`, stored encrypted. Calls: `GET /user`,
`GET /user/repos`, `GET /repos/{o}/{r}/branches`,
`GET /repos/{o}/{r}/tarball/{branch}` (unpacked with `bsdtar`, max 400 MB).
Only GET. Never push, commit or write.

## macOS integrations

- **Call audio**: `getDisplayMedia({audio:true})` → macOS system audio
  (needs Screen & System Audio Recording; macOS 14.2+).
- **Microphone**: `getUserMedia` with echo cancellation.
- **Call detection**: window titles via `desktopCapturer` (needs Screen
  Recording) + `ps -axo comm=` (Zoom's `CptHost` helper).
- **Screenshot**: `desktopCapturer` of the display under the mouse, max
  1920 px, JPEG.
- **Read-aloud**: `/usr/bin/say -r <wpm>` with text on stdin.
- **Word/RTF**: `textutil` into a private temp folder.
- **ZIP / tar**: `/usr/bin/tar` (bsdtar).
- **Mail**: `mailto:` link opened by main.
- **Notifications**: Electron `Notification`.
- **Shortcuts**: ⌘⇧Space (copilot), ⌘⇧↵ (Suggest now), registered globally.
