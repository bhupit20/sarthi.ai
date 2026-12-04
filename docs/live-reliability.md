# Live conversation timing and long-meeting reliability

Written 25 Nov 2026 after the real meeting with Adrian on 24 Nov. Branch
`feature/live-reliability`. Alan approved the plan on 25 Nov 2026. Nothing
here is committed, pushed or deployed unless stated.

## 1. What went wrong (root causes)

### Suggestions replaced before they could be read (proven)

- `MeetingSession.onLine` started a new request for **every** client line
  that looked like a question, with no wait.
- `suggest()` blanked the replies on screen the moment a request started and
  cancelled the one in progress.
- The voice detector ends a line after 0.8 s of silence, so one question
  arrives as several lines (median line: 5 words), and each can trigger.
- There was no pin, queue or history.

Replay of the old rule on Alan's real meetings (23–24 Nov, 195 client lines):
163 automatic requests (84% of lines); median gap between requests 10.1 s;
50% came less than 10 s after the previous one.

### Sessions stopping in a long meeting (several causes)

1. **Call audio can stop without SARTHI noticing (inferred).** No handler for
   the audio stream ending or the audio engine pausing; the "only your
   microphone" warning only appears if no client was ever heard. In 5 of 6
   sessions the last 5 minutes had no client lines while the microphone kept
   producing lines. (Could also be a quiet client: the audio is not recorded,
   so this cannot be proven.)
2. **An AI failure was final (proven).** Only an NVIDIA key was saved, so no
   fallback; no retry; no timeout once only one provider is left; the error
   showed as a red banner that looks like a disconnect.
3. **Ending blocked on a slow model (proven).** The notes model (Gemma on
   NVIDIA) takes 58–107 s to start answering and often ends in HTTP 504. 6 of
   the last 8 sessions have no notes. "End" waited for it, and a new session
   could not start meanwhile ("A session is already running").
4. **Two automatic ways to end a session exist:** the call-ended check (2
   minutes after the meeting window is no longer seen, likely when the Meet
   tab is not the visible tab) and 10 minutes of silence. The stored data
   cannot show which ended each session (SARTHI kept no event log); the 10
   minute rule is ruled out (longest silence 3.3 min).
5. **Saved line times were 30–45 hours behind real time**, because the clock
   used by the listening engine does not count the Mac's sleep.

Ruled out: crashes (no reports), memory growth (cost per update under 1 ms at
4 hours), key decryption, NVIDIA's live model on 25 Nov (12 of 12 requests
fine; the failures during the meeting could not be reproduced).

## 2. What changed

### Priority 1: conversation timing and suggestion protection

| Piece | File |
|---|---|
| Wait for the end of a thought (`turnShape`, `replyWaitMs`, settings Quick / Balanced / Patient) | `src/core/meeting/turnGate.ts` |
| Answer cards: statuses, queue limits, duplicate and same-turn checks | `src/core/meeting/cards.ts` |
| Session: trigger timer, queue, pin / used / dismiss / show, background writing of waiting answers | `src/core/meeting/session.ts` |
| Queue UI (pin, used, dismiss, waiting questions, earlier answers) | `src/renderer/ui/SuggestionQueue.tsx`, `LiveView.tsx` |

Behaviour:

