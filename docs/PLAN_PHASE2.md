# CodEase MCP — Phase 2 (Write) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

> Historical plan (implemented). Translated to English on 2026-12-11; file, identifier, tool and config names have been updated to the current English names (see README "Breaking changes").

**Goal:** Write tools with which Claude can open a new test version of a process in permitted folders, push the edited XML, run it through the platform's validation and save it.

**Architecture:** On top of Phase 1, a separate "write gate" and a `Writer` class that collects all pre-checks in one place are added. The read tools keep going through the read-only gate. Writing is completely off unless a folder name is written into the environment settings.

**Tech Stack:** Same as Phase 1 (Node ≥ 22, TypeScript, `@modelcontextprotocol/sdk`, `zod`, `@xmldom/xmldom`).

**Spec:** `DESIGN.md` §5, §6, §11. Approval: 2026-11-28 ("I approve, but keep everything local for now").

## Global Constraints

- **Everything stays local:** no commit, no push, the implementer does not touch a real server. No test touches the network.
- **Writing is off by default.** If the environment's `writeFolders` list in `environments.json` is missing or empty, all five write tools refuse.
- **Sandbox:** writing happens only to processes in a folder named in `writeFolders` (and its subfolders).
- **No writing to an Active or Archived version.** Only to a TestMode version, or to a version this tool itself made Editing.
- **Saving is refused if the validation log is not empty.** Every line in the `ValidateForPublish` log (TableCreate, FieldCreate, FieldChange, RelationChange, TableDelete, RowUpdate… or an error/warning) stops saving; no confirmation is asked.
- **XML containing a scheduled task or event listener is not pushed.** `CommitGraph` creates a scheduled task record even for a test version (`ScheduledTaskManager.ProcessDefinitionProvision`); the copy version's job runs alongside the active version's.
- **Provenance is mandatory:** the pushed file must have been pulled from the same environment and the same process. A file containing a mask value (`'***'`) is not pushed.
- **Not in MCP:** activating, archiving, deleting versions, deleting processes. The write gate refuses these calls without touching the network. (Later changed: gated `activate_version`, `archive_version`, `set_version_test`, `start_work_item`, `work_item_action` were added; see README.)
- Calls that may pass the write gate: the read list + `Processes/create`, `ProcessVersions/createVersion`, `ProcessVersions/editGraph`, `ProcessVersions/saveGraph`, `ProcessVersions/validateForPublish`, `ProcessVersions/commitGraph`, `ProcessVersions/discardGraph`, `Locks/release`.
- At least 5 seconds between two write operations; no retry if the server returns an error; the lock taken is always released if possible.
- Every write operation writes one line to `~/.codease-mcp/audit.jsonl`. XML content does not go into the log.

## Verified from the code (for this plan)

- `Processes.Create(folderId, name)` also opens the first version with the process (TestMode); the tenant level must be Developer.
- `EditGraph(readOnly:true)` returns the **main** copy, not the editing copy. Reading back the saved content needs a locking `EditGraph`; the lock is released with `Locks/release {id}`.
- `PublishLog` is a list of operations: `{ Type: Information|Warning|Error, Description, ObjectName, ObjectId }`.
- `CommitGraph` silently returns `false` on error.

## Review Focus

1. **A version someone else is editing.** If the version is Editing but this tool has no push record for it, the push is refused; someone else's pending change is not overwritten. → Task 2
2. **A push that fails halfway.** If `saveGraph` fails, the lock is released and the version is rolled back to TestMode; the user is told what happened. → Task 2
3. **A file changed after the push.** `save_process` refuses if the file is not the same as the pushed one. → Task 2
4. **What the server drops.** If there is a step/action/role/form/script difference between what was sent and what the server stored, the push result lists them one by one. → Task 2
5. **A process without an active version.** Since the latest test version counts as the current version, this is noted in the push result. → Task 2

## File structure

```
src/config.ts                  + Environment.writeFolders
src/outline.ts                 + Outline.scheduled / events, scriptTexts()
src/codease/sequential.ts      new: sequential queue (read and write share the same queue)
src/codease/write-gate.ts      new: write allow list
src/codease/platform.ts        + clearCache(), openConnection() (now in src/connection.ts)
src/audit-log.ts               new: audit.jsonl and push records
src/codease/writer.ts          new: all pre-checks and the write flow
src/tools.ts                   + create_process, open_version, push_process, save_process, discard_push
```

---

### Task 1: Settings, write gate, outline additions

**Interfaces — Produces:**
- `Environment.writeFolders: string[]` (`[]` if missing)
- `class SequentialRpc implements RpcTransport` — `constructor(inner)`; one request at a time
- `class WriteGateRpc implements RpcTransport` — `constructor(inner)`; the allow list above
- `Outline.scheduled: string[]`, `Outline.events: string[]`; `scriptTexts(xml: string): string[]` (non-empty `<Content>` texts, line breaks `\n`, trimmed)
- `Platform.clearCache(): void`

- [ ] Tests: `writeFolders` is read, error if not an array; the write gate passes the eight permitted calls and refuses `changeState` / `deleteVersion` / `deleteProcess` / `copyTo` / `Folders.deleteFolder` / `WorkItems.initiate` without touching the network; `scheduled` and `events` are empty in the fixture and filled in a modified fixture; `scriptTexts` returns 8 texts on the fixture and turns CRLF into LF.
- [ ] See it fail first, then write it, `npm test && npm run typecheck`.

