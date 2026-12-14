# CodEase MCP — Phase 1 (Read) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

> Historical plan (implemented). Translated to English on 2026-12-11; file, identifier, tool and config names have been updated to the current English names (see README "Breaking changes").

**Goal:** A read-only MCP server with which Claude can list the processes in a CodEase environment, pull the XML of a chosen version into a local work folder and outline it.

**Architecture:** A single Node process running over stdio. Every call to the server goes through a "read-only" layer that refuses write calls without touching the network. Login happens outside MCP with a separate terminal command; MCP only uses the stored token.

**Tech Stack:** Node ≥ 22, TypeScript (run directly with `tsx`, no build), `@modelcontextprotocol/sdk`, `zod`, `@xmldom/xmldom`, `node --test` for tests.

**Spec:** `DESIGN.md` (same directory). This plan covers only **Phase 1** of §8. Phase 2 (write) needs a separate plan and separate approval.

## Global Constraints

- The code lives under `codEase-master/codease-mcp/`. It is **not added or committed** to the `codEase-master` repository (user decision; it will move to a separate repository later). The plan has no commit step.
- **No test touches the network.** All tests run with a fake `fetch`. Trials against a real server are done only by the user, with their own account; the implementer does not log in to a live environment.
- In this phase the only calls that may reach the server are: `Folders/getFolderTree`, `Folders/listProcesses`, `Processes/get`, `ProcessVersions/getDiagram`, `ProcessVersions/editGraph` (**only with `readOnly: true`**). Every other call is refused without touching the network.
- RPC rules: address `<root>rpc/<Service>/<method>`, method name camelCase and case-sensitive, header `Authentication: Bearer <token>` (not `Authorization`), response `{"d": …}`.
- Be gentle with the server: requests go **one at a time** (a single request in flight), a server error is **not retried**, a failed login is **not retried**.
- Work folder `~/.codease-mcp/work/`, settings `~/.codease-mcp/environments.json`, token `~/.codease-mcp/tokens.json` (file mode `0600`). The root is changed in tests with the `CODEASE_MCP_HOME` environment variable.
- The password is never written to any file or log. Neither the token nor the process XML is put into any tool response.
- The environment address must be `https://` (except `http://localhost`).
- All texts returned to the user are in Turkish (since changed: tool texts are English, see README "Internationalisation"). Tool names: `list_environments`, `list_processes`, `list_versions`, `pull_process`, `process_outline`.
- Version states: `0 Active`, `1 TestMode`, `2 Editing`, `9 Archived`. The server may return a number or a name; both are accepted.

## Review Focus

1. **No token or an expired token (401).** The tool, without trying to log in by itself, returns a one-line error telling which command to run. → Task 4
2. **Pulling again over a locally edited file.** If the pulled file does not match the hash in its provenance, it is not overwritten; the new pull is saved under a separate name and this is said. → Task 5
3. **Processes with Turkish characters, containing `/`, or with the same name.** The folder name is produced safe and unique; two different processes never land in the same folder. → Task 5
4. **A very large process (15 thousand lines, several MB).** The XML does not go into the response; the outline output stays bounded, only the locations and line counts of scripts are listed, not their bodies. → Tasks 6, 7
5. **Corrupt XML or XML without `ProcessDefinition`.** The outline tool returns an understandable error with a line number instead of crashing. → Task 6

## File structure

```
codease-mcp/
├── package.json, tsconfig.json, README.md
├── src/
│   ├── errors.ts             error classes
│   ├── codease/
│   │   ├── rpc.ts            JSON-RPC transport        (copied from codease-asistan)
│   │   ├── cookies.ts        cookie jar               (copy)
│   │   ├── culture.ts        culture cookie           (copy)
│   │   ├── auth.ts           password login chain     (copy)
│   │   ├── read-only.ts      layer refusing write calls + sequential queue
│   │   └── platform.ts       folder/process/version/XML reading
│   ├── config.ts             environments.json and tokens.json
│   ├── workspace.ts          work folder, provenance, file names
│   ├── outline.ts            XML → outline
│   ├── tools.ts              definition of the five MCP tools
│   ├── server.ts             stdio entry point
│   └── login.ts              terminal command: login / logout
└── test/
    ├── *.test.ts
    └── fixtures/small-process.xml
```

Sources to copy: `/Users/mobligo/Desktop/codease/codease-asistan/src/codease/{rpc,cookies,culture,auth}.ts`, `src/errors.ts` and the tests `test/{client,auth}.test.ts`.

