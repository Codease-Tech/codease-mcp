# Platform Knowledge for MCP Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** MCP reads the platform team's knowledge folder (`SKILL.md`, `referans/`, `ortamlar/`, `ornekler/`) through read-only tools, with customer names replaced by stable aliases.

**Architecture:** A new `src/knowledge/` package: `store.ts` (folder access, confinement, change detection), `anonymize.ts` (customers from `ortamlar/`, persistent aliases, text/path rewriting), `search.ts` (example index). `src/info-tools.ts` exposes three tools on top of them; `loadSystemPrompt` reads `SKILL.md` through the same anonymizer. Both entry points (stdio, web) share the tools.

**Tech Stack:** TypeScript (tsx, `node:test`), zod, existing helpers `plain` (`src/text.ts`), `AppError`, `tool`/`ToolRegistrar`.

**Spec:** `docs/superpowers/specs/2026-12-21-platform-knowledge-design.md`

## Global Constraints

- Read-only tools: annotation `READ_ONLY` (`readOnlyHint: true`); nothing under the knowledge folder is ever written. Only `anonim.json` is written, outside it.
- Knowledge folder access is confined: `..`, absolute paths and symlinks that resolve outside the folder are rejected; symlinks that stay inside are allowed.
- Tool output is cut at `SECTION_LIMIT = 20_000` characters, with the existing "daraltın" style note.
- Alias labels: `Firma A`, `Firma B` … `Firma Z`, `Firma AA` …; in identifiers (`_`, `@`, `.`+letter contexts) written without the space (`FirmaA`). Terms of 5+ characters match inside words; shorter terms only as whole words. Longer terms are replaced first. Matching is case-insensitive including Turkish `İ/ı`.
- `README.md` and `SABLON.md` in `ortamlar/` are not customers; a file starting with `<!-- anonim: hayir -->` is excluded. Optional line `**Anonimleştirme adları:** a, b` adds terms; terms otherwise come from the first `#` heading (split on `(`, `)`, `/`; each part is a term; the first word of a multi-word part is also a term).
- Aliases persist in `anonim.json` (mode 0600) at `join(getContext()?.persistent ?? rootDir(), 'anonim.json')`; existing aliases never change or get reused.
- `SKILL.md` is not shortened; `platformKnowledgePath` keeps its name and may point at a file (then its folder is the root) or a folder.
- No `git commit` steps: the user decides when to commit.

## Review Focus

- `ortamlar/` missing or empty: no customers, no crash, tools still work (Task 2).
- `anonim.json` corrupt or unwritable: keep working with in-memory aliases, never overwrite the corrupt file, warn once (Task 2).
- Path traversal through `read_knowledge_file`'s `file` (`../x`, absolute, symlink out) (Task 1).
- A term with regex characters (`A.Ş.`) or an empty/symbol-only search query (Tasks 2, 3).
- Two requests creating the same new alias at once: one letter per customer (Task 2).

---

### Task 1: Knowledge store

**Files:**
- Create: `src/knowledge/store.ts`
- Test: `test/knowledge-store.test.ts`

**Interfaces:**
- Produces:
  - `knowledgeRoot(path: string): string` — resolves `path` with `resolveKnowledgePath`; if it is an existing file returns its directory, else the path itself.
  - `listKnowledgeFiles(root: string): string[]` — sorted posix-relative `.md` paths: `SKILL.md` plus `referans/`, `ortamlar/`, `ornekler/` (one level, `.md` only).
  - `readKnowledgeFile(root: string, rel: string): string` — `AppError(…, 404)` when missing, `AppError(…, 400)` when outside the root.
  - `snapshotKey(root: string): string` — changes when any listed file's mtime or the file count changes.

- [ ] **Step 1: Write failing tests** in `test/knowledge-store.test.ts` using a temp folder: `knowledgeRoot` of a file path returns its dir and of a dir returns the dir; `listKnowledgeFiles` returns exactly `['ornekler/a.md','ortamlar/x.md','referans/r.md','SKILL.md']`-style sorted output and ignores `surecler/*.xml` and `.git`; `readKnowledgeFile` rejects `'../outside.md'`, `'/etc/hosts'`, and a symlink pointing outside (400), accepts a symlink pointing inside, returns 404 for a missing file; `snapshotKey` differs after touching a file and after adding one.
- [ ] **Step 2: Run** `node --import tsx --test test/knowledge-store.test.ts` — Expected: FAIL (module not found).
- [ ] **Step 3: Implement** the four functions; confinement by comparing `realpathSync` of the target with `realpathSync` of the root plus `path.sep`.
- [ ] **Step 4: Run** the same command — Expected: all pass.

