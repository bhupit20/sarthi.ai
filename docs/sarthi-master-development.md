# SARTHI.AI master development plan

Owner brief: "Intelligent Meeting Copilot, Project Intelligence & Self-Learning
Memory" (20 Nov 2026). This file holds the Phase 0 audit and the plan.
Per-feature status lives in `docs/implementation-status.md`; history of what
was built before this brief is in `docs/progress.md`.

## Phase 0: audit of what exists (commit 5321114)

| Brief area | What already exists | Gap |
|---|---|---|
| Client workspaces (8) | `clients` store; every meeting, document, passage and promise carries `clientId`; `deleteClient` cascades; Meet code → client link | Documents for "all clients" (`clientId: ''`) are retrieved in every client's meeting (`Db.passagesFor`). No projects. |
| Knowledge / retrieval (3, 9) | PDF / Word / text upload, chunking, local BM25 (`src/core/knowledge`), top passages in the live prompt with sources shown | No code awareness, no meaning-based search, no projects, no ZIP, folder or GitHub |
| Live engine (4) | System audio = all remote people mixed ("Client"); microphone = "Me"; Whisper base.en locally; VAD; client speech transcribed first | No speaker separation between remote people |
| Response trigger (4.2–4.4, 5) | `analyseIntent`: question, request, objection, requirement, clarification, follow-up, small talk; setting "Suggest replies for: everything except small talk / everything"; Suggest now | Does not know whether a question is addressed to Allen; no meeting modes |
| Memory (6) | After each meeting: 7-heading summary, phrases, proposed promises and project facts that only count once confirmed; past summaries and confirmed facts go into the next meeting's prompt | No structured decisions / rejected approaches / requirements store, no corrections learning, no memory dashboard or search |
| History (7) | Meetings with transcript and timestamps, per client; Analytics page | No timeline per speaker, no search across meetings |
| Voice refinement | Done (5321114): Hindi/Hinglish/English, second local Whisper | UI placement pending owner decision |
| Security | Keys only in the main process (encrypted with macOS keychain), CSP, no remote code | GitHub token storage, file exclusions, folder permissions needed |

Reusable infrastructure: `@huggingface/transformers` (already used for Whisper)
can also run a local embedding model and a speaker-embedding model, so neither
needs a new dependency. `idb` stores can be added by a version upgrade that only
adds stores. macOS ships `unzip`/`ditto`, so ZIP import needs no library (same
approach as `textutil` for Word).

Technical risks:
- Speaker separation from one mixed call stream is hard; voice-only identity
  is not reliable, so names are always confirmed by Allen.
- Large repositories in IndexedDB: index only source and docs, skip
  `vendor/`, `node_modules/`, builds, secrets; incremental by file hash.
- GitHub needs Allen's authorization (see decisions).
- "Addressed to Allen" without his name is a judgement call: rules first; an
  AI check costs API calls (see decisions).

## Plan (phases from the brief, in order)

1. **Project Intelligence.** Projects inside a client (FacilityMate inside
   Adrian's client); sources: ZIP, files, local folder (read-only, chosen in
   the macOS dialog), GitHub (read-only). Background indexing with progress,
   default exclusions (`.env`, keys, certificates, dumps, `vendor/`,
   `node_modules/`, builds, caches, `.git`, `.gitignore`), never runs project
   scripts. Framework-aware parsing (Laravel routes, controllers, models,
   migrations, jobs, events; Flutter screens, widgets, services, models,
   navigation) into a symbol index with file + line; exact, symbol and path
   search plus local meaning-based search. Live: the client's project index
   is loaded when the session starts; the turn's best code evidence goes into
   the prompt with file:line, and the answer cites it. Nothing is scanned
   during a call.
2. **Multi-speaker awareness.** Local speaker embeddings on the call stream,
   stable Speaker 1/2/3 per meeting, names assigned or corrected by Allen,
   remembered per client. "Addressed to Allen" detection, three meeting
   modes, switchable live.
3. **Persistent memory.** Structured memory items (requirement, decision,
   rejected approach, pending question, task, correction) with source meeting
   and time, levels global / client / project, all confirmed by Allen before
   they count; corrections from refinements become learning candidates.
   Memory dashboard with search, edit, delete.
4. **Client isolation.** One data-access layer that takes the active client
   and refuses anything else; "all clients" documents limited to Allen's own
   material; cache cleared on switch; tests that try to read across clients.
5. **Integration** with the live engine and voice refinement.
6. **Performance and QA**: measured latency, retrieval benchmarks, isolation
   and regression tests.

Each phase ends with tests run on this Mac and a report before the next one.

## Decisions by the owner (20 Nov 2026)

- **GitHub:** fine-grained read-only token, pasted once, stored encrypted in
  the main process like the AI keys. Never push, commit or change repos.
- **Speakers:** local speaker-embedding model through `@huggingface/transformers`
  (no new dependency, no cost, one-time download). Names assigned by Allen.
- **Addressed to Allen:** local rules first; a small AI check on the live
  model only when the rules are unsure.
- **Voice instruction UI:** one Speak button in the always-visible bottom
  bar; the result shows above the replies; it improves the Detailed reply.