---

### Task 1: Skeleton project and read-only transport

**Files:**
- Create: `codease-mcp/package.json`, `codease-mcp/tsconfig.json`
- Create: `codease-mcp/src/errors.ts`, `src/codease/{rpc,cookies,culture,auth}.ts` (copy), `src/codease/read-only.ts`
- Test: `test/rpc.test.ts`, `test/auth.test.ts` (copy, paths adapted), `test/read-only.test.ts`

**Interfaces:**
- Consumes: —
- Produces:
  - `errors.ts`: `class AppError extends Error { status: number }`, `class CodeaseError extends AppError { code: string | null }`, `class ForbiddenCall extends AppError`
  - `rpc.ts`: `interface RpcTransport { call<T>(service: string, method: string, params?: Record<string, unknown>): Promise<T> }`, `class RpcClient` (`{ baseUrl, token, fetchImpl? }`)
  - `auth.ts`: `loginWithPassword(username, password, { baseUrl, fetchImpl? }): Promise<{ token: string; jar: CookieJar }>`
  - `read-only.ts`: `class ReadOnlyRpc implements RpcTransport` — `constructor(inner: RpcTransport)`

- [ ] **Step 1: Set up the project.** `package.json`: `"type": "module"`, `"engines": { "node": ">=22" }`, scripts `"test": "node --import tsx --test test/*.test.ts"`, `"typecheck": "tsc --noEmit"`, `"server": "tsx src/server.ts"`, `"login": "tsx src/login.ts"`. Dependencies: `@modelcontextprotocol/sdk`, `zod`, `@xmldom/xmldom`, `tsx`; dev: `typescript`, `@types/node`. `tsconfig.json` with the same settings as in `codease-asistan`. Run `npm install`.

- [ ] **Step 2: Copy the transport and its tests.** Copy the four source files and `errors.ts` (`SettingsError` is not taken); fix the import paths. `AllowListedRpc` is removed from `rpc.ts` (replaced by the class of Step 4). `client.test.ts` → `rpc.test.ts`.

  Run: `npm test` — Expected: copied tests PASS.

- [ ] **Step 3: Write the test of the read-only layer** (`test/read-only.test.ts`). `inner` is a fake transport recording calls into an array.

```ts
test('permitted read calls pass through', async () => {
  for (const [s, m, p] of [
    ['Folders', 'getFolderTree', {}],
    ['Folders', 'listProcesses', { folderId: 'f' }],
    ['Processes', 'get', { id: 'p' }],
    ['ProcessVersions', 'getDiagram', { versionId: 'v', culture: 'tr' }],
    ['ProcessVersions', 'editGraph', { versionId: 'v', format: true, readOnly: true }],
  ] as const) await rpc.call(s, m, p);
  assert.equal(calls.length, 5);
});

test('write calls are refused without touching the network', async () => {
  for (const [s, m] of [
    ['ProcessVersions', 'saveGraph'], ['ProcessVersions', 'commitGraph'], ['ProcessVersions', 'discardGraph'],
    ['ProcessVersions', 'changeState'], ['ProcessVersions', 'deleteVersion'], ['ProcessVersions', 'createVersion'],
    ['ProcessVersions', 'copyTo'], ['Processes', 'deleteProcess'], ['Processes', 'create'], ['WorkItems', 'initiate'],
  ] as const) await assert.rejects(rpc.call(s, m, {}), ForbiddenCall);
  assert.equal(calls.length, 0);
});

test('editGraph is refused unless readOnly is true', async () => {
  await assert.rejects(rpc.call('ProcessVersions', 'editGraph', { versionId: 'v', format: true }), ForbiddenCall);
  await assert.rejects(rpc.call('ProcessVersions', 'editGraph', { versionId: 'v', format: true, readOnly: false }), ForbiddenCall);
  await assert.rejects(rpc.call('ProcessVersions', 'editGraph', { versionId: 'v', format: true, readOnly: 'true' }), ForbiddenCall);
  assert.equal(calls.length, 0);
});

test('requests go one at a time', async () => {
  // inner waits 10 ms on each call and keeps a "calls in flight" counter; 5 calls are fired with Promise.all
  assert.equal(maxConcurrent, 1);
});

test('a failing call does not block the queue', async () => {
  // the first call rejects, the second one still settles
});
```