### Task 2: Anonymizer

**Files:**
- Create: `src/knowledge/anonymize.ts`
- Test: `test/knowledge-anonymize.test.ts`

**Interfaces:**
- Consumes: `listKnowledgeFiles`, `readKnowledgeFile`, `snapshotKey` (Task 1).
- Produces:
  - `discoverCustomers(root: string): Array<{ key: string; terms: string[] }>` — one entry per non-excluded `ortamlar/*.md`; `key` is the file stem.
  - `class Anonymizer { constructor(root: string, aliasFile: string | null, warn?: (m: string) => void); text(s: string): string; path(rel: string): string; resolvePath(rel: string): string }` — `path('ortamlar/metropol.md')` → `ortamlar/firma-a.md`; `resolvePath` maps an alias path back to the real one and leaves any other path unchanged. Customers are re-discovered when `snapshotKey(root)` changes, so new ortam files get aliases without a restart. `aliasFile: null` keeps aliases in memory only.

- [ ] **Step 1: Write failing tests** with a temp folder containing `ortamlar/metropol.md` (`# Metropol (MetropolCard)`), `ortamlar/nezir-dernegi.md` (`# Nezir Derneği`), `ortamlar/tk-teknoloji.md` (`# TK Teknoloji` plus line `**Anonimleştirme adları:** Tarım Kredi Teknoloji A.Ş., TK`), `ortamlar/demo-training.md` (first line `<!-- anonim: hayir -->`), `ortamlar/README.md`, `ortamlar/SABLON.md`. Assertions: `discoverCustomers` returns exactly the three customers with terms `['Metropol','MetropolCard']`, `['Nezir Derneği','Nezir']`, `['TK Teknoloji','TK','Tarım Kredi Teknoloji A.Ş.']` (order irrelevant); first-run aliases by key order are `Firma A` (metropol), `Firma B` (nezir-dernegi), `Firma C` (tk-teknoloji); `text('METROPOL ve ExpenseManagement_MetropolCard.xml, a@metropolcard.com')` → `'Firma A ve ExpenseManagement_FirmaA.xml, a@FirmaA.com'`; `text('TKM ve TK')` keeps `TKM` and gives `Firma C` for `TK`; `text("Nezir'in, İNEZİR")` handles Turkish case (`Nezir` replaced; `İNEZİR` replaced too because `Nezir` is 5 characters and matches inside words with `İ`/`ı` folding); `Demo / Training` words are untouched; `path('ortamlar/metropol.md')==='ortamlar/firma-a.md'` and `resolvePath` inverts it; a term with regex characters (`A.Ş.`) is escaped (text `'Tarım Kredi Teknoloji A.Ş.'` → `'Firma C'`). Persistence: a second `Anonymizer` on the same `aliasFile` returns the same aliases; adding `ortamlar/yeni.md` then calling `text` gives `Firma D` and leaves A–C unchanged; deleting `nezir-dernegi.md` keeps `Firma B` reserved (a later new file gets `Firma E`). Failure modes: missing `ortamlar/` → `text('x')==='x'`; corrupt `aliasFile` content → still works, `warn` called once, the file's bytes are unchanged; unwritable alias path → works in memory, `warn` called. Concurrency: two `Anonymizer`s on one `aliasFile` assigning for the same new customer end up with one letter (second one re-reads the file before assigning).
- [ ] **Step 2: Run** `node --import tsx --test test/knowledge-anonymize.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement** `discoverCustomers` and `Anonymizer`. One replacement pass: sort terms by length descending, build one alternation regex (flag `giu`, escape regex characters, each `i`/`ı`/`İ`/`I` in a term becomes `[iıİI]`), apply `\b`-style whole-word guards only for terms shorter than 5 characters (use lookarounds on letters/digits since `\b` is ASCII-only). Choose `Firma X` vs `FirmaX` from the characters around each match (identifier context per Global Constraints). Alias file: JSON object key→label, written by temp file + rename with mode 0600, re-read just before assigning.
- [ ] **Step 4: Run** the same command — Expected: all pass.

### Task 3: Example search

**Files:**
- Create: `src/knowledge/search.ts`
- Test: `test/knowledge-search.test.ts`

**Interfaces:**
- Consumes: `listKnowledgeFiles`, `readKnowledgeFile`, `snapshotKey` (Task 1); `plain` from `src/text.ts`.
- Produces: `searchExamples(root: string, query: string, limit?: number): Array<{ file: string; heading: string; snippet: string; score: number }>` — `file` is the real relative path; `snippet` is the first 400 characters of the matching chunk; default `limit` 5, clamped to 1–10. Throws `AppError('Give a search query with at least one letter or digit.', 400)` for an empty or symbol-only query. The index (chunks = one per `##` heading plus the file's top block) is cached per `snapshotKey`.

