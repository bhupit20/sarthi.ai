# Implementation status

Updated after every step. "Done" means built and tested on this Mac; tests
named here were actually run.

| Feature | Status | Notes |
|---|---|---|
| Phase 0 audit | Done | `docs/sarthi-master-development.md` |
| Voice Speak button in bottom bar | Done | Result above the replies; e2e checked |
| 1. Project Intelligence | Mostly done | See below; details in `docs/project-intelligence.md` |
| 2. Multi-speaker awareness | Not started | |
| 3. Persistent memory | Not started | |
| 4. Client isolation | Code: done; rest not started | Code index is per client and tested; documents for "all clients" still shared |
| 5. Integration | Not started | |
| 6. Performance & QA | Not started | |

## Phase 1: Project Intelligence

Done and tested:
- Projects per client: create, open, delete; sources: folder (macOS dialog),
  ZIP, uploaded files, GitHub repository + branch (read-only token).
- Reading in the main process only, read-only; exclusions (secrets,
  dependencies, builds, lock files, binaries, dumps, .gitignore, owner list);
  secret values hidden before storing; frameworks detected (Laravel,
  Flutter, React, Next.js, Vue, Node.js).
- Incremental updates (content hash), deleted files removed.
- Laravel / Flutter / JS / SQL structure with file and line; app API calls
  linked to server routes.
- Search: keyword ranking with symbol and path boosts, symbol search, exact
  search; "Search the code" on the project page.
- Live replies: the client's code index is loaded at session start, best
  code per turn goes into the request with path:lines, project outline in
  the system prompt, "From your code" under the replies.
- Isolation: code read only through one client; another client's code is
  never loaded (unit-tested).

Tests run (20 Nov 2026): `npm test` 38 files / 345 tests passed;
`npm run typecheck` clean; `npm run e2e` 65/65 with a sample Laravel +
Flutter folder (`tests/fixtures/sample-project`): folder read (8 files,
.env and vendor left out), frameworks found, controller found by name with
file:line, exact search, dependencies not indexed, page fits 900/1280 px.
GitHub tested with a stand-in for GitHub's server (`tests/main/projects.test.ts`);
not yet with a real token and repository.

Not done yet:
- Meaning-based (embedding) search (local model) — keyword + symbol search
  only for now.
- Automatic re-sync (watching folders, polling GitHub); today "Update" is
  pressed by hand.
- Not yet tried on the real FacilityMate code (needs the owner's folder,
  ZIP or GitHub token).
