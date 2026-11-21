# 7. Setup, testing and deployment

There is no server and no production environment: "deployment" means
building the Mac app and installing it on Alan's Mac. Do not install or
replace Alan's app without asking him (it closes a running call session).

## Requirements

- macOS (Apple Silicon used for development), Node.js 20+ (developed with
  Node 24), npm.
- For hearing call audio: macOS 14.2+ and the permission
  System Settings → Privacy & Security → **Screen & System Audio Recording**
  → SARTHI.AI. Microphone permission for the mic.
- An AI key for real replies (Claude, OpenAI, Gemini or NVIDIA). Not needed
  for tests.

## Local setup

```bash
git clone <repo>            # or use Alan's local folder (see branch note below)
cd sarthi.ai
git checkout feature/project-intelligence
npm install
npm run build               # → out/
npm start                   # build + run the app (dev)
```

Environment variables (all optional; for tests):

| Variable | Use |
|---|---|
| `SARTHI_TEST=1` | Test mode: fake AI providers, no global shortcuts, no notifications/mail, silent read-aloud, test screenshot |
| `SARTHI_USER_DATA` | Separate user-data folder (tests) |
| `SARTHI_TEST_CALL_AUDIO` | WAV played as the call |
| `SARTHI_TEST_VOICE_AUDIO` | WAV played as Alan's spoken instruction |
| `SARTHI_TEST_MODELS` | Folder serving Whisper models locally |
| `SARTHI_TEST_CALL_TITLES` | File whose lines act as window titles for call detection |
| `SARTHI_TEST_PROJECT_DIR` / `SARTHI_TEST_PROJECT_ZIP` | Returned by the folder/ZIP pickers in test mode |

No `.env` file is used. API keys are entered in the app (Settings) and
stored encrypted; never put keys in code, env files or docs.

## Tests (run all of these after every change)

```bash
npm test             # Vitest unit + component tests (38 files, 345 tests at 17cf6f9)
npm run typecheck    # tsc --noEmit
npm run build
npm run e2e          # build + real Electron app driven by Playwright (Mac); Linux: xvfb-run -a npm run e2e
```

- e2e needs Playwright resolvable by Node; if missing: `npm i --no-save playwright`.
- First e2e run downloads Whisper base.en, base and small into
  `e2e-out/models` (needs internet; ~2 GB). Screenshots go to `e2e-out/*.png`.
- e2e plays `tests/fixtures/jfk-16k.wav` as the client, a Hindi instruction
  (`hindi-instruction-16k.wav`, macOS Lekha voice) for Speak, indexes
  `tests/fixtures/sample-project`, and checks layouts at 320/400 px
  (copilot) and 900/1280 px (dashboard). It takes several minutes (model
  load dominates).
- Never report a test as passed unless it actually ran.

## Packaging and installing on Alan's Mac

The repository lives on the iCloud-synced Desktop; package outside it:

```bash
npx electron-builder --mac --arm64 -c.directories.output="$HOME/sarthi-release"
```

Install (only with Alan's go-ahead, when he is not on a call):

```bash
osascript -e 'quit app "SARTHI.AI"'
rm -rf /Applications/SARTHI.AI.app
ditto "$HOME/sarthi-release/mac-arm64/SARTHI.AI.app" /Applications/SARTHI.AI.app
open /Applications/SARTHI.AI.app
```

User data (`~/Library/Application Support/SARTHI.AI`, including encrypted
keys and IndexedDB) is kept across installs. IndexedDB upgrades only add
stores.

`npm run dist:mac` builds DMG + ZIP for arm64 and x64 into `release/`. An app
built on another Mac must be un-quarantined and ad-hoc signed (see
README.md); there is no notarisation.

## Git workflow

- Work on a feature branch; never overwrite uncommitted changes.
- Commit only after tests, typecheck, build and e2e pass.
- Commit messages: conventional (`feat:`, `fix:`, `docs:`, `test:`).