- [ ] **Step 1: Write failing tests** with fixtures `ornekler/fatura-yonetimi.md` (heading `## Pool:Fatura › Task:Kayıt — PreWork` with a KDV script), `ornekler/seyahat.md` (body mentions "kdv" once, no heading match), `ornekler/ariza.md` (unrelated): query `'fatura kdv'` returns `fatura-yonetimi.md` first and `seyahat.md` second, `ariza.md` absent; heading and file-name matches outrank a body-only match (weights heading 3, file name 2, body 1 per matching term); Turkish folding (`'FATURA'`, `'Kayıt'`/`'kayit'` find the same chunk); `limit: 1` returns one hit; `limit: 99` returns at most 10; query `'***'` and `''` throw the 400 above; after rewriting a file on disk the next call sees the change.
- [ ] **Step 2: Run** `node --import tsx --test test/knowledge-search.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement** `searchExamples`: score = sum over distinct query terms (from `plain(query).split(' ')`) of heading 3 / file name 2 / body 1 (each at most once per chunk); sort by score desc then file name.
- [ ] **Step 4: Run** the same command — Expected: all pass.

### Task 4: Tools

**Files:**
- Modify: `src/info-tools.ts` (`platform_knowledge` at lines 46–71; register the two new tools in `registerInfoTools`)
- Create: `src/knowledge/env.ts` (shared per-call environment)
- Modify: `test/tool-registry.test.ts:16-20` (add the two names to `ALL_TOOLS`), `test/entry-points.test.ts` (platform_knowledge test at line 65 and the tool-name list at line 36)
- Test: `test/knowledge-tools.test.ts`

**Interfaces:**
- Consumes: Tasks 1–3; `Context.knowledgePath`, `Context.persistent` (`src/context.ts`); `rootDir()` (`src/config.ts`).
- Produces: `knowledgeEnv(): { root: string; anonymizer: Anonymizer }` in `src/knowledge/env.ts` — root from `knowledgeRoot(getContext()?.knowledgePath ?? DEFAULT_KNOWLEDGE_PATH)`, one cached `Anonymizer` per `(root, aliasFile)` with alias file `join(getContext()?.persistent ?? rootDir(), 'anonim.json')`. Tools (all `READ_ONLY`, output through `anonymizer.text`, cut at `SECTION_LIMIT`):
  - `platform_knowledge({ section?: string, file?: string })` — no arguments: `SKILL.md` headings unprefixed, other files' headings as `<anonymised path> › <heading>`; `section` alone: first matching heading in `SKILL.md`, then in the other files; `file` (alias or real path) restricts to that file; a missing file or section gives the existing "No section matches … Sections:" style error.
  - `find_examples({ query: string, limit?: number })` — one block per hit: `<anonymised path> › <heading>` then the snippet; `No examples found.` when empty.
  - `read_knowledge_file({ file: string })` — `file` goes through `anonymizer.resolvePath` then `readKnowledgeFile`.

- [ ] **Step 1: Write failing tests** in `test/knowledge-tools.test.ts` (same `runInContext` + `ToolCollector` pattern as `test/entry-points.test.ts:65-71`, with a temp knowledge folder and `persistent` temp dir): no-argument call lists `SKILL.md` headings unprefixed and `ornekler/…`/`ortamlar/firma-a.md › …` prefixed with alias paths (the real customer name appears nowhere in the output); `section` finds a `SKILL.md` heading case-insensitively as before; `file: 'ortamlar/firma-a.md'` returns that file's text with the customer name replaced; `find_examples` for `'fatura'` returns the fixture file and never the real customer name; `read_knowledge_file` with `'../x'` fails with 400 and with a 30 000-character file returns a truncated text ending in the daraltın note; all three tools have `readOnlyHint: true`. Update the two existing registry/entry-point tests so they still pass with 24 tools.
- [ ] **Step 2: Run** `node --import tsx --test test/knowledge-tools.test.ts test/tool-registry.test.ts test/entry-points.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement** `knowledgeEnv` and the three tools; keep the current `platform_knowledge` description, extended with the `file` argument.
- [ ] **Step 4: Run** the same command plus `npm run typecheck` — Expected: all pass, typecheck clean.