- [ ] **Step 4: Write `ReadOnlyRpc`.** The allow list is a constant `Set` (`"service/method"`, lower case; the five calls of the Global Constraints). For `editGraph`, `params.readOnly === true` (strict equality) is required. The permission check happens before entering the queue. Ordering through a single chained `Promise`.

  Run: `npm test && npm run typecheck` — Expected: PASS, no type errors.

---

### Task 2: Settings and token store

**Files:**
- Create: `src/config.ts`
- Test: `test/config.test.ts`

**Interfaces:**
- Consumes: `AppError`
- Produces:
  - `rootDir(): string` — `process.env.CODEASE_MCP_HOME ?? ~/.codease-mcp`
  - `interface Environment { name: string; address: string; user?: string }`
  - `readEnvironments(): Environment[]`, `findEnvironment(name: string): Environment` (if missing, an `AppError` listing the existing names)
  - `readToken(environment: string): string | null`, `writeToken(environment: string, token: string): void`, `deleteToken(environment: string): void`

`environments.json` format:

```json
{ "environments": { "metropol": { "address": "https://example.codease.io/", "user": "first.last" } } }
```

- [ ] **Step 1: Write the tests.** Each test points `CODEASE_MCP_HOME` at a temporary directory.

```ts
test('no environments.json: empty list and an error containing an example', () => {
  assert.deepEqual(readEnvironments(), []);
  assert.throws(() => findEnvironment('x'), /environments\.json/);
});
test('a trailing / is added to the address', () => { /* "https://a.b" → "https://a.b/" */ });
test('an http address is refused, http://localhost is accepted', () => {});
test('an unknown environment lists the defined names', () => { assert.throws(() => findEnvironment('none'), /metropol/); });
test('the environment name is found case-insensitively', () => {});
test('token is written, read, deleted; file mode 0600', () => {
  writeToken('metropol', 'T'); assert.equal(readToken('metropol'), 'T');
  assert.equal(statSync(join(rootDir(), 'tokens.json')).mode & 0o777, 0o600); // skipped on Windows
  deleteToken('metropol'); assert.equal(readToken('metropol'), null);
});
test('a corrupt environments.json gives an error naming the file path', () => {});
```

- [ ] **Step 2: Run** `npm test` — Expected: FAIL (no module).
- [ ] **Step 3: Write `config.ts`.** Synchronous `fs` calls; the root directory is created with `0700` if missing.
- [ ] **Step 4: Run** `npm test` — Expected: PASS.

---

### Task 3: Login command

**Files:**
- Create: `src/login.ts`
- Test: `test/login.test.ts`

**Interfaces:**
- Consumes: `findEnvironment`, `writeToken`, `deleteToken`, `loginWithPassword`
- Produces: `loginAndStore(environmentName: string, user: string, password: string, fetchImpl?: typeof fetch): Promise<void>`; command line: `npm run login -- <environment>` and `npm run login -- <environment> --logout`

- [ ] **Step 1: Write the tests.**

```ts
test('a successful login stores the token', async () => { /* fake fetch chain → readToken(...) === 'TOK' */ });
test('a failed login writes no token and does not retry', async () => {
  await assert.rejects(loginAndStore('metropol', 'u', 'wrong', fake));
  assert.equal(readToken('metropol'), null);
  assert.equal(loginPostCount, 1);
});
test('the error text does not contain the password', async () => { /* 'wrong' is in neither message nor stack of the rejected error */ });
```

  The fake `fetch` chain is taken from the helper in `test/auth.test.ts`.

- [ ] **Step 2: Run** `npm test` — Expected: FAIL.
- [ ] **Step 3: Write `login.ts`.** The user name is suggested from `user` in `environments.json`; the password is read in the terminal **without echo** (`process.stdin` raw mode). If not a terminal (`!process.stdin.isTTY`) it exits saying "this command must be run in a terminal". `--logout` deletes the token. When run directly the file handles the command line; when imported it only provides `loginAndStore`.
- [ ] **Step 4: Run** `npm test` — Expected: PASS.

---

### Task 4: Platform read layer

**Files:**
- Create: `src/codease/platform.ts`
- Test: `test/platform.test.ts`

