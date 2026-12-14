# CodEase MCP — Design

> 2026-11-28 · Status: **Phase 1 (read) and Phase 2 (write) are written, locally; not yet tried against a real server.**
> 2026-12-11 · **Web chat assistant** added (`src/agent/`, `public/`): the same tools are used through a chat loop over OpenRouter. Details: `docs/superpowers/specs/2026-12-11-sohbet-kabugu-ve-mcp-asistani-design.md` (historical, Turkish).
> 2026-12-11 · Codebase translated to English and the user-facing parts internationalised (tr, en, de, fi); see README "Internationalisation" and "Breaking changes".
> Related: `AI_SUREC_URETICI_TASARIM.md` (old approach), `../codease-platform/SKILL.md` (platform knowledge)

## 1. Goal

A team member who develops processes should be able to tell Claude in natural language "build this process" or "add this to / remove this from that process"; Claude fetches the process from the platform itself, edits it and puts it back on the platform as a test version.

Today this work is already done with the `codease-platform` knowledge; what is missing is the connection. The XML is copied from the platform by hand and the change is pasted back by hand. MCP removes this manual transfer.

**The first user is the team.** A panel open to customers is later work; the MCP tools will also be the lower layer of that panel.

## 2. Goals, non-goals, things to avoid

**Goals**
- Pull a process from the platform into a local file, and push the edited file back as a new test version.
- A process from scratch and adding to / removing from an existing process take the same path: both are editing an XML file.
- Before pushing, run the platform's own validation and show what it will do to the database.

**Non-goals (first version)**
- Semantic operation tools ("add step", "add field"). Claude does the editing in the file. Operations that break often are added as they are observed.
- Starting test flows, reading background job errors, querying the organisation and data. Later additions (§8).
- The panel.

**To avoid — if any of these happens, the work has failed**
- The active version losing its active state.
- Masked values being written over real API keys in production.
- The database schema changing without anyone seeing it.
- A file containing a password, token or real key ending up in a git repository.

## 3. Verified from the code

Source: `Src/CodEase.Workflow.Web/RPC/ProcessVersions.cs`, `Logic/ProcessVersionManager.cs`, `Logic/ProcessVersionPublisher.cs`. All read from the code, **none tried on a real server.**

| Call | What it does | Effect on the design |
|---|---|---|
| `EditGraph(versionId, format, readOnly=true)` | Takes no lock, does not change the state, returns the stored XML. Still requires **write permission** and `EditAllowed`. | This is the safe read path. |
| `EditGraph(..., readOnly=false)` | Takes a lock, opens an edit copy, sets the version state to **Editing**. | Called on the active version, the version stops being active. MCP calls it only on versions that are not Active. |
| `SaveGraph(versionId, graph, keepLocked)` | Converts the XML to the object model, **rewrites** it and puts it into the edit copy. | Anything the model does not know is silently dropped. After pushing, it must be read back and compared. |
| `ValidateForPublish(processId, versionId)` | A dry run; does not touch the database, lists the schema changes and errors it would make. | Mandatory stop before saving. |
| `CommitGraph(versionId)` | Validates; if there is no error **applies the schema changes to the database**, sets the version to **TestMode**, takes a backup. On error silently returns `false`. | Saving = "Apply Changes". Even for a test version it changes the shared database. A version never becomes Active by itself. |
| `CreateVersion(processId, version, description)` | Opens an empty TestMode version; with no number it increments the major number. | Basis of the "work on a copy" rule. |
| `ChangeState`, `DeleteVersion` | Activates / archives / deletes. | **Not put** into MCP (Phase 2 later added a gated `changeState`, see README). |
| `GetDiagram(versionId, culture)` | Returns the pool, step, action, route and role skeleton. | Ready for a quick look. |

Two extra notes:
- If a process has no Active version at all, the platform treats the latest TestMode/Editing version as "current" (`GetActiveVersion`). Opening a new test version on such a process changes the current version; the tool must say so before pushing.
- Data rows embedded in the schema (`Table/Data/Rows`) are applied during save and removed from the XML.