### Task 5: System prompt and web wiring

**Files:**
- Modify: `src/agent/system-prompt.ts` (`loadSystemPrompt`, lines 22–40), `src/agent/main.ts:53`, `src/agent/prompts/system.md`
- Test: existing system-prompt tests (find with `grep -rln loadSystemPrompt test`) plus `test/knowledge-prompt.test.ts`

**Interfaces:**
- Consumes: `Anonymizer`, `knowledgeRoot`, `readKnowledgeFile` (Tasks 1–2).
- Produces: `loadSystemPrompt(platformKnowledgePath: string, locale?: Locale, culture?: string | null, warn?: (m: string) => void, aliasFile?: string | null): string` — `SKILL.md` text passes through `Anonymizer.text`; `aliasFile` defaults to `null`. `main.ts` passes `join(dataDir, 'records', 'anonim.json')`, the same file the tools use (`persistentDir`).

- [ ] **Step 1: Write failing tests**: with a temp folder (SKILL.md mentioning `Metropol`, `ortamlar/metropol.md` with `# Metropol`) the prompt contains `Firma A` and not `Metropol`; the prompt contains the new instruction block's marker sentence `find_examples`; a missing `SKILL.md` still warns and returns the base prompt; `platformKnowledgePath` pointing at the folder or at `…/SKILL.md` gives identical output.
- [ ] **Step 2: Run** `node --import tsx --test test/knowledge-prompt.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement**; add to `system.md` a short section: deeper platform knowledge is available through `platform_knowledge`, `find_examples` and `read_knowledge_file`; look for a similar example before writing scripts; treat `[teyit edilmedi]` lines as unconfirmed and say so; customer names appear as aliases (`Firma A`…) and must not be guessed.
- [ ] **Step 4: Run** `npm test` — Expected: everything passes.

### Task 6: Leak test, docs, platform repo notes

**Files:**
- Test: `test/knowledge-leak.test.ts`
- Modify: `README.md` (tool list/count 21 → 24, `platformKnowledgePath` now folder-or-file, anonymisation section); `../codease-platform/ortamlar/demo-training.md` and `../codease-platform/ortamlar/tk-teknoloji.md` (local edits only)

- [ ] **Step 1: Write the test**: skipped when `../codease-platform/SKILL.md` is absent. Otherwise, with a temp alias file, for every customer from `discoverCustomers` and every term of 5+ characters (and every shorter term as a whole word) assert that the system prompt, `platform_knowledge` (no args and each file), `find_examples` for each customer key, and `read_knowledge_file` for every listed file contain none of the terms (case-insensitive). Also assert `searchExamples(realRoot, 'fatura')[0].file === 'ornekler/fatura-yonetimi.md'`.
- [ ] **Step 2: Run** `node --import tsx --test test/knowledge-leak.test.ts` — expect failures that show which names leak (for example `Tarım Kredi` and `Demo`); then edit the platform checkout: add `<!-- anonim: hayir -->` as the first line of `ortamlar/demo-training.md` and `**Anonimleştirme adları:** Tarım Kredi Teknoloji, TK` under the title of `ortamlar/tk-teknoloji.md`; fix any other leaking name the same way. These two files are changes to the `codease-platform` repo: leave them uncommitted and tell the user they need a PR there.
- [ ] **Step 3: Run** `npm test && npm run typecheck` — Expected: all pass (leak test passes with the edited checkout).
- [ ] **Step 4: Update `README.md`** as listed above.
