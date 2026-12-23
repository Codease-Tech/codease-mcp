# codease-mcp

An MCP server that lets Claude read CodEase processes from the platform by itself and write to test versions in permitted folders.

**Writing is off by default.** Nothing changes on the server unless a folder name is added to the environment settings. When it is on, only test versions of processes in those folders are written, only the state of versions in those folders can be changed, and work items can be started only in processes in those folders. This tool cannot delete anything.

Design: `docs/DESIGN.md` · Plans: `docs/PLAN_PHASE1.md`, `docs/PLAN_PHASE2.md`

## Two ways to use it

One shared core, two thin entry points:

| | stdio MCP server | Web chat assistant |
|---|---|---|
| Start | `npm run server` (spawned by your MCP client, e.g. `claude mcp add codease -- npx tsx /full/path/codease-mcp/src/server.ts`) | `npm run agent` (long-running HTTP server, `http://localhost:8787`, admin panel `/admin/`) |
| Entry point | `src/server.ts` | `src/agent/main.ts` (HTTP, sessions, admin, LLM loop under `src/agent/`) |
| Who calls the tools | your MCP client (Claude Code, Claude Desktop…) | the built-in LLM loop (Anthropic, OpenRouter or Gemini) on behalf of a CodEase user |
| Configuration | `environments.json` + `tokens.json` under `CODEASE_MCP_HOME` (default `~/.codease-mcp`); log in with `npm run login` | `<data dir>/settings.json`, managed from `/admin/`; the user's CodEase token comes with each request and is never stored |
| Work folder / audit log | `~/.codease-mcp/work/`, `~/.codease-mcp/audit.jsonl` | `<data dir>/sessions/<id>/work/` (per session), `<data dir>/records/audit.jsonl` |

Shared core (used identically by both): `src/tools.ts` (`buildServer` registers every tool), `src/tool-registry.ts`, `src/file-tools.ts`, `src/info-tools.ts`, `src/outline.ts`, `src/codease/*` (platform, writer, write gate), `src/platform-knowledge.ts`, `src/tenant-access.ts`, `src/audit-log.ts`, `src/i18n/*`. Both entry points expose exactly the same 27 tools; there are currently **no chat-only tools** (`CHAT_ONLY_TOOLS` in `src/tool-registry.ts`, checked by `test/entry-points.test.ts`). The stdio server does not depend on the HTTP server. Both can run at the same time; they are separate processes (the stdio process belongs to the MCP client), so there is no combined command.

## Web assistant (chat backend)

It appears as a module inside the CodEase Chat Shell (`codease-shell`) loaded into the CodEase page.

```bash
npm run agent        # http://localhost:8787  (admin panel: /admin/)
```

### Environment variables vs settings

Only bootstrap values (needed before the settings can be read) come from the environment. Everything else lives in `<data dir>/settings.json` (0600) and is managed from `/admin/`; changes apply on the next request, **without a restart**.

| Value | Where | Notes |
|---|---|---|
| `PORT` | env | default 8787 |
| `CODEASE_MCP_DATA` | env | data directory (settings, sessions, records); default `CODEASE_MCP_HOME` |
| `CODEASE_MCP_HOME` | env | stdio config root; default `~/.codease-mcp` |
| `CODEASE_MCP_OPERATOR_KEY` | env | operator key (≥ 16 characters) that enables the operator login in `/admin/`; without it the global settings cannot be edited from the panel (a notice is logged at startup) |
| `CODEASE_MCP_TENANTS` | env, **first-run seed only** | comma-separated tenants written to the settings only while they contain no tenant; ignored afterwards (a warning is logged at startup if it differs from the stored list) |
| `provider` (`anthropic`, `openrouter` or `gemini`), a key for each, model, `anthropicEffort` | settings (`/admin/`, operator) | keys shown masked; empty keeps them. With `gemini` the model is a bare Gemini name (`gemini-3.8-flash`; `google/` prefix accepted) and the key goes straight to Google's `generateContent` API, no OpenRouter account needed. With `anthropic` the model is a Claude id (`claude-opus-5-6`), the key (`sk-ant-api…`) goes straight to Anthropic, the prompt is cached and `anthropicEffort` (`low`…`max`, default `high`) sets how much Claude thinks |
| `tenants` (address or pattern + `writeEnabled`) | settings (`/admin/`, operator; a tenant administrator edits only `writeEnabled` of their own tenant) | see below |
| `allowedOrigins` | settings (`/admin/`, operator) | extra CORS origins |
| `tenantDailyMessageLimit` | settings (`/admin/`, operator) | chat messages per tenant per UTC day; 0 = off; in memory (resets on restart); exceeded → 429 |
| `stepLimit`, `historyLimit`, `sessionMinutes` | settings (`/admin/`, operator) | |
| `workRoot`, `platformKnowledgePath` | settings file only | operator-owned file system paths (`platformKnowledgePath` is a knowledge folder or a single `SKILL.md` file); deliberately not editable from the panel |

