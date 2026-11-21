# 1. Overview and workflow

## Purpose

SARTHI.AI is a **macOS desktop app** (Electron) that acts as a live copilot on
Alan's client calls (mostly US clients, in Zoom, Google Meet, Teams or
Webex). Alan understands his clients and his work well, but English is his
second language (Hindi is his first), so forming sentences quickly on a live
call is hard. SARTHI:

- listens to the call itself (the Mac's audio output = the client; the
  microphone = Alan) in any meeting app, with no captions or browser
  extension;
- turns speech into text **on the Mac** with Whisper (audio never leaves the
  computer);
- shows three ready-to-say replies (Short, Detailed, Safe) in natural spoken
  English in a small floating window that stays above the meeting app;
- remembers each client (notes, project facts, promises, past meetings,
  documents, project source code) and uses that in replies;
- lets Alan answer in Hindi (typed or spoken) and get polished English;
- writes notes, a follow-up email draft, coaching tips and analytics after
  calls.

It started as a Chrome extension ("Meet Reply Assistant", repository
`bhupit20/GMeet-ai`, read Meet captions only). The logic was ported into this
Electron app (first commit `5c004b2`). Some leftover extension types remain
(see technical debt).

## Users and data

Single user (Alan) on his own Mac. No server, no accounts, no cloud database.
All data is local (IndexedDB inside the app, plus encrypted key files). The
only network traffic is: AI provider APIs (text and, when Alan asks, one
screenshot), Hugging Face (one-time Whisper model downloads), GitHub API
(read-only, only if a GitHub token is added).

## Complete workflow

### First run
1. **Settings → AI providers**: paste a key for Claude, OpenAI, Gemini or
   NVIDIA, **Save key**, **Test**. Pick the model per job (live replies,
   summaries, screen questions) and the fallback order.
2. **Settings → About you**: Alan's profile (work, prices, how he works).
3. **Home → Before your first call**: allow the microphone; allow
   Screen & System Audio Recording (needed to hear call audio); download the
   speech model (Whisper base.en, ~80–300 MB).
4. Optional: **Answers** (prepared answers for common questions),
   **Documents** (PDF/Word/text price lists, proposals), **Clients** (notes,
   project facts), **Projects** (client source code), **Settings → Listening**
   download the voice-instructions model (~510 MB).

### Before / at the start of a call
- If call detection is on, SARTHI notices a Zoom/Meet/Teams/Webex call
  (window titles and process names) and shows a Mac notification and a Home
  banner. It never starts listening by itself.
- Alan picks the client on **Home** and presses **Start listening** (or
  resumes an unfinished meeting). The session loads that client's memory,
  documents and project code index, opens the AI connection early, starts
  capturing call audio and the microphone, and shows the copilot window.

### During the call
- The client speaks → voice detector cuts the audio at pauses → Whisper
  transcribes → the line joins the transcript → local intent analysis decides
  whether a reply is needed (questions, requests, objections… but not small
  talk) → the reply request (system prompt with memory + conversation + best
  document passages + best project code) streams to the chosen provider, with
  fallback → Short / Detailed / Safe appear in the copilot about a second
  after the client pauses.
- Alan can: press **Suggest now** (⌘⇧↵) any time; rewrite replies (New
  replies, Shorter, More detail, More natural, More professional); switch
  reply style; show the client's words in Hindi; type a Hindi answer and get
  English; **Speak** an instruction in Hindi/Hinglish/English to improve the
  Detailed reply; ask about a screenshot of his screen; have a reply read
  aloud by the Mac's voice; copy any reply.
- ⌘⇧Space shows/hides the copilot.

### End of the call
- Alan presses **End meeting**, or SARTHI asks when the call app's meeting
  ends (auto-ends after 2 minutes), or after long silence (asks after 2 min,
  ends after 10 min).
- The transcript is saved; the summary job writes notes under seven headings,
  phrases to practise, and proposals (Alan's and the client's promises, new
  project facts) that only count after Alan confirms them.
- After the call: coaching card (talk share, filler words, long answers,
  questions asked), follow-up email draft on request (opened in Mail, never
  sent by SARTHI), review of proposals.

### Later
- **Clients**: notes, project facts, commitments, meetings (summaries, email,
  coaching).
- **Practice**: phrases to practise.
- **Analytics**: calls per week, time, talk share, fillers, promises kept,
  CSV export.
- **Projects**: add/update a client's code; search it.
