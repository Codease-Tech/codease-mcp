# @codease/mcp

An MCP server that lets Claude (or any MCP client) read [CodEase](https://codease.io) processes from the platform and write to **test versions** in folders you explicitly permit.

**Writing is off by default.** Nothing changes on the server unless a folder name is added to the environment settings. When it is on, only test versions of processes in those folders are written, only the state of versions in those folders can be changed, and work items can be started only in processes in those folders. This tool cannot delete anything.

## Installation

Requires Node 22 or later.

### 1. Define the environment

Create `~/.codease-mcp/environments.json`:

```json
{
  "environments": {
    "metropol": { "address": "https://example.codease.io/", "user": "first.last" }
  }
}
```

- `address` is the site root (without `/app/`) and must start with `https://`.
- `user` is optional; it is suggested at login.
- The password is never written to this file.
- `CODEASE_MCP_HOME` changes the folder (default `~/.codease-mcp`).

### 2. Log in

```bash
npx -y -p @codease/mcp codease-mcp-login metropol
```

The password is asked in the terminal and written neither to the screen nor to any file. A 30-day session key is obtained from the server and kept in `~/.codease-mcp/tokens.json` (readable only by you). A failed login is not retried. To delete the session: add `--logout`.

### 3. Add it to your MCP client

Claude Code:

```bash
claude mcp add codease -- npx -y @codease/mcp
```

Claude Desktop and other clients:

```json
{ "mcpServers": { "codease": { "command": "npx", "args": ["-y", "@codease/mcp"] } } }
```

## Tools

| Tool | What it does |
|---|---|
| `list_environments` | Lists the defined environments and their login state. |
| `list_processes` | Lists the processes in an environment with folder, name and Id. Narrowed with `folder` and `search`. |
| `list_versions` | Lists the versions of a process: number, state, last modified by, version Id. |
| `pull_process` | Downloads a version's XML into the work folder and returns its outline. |
| `process_outline` | Outlines a local process file: where the pools, steps, actions, routes, roles, forms and scripts are, with line numbers. |
| `create_process` | Creates a new, empty process in a folder open for writing and downloads the file of its first version. |
| `open_version` | Opens a new test version of a process; writes the source version's XML as the new version's file. |
| `push_process` | Pushes the edited file to the test version, compares it with what the server stored, runs the platform's validation. Does not save. |
| `save_process` | Saves the pushed change. Refuses if the platform validation is not empty. Does not activate. |
| `activate_version` | Makes a saved test version active; the platform archives the previous active version. Refuses if the validation log is not empty, if the version is not TestMode, or if the process has a scheduled task or event listener. |
| `archive_version` | Archives an active or test version. Refuses if the validation log is not empty or the version is Editing. Does not delete. |
| `set_version_test` | Puts an active or archived version into the test (TestMode) state. Refuses if the validation log is not empty or the version is Editing. |
| `start_work_item` | Starts a new work item in a process with the current version (same as the platform's start link). Requires `step` if there are several initiator steps. Sends no form data. |
| `describe_form` | Read-only: one deterministic digest of a pool (e.g. Settings) of a process version: tasks and actions, every `$Database` call of the PreWork/PostWork scripts (`ImportFromXml` arguments whole), the form's XPath bindings, the data model with repeating rows and `importPlans` (which row element to write, its fields in schema order, child rows). The complete lossless JSON (scripts verbatim, forms, schema types) is written next to the pulled file. |
| `list_start_steps` | Read-only: the steps that can be started in a process (names are in the process's language; give one to `start_work_item`). |
| `query_data` | Read-only: reads rows of a data store table (`schema`, `table`, `columns`, `where`, `limit` ≤ 200) through the platform's own `DataStore/executeQuery`, with a Version Id as the referrer so the platform checks the user's right. Shows what forms load from the database client-side (e.g. `HR.LeaveTypes`). |
| `get_work_item` | Read-only: shows a started work item's actions and the data XML below its root element (the edit lock taken to read it is released at once), so the repeating row elements and fields are visible. |
| `work_item_action` | Writes field values into a work item's form (`fields`: path → value, only existing fields; `Line[2]` addresses the second row), appends table rows with `rows` (`path` = the repeating element, `values` = `{field, value}` list; the last row is copied structurally with its values cleared, so the form's expected fields exist) and runs the chosen action; same as the "Add new" and action buttons on the platform. |
| `discard_push` | Discards a pushed, unsaved change from the server. |
| `environment_capabilities` | Shows per environment: address, login state, and the folders open for writing (or read-only). |
| `platform_knowledge` | Lists the sections of the CodEase platform knowledge file (SKILL.md) or returns one section. Reads the file named by `CODEASE_MCP_KNOWLEDGE` (a CodEase platform SKILL.md); without it the tool reports that no knowledge file is configured. |
| `read_file`, `search_file`, `edit_file`, `write_file` | Read, search and edit files inside the work folder only (`~/.codease-mcp/work`). |

Example: "In the metropol environment, pull the active version of the Solution Center process and look at the PostWork script of the Inspection step."

## Writing

### Turning it on

Create a folder on the platform used only for trials (e.g. "MCP Trial") and add it to the environment settings:

```json
{
  "environments": {
    "metropol": { "address": "https://example.codease.io/", "writeFolders": ["MCP Trial"] }
  }
}
```

Subfolders count too. If the list is missing or empty, all write tools refuse.

### Flow

1. `open_version` (or `create_process` for a new process) → a new test version and its file.
2. Claude edits the file.
3. `push_process` → the version becomes "Editing"; the response contains the differences between what the server stored and what was sent, and the platform's validation log. If the validation log is not empty, the push is rolled back automatically.
4. `save_process` → the version returns to "TestMode". Or `discard_push` → the push is discarded.
5. Testing is done on the platform. To activate, `activate_version` (or a human on the platform).

### What it does not do

- **It does not write to an active or archived version.** Only to a test version, or to a version it made "Editing" itself.
- **It does not write to a version someone else is editing.** If the version is "Editing" and this tool has no push record for it, it refuses; if it is locked, it names who locked it.
- **It does not change the database schema.** If the platform's validation log has even one line (adding, deleting or changing a table/field, a warning, an error), it does not save. Schema changes are made by a human on the platform.
- **It does not push a process containing a scheduled task or event listener.** Saving creates a scheduled job on the server even for a test version; it would run alongside the active version's job.
- **It does not push a file containing a masked key (`'***'`)**; it would overwrite the real key.
- **It does not push a file without provenance or from another environment/process.** It also refuses if the source version changed on the platform after the file was pulled.
- It waits 5 seconds between two writes; it does not retry on error; it releases the lock it took.

Every write operation adds one line to `~/.codease-mcp/audit.jsonl` (XML content is not written).

### Good to know

- **Pushed content is live even before saving:** while the version is "Editing", that version's test flows use the pushed content. That is why a push that fails validation is not left on the server.
- **In a process without an active version** the platform treats the latest test version as current: pushed content is used at once by newly started flows. In such a process `open_version` refuses (an empty version would become the current one); push to the existing test version instead.
- **It stops if someone else steps in.** Before saving and discarding, the content on the server is compared, under lock, with what was seen at push time; if it was changed on the platform, it does not save, discard or overwrite.
- **The comparison is limited:** pool, step, action, role, form, screen, schema and library names, script texts and element type counts are compared; attribute values are not compared one by one.
- Saving also does what the platform does on every save (e.g. registering content types); a file containing an external form source marked "Store" is not pushed.
- A version opened with `open_version` is empty on the platform until the first save; its content exists only in the local file.
- Versions and processes it opens cannot be deleted with this tool; delete unneeded ones on the platform.

## Work folder

Pulled files are written here:

```
~/.codease-mcp/work/<environment>/<process name>-<process Id>/v<version no>-<version Id>.xml
                                                             v<version no>-<version Id>.provenance.json
```

- **These files may contain real API keys and passwords.** Do not copy them into a git repository. If the work folder is inside a repository, pulling is refused.
- The provenance file records which environment and version the XML was pulled from, when, and with which content.
- If you edited a pulled file, pulling again does not overwrite it; the current server copy is put into a separate, time-stamped file.
## Good to know

- **Reading also requires write permission.** The platform gives a process's XML only to a user with write permission on that process, and the version must be open for editing.
- **The server reformats the XML when reading it.** The pulled file may not match line by line what you see with Ctrl+Edit on the platform.
- **It is gentle with the server.** Requests go one at a time, list results are cached for 30 seconds, nothing is retried on error.
- The only server calls made by the read tools are: `Folders/getFolderTree`, `Folders/listProcesses`, `Processes/get`, `ProcessVersions/get`, `ProcessVersions/getDiagram`, `ProcessVersions/editGraph` (only with `readOnly: true`; this form takes no lock and does not change the version's state).
- In addition, the write tools may call only: `Processes/create`, `ProcessVersions/createVersion`, `editGraph`, `saveGraph`, `validateForPublish`, `commitGraph`, `discardGraph`, `Locks/release`, `changeState` only with `state: "Active"`, `"Archived"` or `"TestMode"`, plus `Domain/getProcessStartInfo`, `Domain/initiateByProcess`, `WorkItems/getRenderInfo` and `WorkItems/commit`. Every other call (`changeState` with another state, `deleteVersion`, `deleteProcess`, `copyTo`…) is refused in code without touching the network (`src/codease/write-gate.ts`).

## Development

```bash
npm install
npm test          # all tests (no network)
npm run typecheck
npm run build     # compiles to dist/
```

## License

MIT