**Interfaces:**
- Consumes: `RpcTransport`, `ReadOnlyRpc`, `RpcClient`, `findEnvironment`, `readToken`, `CodeaseError`, `AppError`
- Produces:
  - `type VersionState = 'Active' | 'TestMode' | 'Editing' | 'Archived' | 'Unknown'`
  - `interface Folder { id: string; name: string; path: string }` (`path`: `"Parent / Child"`)
  - `interface Process { id: string; name: string; folderId: string; folderPath: string }`
  - `interface Version { id: string; processId: string; number: string; state: VersionState; description: string; editable: boolean; lastModified: string | null; lastModifiedBy: string | null }`
  - `class Platform { constructor(rpc: RpcTransport, clock?: () => number); folders(): Promise<Folder[]>; processes(folderId?: string): Promise<Process[]>; versions(processId: string): Promise<{ process: Process; versions: Version[] }>; readXml(versionId: string): Promise<string> }`
  - `openPlatform(environmentName: string, fetchImpl?: typeof fetch): Platform` — `AppError` if there is no token

- [ ] **Step 1: Write the tests.** The fake transport returns a canned response for a given `service/method` and records the calls.

```ts
test('the folder tree is flattened and paths are produced', async () => {
  // getFolderTree → { folders: [{ id:'1', name:'HR', folders:[{ id:'2', name:'Leave', folders:[] }] }] }
  assert.deepEqual((await p.folders()).map(k => k.path), ['HR', 'HR / Leave']);
});
test('without a folder, the processes of all folders are returned', async () => {});
test('the version state is named whether it comes as a number or a name', async () => {
  // state: 0, 1, 2, 9, "TestMode", 7  →  Active, TestMode, Editing, Archived, TestMode, Unknown
});
test('a version number that comes as an object becomes "1.2.3"', async () => { /* { major:1, minor:2, revision:3 } */ });
test('readXml calls editGraph with readOnly:true and format:true', async () => {
  assert.deepEqual(calls[0], ['ProcessVersions', 'editGraph', { versionId: 'v', format: true, readOnly: true }]);
});
test('readXml accepts the graph or Graph key in the response', async () => {});
test('readXml fails on an empty graph', async () => { await assert.rejects(p.readXml('v'), /empty/); });
test('list results are cached for 30 s, readXml is not cached', async () => { /* time advanced with clock() */ });
test('401 becomes an error naming the login command', async () => {
  await assert.rejects(p.folders(), /npm run login -- metropol/);
});
test('without a token openPlatform names the login command', () => { assert.throws(() => openPlatform('metropol'), /npm run login -- metropol/); });
test('a server error is not retried', async () => { /* 500 → a single call */ });
test('a permission error explains that reading also needs write permission', async () => {
  // editGraph returns 500 → the error text says you must have write permission on this process
});
```

- [ ] **Step 2: Run** `npm test` — Expected: FAIL.
- [ ] **Step 3: Write `platform.ts`.** The `openPlatform` chain: `RpcClient` (no `onUnauthorized`) → `ReadOnlyRpc` → `Platform`. Response fields are defined in lower case on the server (`id`, `name`, `folders`, `versions`, `state`, `number`, `description`, `editAllowed`, `lastUpdateDate`, `lastUpdatedBy`); `lastUpdatedBy` may be an identity object or a Guid: if present the `caption`/`name` field is used, otherwise the value is converted to text.
- [ ] **Step 4: Run** `npm test && npm run typecheck` — Expected: PASS.

---

### Task 5: Work folder and provenance

**Files:**
- Create: `src/workspace.ts`
- Test: `test/workspace.test.ts`

**Interfaces:**
- Consumes: `rootDir`, `Process`, `Version`, `Environment`, `AppError`
- Produces:
  - `interface Provenance { environment: string; address: string; processId: string; processName: string; versionId: string; versionNumber: string; state: VersionState; lastModified: string | null; pulledAt: string; sha256: string }`
  - `savePulledFile(environment: Environment, process: Process, version: Version, xml: string, now?: Date): { file: string; provenanceFile: string; note: string | null }`
  - `readProvenance(file: string): Provenance | null`
  - `safeName(name: string): string`

Layout: `<root>/work/<environment>/<safeName(process name)>-<first 8 chars of the process Id>/v<version no>-<first 8 chars of the version Id>.xml`, with a `.provenance.json` of the same name next to it.

- [ ] **Step 1: Write the tests.**