Fixed security constants (not settings): request body limit 64 KB, admin login lockout after 5 failures in 15 minutes, at most 5 open chat sessions per user.

### Setup

1. Set `CODEASE_MCP_OPERATOR_KEY` (and, on first setup, at least one tenant with `CODEASE_MCP_TENANTS`), then open `/admin/` → **Server operator? Log in with the operator key**.
2. As operator, pick the **provider** and enter its API key and the **model** (Anthropic direct: `claude-opus-5-6`; OpenRouter: `anthropic/claude-sonnet-5.5`, `google/gemini-3.8-flash`; Gemini direct: `gemini-3.8-flash`).
3. **Tenants** (operator): one per line, `address` or `address | read-only`. In a listed tenant the assistant may write in every folder, but **every change is confirmed by the user in the chat first** (see below); `read-only` turns writing off for that tenant.
4. **Allowed page origins (CORS):** extra page origins; the origins of the listed tenants are always allowed.
5. Add it to the shell's module list: `{"id":"mcp-process","name":"Process Assistant","widgetUrl":"https://<server>/widget.js"}`.

### Who can change what

- **Operator** (operator key): everything in the table above that is marked *operator*: model key, model, tenant list, allowed origins, limits.
- **Tenant administrator** (CodEase administrator of a listed tenant, logged in with their CodEase account on `/admin/`): sees and edits **only whether the assistant may write in their own tenant** (`writeEnabled`). Any other field in the request is refused with 403. If the tenant is covered by a wildcard entry (`*.codease.io`), saving creates an exact entry for that tenant; the wildcard and the other tenants are untouched. The tenant administrator's cookie stops working once the tenant is removed from the list.
- The operator key is compared in constant time; wrong keys count towards the same login lockout as CodEase logins. The operator cookie is valid for 8 hours and only while the key is configured.
- There is no mode that admits tenants outside the list: a tenant must be listed (exact or pattern) to use the assistant.

### Approval of changes