- A client line that needs a reply starts a short wait: **0.7 s after a clear
  question, 1.7 s when the sentence sounds cut off** (Balanced; on top of the
  detector's 0.8 s pause, so about 1.5 s and 2.5 s of silence in all). More
  words extend the wait; small talk does not; a long monologue is answered
  after 12 s at most. Suggest now never waits.
- **An answer on screen is never replaced** by a newer question's answer. The
  new question is answered in the background and waits ("1 new question is
  waiting") with its own answer; **Show** brings it up.
- The answer on screen may be taken by a newer question only after the owner
  has spoken a real answer (not "okay") since it appeared.
- Each waiting answer covers only what the client said after the answer
  before it. Repeated questions are not answered twice. At most 4 wait; the
  oldest goes to the history; waiting questions older than 10 minutes are
  dropped. The history keeps 20 earlier answers and can be shown again.
- **Pin** keeps an answer in its own panel while the screen takes the next
  question. **Used** and **Dismiss** move it to the history and bring up the
  next waiting answer. States: listening (nothing shown), processing, ready,
  displayed, pinned, pending, used, dismissed.
- Short / Detailed / Safe, Suggest now, rewrite buttons, style, Hindi
  meaning, read-aloud and Speak work on the answer on screen as before.

### Priority 2: reliability

| Piece | File |
|---|---|
| Error classes, `Retry-After`, status events | `src/core/ai/types.ts` |
| Recovery: switch at once when another option exists; retry the last option (live 1×, notes 2×) with backoff; timeouts (first word and stalled streams); the same provider's quick model after a slow notes model; calm status events | `src/core/ai/run.ts` |
| Status events reach the screen | `src/shared/api.ts`, `src/main/ai.ts`, `src/renderer/lib/bridge.ts` |
| Calm messages: "NVIDIA is slow. Trying again…", "Switching to Gemini…", "Answered by Gemini after a hiccup"; AI errors say SARTHI is still listening | `session.ts`, `LiveView.tsx` |
| **End saves the transcript at once; notes are written in the background**; a new session can start immediately | `session.ts` (`endNow`), `controller.ts`, `LiveScreen.tsx` |
| Audio: reconnect when the call or microphone stream ends, when the sound output changes, when frames stop, or when the call stays quiet while the owner is heard; resume a paused audio engine; "Reconnect call audio" button; bounded retries | `src/renderer/audio/engine.ts`, `ListeningStatus.tsx` |
| Clock fix: wall clock for line times | `engine.ts` |
| Defaults: NVIDIA notes and preparation use the fast model (was Gemma) | `src/core/shared/defaults.ts` |

The meeting (audio, transcription, transcript) and the AI request are
separate: an AI failure only sets a message on the answer being written. The
call-ended and silence auto-end rules are unchanged.

### Priority 3: diagnostics

`src/core/diagnostics/` records event names, counts, timings (median, slowest
5%, max), memory of the window (about once a minute) and the last 300 events.
It holds numbers and short codes only: text values that are not short codes
are replaced by `[text]`. The report for each meeting is kept (last 5) and
shown in **Settings → Diagnostics** with a Copy button.

## 3. Tests

See `docs/implementation-status.md` for the numbers of the last run.

- Unit: `turnGate`, `cards`, `recovery` (retry, rate limits with
  `Retry-After`, auth, timeouts, stalls, model fallback, no endless loops),
  `conversation` (fragments, multi-sentence questions, follow-ups, questions
  while an answer is shown, queue, pinning, duplicates, AI failure with the
  meeting continuing, calm notices, non-blocking end), `diagnostics`.
- **Simulated** long meetings (`longMeeting.test.ts`): 1, 2 and 4 hours of
  generated conversation with fake time, a scripted AI that fails (504, 429
  with `Retry-After`, hangs, a 10-minute outage, a rejected key), and the
  owner using pin / used / dismiss / show all the time. They check: the
  session never ends by itself, every line is kept, lists and bookkeeping stay
  bounded. They do **not** test audio hardware, the real NVIDIA service, or
  real memory use over four hours.
- Real data replay (local tool, not part of the product): Alan's saved
  meetings fed through the old and the new logic.
- End-to-end: the real app with a recorded voice, fake AI.

## 4. Limits

- No four-hour test with real audio or the real AI has been run. The
  simulated tests prove the logic, not the whole chain.
- Whether the call audio really stops in long meetings could not be proven
  from saved data. The new diagnostics and reconnect events will show it in
  the next long meeting: look at **Settings → Diagnostics** for
  `audio.call.ended`, `audio.devicechange`, `audio.frames-stopped`,
  `audio.call.quiet`, `ai.retry`, `ai.switch`, `ai.failed`.
- Automatic reconnection of call audio relies on macOS giving it back
  without a click; if it asks again, the "Reconnect call audio" button is
  there.
- Provider switching needs a second API key. Only NVIDIA is saved today.
- Reading aloud is not started for an answer that is brought up from the
  queue (only for new ones).
- Transcripts saved before 25 Nov keep their wrong line times.

## 5. Phase 1 follow-up (4 Dec 2026, uncommitted until reviewed)

Fixes for the remaining causes of sessions ending or freezing in long meetings,
found in the takeover audit.

| Item | What changed | Files |
|---|---|---|
| 1. Tab switches | Losing the call window title (switching away from the Meet tab) no longer ends the session by itself; it only asks, and auto-end needs real silence too | `src/core/audio/watch.ts`, `src/renderer/lib/controller.ts` |
| 2. Speech worker watchdog | A worker that crashes (`onerror`), sends something unreadable (`onmessageerror`) or misses its deadline (max(20 s, 4× the audio length); +60 s while a restarted worker reloads the cached model) is terminated; every job waiting on it fails at once; a new worker starts after a back-off (0.5 s, 2 s, 5 s, 10 s, 30 s; reset after a success). Late replies from an old worker are ignored. The listening queue is capped at 60 (my own oldest lines are dropped first). `flush()` has a deadline (15 s on End, 8 s on Suggest Now) so neither can hang. The speech chip says "restarting". Worker factory is injectable for tests. | `src/renderer/audio/transcriber.ts`, `engine.ts`, `controller.ts`, `ListeningStatus.tsx` |
| 3. Silence auto-end | Counts voice activity (sound), not transcribed lines, so a stalled transcriber cannot look like silence | `watch.ts`, `controller.ts` |
| 4. In-flight answers | An answer still waiting for its first word is not cancelled by a new question; new questions queue one at a time; overflow is kept as "Missed" history | `src/core/meeting/session.ts`, `cards.ts`, `SuggestionQueue.tsx` |
| 5. Used | Marked used only by the explicit Used button, not by hearing me speak | `session.ts`, `SuggestionQueue.tsx` |
| 6. No backup AI | Settings → AI providers and the live status warn when only one provider has a key; the copilot shows a small "AI: no backup" chip | `src/core/ai/coverage.ts`, `SettingsView.tsx`, `ListeningStatus.tsx`, `controller.ts` |
| 7. OS level | `powerSaveBlocker('prevent-app-suspension')` while a session is live or saving; a crashed dashboard/copilot renderer is reloaded (max 3 in 5 min) | `src/main/resilience.ts`, `src/main/index.ts` |

New diagnostics events: `stt.crash`, `stt.timeout`, `stt.restart`,
`stt.dropped`, `stt.flush-timeout`, `ai.no-fallback`.

Tests: `tests/renderer/transcriber.test.ts` (fake worker + fake timers:
crash, unreadable message, timeouts, back-off, stale replies, a **simulated**
2-hour session with a crash every 10 minutes, queue cap, flush deadline),
`tests/renderer/listening-status.test.tsx`, `tests/core/ai/coverage.test.ts`,
`tests/main/resilience.test.ts`, plus the long-meeting simulations in
`tests/core/audio/watch.test.ts` (1, 2 and 4 hours with repeated tab switches).

Still not done (deferred): after a renderer crash the meeting is not resumed
automatically (the window reloads; resume it from Home, the transcript is in
IndexedDB); no real 4-hour meeting has been run with these changes; the
watchdog has only been exercised with a fake worker.

## 6. Phase 2, checkpoint 1 (4 Dec 2026, uncommitted until reviewed)

Plan approved by Allen: local turn rules plus `SKIP:` inside the reply
request (no separate classifier call); a per-client whisper-small option for
Hindi/Hinglish client audio, words kept as spoken; synthetic Hindi test clips
from the macOS Hindi voice. This checkpoint covers steps 0–2 only.

| Step | What changed | Files |
|---|---|---|
| 0. Replay harness | Replays a whole meeting through the real `MeetingSession` with fake time and a scripted AI, and measures: needs-answer turns answered, background/small talk answered, Missed, answers replaced within 15 s without the owner acting, live requests per client line, notes requests, the largest live prompt, and whether facts said in the first minutes reach the prompt when asked about hours later. Generated meetings (1, 2, 4 h) are **SIMULATED**; anonymised real transcripts can be dropped into `tests/fixtures/meetings/*.json` in the same shape (one synthetic sample is there). Run `npm run replay` for the numbers. | `tests/support/meetingScript.ts`, `tests/support/replay.ts`, `tests/core/meeting/replay.test.ts`, `tests/fixtures/meetings/`, `package.json` (`replay` script) |
| 1a. Saves (L3) | The running meeting is written at most every 5 s (`SAVE_EVERY_MS`) instead of on every line, and at once when it ends. A crash loses at most 5 s of lines. | `src/core/meeting/session.ts` |
| 1b. Copilot updates (L2) | The copilot window gets the answer cards and the last 40 lines (`lineCount` stays the real total), never the saved meeting, at most every 100 ms (a phase change goes out at once). The dashboard still gets everything in-process. | `src/renderer/lib/copilotView.ts`, `controller.ts`, `dashboard/App.tsx`, `ui/LiveView.tsx` (scrolls on `lineCount`) |
| 2. Meeting memory | Every 15 minutes, or 5,000 characters, whichever is first, a stretch of the meeting is summed up in the background (headings: Topics, Decided, Promises by me, Promises by the client, Numbers and dates, Open questions; numbers verbatim). It waits for an 8 s pause and never runs while an answer is being written unless 2 min overdue; one at a time; 90 s limit; a failure is retried after 1, 2, 4, 8, then every 10 min, and never touches the meeting. Notes are stored on the meeting (`Meeting.segments`, optional), saved with it, back after Resume, and belong to that meeting only. Live replies and Quick type get "Notes from earlier in this meeting" (at most 2,000 characters; older stretches keep only decisions, promises and numbers; if still too long the oldest are shortened, said in the text) for stretches older than the recent 6,000-character conversation. | `src/core/meeting/segments.ts`, `session.ts`, `prompts.ts` (`memoryBlock`, `meetingMemory` extra), `src/core/shared/types.ts` (`MeetingSegment`) |

Replay numbers (SIMULATED, scripted AI; before = 0b17dab, after = this checkpoint):

| Meeting | Answered (needs answer) | Noise answered | Requests / client line | Max live prompt | Facts recalled |
|---|---|---|---|---|---|
| 1 h | 110/116 → 110/116 | 26/54 → 26/54 | 0.72 → 0.72 | 6,456 → 6,688 chars | 0/2 → 2/2 |
| 2 h | 233/234 → 233/234 | 55/109 → 55/109 | 0.72 → 0.72 | 6,607 → 6,929 chars | 0/2 → 2/2 |
| 4 h | 473/473 → 473/473 | 142/252 → 142/252 | 0.71 → 0.71 | 6,607 → 7,137 chars | 0/2 → 2/2 |

Noise answered (about half of background and small-talk turns get a card) is
the target of the next checkpoint (turn classification and `SKIP:`). A 4 h
meeting makes 15 notes requests.

New diagnostics events: `segment.start`, `segment.failed`; timing `segment.total`.

Tests: `tests/core/meeting/segments.test.ts`, `meetingMemory.test.ts`
(background notes, recall after 40 minutes, resume, failure and retry, waiting
for an answer in flight, ending mid-request, per-client isolation),
`replay.test.ts`, `tests/renderer/copilotView.test.ts`, save tests in
`session.test.ts` and `conversation.test.ts`, prompt tests.

Limits: the notes are only as good as the provider's summary (the transcript
stays the source of truth and is still sent for the recent minutes); the
notes requests use the notes provider and its rate limit; no real meeting
has been run with this yet.

## 7. Phase 2, checkpoint 2 (4 Dec 2026, uncommitted until reviewed)

Fewer answer cards for talk that is not meant for the owner, without losing real questions.

- **`src/core/meeting/turnClass.ts`** — `classifyTurn` sorts each client line into *direct question*, *follow-up*, *needs a response*, *background* (talking to a colleague) or *small talk / call housekeeping*, with a confidence: `strong` (answer), `medium` (answer, but the model may reply `SKIP: <why>`), `none` (Skipped line). Signals: the owner's Meet name (Settings → `myMeetName`, first name too), a sentence opening with someone else's name ("Rahul, can you…"), "you" in the turn, the owner having spoken in the last 30 s, an answer on screen (follow-ups), and the meeting mode. No extra AI call.
- **Meeting mode** (Settings → Replies → "Meetings are usually"): *one client* (default; questions are taken as being for the owner) or *group* (questions need "you", the owner's name, a follow-up to the card, or the owner having just spoken; plain statements are skipped). The UI never claims to know who was addressed.
- **`SKIP:`** — medium turns add one instruction to the reply request (`buildSuggestUser` `allowSkip`). `parseSkip` spots it while streaming, nothing reaches the screen, the card is dropped (current or waiting) and the remark goes to the Skipped line.
- **Skipped line** — "Skipped: “…” · reason. [Answer]". Answer (`session.answerSkipped`, copilot action `answerSkipped`) writes replies for exactly that remark, never with `SKIP:`.
- **Owner starts speaking** (`onOwnLine`): a strong question still waiting for the client to finish is answered at once; an unsure one is dropped to the Skipped line ("you answered it yourself"). Speaking still never marks a card Used.
- **Follow-up threads** — a follow-up sends the card on screen with it: its question, the Short reply shown, and what the owner said since (at most 1,500 chars, `THREAD_CHARS`).
- **Cleaner questions** — skipped lines at the start of a turn are left out of the question a later card answers (they stay in the conversation context).
- **U3/U1** — read-aloud in *auto* mode also reads a finished answer brought to the screen (Show, Next, Previous, next after Used); Next › / ‹ Previous buttons next to Pin/Used/Dismiss.
- Small-talk lists: "can you hear me okay", "can you see my screen now", "sorry, you were saying", "go ahead", and "… for today" closings.

Replay (`npm run replay`, **SIMULATED** meetings and the synthetic furniture sample; the fake model never says `SKIP:`, so these numbers come from the local rules alone). The replay noise metric was fixed in this checkpoint (it compared only the first 40 characters, so a real question that began with a background remark counted as noise); the "before" numbers are checkpoint 1 code measured with the fixed metric.

| Meeting | Answered before → after | Noise with its own card before → after | Requests per client line |
|---|---|---|---|
| Furniture sample (11 min) | 11/11 → 11/11 | 3/4 → 0/4 | 0.57 → 0.51 |
| 1 h | 110/116 → 113/116 | 21/54 → 0/54 | 0.72 → 0.64 |
| 2 h | 233/234 → 233/234 | 47/109 → 0/109 | 0.72 → 0.64 |
| 4 h | 473/473 → 473/473 | 119/252 → 0/252 | 0.71 → 0.61 |

The simulated noise lines come from a small fixed list the rules were checked against, so real meetings will do worse than 0%; anonymised real transcripts in `tests/fixtures/meetings/` are the next measure. Not built yet: a real call-audio silence signal for the turn wait (it still uses transcript timing), and merging a follow-up into the same card as a section (it gets its own card with the thread in its prompt).

Tests: `tests/core/meeting/turnClass.test.ts` (labelled turns, group mode, `parseSkip`), `tests/core/meeting/sessionTurns.test.ts` (Skipped/Answer, SKIP decline, owner starts speaking, thread context, group mode), `tests/renderer/turns.test.tsx` (Skipped line, Next/Previous), replay threshold: noise answered ≤ 10%.

## 8. Phase 2, checkpoint 3 (4 Dec 2026, uncommitted until reviewed)

### End-of-meeting notes in parts (map, then reduce)

- **`src/core/meeting/notes.ts`** (pure) and `summarise()` in `session.ts`. A meeting up to `SUMMARY_DIRECT_CHARS` (40,000 chars, roughly the first 1.5–2 hours of a busy call) is summed up in one request, word for word, as before.
- A longer one is split into parts (`planParts`): the running notes written during the call (checkpoint 1 segments) are reused; any stretch without finished notes (failed segments, the last minutes) is written now in parts of at most `MAP_CHUNK_CHARS` (12,000), two at a time, each tried twice. A part that still fails goes to the final request as a cut of its own words (`fallbackExcerpt`), never silently dropped.
- The final request (`buildReduceUser`) gets every part's notes in order with their minutes, plus the last `SUMMARY_TAIL_CHARS` (6,000) of the conversation word for word, under the same seven headings and review/phrases instructions. Notes written at the end are saved with the meeting, so "write the notes again" does not repeat them.

Replay (**SIMULATED**, fake AI; "facts" = the budget and launch date said in the first minutes):

| Meeting | Whole conversation | Final notes request before → after | Extra part requests at the end | Early facts in the final request |
|---|---|---|---|---|
| 1 h | 20.7k chars | one request, unchanged (23.3k incl. instructions) | 0 | 2/2 |
| 2 h | 41.6k | ~44k → 9.2k | 1 | 2/2 |
| 4 h | 86.4k | ~89k → 9.6k | 1 | 2/2 |

"Before" is the whole conversation plus the ~2.6k instructions in one request. Whether a real provider writes better notes from parts than from 86k chars of captions is not measured (needs real meetings).

### Hinglish clients (experimental; English stays the default)

Most clients speak English, so English (`whisper-base.en`) stays the default. The first version of this option ("Hindi or Hinglish") was replaced after the Lekha test: told only "Hindi", Whisper wrote English words in Devanagari and garbled them ("Payment gateway" → "अप्यम्म्न्त गेट्वे").

- Per client: Clients → "This client speaks" → English or **Hinglish (experimental)** (`Client.speech = 'hinglish'`). The rule: English words in Roman letters, Hindi words in Devanagari, nothing translated.
- Such a call uses `onnx-community/whisper-small` (the spoken-instruction model, already on the Mac). Per utterance (`asr.worker.ts` `writeHinglish`): Whisper's language guess (Urdu counted as Hindi); English is written as plain English; Hindi is written after a short mixed-script prompt given as Whisper's "previous text" (`HINGLISH_PROMPT`, `hinglishStart`), which makes it keep English words in Roman letters. The language guess reuses the audio features, so it costs one decoder step, not a second encoder pass.
- Loop cap (`maxSpokenTokens`): 8 tokens a second for English, 30 for Hindi. The 8-a-second cap from the first version cut real Hindi sentences short (a Devanagari word takes about four times as many tokens); 224 is Whisper's own maximum.
- Rejected: decoding every utterance twice (English and Hindi) and merging. There is no reliable way to line words up across the two scripts, and it doubles the time.

`scripts/hindi-clips.mjs` (**SIMULATED**: 6 Hinglish + 3 English sentences spoken by macOS `say -v Lekha`, Node on the CPU, 8-bit) on the Mac, 4 Dec 2026:

| | First version (guess, no prompt, 8/s cap) | Now (guess + prompt, 30/s for Hindi) |
|---|---|---|
| English words in Roman letters, Hinglish clips | 3/17 | 7/17 |
| Hindi key words, Hinglish clips | 3/11 | 6/11 |
| Mean character error rate, all 9 clips | 44% | 26% |
| Cut off by the cap / looping | 5 | 0 |
| English clips correct (regression) | 3/3 | 3/3 |
| Time per sentence (2–3.5 s of audio) | ~1.5 s | ~1.5 s |

The English call model on the same English clips: ~0.34 s per sentence, so a Hinglish call is roughly 4–5× slower to transcribe (CPU numbers; the app runs the encoder on the GPU). Still wrong: brand and product words said with a Hindi accent ("Shopify", "Razorpay", "Payment gateway") stay in Devanagari; a sentence that starts in English ("Invoice next week भेज दीजिए") is heard as English and its Hindi words come out as Roman gibberish ("HDJ"). Real calls will differ from a synthetic voice.
- The turn rules (checkpoint 2) are English word lists, so Hindi turns are mostly "unsure" and the AI decides (`SKIP:`); replies stay in English.