Also verified for Phase 2:
- `EditGraph(readOnly=true)` returns the **original** copy, not the edit copy. To read back what was pushed, a locked `EditGraph` is called once more and the lock is released with `Locks/release`.
- `ValidateForPublish` returns a list of operations: `{ Type: Information | Warning | Error, Description, ObjectName }`. Schema rows: `TableCreate`, `TableDelete`, `TableRename`, `FieldCreate`, `FieldDelete`, `FieldChange`, `RelationChange`, `TableAuthorizationChange`, `N RowUpdate`, `N RowDelete`.
- `CommitGraph` also registers scheduled tasks for a test version (`ScheduledTaskManager.ProcessDefinitionProvision`; with `RunImmediately` it starts them right away).
- `Processes.Create(folderId, name)` also opens the first test version along with the process.

## 4. Approaches

| | What | Why chosen / not chosen |
|---|---|---|
| **A — Thin carrier MCP** ✅ | MCP pulls, pushes, validates. Editing happens in the local file, with the method in `SKILL.md`. | Chosen (2026-11-28). Least code, does not break today's way of working, works in every Claude client, becomes the lower layer of the panel. |
| B — Structural MCP | Operations like "add step", "add field" coded in MCP. | Coding the whole XML dialect would take months; every case it does not cover falls back to the file anyway. Can be added piece by piece on top of A. |
| C — Command line script | `pull`/`push` under `codease-platform/araclar/`. | Fastest, but works only in Claude Code and does not carry over to the panel. |

The old `AI_SUREC_URETICI_TASARIM.md` ("no MCP, the model only picks a template, compiled from a Blueprint") was for simple approval processes from scratch. Real processes are script-heavy (~1300 scripts in 30 processes) and the Blueprint cannot carry them, so it does not cover editing an existing process. That document is not the basis of this work; the template idea may later be considered as a "quick start" in the panel.

## 5. Tools (first version)

Every tool takes the `environment` parameter **explicitly**; no hidden "selected environment" state is kept.

**Read — no risk, usable in production too**

| Tool | Job |
|---|---|
| `list_environments` | Environments in the local configuration and their login state. |
| `list_processes(environment, folder?)` | Folder tree and processes. |
| `list_versions(environment, process)` | Versions: number, state, last modified by, date. |
| `pull_process(environment, version)` | Writes the XML to the work folder; returns the file path and the outline. The XML content is not put in the response. |
| `process_outline(file)` | From a local file: pools / steps / actions / routes / roles / forms / scripts, with line numbers. |

**Write — only to a version that is not Active**

| Tool | Job |
|---|---|
| `create_process(environment, folder, name)` | Opens a new process in a writable folder; downloads the file of its first version. |
| `open_version(environment, process, description, sourceVersion?)` | Opens a new TestMode version; writes the source version's XML as the new version's file. |
| `push_process(environment, version, file)` | Locks, saves, releases the lock, reads back and compares, runs `ValidateForPublish`. **Does not save.** Returns: places the server dropped/changed, errors, warnings, schema changes to be made. |
| `save_process(environment, version)` | `CommitGraph`. Refuses if the validation log is not empty (there is no approval parameter). Works only for a file this tool pushed and that has not changed since. |
| `discard_push(environment, version)` | Discards the edit copy (`DiscardGraph`). |

**Deliberately missing:** activating, archiving, deleting versions, deleting processes, deleting data. A human does these from the platform. (Phase 2 later added `activate_version`, `archive_version`, `set_version_test`, `start_work_item`, `work_item_action` with their own guards; see README.)

## 6. Rules (enforced inside the tools, not left to Claude's good will)

1. **No writing to an Active version.** `push_process` and `save_process` refuse if the version state is Active. The usual flow: `open_version` → `push_process` → `save_process`. The same test version can be pushed to repeatedly.
2. **The pushed file must have been pulled from that environment.** `pull_process` writes a provenance file next to the file (environment, process, source version, pull time). `push_process` refuses a file without provenance or belonging to another environment. So a masked file under `codease-platform/surecler/` cannot reach production. For a process written from scratch, provenance is produced by `open_version`.
3. **Conflict check.** If the source version was changed on the platform by someone else after the pull, `push_process` warns and stops.
4. **A schema change needs human approval.** If the `ValidateForPublish` log has table/column/relation changes, `save_process` lists them and does not run without schema approval. Claude cannot give this approval without asking the user (written in the tool description and in `SKILL.md`). If a `RelationChange`/`FieldChange` we did not make ourselves is seen, it is not saved — the existing rule in `SKILL.md`. (Tightened in §11: any non-empty log refuses.)
5. **The work folder is outside repositories:** `~/.codease-mcp/work/<environment>/<process>/`. Pulled files contain real keys.
6. **Credentials do not go into a repository:** `~/.codease-mcp/environments.json` (address, tenant, user). The token is cached locally.
7. **Every write is logged locally:** who, when, which environment, which version, the hash of the pushed file.