There are no write folders in the web assistant. Every call that changes something in CodEase (`create_process`, `open_version`, `push_process`, `save_process`, `discard_push`, `activate_version`, `archive_version`, `set_version_test`, `start_work_item`, `work_item_action`) is held until the user answers an **Approve / Decline** prompt in the chat: the stream sends a `confirm` event (`id`, `sessionId`, `tool`, `details`), the widget shows the details and posts the answer to `POST /api/confirm` (`{ sessionId, id, approve }`, same `Authorization` and `X-Codease-Root` headers as the chat; only the session's owner can answer). No answer within 5 minutes, a dropped connection or a decline means the tool does not run and the model is told so. The loop fails closed: without an approver a changing tool never runs. The work-folder tools (`edit_file`, `write_file`) only touch the session's scratch folder and need no approval. Delete and copy calls stay blocked by the write gate regardless. (The stdio server is unchanged: it keeps `writeFolders` in `environments.json`, and your MCP client does its own per-tool approval.)

### Tenant patterns

- A tenant is a host (`acme.codease.io`, `https://acme.codease.io/`, optional `:port`, case-insensitive, no path) or a pattern `*.domain`, which matches **exactly one** extra label: `*.codease.io` matches `a.codease.io`, not `a.b.codease.io`, `codease.io`, `evilcodease.io` or `x.codease.io.evil.com`. Stored as `https://host/` / `https://*.domain/`.
- `*`, wildcards on fewer than two labels (`*.com`), IP addresses (except `127.0.0.1`) and paths are rejected when saving, with a message naming the entry. `http://` is accepted only for `localhost` / `127.0.0.1`.
- The most specific entry wins: an exact host beats a wildcard (so `acme.codease.io | read-only` and `*.codease.io` can coexist with different write settings).
- Allowed origins: `https://host`, `https://*.domain` (same one-label rule), `http://localhost[:port]`, `http://127.0.0.1[:port]`.

### Network guards and CORS

Always-on guards before any request is sent to a tenant: https only (http only for an explicitly listed `localhost` / `127.0.0.1` entry); IP-literal hosts are refused; the host is resolved and refused if **any** address is loopback, private, link-local, CGNAT, cloud metadata (169.254.169.254) or otherwise non-public; then the user's token must be accepted by the tenant's `Domain/getInfo` before any session, work folder or record is created. (Limitation: the name is resolved again by the HTTP client, so a DNS answer that changes between the check and the request is not caught.)

CORS: allowed origins plus the origins of listed tenants. Admin endpoints are same-origin only.

The user's identity comes from the CodEase token: on every chat request the token is verified with `Domain/getInfo`; each session has its own work folder (`<data dir>/sessions/<id>`, 0700, deleted on timeout) and the file tools see only that folder. The audit log and push records of the web assistant go to the persistent `<data dir>/records/`; every audit line carries the tenant and the user.

Endpoints: `GET /api/config`, `POST /api/chat` (SSE events: `status`, `chunk`, `done`, `error`), `GET /widget.js`, `/admin/` and `/admin/api/*` (`login`, `operator-login`, `logout`, `me`, `settings`). The widget sends `Authorization: Bearer <CodEase token>`, `X-Codease-Root: <site root>` and `X-Codease-Culture: <culture>`.

## Internationalisation

- Supported locales: `tr`, `en`, `de`, `fi`. English is the source language and the fallback.
- The language always comes from the user's **CodEase culture**, never from the browser UI language. The shell passes it to the widget as `ctx.culture` (raw, e.g. `tr-TR`) and `ctx.locale` (already reduced); the widget sends `X-Codease-Culture: <ctx.culture>` on `/api/chat` (the server also honours it on `/api/config`, which returns the resolved `locale`). Widget and admin panel strings come from the same catalogs: the server injects them into `/widget.js` and `/admin/i18n.js` when serving them.
- The server reduces a culture to a locale with one shared function, `resolveLocale` in `src/i18n/index.ts`: it accepts `de-DE`, `de_DE`, `DE`, `FI-fi` …; anything unsupported or missing becomes `en`. The culture is also passed on to CodEase RPC calls so the platform localises its own texts.
- Message catalogs: `src/i18n/{en,tr,de,fi}.ts`. `en.ts` defines the key type; every catalog must have the same keys and `{placeholders}` (checked by the compiler and by tests). `t(locale, key, params)` fills `{placeholder}`s. They cover user-visible server messages (error texts, HTTP errors, SSE `error` events, rate-limit text), the widget UI and the admin panel UI.
- Admin panel language (no CodEase session before login): the `cultPref` cookie if readable, else the language selector (stored in `localStorage`), else `navigator.language` reduced, else `en`.
- LLM prompt: written in English in `src/agent/prompts/`, with a per-locale "always answer in <language>" instruction appended. Tool names in the prompt are the exact English tool names.
- Tool result texts (what the model reads, and the stdio MCP output) are English; the model answers the user in the user's language.
- **The `tr`, `de` and `fi` translations are machine-written and have not been reviewed by native speakers.**

## Breaking changes

- Web assistant: `tenants[].writeFolders` is replaced by `tenants[].writeEnabled` (default `true`); the assistant may write in any folder, each change is approved by the user in the chat (`confirm` SSE event, `POST /api/confirm`). The tenant administrator's panel edits `writeEnabled` (`PUT /admin/api/settings` with `{ "writeEnabled": false }`). The stdio server still uses `writeFolders`.

- Zeus mode was removed (`allowAnyTenant`, `zeusWriteFolders`, `confirmZeus`); old keys in `settings.json` are ignored. Global settings now need the operator key (`CODEASE_MCP_OPERATOR_KEY`); tenant administrators can edit only their own tenant's write folders (`PUT /admin/api/settings` with `{ "writeEnabled": false }`). `GET /admin/api/settings` returns `scope: "operator" | "tenant"`, `GET /admin/api/me` returns `operator`.

Unreleased; **no migration** is provided. Rename existing files and fields by hand if you have any.

| Kind | Old | New |
|---|---|---|
| Environment variable | `CODEASE_MCP_VERI` | `CODEASE_MCP_DATA` |
| Environment variable | `CODEASE_MCP_KIRACILAR` | `CODEASE_MCP_TENANTS` |
| npm script | `sunucu`, `giris`, `ajan` | `server`, `login`, `agent` |
| Login flag | `--cikis` | `--logout` |
| File | `ortamlar.json` (`{"ortamlar": {name: {adres, kullanici, yazmaKlasorleri}}}`) | `environments.json` (`{"environments": {name: {address, user, writeFolders}}}`) |
| File | `tokenlar.json` | `tokens.json` |
| File | `ayarlar.json` (`openrouterAnahtar`, `model`, `kiracilar[{adres, yazmaKlasorleri}]`, `izinliOriginler`, `adimSiniri`, `gecmisSiniri`, `oturumDakika`, `calismaKok`, `platformBilgisiYolu`) | `settings.json` (`openrouterApiKey`, `model`, `tenants[{address, writeFolders}]`, `allowedOrigins`, `stepLimit`, `historyLimit`, `sessionMinutes`, `workRoot`, `platformKnowledgePath`) |
| File | `gunluk.jsonl`, `gonderimler/` | `audit.jsonl`, `pushes/` |
| File | `calisma/…/*.kunye.json` | `work/…/*.provenance.json` |
| Directory | `<data>/oturumlar/`, `<data>/kayit/` | `<data>/sessions/`, `<data>/records/` |
| HTTP header | `X-Codease-Kok` | `X-Codease-Root` (new: `X-Codease-Culture`) |
| SSE events | `durum`, `parca`, `bitti`, `hata` | `status`, `chunk`, `done`, `error` |
| Admin API | `/admin/api/ayarlar` | `/admin/api/settings` |
| Audit log `operation` values | `surecOlustur`, `surumAc`, `gonder`, `gonder-hata`, `kaydet`, `kaydet-hata`, `vazgec`, `aktif-yap`, `arsivle`, `deneme-yap`, `is-baslat`, `is-aksiyon` | `create_process`, `open_version`, `push_process`, `push_process_error`, `save_process`, `save_process_error`, `discard_push`, `activate_version`, `archive_version`, `set_version_test`, `start_work_item`, `work_item_action` |
| Shell module id | `mcp-surec` | `mcp-process` |
| Shell contract | `ctx.kok`, `ctx.goster`, … | `ctx.codeaseRoot`, `ctx.show`, … (see `codease-shell/shell.js`) |
| MCP tool | `ortam_listele` | `list_environments` |
| MCP tool | `surec_listele` | `list_processes` |
| MCP tool | `surum_listele` | `list_versions` |
| MCP tool | `surec_cek` | `pull_process` |
| MCP tool | `surec_iskelet` | `process_outline` |
| MCP tool | `surec_olustur` | `create_process` |
| MCP tool | `surum_ac` | `open_version` |
| MCP tool | `surec_gonder` | `push_process` |
| MCP tool | `surec_kaydet` | `save_process` |
| MCP tool | `surum_aktif_yap` | `activate_version` |
| MCP tool | `surum_arsivle` | `archive_version` |
| MCP tool | `surum_deneme_yap` | `set_version_test` |
| MCP tool | `is_baslat` | `start_work_item` |
| MCP tool | `is_aksiyon` | `work_item_action` |
| MCP tool | `surec_vazgec` | `discard_push` |
| Agent file tools | `dosya_oku`, `dosya_ara`, `dosya_duzenle`, `dosya_yaz` | `read_file`, `search_file`, `edit_file`, `write_file` |
| Tool parameters | `ortam`, `surec`, `surum`, `dosya`, `havuz`, `klasor`, `ara`, `ad`, `aciklama`, `kaynakSurum`, `adim`, `is`, `aksiyon`, `alanlar`, `yorum` | `environment`, `process`, `version`, `file`, `pool`, `folder`, `search`, `name`, `description`, `sourceVersion`, `step`, `workItem`, `action`, `fields`, `comment` |
| Source | `src/ajan/`, `ajan/giris.md` | `src/agent/`, `src/agent/prompts/` |
| Source | `araclar.ts`, `arac-kayit.ts`, `ayar.ts`, `baglam.ts`, `calisma.ts`, `gunluk.ts`, `baglanti.ts`, `hatalar.ts`, `iskelet.ts`, `giris.ts`, `metin.ts`, `sunucu.ts`, `yol.ts` | `tools.ts`, `tool-registry.ts`, `config.ts`, `context.ts`, `workspace.ts`, `audit-log.ts`, `connection.ts`, `errors.ts`, `outline.ts`, `login.ts`, `text.ts`, `server.ts`, `paths.ts` |
| Source | `codease/yazici.ts`, `yazma-kapisi.ts`, `salt-okunur.ts`, `sirali.ts` | `codease/writer.ts`, `write-gate.ts`, `read-only.ts`, `sequential.ts` |

## Installation

Requires Node 22 or later.

```bash
cd codease-mcp
npm install
```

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

### 2. Log in

```bash
npm run login -- metropol
```

The password is asked in the terminal and written neither to the screen nor to any file. A 30-day session key is obtained from the server and kept in `~/.codease-mcp/tokens.json` (readable only by you). A failed login is not retried.

To delete the session: `npm run login -- metropol --logout`

### 3. Add it to Claude Code

```bash
claude mcp add codease -s user -- /full/path/codease-mcp/node_modules/.bin/tsx /full/path/codease-mcp/src/server.ts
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
| `platform_knowledge` | Lists the sections of the CodEase platform knowledge (SKILL.md first, then the other files of the knowledge folder) or returns one section (`section`) or one whole file (`file`). Over stdio it reads `../codease-platform` (relative to the project); in the chat, `platformKnowledgePath` (a folder, or a `SKILL.md` file whose folder is used). Customer names are anonymised, see below. |
| `find_examples` | Searches the example code (`ornekler/`) of the knowledge folder for a query and returns the best matching snippets with their file and heading. Names are anonymised. |
| `read_knowledge_file` | Reads one file of the knowledge folder (up to about 20,000 characters, longer files are cut with a note). Rejects paths outside the folder. Names are anonymised. |
| `read_file`, `search_file`, `edit_file`, `write_file` | Read, search and edit files inside the work folder only (`~/.codease-mcp/work` over stdio, the session's work folder in the chat). |

Example: "In the metropol environment, pull the active version of the Solution Center process and look at the PostWork script of the Inspection step."

## Platform knowledge and anonymisation

The knowledge folder (`SKILL.md`, `referans/`, `ornekler/`, `ortamlar/`) is a checkout of the platform team's repository and must exist on the machine where the server runs. The three knowledge tools (`platform_knowledge`, `find_examples`, `read_knowledge_file`) and the chat system prompt read it.

Customer names in it are replaced before anything reaches the model: each file in `ortamlar/` (except `README.md` and `SABLON.md`) is one customer, named by its first heading, and shows up as `Firma A`, `Firma B`, ... (file paths too, e.g. `ortamlar/firma-a.md`). The assignment is stored and kept stable: for the web assistant in `<data dir>/records/anonim.json`, for stdio in `<CODEASE_MCP_HOME>/anonim.json`. A new customer file gets the next free letter automatically.

- Further names of a customer (full company name, abbreviation) go on one line of its `ortamlar/` file: `**Anonimleştirme adları:** Tarım Kredi Teknoloji, TK`.
- A file that is not a customer (for example a demo environment) starts with `<!-- anonim: hayir -->` as its first line and is left as it is.
- Only the knowledge text is anonymised. Live data from the user's own tenant (process names, table rows, work items) is not.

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

## Not yet verified against a real server

The code was written by reading the server source; none of the tests touch the network. At the first real use, check:

- The format of method names (`getFolderTree`, `editGraph`…).
- The field name in the `editGraph` response (`graph` or `Graph`; both are accepted).
- The JSON format of the version state and number.
- That the version's state does not change on the platform after a read-only pull.

For writing (do the first trial in an empty trial folder with a newly created process):

1. Create a process in the trial folder with `create_process`; have a small process written into the file.
2. `push_process`: look at the differences and the validation log in the response. Does the version show as "Editing" on the platform?
3. `save_process`: did the version return to "TestMode", does the designer open it, does a test flow start?
4. Open a second version of the same process with `open_version`, push a small change, and try `discard_push` once as well.
5. If the server does not return the same content identically on two reads, `save_process` will say "changed on the platform" every time; check this on the first trial.
6. Check: the field names in the `createVersion` and `Processes/create` responses, `lockId` in the `editGraph` response, the JSON format of the validation log, and that the lock is gone after the push.

## Development

```bash
npm test          # all tests (no network)
npm run typecheck
```


## Approval modes (editor chat)

The select next to the message box sets how CodEase-changing calls are handled; the choice is kept in the browser and sent with every message (`approvalMode`):

| Mode | Behaviour |
|---|---|
| **Ask for everything** (default) | Every change shows an Approve / Decline card. |
| **Automatic approval** | Changes run without asking (the chat only shows "Thinking…" while it works; every change is in `audit.jsonl`); `activate_version`, `archive_version` and `set_version_test` (which version is live) still ask. |
| **Full automation** | Everything runs without asking. |

The approval card shows a readable summary (what will run, the fields and new rows) and a **Show raw data** toggle with the call's JSON exactly as the model sent it. The server does not let a tenant administrator switch the modes off. Gemini thinking effort is `low` by default (measured ~3x faster per step); `CODEASE_MCP_GEMINI_THINKING=default|medium|high` changes it.
