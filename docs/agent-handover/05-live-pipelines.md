# 5. Live pipelines (audio, Whisper, AI, copilot)

This is the part that must keep working as it is. Read the code before
changing anything here, and run `npm run e2e` after any change.

## 5.1 Session start (`SessionController.begin`, `src/renderer/lib/controller.ts`)

1. `MeetingSession.start(clientId, meetCode)` (or `resume(meeting)`) loads in
   parallel: memory (profile, client, past meetings, prepared answers, review
   items), settings, document passages for this client (+ shared ones), this
   client's code index (`db.codeFor`) and projects. Builds the stable system
   prompt (`buildSystem`) once.
2. Warms the AI connection (`ai.warm('live')`, main preconnects to the
   provider origin).
3. Creates `ListeningEngine` (call audio + optional mic) and starts it;
   preloads the voice-instruction model if it is already downloaded.
4. Shows the copilot; publishes every state change to it (`copilot:publish`).

## 5.2 Audio → text (`src/renderer/audio/engine.ts`)

- **Call audio**: `navigator.mediaDevices.getDisplayMedia({video:true, audio:true})`
  (video tracks stopped) = macOS system audio through Electron's CoreAudio
  tap (macOS 14.2+, permission "Screen & System Audio Recording"). In tests,
  a WAV file is played instead (`testCallAudioUrl`).
- **Microphone**: `getUserMedia` with echo cancellation, noise suppression,
  auto gain. Off when `listenToMic` is false.
- Both feed an `AudioContext` at 16 kHz → `capture.worklet.js` → 20 ms
  frames → `VoiceDetector` (`src/core/audio/vad.ts`): energy against an
  adaptive noise floor, pause `pauseMs` (default 800 ms, max 1200 live),
  pre-roll, minimum speech, maximum utterance length.
- Each utterance is queued; **client utterances are transcribed first**.
  `Transcriber` (`transcriber.ts`) runs Whisper base.en in `asr.worker.ts`
  (WebGPU fp32 or WASM q8; warmed up on 1 s of silence after load).
  `cleanTranscript` drops sound tags and known Whisper "ghost" phrases.
- `onSpeech(source, text, at)` → `MeetingSession.addSpeech`.
- `onVoice` (speech started) re-warms the AI connection.
- `setMuted('me', true)` replaces mic frames with silence (used while Alan
  records a voice instruction); the call audio is untouched.
- Warnings: no call audio permission; mic hears speech but call audio hears
  nothing (`micOnlyWarning`, after 3 mic utterances).

## 5.3 Transcript → replies (`src/core/meeting/session.ts`)

1. `addSpeech`: own-voice filter (read-aloud text heard back), echo filter
   (mic line repeating the client = speakers, dropped), then `onLine`.
2. Client line → saved (draft save chain) → prepared answer match →
   `analyseIntent(newest sentence, previous)` → `suggest({auto:true})` when
   it needs a reply (or always with `replyTo: 'everything'`), else shows
   "No reply needed".
3. `suggest`: `currentTarget()` = the client's current **turn**
   (`latestClientTurn`: lines since Alan last really answered, 20 s gaps, ≤5
   lines / 1,200 chars) + intent guidance + documents (BM25, 2,400 chars) +
   project code (CodeIndex, 3,200 chars). Same words already answered
   automatically → skipped. Older request aborted.
4. `buildSuggestUser` + system → `deps.run('live', …)` → `remoteRun` → IPC →
   `AiService.start` → `runJob` (fallback) → streamed deltas.
5. `parseSuggestions` on every delta → state → copilot. `replyMs` measures
   from the client's last word to the first reply.
6. `refine(kind)` rewrites with the same target; `setStyle` re-asks;
   `setHindi` re-asks to add the `HINDI:` line.

## 5.4 Copilot (`src/renderer/copilot/main.tsx`, `src/renderer/ui/LiveView.tsx`)

Shows: listening status, "Client said" (+ intent chips, Hindi meaning),
Style, replies with read-aloud and copy buttons, "by Provider · in N s",
"From your documents", "From your code", refine buttons, Ask about my screen,
typed answer box (Hindi → English), and a sticky bottom bar:
**Suggest now ⌘⇧↵ | 🎤 Speak | End meeting**. The copilot must fit 320–420 px
wide; the dashboard 900–1280 px (checked by e2e).

## 5.5 Voice-to-Answer Refinement (built — do not rebuild)

Files: `src/renderer/ui/VoiceRefine.tsx` (`SpeakButton`, `VoicePanel`),
`src/renderer/audio/voice.ts` (`VoiceRecorder`), `controller.voiceStart /
voiceStop / voiceCancel / voiceRetry`, `session.voiceStart / voicePartial /
voiceTranscribing / voiceHeard / voiceLanguage / voiceRetry / voiceCancel`,
`src/core/meeting/voice.ts` (prompt, parser, language), worker `detect`.

1. Alan presses **Speak** (press to start/stop, or hold to talk; Esc
   cancels). Mode is "refine" on the **Detailed** reply (as it was when Speak
   was pressed).
2. The controller mutes the engine's mic source, starts its own mic stream
   (`VoiceRecorder`, memory only, max 30 s), and every 1.5 s transcribes the
   recording so far for "Hearing …" (only when the voice model is ready).
3. Stop → audio handed to the voice Transcriber (`whisper-small`,
   `language: 'english'`) → text → `session.voiceHeard` → live job with
   `buildVoiceUser` (conversation, client's words, original reply, spoken
   instruction, documents + code) → streamed `INSTRUCTION:` + `ANSWER:`.
4. In parallel, Whisper's language token decides Hindi / Hinglish / English
   (`spokenLanguage`).
5. The result panel appears **at the top of the replies**: You said ·
   language, Understood, Improved detailed reply (copy, read aloud), Retry,
   Close. The suggested replies are never changed.
6. The mic source is unmuted 0.5 s after stopping. Recording audio is never
   saved.

Measured on Alan's Mac (e2e, stand-in AI): about 1.3–1.8 s from Stop to the
improved answer for a 3 s instruction; first use is slow while the 510 MB
model downloads/loads (use Settings → Listening → Download beforehand).
The UI reminds Alan to mute himself in the call app (SARTHI cannot mute
Zoom/Meet).

Mode "translate" (say your own answer, get English) exists in the session
and controller but the current UI only exposes "refine" through the Speak
button; typed translation is the text box.

## 5.6 Read-aloud

`readAloud` setting: off / button (default) / auto (Short reply after new
replies). `controller.readAloud` → IPC `speech:say` → main `Speaker` →
`/usr/bin/say`. While speaking and 4 s after, the session drops transcribed
lines that match the spoken text (`isOwnVoice`).

## 5.7 Call detection

`CallWatcher` (main) polls every 8 s: window titles (Meet tab titles/URLs
with code, "Zoom Meeting", Teams "| Microsoft Teams" with meeting/call,
Webex) and process names (`CptHost`). A call ends after two misses.
Dashboard: notification + Home banner when a call starts with no session;
"call ended" prompt during a session; auto-end after 2 min.

## 5.8 After the call

`session.end()` → transcript saved → `summarise` (summary job) → notes,
practice phrases, proposals (`replaceProposals`) → Live page shows notes,
proposals to confirm, coaching, follow-up email button.