### Task 2: Writer

**Interfaces — Consumes:** `PlatformPort` + `clearCache`, `RpcTransport` (write gate), `Environment`, `savePulledFile`, `readProvenance`, `extractOutline`, `scriptTexts`.

**Produces** (`src/codease/writer.ts`):
- `class Writer { constructor(environment: Environment, read: ReadPort, rpc: RpcTransport, clock?: () => number) }`
- `createProcess(folder: string, name: string): Promise<{ process: Process; version: Version; file: string }>`
- `openVersion(processId: string, description: string, sourceVersionId?: string): Promise<{ process: Process; version: Version; file: string; source: string }>`
- `push(versionId: string, file: string): Promise<{ diffs: string[]; validation: Validation[]; notes: string[] }>`
- `save(versionId: string): Promise<{ version: Version }>`
- `discard(versionId: string): Promise<void>`
- `interface Validation { type: 'Information' | 'Warning' | 'Error'; description: string; object: string }`

`push` flow (the order is fixed):
1. Clear the cache, read the version fresh. Check: writing is on, the folder is in the sandbox, the state is TestMode (or Editing + we have a push record), it is `editable`, 5 seconds have passed.
2. Read the file. Check: provenance exists, the provenance environment and process match, the source version in the provenance has not changed on the platform since it was pulled, the XML is valid and its root is `ProcessDefinition`, there is no scheduled task and no event listener, no `'***'`, size under 20 MB.
3. `editGraph {versionId, format:false, readOnly:false}` → if there is no `lockId`, someone else has locked it; stop.
4. `saveGraph {versionId, graph, keepLocked:true}` → on error, roll back with `discardGraph` and pass the error on.
5. `editGraph` (same parameters) → the XML the server stored and a new `lockId`.
6. `Locks/release {id}` (tried for the first lock even if step 5 fails).
7. Compare what was stored with what was sent → `diffs`.
8. `validateForPublish {processId, versionId}` → `validation`.
9. Write the push record and the audit log.

`save` flow: read fresh → sandbox, state Editing, push record exists, file hash equal to the one at push time → `validateForPublish` must be empty → `commitGraph` must be `true` → clear the cache, update the provenance with the new date, delete the push record, write to the audit log.

- [ ] Tests (fake read port + fake transport + fake clock), each verifying both the refusal and that **no write call reached the server**:
  - with writing off, all five operations are refused
  - a folder outside the sandbox is refused; a subfolder is accepted; another folder whose name looks like a prefix ("MCP Trial 2") is refused
  - pushing to an Active or Archived version is refused
  - an Editing version is refused if there is no push record
  - a file without provenance, a file from another environment, a file from another process are refused
  - refused if the source version changed after it was pulled
  - XML with a scheduled task, with an event listener, containing `'***'`, or corrupt XML is refused
  - on a successful push, the call order is exactly: `editGraph`, `saveGraph`, `editGraph`, `Locks/release`, `validateForPublish`
  - if someone else has locked it (no `lockId`), `saveGraph` is not called and the error names who locked it
  - if `saveGraph` fails, `discardGraph` is called and the error is passed on
  - if the server dropped a step or a script, `diffs` lists it; if identical it is empty
  - in a process without an active version, `notes` says so
  - a second write before 5 seconds have passed is refused
  - `save`: refused, and `commitGraph` not called, if there is no push record, if the file changed, or if the validation log is not empty; error if `commitGraph` returns `false`; on success the provenance is updated and the push record deleted
  - `discard`: calls `discardGraph` only on a version we made Editing
  - `openVersion`: `createVersion` is called, the file is written with the source version's XML and the provenance of the **new** version; without a source, the Active version, and if there is none, the highest-numbered version
  - `createProcess`: the folder must be in the sandbox, refused if a process with the same name exists, refused if the name is empty or contains `<`/`>`
  - every successful operation writes one line to `audit.jsonl`; the line contains no XML
- [ ] See it fail first, then write it, `npm test && npm run typecheck`.

### Task 3: Tools and documents

**Produces:** `create_process(environment, folder, name)`, `open_version(environment, process, description, sourceVersion?)`, `push_process(environment, version, file)`, `save_process(environment, version)`, `discard_push(environment, version)`. `Dependencies.openWriter?: (environmentName) => WriterPort`.

- [ ] Tests (in-memory client): ten tools are listed; the five read tools are marked read-only, the five write tools are not; `save_process` is marked destructive; the `push_process` response contains the diffs, the validation log and the phrase "not saved"; if the validation log is not empty the response says saving will be refused; with writing off the response says how to turn it on; no response contains XML or a token.
- [ ] `README.md`: turning writing on (`writeFolders`), the flow, what is refused, the first real trial steps. `DESIGN.md` §3 and §11 updated with what was verified from the code.
- [ ] `npm test && npm run typecheck`; an `initialize` response over stdio.

## The user's first real write trial (not done by the implementer)

1. Create an empty folder on the platform (e.g. "MCP Trial"), add `"writeFolders": ["MCP Trial"]` to `environments.json`.
2. Create a process in that folder with `create_process`; have a small process written into the returned file.
3. `push_process` → look at the diffs and the validation log. `save_process`.
4. Open the process on the platform: is the version TestMode, does the designer open it, does a test flow start?
5. Open a second version of the same process with `open_version`, push a small change, save it.
