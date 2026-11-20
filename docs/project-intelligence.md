# Project Intelligence

SARTHI reads a client's software before calls and uses the real code to
answer technical questions live. This one document covers project
workspaces, file indexing and the GitHub connection (instead of three
separate documents, to avoid duplicates).

## Model

- A **project** belongs to exactly one client (`Project.clientId`). A client
  can have several projects; Adrian and Doug of one company share one client.
- A project has **sources**: a folder on this Mac, a ZIP, uploaded files, or
  a GitHub repository + branch. Each source is indexed on its own.
- Stores (IndexedDB version 4, added without touching older data):
  `projects`, `projectFiles` (text with secrets hidden, hash), `codeChunks`
  (about 60 lines, with start/end line), `codeSymbols` (kind, name, path,
  line, detail). Every record carries `clientId`, `projectId`, `sourceId`.

## Reading (main process, read-only)

`src/main/projects.ts`:
- **Folder**: only folders picked in the macOS dialog (`ApprovedFolders`,
  `approved-folders.json`) can be read; links are never followed.
- **ZIP**: unpacked with the Mac's `bsdtar` (refuses `../` and absolute
  paths) into a private temporary folder, deleted afterwards. 400 MB limit.
- **GitHub**: a fine-grained, read-only token (Contents: Read-only), checked
  with `GET /user`, stored encrypted like the AI keys (`github.json`). Uses
  only GET requests: user, repositories, branches, and one `tarball` of the
  chosen branch, unpacked like a ZIP. Nothing is ever pushed or changed.
- Never executes anything from a project.
- Updating a source reads it again; only files whose content hash changed
  are indexed again, and files that are gone are removed.

## What is left out (`src/core/project/files.ts`)

Always: `.git`, `node_modules`, `vendor`, builds (`build`, `dist`, `out`,
`.next`, `public/build`…), caches, IDE folders, Laravel `storage/` and
`bootstrap/cache`; `.env*`, keys and certificates, `id_rsa`, credentials
files, `google-services.json`, `GoogleService-Info.plist`, `auth.json`,
local databases and dumps, lock files, minified and map files, binaries
(NUL byte), files over 400 KB, `.sql` files that are data dumps (many
INSERTs). Also the project's root `.gitignore` and the owner's own list
("Leave out" on the project page). Secret values that remain inside code
(keys, tokens, `'password' => '…'`, private key blocks) are replaced with
`[hidden]` before storing (`redactSecrets`); `env('…')` lookups stay.

## Understanding (`src/core/project/symbols.ts`)

- Laravel: routes (with `/api` prefix and controller@action), controllers
  and actions, models, `$table`, relations (`belongsTo User`…), migrations
  (tables, columns, foreign keys), middleware, jobs, events, listeners,
  commands, schedules, services.
- Flutter: screens and widgets, state classes (State, ChangeNotifier, Bloc,
  Cubit, GetX), services and repositories, API calls (dio/http with the
  endpoint), models, navigation (GoRoute and route maps).
- JavaScript/TypeScript: Express-style routes, exported functions,
  classes, React components, fetch/axios calls. SQL `CREATE TABLE`.
  Other languages: classes and functions.
- Cross-stack: app API calls are linked to the server route and its
  controller action (`linkEndpoints`).

## Search (`src/core/project/search.ts`)

Keyword ranking (BM25) over chunks with code-aware words (`VisitController`
→ visit, controller), boosted by matching symbol declarations and paths, at
most two chunks per file; symbol search; exact text search (path:line).
Meaning-based (embedding) search is not built yet (see status).

## Live use

When a session starts, the code index of that client's projects is loaded
(`Db.codeFor(clientId)`; nothing is read from disk during the call). Each
client turn is searched; up to 3,200 characters of the best code go into
the reply request with `path:start-end`, and the project outline goes into
the system prompt. The AI is told to answer in plain words and not to read
paths or code aloud. The copilot shows "From your code: VisitController.php:7".

## Isolation

Every read of code goes through one client id: `codeFor(clientId)` reads
by the `clientId` index and filters again; `projectFiles(clientId, id)`
returns nothing for another client's project; `saveProject` refuses a
project without a client; deleting a client deletes its projects and code.
Tests: `tests/core/project/store.test.ts`, `tests/core/meeting/session.test.ts`.