```ts
test('safe name folds Turkish letters and drops separators', () => {
  assert.equal(safeName('Çözüm Merkezi / Şikâyet: v2'), 'cozum-merkezi-sikayet-v2');
  assert.equal(safeName('../../etc'), 'etc');
  assert.equal(safeName('   '), 'process');
});
test('two processes with the same name land in separate folders', () => { /* different Ids → different paths */ });
test('file and provenance are written; the hash in the provenance matches the file', () => {});
test('an unchanged file is pulled over again', () => { /* note === null, a single file */ });
test('a locally edited file is not overwritten', () => {
  // first pull, the file is edited by hand, second pull
  // → the old file stays as it is; the new content is written as "…-<yyyyMMdd-HHmmss>.xml"; the note says so
});
test('refused if the target is inside a git repository', () => {
  // CODEASE_MCP_HOME is set below a directory containing a .git folder
  assert.throws(() => savePulledFile(...), /git/);
});
test('readProvenance returns null for a file without provenance', () => {});
test('the XML bytes are written unchanged', () => { /* CRLF, BOM and trailing whitespace are kept */ });
```

- [ ] **Step 2: Run** `npm test` — Expected: FAIL.
- [ ] **Step 3: Write `workspace.ts`.** Git check: `.git` is searched from the target directory up to the root. The `sha256` hash is over the UTF-8 bytes.
- [ ] **Step 4: Run** `npm test` — Expected: PASS.

---

### Task 6: Outline extractor

**Files:**
- Create: `src/outline.ts`, `test/fixtures/small-process.xml`
- Test: `test/outline.test.ts`

**Interfaces:**
- Consumes: `AppError`
- Produces:
  - `interface Outline { versionAttribute: string | null; lineCount: number; pools: Pool[]; schemas: { name: string; tableCount: number; line: number }[]; libraries: { name: string; line: number }[]; warnings: string[] }`
  - `interface Pool { id: string; name: string; rootElement: string; line: number; roles: { id: string; name: string; line: number }[]; steps: Step[]; forms: { id: string; name: string; line: number }[] }`
  - `interface Step { id: string; name: string; caption: string; kind: string; initiator: boolean; role: string | null; line: number; actions: { id: string; caption: string; order: number | null; targets: string[]; line: number }[]; scripts: { type: string; line: number; lineCount: number }[] }`
  - `extractOutline(xml: string): Outline`
  - `outlineText(i: Outline, options?: { pool?: string }): string`

- [ ] **Step 1: Take element names from real files.** Read `../codease-platform/referans/10-xml-eleman-referansi.md` and `../codease-platform/referans/01-surec-tanimi-xml.md`; on `../codease-platform/surecler/LeaveRequest_Armor.xml`, verify the real names and positions of `Pool`, `Task`, `Action`, `Route`, `Role`, `Form`, `Schema`, the script-bearing elements (`PreWork`, `PostWork` and the others) and the scheduled task and event definitions. The script element names found are collected in a single constant list in `outline.ts`. **No name is written by guessing.**

- [ ] **Step 2: Write the small fixture** (`test/fixtures/small-process.xml`): a small, hand-written process matching the real structure exactly, containing no customer data — 1 pool, 2 roles, 3 steps (one initiator), 4 actions in total on the steps with their routes, 1 form, 1 schema (2 tables), `PreWork` and `PostWork` on one step.

- [ ] **Step 3: Write the tests.**

```ts
test('pool, role, step, action, form counts', () => {
  const i = extractOutline(fixture);
  assert.equal(i.pools.length, 1);
  assert.equal(i.pools[0].roles.length, 2);
  assert.equal(i.pools[0].steps.length, 3);
  assert.equal(i.pools[0].steps.flatMap(a => a.actions).length, 4);
  assert.equal(i.pools[0].forms.length, 1);
  assert.equal(i.schemas[0].tableCount, 2);
});
test('the route target is given as a step name, not a Guid', () => {});
test('a route whose target is not found goes into the warnings', () => {});
test('the role of a step is given by role name', () => {});
test('line numbers point to the real line in the file', () => {
  // in the fixture, the numbers of the lines starting with "<Task" equal steps[].line exactly
});
test('scripts are listed by location and line count, not body', () => {
  assert.ok(!outlineText(i).includes('$Xml'));
});
test('a scheduled task or event listener is written into the warnings', () => {});
test('corrupt XML gives an error with a line number', () => { assert.throws(() => extractOutline('<a><b></a>'), /line/); });
test('fails if the root is not ProcessDefinition', () => { assert.throws(() => extractOutline('<x/>'), /ProcessDefinition/); });
test('the text output does not exceed 20 000 characters; if it would, it asks to choose a pool', () => {
  // generated outline with 40 pools × 30 steps
});
test('the pool option writes only that pool', () => {});
test('all real process files are processed without error', { skip: !existsSync(PROCESSES) }, () => {
  // ../codease-platform/surecler/*.xml: extractOutline does not fail on any and returns at least 1 pool
});
```

