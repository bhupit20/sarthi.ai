# 6. Status, unfinished work, bugs and technical debt

## Last verified state (commit `17cf6f9`, 20–21 Nov 2026)

- `npm test`: 38 files, 345 tests passed.
- `npm run typecheck`: clean.
- `npm run e2e` (real Electron app on Alan's Apple Silicon Mac, stand-in AI):
  65/65 checks passed, including real Whisper on a recorded voice (English
  call audio and a Hindi instruction).
- Installed build in `/Applications/SARTHI.AI.app` is `17cf6f9`.
- Git: work is on local branch `feature/project-intelligence` (built on
  `feature/copilot-intelligence`). **Not pushed**: the remote has only
  `claude/awesome-mendel-hh0ayu` at `49b7fb5`.

## Implemented vs planned

| Area | State |
|---|---|
| Live listening, replies, copilot, fallback, memory, documents, proposals, screen questions, notes, email, call detection, coaching, Hindi meaning, read-aloud, analytics | **Implemented and tested** (see `04-features.md` for what was tried in real use) |
| Voice-to-Answer Refinement (Speak) | **Implemented and tested**; not yet tried by Alan with his own voice + real AI |
| Project Intelligence: projects, sources (folder, ZIP, files, GitHub), exclusions, secret redaction, Laravel/Flutter/JS/SQL structure, keyword + symbol + exact search, code in live replies, per-client isolation of code | **Implemented and tested**; not yet tried on real FacilityMate code or a real GitHub token |
| Project Intelligence: meaning-based (embedding) search | **Planned, not built** |
| Project Intelligence: automatic re-sync (folder watching / GitHub polling) | **Planned, not built** (Update button is manual) |
| Multi-speaker awareness (diarization, speaker names, addressed-to-Alan, meeting modes) | **Planned, not built** |
| Persistent memory engine (structured decisions/requirements/corrections, memory dashboard, global/client/project levels) | **Partly exists** (summaries, confirmed promises and facts); the planned engine is **not built** |
| Meeting history timeline + search across meetings | **Not built** (meetings + transcripts exist per client) |
| Full client isolation layer | **Partly**: every record has `clientId`; code is strictly per client; documents marked "all clients" are shared with every client |
| Voice-based meeting preparation | **Not built**; idea only (see roadmap) |

## Known bugs and limits

1. **Documents for "all clients" reach every client's meeting**
   (`Db.passagesFor` returns `clientId ''` passages too). Fine for Alan's own
   price list, wrong for client-specific material uploaded as "all clients".
   Isolation work should restrict or relabel this (with Alan's approval: it
   changes existing behaviour).
2. Remote participants are one voice ("Client"); no speaker separation.
3. Google Meet is only detected when its tab is the visible tab of a browser
   window; app updates can change window titles.
4. Content protection: on macOS 15+, apps that capture with
   ScreenCaptureKit may still capture SARTHI's windows; advise sharing a
   single window.
5. Voice model: ~510 MB first download; Macs without WebGPU run everything on
   the CPU (~13 s per instruction measured). The "Hearing…" preview
   re-transcribes the whole recording every 1.5 s (fine for ≤30 s).
6. Hindi meaning and Hindi/Hinglish understanding depend on the live model;
   small/fast models may produce weaker Hindi.
7. Coaching has no speaking pace (utterance timings are not stored).
8. Project index lives entirely in IndexedDB and is loaded fully into memory
   at session start (`codeFor`); very large repositories (many thousands of
   files) could be slow or heavy. Limits: 400 KB per file, 20,000 files per
   source, 400 MB archive.
9. Only the root `.gitignore` of a project is honoured (not nested ones).
10. Flutter/Laravel parsing is pattern-based (regex), not a real parser:
    unusual formatting can be missed; it never runs code.
11. During one e2e run a Projects screenshot showed the previous search's
    results after a new search, although the test saw the new "Nothing
    found" text. Probably screenshot timing; not confirmed.
12. GitHub tarball download is held fully in memory before unpacking
    (400 MB cap).
13. The default OpenAI and Gemini model IDs were not confirmed against
    official docs (use Settings → Test).

## Technical debt

- Leftover types from the Chrome extension in `src/core/shared/types.ts`:
  `CaptionEvent`, `ContentMessage`, `PanelMessage`, `ShareSurface`; setting
  `googleClientId` (Google Drive/Calendar import was in the extension, not
  wired in the desktop app); `Settings.myMeetName` (a Meet-era setting) is now
  only used to sign the follow-up email draft.
- `Settings.keys` exists in renderer settings but real keys live in main;
  `remoteRun` strips them. Keep it that way.
- `session.ts` (~700 lines) and `prompts.ts` are large; split carefully only
  with tests.
- `e2e-out/models` holds ~1.9 GB of test models, including unused precision
  variants of whisper-small (q4, fp16, fp32 decoder) from speed experiments;
  can be deleted (they re-download as needed).
- Bundle: everything is a devDependency and bundled; `npm audit` not reviewed
  recently.
- Tests use some sample names and an older owner name in strings (e.g.
  e2e follow-up email); harmless.
- The `release/` folder inside the iCloud-synced Desktop caused packaging
  problems; builds are made with `-c.directories.output="$HOME/sarthi-release"`.