## 7. Implementation choices (my decisions, can be corrected)

- **Node/TypeScript, stdio MCP.** `codease-asistan` is already Node/TS and contains a working CodEase RPC client and login chain; taken from there. Works the same on Mac and Windows.
- **Login with user name + password** (6-step chain, 30-day token). Each person logs in with their own account; a process the person has no write permission for on the platform cannot be pulled by MCP either. The API key path is not used.
- **The code lives for now under `codEase-master/codease-mcp/`** (§10), later moved to its own repository. The "user copies/pastes the XML by hand" item in `SKILL.md` is updated with the flow that applies when MCP is available.
- **Known RPC facts:** header `Authentication: Bearer`, base address is the site root, method names camelCase (`editGraph`, `saveGraph`, `commitGraph`…).

## 8. Phases

| Phase | Scope | Risk |
|---|---|---|
| **1 — Read** | Login, `list_environments`, `list_processes`, `list_versions`, `pull_process`, `process_outline` | None. Half of the manual copying goes away; usable in production immediately. |
| **2 — Write** | `open_version`, `push_process`, `save_process`, `discard_push` + the §6 rules | Not enabled in production before being tried in a safe environment. |
| **3 — Additions** | Starting test flows, reading background job errors, querying the organisation, querying data | One by one, in order of need. |

## 9. To verify on the server (before Phase 2)

- The real form of method names and parameters; how `ProcessVersionState` values travel in JSON.
- Whether the XML returned by the `readOnly` read is the same as the stored XML (the server rewrites it).
- What `SaveGraph` drops: comments, unknown attributes, whitespace inside CDATA.
- The lock duration and how the lock is released after an interrupted push.
- Which fields `PublishLog` uses for schema changes.
- From scratch: the state of the first version after `Processes.create`.

## 10. Decisions made (2026-11-28)

1. **There will be no separate test tenant.** Writing will also be tried on the real system; so "not bringing the system down" is the first requirement (§11).
2. **The code lives in this directory for now:** `codEase-master/codease-mcp/` (not added to the repository). Later moved to its own repository.
3. **Phase 1 (read) is used in production immediately.**

## 11. Extra safety for the write phase (because there is no separate tenant)

Phase 2 is enabled with these rules; each is enforced inside the tool:

1. **Sandbox.** Write tools work only on processes in folders named in the local configuration (e.g. an "MCP Test" folder in each environment). A request to write to a process in another folder is refused. The list is widened by a human as trust grows.
2. **Schema changes fully off at first.** If the `ValidateForPublish` log has table/column/relation changes, `save_process` does not ask for approval, it refuses. Schema work stays with a human on the platform; this restriction is lifted only by a separate decision.
3. **A version with scheduled tasks or event listeners is not saved.** `CommitGraph` also registers `ScheduledTasks` and `ProcessEvents` for a test version (`VersionProvision`). If the scheduled jobs of a copy run together with those of the active version, the work runs twice (mail listener, daily accrual and the like). Until it is verified from the code whether these registrations really run for a test version, the tool refuses such versions.
4. **Push size and rate limited.** One version at a time; a wait between consecutive pushes; if the server returns an error there is no retry, it stops and shows the error.
5. **There is always a way back.** Every saved version is a separate test version; the active version stays as it is. A test version that went wrong is deleted by a human from the platform.

Their counterparts in the implementation (`codease-mcp/src/codease/writer.ts`): the sandbox is `environments.json` → `writeFolders`; rule 2 was tightened to "the validation log must be empty" (warning and information rows also stop it); rule 3 is applied at push time (such an XML never reaches the server); the wait is 5 seconds. In addition: a file with no provenance or coming from another environment/process, a file containing a masked key, and a version someone else is editing are refused.

The read phase is gentle too: requests go one at a time, list results are cached briefly, a failed login is not retried (so the account does not get locked).