- [ ] **Step 4: Run** `npm test` — Expected: FAIL.
- [ ] **Step 5: Write `outline.ts`.** `@xmldom/xmldom` `DOMParser` with an error handler; the `lineNumber` field of nodes is used. A script's line count is computed from the number of line breaks in the element's text content.
- [ ] **Step 6: Run** `npm test` — Expected: PASS (including the real-file test).

---

### Task 7: MCP server and setup document

**Files:**
- Create: `src/tools.ts`, `src/server.ts`, `README.md`
- Test: `test/tools.test.ts`

**Interfaces:**
- Consumes: `readEnvironments`, `readToken`, `openPlatform`, `Platform`, `savePulledFile`, `readProvenance`, `extractOutline`, `outlineText`
- Produces: `buildServer(deps?: { openPlatform?: typeof openPlatform }): McpServer`

| Tool | Input | Output (text) |
|---|---|---|
| `list_environments` | — | Each environment: name, address, "logged in / not logged in" |
| `list_processes` | `environment`, `folder?` (name or part of the path), `search?` | Folder path, process name, process Id |
| `list_versions` | `environment`, `process` (Id or name) | Version no, state, description, last modified by, date, version Id |
| `pull_process` | `environment`, `version` (version Id) | File path, provenance summary, note if any, then the outline |
| `process_outline` | `file`, `pool?` | Outline |

- [ ] **Step 1: Read the installed SDK's interface.** Take the current names for registering tools, the stdio transport and the in-memory test transport from `node_modules/@modelcontextprotocol/sdk/README.md`. Do not write from memory.

- [ ] **Step 2: Write the tests.** The server is called with the SDK's in-memory transport and client; a fake is given instead of `openPlatform`.

```ts
test('five tools are listed, no other tool', async () => {
  assert.deepEqual(names.sort(), ['list_environments', 'list_processes', 'list_versions', 'process_outline', 'pull_process']);
});
test('the pull_process response contains the file path, not the XML', async () => {
  assert.match(text, /work/); assert.ok(!text.includes('<ProcessDefinition'));
});
test('pull_process also pulls an Active version and states it', async () => {});
test('list_versions works with a process name; if the name matches several processes it lists the candidates', async () => {});
test('list_processes limits the result to 200 lines and suggests narrowing', async () => {});
test('an error returns with text and isError, without a stack trace', async () => {});
test('no tool response contains the token', async () => {});
test('process_outline also reads a file outside the work folder but says when it has no provenance', async () => {});
```

- [ ] **Step 3: Run** `npm test` — Expected: FAIL.
- [ ] **Step 4: Write `tools.ts` and `server.ts`.** Tool descriptions short (originally Turkish; now English); the `pull_process` description warns "the file may contain real keys, do not copy it into a repository". `server.ts` is only `buildServer()` + the stdio connection; nothing but the protocol is written to `stdout` (logs go to `stderr`).
- [ ] **Step 5: Run** `npm test && npm run typecheck` — Expected: PASS.

- [ ] **Step 6: Write `README.md`.** Contents: what it does and does not do (read only); installation (`npm install`); an `~/.codease-mcp/environments.json` example; login (`npm run login -- <environment>`); adding it to Claude Code (`claude mcp add codease -- npx tsx <full path>/src/server.ts`); a one-line description of each of the five tools; the location of the work folder and the warning "the files here contain real keys"; the note that reading also needs write permission on the platform.

- [ ] **Step 7: Verify that the server starts.**

  Run: `printf '%s\n' '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"t","version":"0"}}}' | npx tsx src/server.ts`
  Expected: a single JSON line on `stdout`, containing `"serverInfo"`; no other output.

---

## The user's first real trial (not done by the implementer)

1. Write an environment into `~/.codease-mcp/environments.json`.
2. Log in with `npm run login -- <environment>`.
3. Add the MCP to Claude Code and try in order: `list_environments` → `list_processes` → `list_versions` → `pull_process`.
4. Compare the pulled file with a copy of the same version taken by hand from the platform. If they differ (the server rewrites while reading), note it; this is input for Phase 2.

Points to verify in this trial, read from the code but not seen live: the camelCase form of method names, the field name in the `editGraph` response (`graph`/`Graph`), the JSON format of the version state, that a read-only pull really takes no lock and does not change the version state.
