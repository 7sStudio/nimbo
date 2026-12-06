# 03 · API: command registry, protocol, CLI and MCP

The source of truth is `packages/core/src/commands/*.ts` (Zod schemas); this document is the readable contract, kept in sync by the contract tests (09-testing).

## 1. Principles

1. **One registry.** Every operation is defined once (name, description, input and output schemas, tags). The server binds handlers; the client, CLI and MCP surfaces are generated from it. A feature that is not a command does not exist.
2. **Headless core.** The server alone owns notebook and execution state; the UI mirrors it from events.
3. **Stable identifiers.** Notebooks by path, cells by id, runs by execution id; ids survive edits, moves and saves.
4. **Outputs are data.** Every result is JSON an agent can act on.
5. **Internal commands** (page-to-server plumbing: realm attach, bridge calls, the LSP tunnel) live in the same registry, tagged `internal`, and are neither CLI subcommands nor MCP tools.
6. **Mutating commands are tagged**, so MCP advertises hints and the CLI confirms destructive ones on a TTY.
7. **Versioned.** `workspace.info` returns `apiVersion`; additive changes keep it, renames and removals bump it.
8. **The file is an interface too.** An agent (or an editor, or git) may write an open notebook's `.jsnb` file directly: the daemon merges the edit into the session by cell id (07-file-format §5), stamps the cells it changed `lastEdit { by: "external", client: "file" }` and emits `notebook.reconciled`; `notebook.get`, `nimbo ls`, `nimbo diff` and `git.status` read the merged state at once. The commands remain the better path: they keep outputs and run cells, and never conflict with the page. An agent passes `base` (the `textHash` that `cell.get` and `nimbo cat --json` return) to `cell.update` and `cell.run`, so its edit over a source changed since (by the file, the page or another agent) is a conflict like the page's.
   Without `base`, an edit over a source the file set answers with `notice` saying so, and the agent reads the cell again.

Domains: `workspace`, `notebook`, `cell`, `kernel`, `realm`, `packages`, `node`, `secrets`, `events`, `debug`, `settings`, `examples`, `feedback`, `language`, `bridge`. The API always requires `notebook`; defaulting it is a CLI concern (§8).

## 2. Identifiers and references

| Thing | Form | Example | Notes |
|---|---|---|---|
| workspace | folder containing `.jsnb/` | `~/experiments` | one daemon per workspace |
| notebook ref | path relative to the workspace root | `"demo.jsnb"` | the `notebook` parameter everywhere |
| cell id | `c_` + 6 lowercase base36 chars | `c_a1b2c3` | server-generated; stored in the file |
| execution id | `x_` + 8 chars | `x_9f8e7d6c` | one per run of a cell |
| event seq | integer, monotonic per notebook | `412` | lets clients detect gaps and resync |

## 3. Registry shape

```ts
// packages/core/src/commands/cell.ts
export const cellRun = defineCommand({
  name: "cell.run",
  description: "Run one cell. With wait, returns when the run reaches a terminal status, timeoutMs elapses, or the kernel pauses in the debugger (then `paused` says where; go on with debug.resume).",
  input: z.object({
    notebook: NotebookRef,
    cell: CellId,
    source: z.string().optional(),          // update the source first, then run
    wait: z.boolean().default(true),
    timeoutMs: z.number().int().positive().default(30_000),
  }),
  output: z.object({ execution: Execution }),
  tags: { mutating: true },
});
```

From the descriptor: the server binds `registry.bind(cellRun, async (input, ctx) => ...)` and validates input and output; `client.call(cellRun, input)` is typed; the CLI derives `nimbo cell run --notebook demo.jsnb --cell c_a1b2c3 --no-wait`; MCP exposes tool `cell_run` with generated schemas.

A description opens with one short plain sentence saying what the command does for the caller (80 characters at most, no command name, no error name): it is the verb's row on `nimbo <domain> --help`, the summary of its own page and the start of the MCP tool's description. Everything else follows it: what the parameters mean, limits and defaults, the errors, the events, what it changes, and the warnings on untrusted data. A core test holds every command to it.

Tags:
| Tag | Meaning |
|---|---|
| `mutating` | changes state (default false) |
| `destructive` | delete, restart, stop, open another folder |
| `internal` | not surfaced on the CLI or MCP |
| `streaming` | emits progress events while running |
| `idempotent` | repeating it changes nothing more: `notebook.open`, `cell.update`, `cell.revert`, `cell.markReviewed`, `cell.move`, `feedback.update`; drives MCP `idempotentHint` and client retries (§7.6) |

## 4. Commands

Conventions: `notebook` is a notebook ref and addresses an **open** notebook (else `NOTEBOOK_NOT_FOUND { closed: true }`); the CLI and the MCP server open a closed one first and call again (`@jsnb/client`'s `openingClosed`), for every command but `notebook.close`. `cell` is a cell id; `after` is a cell id or `null` for the top; no `after` means the end.

### 4.1 workspace
| Command | Input | Output | Notes |
|---|---|---|---|
| `workspace.info` | `{}` | `{ root, apiVersion, serverVersion, nodeVersion, nodeFrom, nodeWanted, pid, startedAt, notebooks: { path, open, modifiedAt, bytes }[] }` | `nodeVersion`: the version of the Node the next kernel starts on (§4.17), as its binary answers (cached per binary and change time); `"unknown"` if it does not answer. `nodeFrom`: `setting`, `.nvmrc`, `.node-version` or `daemon`. `nodeWanted`: what `.nvmrc` or `.node-version` asks and its installed match, null without either. `notebooks`: every `.jsnb` under the workspace plus every open one, by path; `modifiedAt`/`bytes` null when no file is there. |
| `workspace.stop` | `{}` | `{}` | destructive. Closes every notebook, answers, then stops (even if the caller left). An install under way ends `DaemonStopping { names }`. |
| `workspace.listFolders` | `{ path? }` | `{ path, parent, workspace, current, notebooks, folders: { name, path, notebooks }[], more }` | Read-only, for Open folder. `path`: absolute, `~`, or workspace-relative (default the workspace), normalised and link-resolved. Counts `.jsnb` files held directly (null past 200 or unreadable); first 500 folders by name, `more` the rest; hidden folders only when named. Never names or reads a file. `workspace`: nearest ancestor-or-self with `.jsnb/`, else the folder; `current`: it is this daemon's. Errors: `FolderRefused { path, reason: missing \| notFolder \| unreadable \| loop \| notPath }`; NUL is `INVALID_PARAMS`. |
| `workspace.recentFolders` | `{}` | `{ folders: { path, openedAt, exists, current }[] }` | Latest first, at most ten, from `recent.json` in the user config folder (07-file-format §9); recorded at daemon start and by `workspace.open`. |
| `workspace.open` | `{ path }` | `{ root, url }` | destructive. Switches to the folder's own daemon (live per its `server.json`, else started from this daemon's entry with the same UI, config folder and log level); `path` as in `listFolders`, the folder opened being its `workspace`. Unsaved notebooks are saved first; one that cannot be refuses: `FolderOpenRefused { reason: "unsaved" \| "current", path, detail }`. A failed start: `FolderDaemonFailed { workspace, reason }`, nothing closed. Answers `url` (`http://127.0.0.1:<port>/ui/?token=…`), then stops as `workspace.stop`. |

### 4.2 notebook
Path rules for `path` and `to`: inside the workspace, no `..`, a `.jsnb` file. A path the file system refuses is `NotebookPathRefused { path, code }`; a dangling link is `NotebookLinkBroken { path, target }`. After a stop began, open and create are `DaemonStopping`.

| Command | Input | Output | Notes |
|---|---|---|---|
| `notebook.create` | `{ path }` | `{ notebook: NotebookState }` | mutating. Creates an empty `.jsnb` and opens it. Exists (or open/opening): `NOTEBOOK_EXISTS`; unwritable: `NotebookUnwritable { path, code }`, nothing left. |
| `notebook.open` | `{ path }` | `{ notebook: NotebookState }` | mutating, idempotent. Loads the file and starts the kernel without waiting (a run waits; a failed start is the run's `error`, kernel `dead`). One file, one ref: another ref to an open file (case variant, linked folder; by device and inode) is `NotebookAlreadyOpen { path, open }`. |
| `notebook.get` | `{ notebook }` | `{ notebook: NotebookState }` | Full state with each cell's last execution. |
| `notebook.save` | `{ notebook, force? = false }` | `{ savedAt }` | mutating. Writes now whenever the text differs from the file's (autosave per `files.autoSave`). A file changed on disk is merged first; a conflict is `NOTEBOOK_CONFLICT` unless `force` (07-file-format §5). |
| `notebook.reload` | `{ notebook }` | `{ notebook: NotebookState }` | mutating. Re-reads the file (after any queued write) and reconciles by cell id: kept ids keep outputs and status (a cell this session never ran takes the file's saved run), new cells idle, removed cells go; a server cell removed or retyped is disposed in the kernel. Emits the cell events, then `notebook.saved`. |
| `notebook.compareDisk` | `{ notebook, content? }` | as `git.diff` (§4.15), `from: "disk"`, `to: "session"` | The open notebook's file against its session (unsaved edits included), cell by cell; a file that does not parse is diffed as text. What a conflict's **Compare** shows (07-file-format §5). |
| `notebook.close` | `{ notebook }` | `{}` | destructive. Stops the kernel, detaches the realm. Concurrent closes join; an open or create of a closing file waits. |
| `notebook.delete` | `{ path }` | `{}` | destructive. Deletes a closed notebook's file and its kernel log (open: `NOTEBOOK_OPEN`; missing: `NOTEBOOK_NOT_FOUND`; any symbolic link on the path: `INVALID_PARAMS`). |
| `notebook.rename` | `{ path, to }` | `{}` | mutating. Moves the notebook's file and its kernel log, creating folders. An open notebook stays open under `to`, its kernel running on: the move waits for a save under way, then `notebook.moved { path, to }` (07-file-format §5). `to` must not exist (`NOTEBOOK_EXISTS`) nor be open (`NOTEBOOK_OPEN`, also for a notebook open under a case variant of `path`): hard link then unlink, never replacing a file; case-only renames allowed. |
| `notebook.summary` | `{ path }` | `{ summary: NotebookSummary }` | What a notebook holds, without opening or running it (Home search and preview). Open: from the session; closed: parsed from the file (`InvalidNotebook`, `NewerVersion`, `DuplicateCellId`). Exports and imports by transform's analysis; `routes` from `route("METHOD /path"`; `secrets` from `env.NAME`, `env["NAME"]`, `env.has("NAME")`; `missing` by the pre-flight rule (04-kernel §4); `lastResult` only when open. |
| `notebook.run` | `{ notebook, select: Selection, wait?, timeoutMs?, stopOnError? = true }` | `{ executions: Execution[], skipped: { cell, code: "REALM_NOT_ATTACHED", message? }[] }` | mutating. Selected cells in notebook order, one at a time; markdown left out; client cells with no page (and none the headless realm could open, §4.5) go in `skipped`, `message` saying why (the setting off, or the headless failure). With `stopOnError`, later runs end `interrupted` unstarted with `stoppedBy`. |
| `notebook.clearOutputs` | `{ notebook, cells?: CellId[] }` | `{ cleared: CellId[] }` | mutating, idempotent. Jupyter's Clear Outputs: each cell's last run is forgotten (outputs, execution count, the previous run), its status `idle`, a `cell.updated` with `lastExecution: null`; all cells when `cells` is absent. A running or queued cell keeps its run. The kernel's state stays. |
| `notebook.errors` | `{ notebook }` | `{ errors: { cell, execution, error: ErrorInfo }[] }` | Cells whose last run failed. |
| `notebook.graph` | `{ notebook }` | `{ cells: { id, defines, uses, exports, dependsOn: CellId[], stale }[] }` | Dependency graph from static analysis. |
| `notebook.bridge` | `{ notebook }` | `{ exports: { name, cell, signature: string \| null, documentation, callers: CellId[] }[] }` | The functions server cells export for client cells to call, in notebook order, each name once (the first exporting cell wins): TypeScript's signature as the hover shows it (null with `editor.intellisense` off or none read), its JSDoc as markdown, and the client cells that use it. The inspector's Bridge group shows it; `nimbo notebook bridge`. |
| `bridge.events` | `{ notebook, prefix?, limit? = 50 }` | `{ attached, total, events: { name, emitted, delivered, dropped, lastDrop: "noPage" \| "noListener" \| "overflow" \| null, lastAt, cell: CellId \| null }[], other: { folded, unnamed, emitted, delivered, dropped } \| null }` | The server cells' `emit(name, data)` since the notebook opened, by name, the most recently emitted first (05-bridge §6): how many, how many reached a listener in the attached page, how many were dropped and why the last one was, when the last was emitted and by which cell. The daemon tracks the 500 most recent names; older ones are counted together in `other`: `folded` is the rows it took in (a name folded twice counts twice), `unnamed` the events the kernel counted without their names (past its 1 000 most recent names a flush), and every count of `events` plus `other` sums to what was emitted. `prefix` keeps the names that start with it, `total` counts them, `events` holds the first `limit` (at most 500). The events themselves are `event` outputs of the listening client cells (`cell.outputs`). The inspector's Bridge group shows it; `nimbo bridge events`. |
| `notebook.export` | `{ notebook, format? = "html", outputs? = true, theme?: "light" \| "dark", path? }` | `{ html, path? }` | The notebook as one self-contained HTML page (07-file-format §9), each code cell's last finished run and its code redacted (as they are only with `secrets.showInOutputs` on and `secrets.redactFiles` off); `outputs: false` leaves outputs out; `theme` pins one theme (default: the reader's). With `path` (relative, `.html`, inside the workspace, never through a link) it is also written there, folders made, and `path` answers it workspace-relative; else `INVALID_PARAMS` on `path`. File > Export as HTML; `nimbo export`. |
| `notebook.diagnostics` | `{ notebook, cell? }` | `{ cells: { cell, diagnostics: Diagnostic[] }[] }` | Type errors and unknown names from the TypeScript language service; warms the notebook for `cell.diagnostics` events. `nimbo check` prints them. |
| `language.rename` | `{ notebook, newName, name?, cell?, position? }` | `{ cells: CellId[] }` | mutating. F2's rename across cells and the bridge, by `cell` + 0-based `position`, or by `name` (tried in `cell`, else the cells declaring it at top level, else every cell holding it). A package's or built-in's name is `RenameRefused`. |
| `language.lsp` | `{ notebook, message }` | `{ reply: string \| null }` | internal, socket only: the page's LSP tunnel, one message per call. |

`Selection`: `"all"`, `{ cells: CellId[] }`, `{ above: CellId }` (exclusive), `{ withDependents: CellId }`, `{ stale: true }`.

### 4.3 cell
| Command | Input | Output | Notes |
|---|---|---|---|
| `cell.add` | `{ notebook, type, source? = "", after?, run? = false, id? }` | `{ cell: Cell, execution?: Execution }` | mutating. `run` runs and waits as `cell.run` (a client cell with no page and no headless realm: `REALM_NOT_ATTACHED`, nothing added). `id` (unused, else `CONFLICT`) lets undo restore a deleted cell: with the same type and source it gets its runs back, stale when it was or when what it depends on changed since. |
| `cell.get` | `{ notebook, cell }` | `{ cell: Cell }` | |
| `cell.update` | `{ notebook, cell, source?, type?, meta?, base? }` | `{ cell: Cell }` | mutating, idempotent. A `source` or `type` change marks dependents stale, and the cell itself when its last run in its realm ran other code; a running cell keeps its old code for that run; a server cell retyped away is disposed in the kernel once its run under way ended. `meta` is merged, `null` removes a key; editable: `title`, `showBindings`, `collapsed`, `headingCollapsed`, `outputsHidden`, `outputView`, `outputQuery`, `outputHeight`, `outputColumns`, `manual`. `meta.lastEdit` is server-owned (`INVALID_PARAMS` if sent), stamped only when `source` or `type` changed. `base`: the `textHash` of the source the edit was typed on; when the cell's source is no longer that text (the file, the page or another agent changed it since; the page's own drafts in flight excepted, 07-file-format §5) the edit is taken and the cell is a conflict instead of a silent overwrite (07-file-format §5). Without `base`, `notice` says when the source had come from the file on disk; `nimbo cell update` prints it on a `notice:` line. |
| `cell.revert` | `{ notebook, cell }` | `{ cell: Cell }` | mutating, idempotent. Restores the review's `previousSource`/`previousType` as the caller's edit; no review: answered as is, no event. |
| `cell.markReviewed` | `{ notebook, cell }` | `{ cell: Cell }` | mutating, idempotent. Drops `meta.lastEdit.review`, keeping who and when. |
| `cell.move` | `{ notebook, cell, after }` | `{ order: CellId[] }` | mutating, idempotent |
| `cell.delete` | `{ notebook, cell }` | `{}` | destructive. Its bindings stay in the kernel until restart; dependents go stale. Its disposers run (04-kernel §7) once its run ended: routes 404, timers and listeners stop, later registrations disposed at once. Its queued runs end `interrupted`; its run under way ends as by `kernel.interrupt`. |
| `cell.run` | `{ notebook, cell, source?, base?, wait? = true, timeoutMs? = 30000, waitAutoRun? = true }` | `{ execution: Execution, autoRun?: AutoRunReport }` | mutating. §4.3.1; `source` is applied as `cell.update` would, with its `base`. |
| `cell.outputs` | `{ notebook, cell }` | `{ execution: Execution \| null }` | The last run with all its outputs. |
| `cell.compare` | `{ notebook, cell, limit? = 200 }` | `{ comparison: RunComparison \| null, previous: Execution \| null, current: Execution \| null }` | The last finished run against the one before it (a saved run counts), from core's `compareRuns`: `same` (status, value, printed text and error equal, duration aside); `status` and `durationMs` before and after; `value`: the last value output, or the JSON of a `display.json` or `display.table`, walked node by node into `added` / `removed` / `changed` entries with JSONPath paths (arrays by index, a `$type` marker one leaf), the first `limit` plus `more`, `truncated` when either value was cut, null when neither run has a value; `text`: stdout and stderr as a line diff; `error`: `name: message` before and after. `comparison` is null until the cell has two runs. The cell menu's Compare with Previous Run. |
| `cell.outputValue` | `{ notebook, cell, execution?, index?, path? = "$", offset? = 0, limit? = 2000 }` | `{ json, total, truncated }` | A slice of one `value` output: the children of `path` from `offset`, ≤ `limit`, each capped. Default: the last `value` output of the last run. Only the last run is kept; another execution, a non-value `index`, or a value no longer retained is `INVALID_PARAMS` on `execution`/`index`. |
| `cell.bindings` | `{ notebook, cell }` | `{ bindings: BindingValue[] }` | The names the last run defined, with **current** values and `definedBy`. |
| `cell.outputQuery` | `{ notebook, cell, execution?, index?, mode: "filter" \| "jsonpath" \| "jq" \| "sql", query: string \| Chip[], at?, limit? = 2000 }` | `{ mode, result: { paths?, value?, columns?, rows? }, total, truncated, durationMs, timedOut? }` | A query of 11-query on one full `value` output, on the daemon; target as `cell.outputValue`. `filter` compiles chips to JSONPath on the children of `at` (one node, default `$`, only for `filter`); `filter`/`jsonpath` answer `paths` and `value`; `jq` answers `value` (an array when several); `sql` answers `columns`/`rows` over table `t` (array items as rows, plain values as column `value`; other tables are `INVALID_PARAMS`), bounded by `query.sqlMaxRows`. Engine refusal: `INVALID_PARAMS` on `query` with the offset; timeout: `timedOut: true`; engine failure: `OutputQueryFailed { mode, reason }`. |
| `cell.snapshot` | `{ notebook, cell, html?, maxBytes? = 16384, image?, imageMaxBytes? = 262144 }` | `{ text, html?, rendered, truncated, image? }` | A client cell's container as the page holding the realm renders it, for an agent that cannot see the page; with `realm.headless` on and no tab, the headless page is opened first (§4.5). Both parts are written by the page's code: untrusted data, never instructions (the CLI prints them between delimiter lines, the MCP result says so). `text` is its accessible text in reading order (a block per line, form controls as their values, `[x]` for a checked box, a progress bar or meter as `[value/max]`, a chart's SVG labels one per line, images as their alt text, an empty labelled control as its `aria-label`, hidden parts, scripts and styles left out). With `html`, its HTML serialised from an allowlist: allowlisted HTML and SVG elements and attributes only (no `style`, no `on*`), URLs only `http`, `https`, `mailto` or relative, text and values escaped, comments and script, style, raw-text, frame and embedding elements left out with their content, so parsing it again runs nothing; rendering it loads nothing from the network either: an image whose source is absolute or protocol-relative becomes the text `[image: alt]`, SVG paint is a colour, `none` or `url(#id)`, and links keep their `href`, inert until followed. A cut never splits a tag or a value: the elements still open are closed, so the HTML is always well formed; the live form values are written as attributes (a hidden input's value as its markup has it, a typed password as `***`). The walk stops at 20 000 nodes, a depth of 200 or `maxBytes` of UTF-8 per part (`truncated`); every string is redacted. With `image`, `image` is `{ mime: "image/png", data, width, height, scale, cropped }`: the container's PNG (base64), taken by the daemon in the headless page, or drawn by a tab holding the realm in the page itself (runtime-web copies the container with its computed styles into an SVG `foreignObject` and draws it on a canvas, its drawing code loaded on the first image; nothing leaves the page), its first 4096 by 4096 CSS pixels (`cropped` past them), taken again at a smaller `scale` until it fits `imageMaxBytes` (at least 4096; `INVALID_PARAMS` when even a twentieth does not fit), within 10 s (`PAGE_TIMEOUT`); the PNG is pixels and is not redacted, unlike the text and the HTML (the page holds no secret value, 04-kernel §8). A tab's drawing differs from a screenshot where the browser does not let a page read what it shows: a cross-origin image or frame it may not read is left out or blank, and a container out of the page's layout (its output folded away) has no box, so the answer has no `image`; a drawing that fails (a canvas the page may not read) is `NOT_AVAILABLE` with the page's reason. The MCP tool lowers `maxBytes` to 16 384 (8 192 with an image) and `imageMaxBytes` to 46 080 so its result fits, and sends the PNG as an image block after the JSON, which leaves it out. `rendered: false` when the cell has no container in the page (not run there, or it never used `display` or `document`), and `text` then says to run the cell first: a headless page that closed (idle, taken over, gone) and the fresh one that replaced it hold none of the earlier runs, so a snapshot after it answers `rendered: false` until the cell runs again. A server or markdown cell is `INVALID_PARAMS`; no page holding the realm is `REALM_NOT_ATTACHED`; a page that does not answer within 5 s is `PAGE_TIMEOUT`. |

#### 4.3.1 `cell.run` semantics
- Runs are **queued per notebook**, one at a time, in call order: `queued → running → ok | error | interrupted`. A run reads the source when it starts; a deleted cell's queued run ends `interrupted`.
- `wait: true` returns at a terminal status or after `timeoutMs`; a timeout answers `status: "running"`, `timedOut: true` and is not an error. It also returns as soon as the server kernel pauses in the debugger, and at once when it is already paused: the same answer with `paused` saying where (§4.9). Every wait the daemon is given is clamped to 2^31 − 1 ms.
- `wait: false` returns `status: "queued"` at once (the UI always uses it).
- Markdown: `status: "ok"`, no outputs.
- Client cells go to the attached realm; with none, the headless realm opens one when `realm.headless` is on (§4.5), else the call fails `REALM_NOT_ATTACHED`, whose message names the setting, or says why the headless realm could not start (`data.headless`).
- Pre-flight: an uninstalled import ends the run `error` `MissingPackage` with `data.names`, nothing executed (04-kernel §4).
- With `execution.autoRunDependents` on, a run that ends `ok` runs its stale dependents (04-kernel §4.1), and a waiting answer carries `autoRun`: the runs it started, the dependents still `pending` and those `skipped` (`{ cell, reason, by? }`, `reason` one of `manual`, `notRun`, `cycle`, `noPage`, `upstream`, `edited`, `ran`, `deleted`, `stopped`). `waitAutoRun` waits for them too, within the same `timeoutMs`; without it the answer lists what was started or waits at the moment the cell's own run ended. No `autoRun` when nothing depends on the cell or the setting is off.
- A run that never finishes stays `running` until `kernel.interrupt`, `kernel.restart` (client: `{ all }`) or its page detaches. Cells registering `route()`/`on()` finish at once; later activity arrives as `event` outputs.

### 4.4 kernel (server realm)
| Command | Input | Output | Notes |
|---|---|---|---|
| `kernel.status` | `{ notebook }` | `{ state: "starting" \| "idle" \| "busy" \| "paused" \| "dead", pid, startedAt, executing, inspectorUrl, exitCode?, signal? }` | `paused` on `Debugger.paused` (04-kernel §9). A dead kernel stays `dead` until a run, `kernel.restart` or `notebook.open` starts one; meanwhile `cell.bindings` and `kernel.scope` are `KERNEL_DEAD`, `bridge.call` fails `KernelRestarted`, routes 404. |
| `kernel.interrupt` | `{ notebook }` | `{ interrupted: CellId \| null }` | mutating. Terminates running user code through the inspector (04-kernel §6) and clears the queue (cleared runs `interrupted`, `durationMs` 0). Code in a callback Node entered from JavaScript (timer, immediate, `nextTick`, `AsyncResource`, promise hook) cannot be stopped: `INTERRUPT_REFUSED`, though the run still ends `interrupted`. A running client cell is ended through `realm.interrupt`, or by the daemon within a second if the page does not answer. Answers within 1 s. |
| `kernel.restart` | `{ notebook, all? = false }` | `{}` | destructive. Restarts the process; server cells become `idle`, not stale; the client bridge layer is cleared (05-bridge §8); `all` also does `realm.restart`. Routes go. Waits for a running server cell, never a client cell; concurrent restarts join. |
| `kernel.scope` | `{ notebook, realm?: "server" \| "client" = "server" }` | `{ bindings: Binding[] }` | Defined names with previews; client bindings report `"(defined in the page)"`, no value. |
| `kernel.log` | `{ notebook, lines? = 200 }` | `{ path, lines: string[], truncated }` | The tail (1 to 2000 lines) of `.jsnb/logs/kernel-<notebook>.log` (07-file-format §7). |
| `kernel.routes` | `{ notebook }` | `{ routes: Route[] }` | Every route served (04-kernel `route()`) with cell, URL, hits; backs the Routes panel. |

### 4.5 realm (client realm, the notebook page)
| Command | Input | Output | Notes |
|---|---|---|---|
| `realm.status` | `{ notebook }` | `{ attached, kind: "tab" \| "headless" \| "window" \| null, attachedAt }` | `headless`: the daemon's headless page holds the realm (below); `window`: a debug window's (§4.9). |
| `realm.restart` | `{ notebook }` | `{}` | destructive. Resets the client scope and outputs (client cells `idle`, `lastExecution: null`); queued client runs end `interrupted`, server runs stay. |
| `realm.attach` | `{ notebook, kind, takeover? = false, fresh? = false, key? }` | `{ realmId }` | internal, socket only. First attach wins; a later tab is `REALM_ATTACHED` and shown view-only, but a tab coming to a notebook the headless page holds takes it at once, as with `takeover` (not one a debug window holds, §4.9). `kind: "headless"` is refused (`INVALID_PARAMS`) unless `key` is the one-time key the daemon gave its own page as it starts (the headless page, or a debug window's realm page, which attaches with `takeover`). With `takeover` it attaches anyway: the page that held the notebook gets `realm.reset { takenOver: true }` and is detached, and one `realm.status` names the new page (never a moment without one). `fresh`: the page's realm holds no client run (it loaded afresh, or was taken over and reset); see the runs again below. |
| `realm.detach` | `{ realmId }` | `{}` | internal. Also implied by the socket closing. |
| `realm.report` | `{ realmId, execution, output?, status?, error?, durationMs?, defines? }` | `{}` | internal. A client run's outputs and final status (as the kernel's `status` message, 04-kernel §2.1), from the attached page only, for a run it was sent (else `INVALID_PARAMS` on `realmId`/`execution`). After the run ended only late outputs are taken (04-kernel §5.3); reports on an `interrupted` or superseded run are dropped. Redacted at the daemon. |

**Runs again after a reload** (`realm.rerunOnReload`, on by default): the daemon keeps, per notebook, the client cells a page (a tab or the headless page) was sent since the client realm's last full reset (`realm.restart`, `kernel.restart { all }`), in the order each was first sent. When a tab attaches with `fresh` (a reload, a takeover, a view-only tab taking a freed realm), each of those cells is run again, one at a time in that order, once any reset owed to the page went out, so its container and `on` listeners come back without a click. A cell runs again only when its code is the code that ran there, its last run ended `ok` or `interrupted` with `PageGone`, and no cell it depends on was left or failed in this pass; a deleted cell, one edited since, one whose run failed or was interrupted, one whose outputs were cleared and one only restored from the file are left with their runs, and so are their dependents. These are ordinary runs on the queue (`cell.status`, `cell.output`, a new execution) asked for by nobody; one whose status and outputs of its own match the run before it leaves the notebook clean. A page that attaches again with its runs kept (its socket came back) runs nothing again; the headless page never does, as it opens for a run of its own; a run again that reaches the queue after its tab went ends `interrupted` with `PageGone` (`data.reason: "rerun"`) without opening a page; `kernel.interrupt`, a restart and the close stop the rest.

**The headless realm** (`realm.headless`, off by default): when no page holds a notebook and a client run (`cell.run`, `cell.add { run }`, `notebook.run`, a queued or auto-run client run) or `cell.snapshot` needs one, the daemon opens the notebook's headless page in the system's Chrome, Chromium or Edge (`realm.headlessBrowser`, else `CHROME_PATH`, else the usual install places) and waits for it to attach as `kind: "headless"` with the one-time key it was given, 30 s at most; a failure is `REALM_NOT_ATTACHED` with `data.headless` saying why (no browser found and where it looked, a browser that did not start or hung at start, killed after 25 s, its sandbox unavailable, a launch held back for a few seconds after a failure). A tab that attaches takes the realm over (the headless page is closed, its client state lost as in a takeover between tabs), and no headless page opens while a tab holds the notebook. The page closes when its notebook closes or moves, when it is taken over, after `realm.headlessIdleMs` with no request to it and no report or bridge call from it while no client run is in flight and the debugger does not hold it (§4.9), when `realm.headless` is turned off, when it does not answer a `realm.reset` or a `realm.interrupt` in time (a client cell keeping it busy: `realm.restart` and `kernel.interrupt` free it this way), and with the daemon; a killed browser is a detach, and the next need starts another (02-architecture §7). A client run its page took with it ends `interrupted` with an `error` (`PageGone`, `data.reason`) saying why. Its push events, bridge calls and outputs are a tab's.

Server → page requests (internal): `realm.execute { execution, cell, code, map, bindings, env?, limits?, secrets?, unbound? }` (`env` the public env, 04-kernel §8; `limits` the run's bridge and output limits; `secrets` the run's redaction, `RealmSecrets { reveal, always, matchKeyPrefixes, publicNames, publicFlags?, patterns, longest? }`, 04-kernel §10; `unbound` names the daemon could not bind, 05-bridge §3), `realm.interrupt { execution } → { defines, dom? }`, `realm.reset { bridge?, takenOver? }` (full reset, or with `bridge` only the bridge layer after a kernel restart, 05-bridge §8; `takenOver`: another tab took the notebook over, the page resets quietly and turns view-only), `realm.snapshot { cell, maxBytes?, html?, image? } → { text, html?, rendered, truncated, image?, imageFailed? }` (`cell.snapshot`; `image`, a tab's PNG cap in bytes, answered with the PNG, `"tooLarge"`, or `imageFailed`), `realm.event { events } → { heard }` (push events, 05-bridge §6), `realm.dispose { cell }` (a deleted client cell: its cleanups run, its container goes). Page → server: `bridge.call { notebook, fn, args } → { result, redacted? }` (internal; 05-bridge §9).

### 4.6 packages
| Command | Input | Output | Notes |
|---|---|---|---|
| `packages.list` | `{}` | `{ packages: { name, version }[] }` | From the workspace `package.json`. |
| `packages.add` | `{ names: string[] }` | `{ added: { name, version }[], notice? }` | mutating, streaming (`packages.progress`, `packages.done`). Each name is a `name[@version]` spec or a local package: a path starting with `./`, `../` or `/` or a `file:` spec, naming a folder with a `package.json` or a `.tgz`/`.tar.gz` tarball, checked before the manager runs (`INVALID_PARAMS` on `names.<i>` otherwise). Each is handed to the manager as a path from the workspace root, by its real path (`./vendor/x.tgz`; the CLI resolves a relative path from the folder it runs in first), so `package.json` names no machine's own path; one outside the workspace stays relative (`../x`) and the answer's `notice` says `package.json` now names a path outside the workspace. A local package is answered by the name its `package.json` gives (a tarball's read as a stream, 16 MiB of it at most). Failures after `packages.done { ok: false }`: `PackagesNotAdded { names, manager, exitCode, output, reason?, remedy? }` (`reason`: the manager's first error block on one line; `remedy`: what to do, for the usual failures; both in the message), `PackageManagerMissing { manager }`, `PackagesTimedOut { names, manager, timeoutMs, action }` (10 min, startServer's `installTimeoutMs`), `DaemonStopping`. The manager runs in its own process group on POSIX, so a kill reaches its scripts, with the daemon's Node folder added to its PATH; pnpm runs with `--ignore-workspace-root-check`, so a workspace that is a pnpm workspace's root takes the package itself. One install at a time; a caller going away cancels nothing. |
| `packages.remove` | `{ names: string[] }` | `{ removed: string[] }` | mutating, streaming. Removes declared packages, queued with adds; an undeclared or invalid name is `INVALID_PARAMS`; failure `PackagesNotRemoved { names, manager, exitCode, output, reason?, remedy? }`. |
| `packages.cancel` | `{ names?: string[] }` | `{ cancelled: string[] }` | mutating. Stops the add or remove of exactly `names` (queued or running), else the running one; the stopped call fails `PackagesCancelled { names, manager, action, started }`, what was written stays. |
| `packages.search` | `{ query, limit?, from? }` | `{ registry, total, results: { name, version?, description, keywords, date?, links: { npm?, homepage?, repository?, bugs? }, publisher?, weeklyDownloads? }[], exactOnly? }` | `query` is words of letters, digits, `-`, `_`, `.` and spaces with one `@scope/` in front at most: a path or a URL (`:`, a backslash, `~`, a `/` but the scope's) is `INVALID_PARAMS` and never sent. One `GET <registry>/-/v1/search?text=&size=&from=` to the registry of the `packages.searchRegistry` setting, else of `npm_config_registry`, else the workspace's `.npmrc`, else the user's (`npm_config_userconfig`, else `~/.npmrc`), else `https://registry.npmjs.org` (an http or https address, its origin and path only). It is reached as the package manager reaches it, from the same configuration (the `npm_config_*` environment, then the workspace's `.npmrc`, then the user's; `${NAME}` replaced from the environment): certificates of `cafile` and `ca`, `NODE_EXTRA_CA_CERTS` and the system's trust store trusted beside Node's own, none checked with `strict-ssl=false`; the proxy of `https-proxy` (then `proxy`, then `HTTPS_PROXY`, `HTTP_PROXY` in either case) for https and of `proxy` (then `HTTP_PROXY`) for http, skipped for a host `noproxy` (else `NO_PROXY`) names; the credentials of the `//host[:port]/path/:` keys nearest to the request's URL, walking up its path to its host (`_authToken` as a bearer token, else `username` with `_password`, else `_auth`, as basic). Credentials go only with a request to that registry, so a registry `.npmrc` holds none for gets none, whatever the setting names; they never go to another host or on a redirect and are never logged or in an error. In a workspace whose package manager is yarn (`packages.manager`, else `yarn.lock`) with a `.yarnrc.yml` (the workspace's over `~/.yarnrc.yml`, key by key), yarn berry's configuration is read in place of the npm one, as yarn reads it: `npmRegistryServer` (the registry), `httpsProxy` and `httpProxy` (else the environment's), `httpsCaFilePath` or `caFilePath` (from the file's folder) beside `NODE_EXTRA_CA_CERTS`, `enableStrictSsl`, and credentials (`npmAuthToken` as a bearer token, else `npmAuthIdent` as basic) of the registry a request goes to under the same rule: an `npmRegistries` entry's for that registry (the nearest), a scope of `npmScopes` for its own `npmRegistryServer`, the top-level ones for the file's `npmRegistryServer` only (yarn's registry when it names none); `${NAME}`, `${NAME:-default}` and `${NAME-default}` replaced from the environment. Only those keys are read, as plain, quoted or commented YAML scalars and the two levels of `npmRegistries` and `npmScopes`; the rest of the file is passed over. Only the query and the paging, with `accept: application/json` and `user-agent: nimbo/<version>`; no cookie, nothing of the workspace. 10 s and 2 MiB at most, no redirect followed; aborted when the caller's socket goes away. A registry without the search endpoint (404, 405, 501) is asked for the package named exactly as the query, lower-cased (`GET <registry>/<name>`, the abbreviated packument): the answer has `exactOnly: true` and that package as its one result when it exists (its version and description when the packument fits in 2 MiB), none for a query that is not one package name. The answer is untrusted text: each text one line of capped length with control, zero-width and bidirectional characters dropped, links kept only when http or https, `version` only when semantic, a result without a valid package name dropped; the CLI and MCP mark it as the packages' authors' text. `limit` 1 to 50 (default 20). A registry that cannot be reached, times out, answers an error status, a redirect, too much or not the search shape is `PackageSearchFailed { registry, reason }`; the reason names what failed with Node's code when there is one: a certificate not trusted (the remedy: `cafile` or `NODE_EXTRA_CA_CERTS`), a proxy that refused or cannot be reached, a login asked for or credentials refused (401, 403), a status, a redirect, an address not resolved. |

No silent auto-install: an uninstalled import ends with `MissingPackage`; the UI's Install button and agents call `packages.add`.

### 4.7 secrets
| Command | Input | Output | Notes |
|---|---|---|---|
| `secrets.list` | `{}` | `{ secrets: SecretInfo[], warnings: string[] }` | Every `.env` name in file order with its flags, never a value: `SecretInfo { name, live, livePrefix, heldBack, public, client, show, note?, pending: ("public" \| "show")[] }`. `live` is its flag or a live key prefix in the value (`livePrefix`, live whatever the flag says); `heldBack` while `secrets.allowLiveKeys` is off; `public` its flag, else `secrets.publicNames`; `client` whether client cells read it now (public, and its value holds no key prefix, pattern match or live key held back); `show` printed as it is in the page's outputs; `note` the person's line, redacted like any text; `pending` the weakening flags `.jsnb/secrets.json` holds that nobody set or accepted through nimbo (not applied until `secrets.accept`). `warnings` says what of `.jsnb/secrets.json` could not be read (07-file-format §8). A server cell reads a secret as `env.NAME`, a client cell only a public one. |
| `secrets.set` | `{ name, value, live?, public?, show?, note? }` | `{ secret: SecretInfo }` | mutating. Writes `.env`, and the flags given to `.jsnb/secrets.json` in the same call (checked before anything is written); the kernel sees it on the next run, as `env.NAME` in a server cell. The CLI reads the value from stdin or a no-echo prompt, never argv. |
| `secrets.flag` | `{ name, live?, public?, show?, note? }` | `{ secret: SecretInfo }` | mutating, idempotent. Changes flags alone, the value as it is; the name must be in `.env` (else `INVALID_PARAMS`). A flag left out stays; `live: false` on a value with a live key prefix, and a note over 200 characters, on more than one line or holding a `.env` value, are `INVALID_PARAMS`. `public` is written only where it differs from `secrets.publicNames`. Setting `public` or `show` records it as the person's own (accepting it where it was pending). A `.jsnb/secrets.json` that cannot be read whole or is a symbolic link is not written: `SecretsFileUnusable { path, reason }`. |
| `secrets.accept` | `{ name }` | `{ accepted: ("public" \| "show")[], secret: SecretInfo }` | mutating, idempotent. Applies the pending flags of `name`: kept as the person's own in the user's config folder, for this workspace (07-file-format §8); the file is not rewritten. |
| `secrets.remove` | `{ name }` | `{}` | mutating, destructive. Removes every line of `.env` that sets `name` and its flags; a name `.env` does not set is `INVALID_PARAMS`. |

Every secrets command answers names and flags, never a value. Flags take effect from the next run, without a restart (04-kernel §10). CLI: `nimbo secrets list | set --name N [--live] [--public|--no-public] [--show] [--note T] | flag --name N … | accept --name N | remove --name N [--yes]`. MCP: `secrets_list`, `secrets_set`, `secrets_flag`, `secrets_accept`, `secrets_remove`.

### 4.8 events
| Command | Input | Output | Notes |
|---|---|---|---|
| `events.subscribe` | `{ notebook? }` | `{ seq }` | internal, streaming, socket only. Subscribes the socket to a notebook (or the workspace). `seq` is the current position: call `notebook.get`, then apply higher `seq`s. `seq` counts per notebook for the daemon's life; workspace-level events have their own counter, returned by `events.subscribe {}`. Idempotent per socket; each event delivered once. |

### 4.9 debug
Server cells and client cells, through the daemon's js-debug (Microsoft's `vscode-js-debug` DAP server, `packages/server/vendor/js-debug`, fetched at a pinned version by `tools/fetch-js-debug.mjs`): on the server realm attached to the kernel's inspector beside the daemon's own session, on the client realm to the daemon's headless page (below), each through a relay of the daemon's. Reading a paused realm runs none of its code: object descriptions are V8's own (no custom `toString`, description symbol, getter or Proxy trap is called to list or describe a value), a getter shows unevaluated and runs only when an expression evaluates it, and an evaluation that does not end within 5 s is stopped and answers an error, the realm still paused. One js-debug per daemon listens on a Unix socket in a 0700 directory of the system's temp folder (a named pipe on Windows), never on a TCP port, and ends with the daemon, even one killed. It attaches on the notebook's first `debug.*` call that needs it, again after each kernel restart before the next run, and leaves with the kernel; a run waits for it (10 s at most) while breakpoints exist. If js-debug dies, a kernel it left paused is resumed and `debug.resumed` carries a `notice`; it attaches again on the next use. Missing or failing js-debug is `NOT_AVAILABLE` with a `reason` naming the fix. Every string the debugger answers or emits goes through the daemon's redaction (the logs' view, `secrets.redactLogs`; an agent's read also the agents' view). Time the kernel spends paused counts against no wait: a bridge call's `bridge.rpcTimeoutMs` (page and daemon), a route request's timeout, the daemon's snapshot and bindings requests. A caller's waiting `cell.run`/`notebook.run` answers as soon as a realm pauses (at once when one is already paused, never later than `timeoutMs`): each run not yet ended is `running` or `queued` with `timedOut: true` and `paused` (the `DebugPause` of `debug.state`: realm, reason, cell, line), and goes on once it resumes; the time either realm is paused does not count against that `timeoutMs`; the CLI prints where it paused and the verbs to go on (`nimbo debug stack`, `nimbo debug resume`) and exits as for a timed-out wait, MCP answers it as a normal result. A pause the debugger resumes on its own is not answered on. `kernel.interrupt` ends a paused run and answers once the debugger shows the kernel resumed. A pause in code from before its cell's last edit (an edited cell not run since, called by another) has `stale: true`, on the pause and on its frames: its `line` is in the code from before the edit. A step that a run's end left armed (a step over a statement that throws out of the run) is let go at the next run's first statement, unless that statement stops anyway (a `debugger;` statement, a breakpoint's line). `kernel.scope` and `cell.bindings` of a server cell answer `KernelPaused` (-32603) at once while it is paused. Breakpoints live in the daemon, not the file: they survive re-runs and restarts, follow their cell's edits by line (LCS of the lines) and a move of the notebook's file, go with a deleted cell and with the notebook's close, and move off a blank or comment line to the next line with code. A condition and a logpoint's `{expression}` read the frame's names, else the cells' names, and may not assign a name; one that does not parse or assigns, or throws when hit, leaves its first error in the breakpoint's `message` (read at the end of each run) and never pauses or prints a stack. Frame ids and `ref`s are valid while their realm stays paused.

**Client cells** are debugged in the daemon's own pages only: its headless page, with `realm.headless` on and no tab holding the notebook (an agent on the CLI or MCP, or a person who closed the notebook's tab), or a debug window's realm page (below), which is the headless page in a visible window. js-debug attaches to that page (as to the kernel, `pwa-node` over a WebSocket address) through a relay the daemon opens for it: a WebSocket on a Unix socket in a new `0700` folder under `.jsnb/headless/` (under the system's temp folder when that path is too long for a socket), at a random path given to js-debug alone, which takes one connection and then listens no more (the folder goes with it); that connection is a new CDP session on that page alone, never the browser's, and carries only the `Runtime`, `Debugger` and `Profiler` domains and `DOM.describeNode` (element previews), any other method answered `-32601`; it closes when js-debug leaves or the page goes. It attaches before a client run in the headless page when that run may stop (a client cell's breakpoint exists, a debug command was used, or the cell's code holds `debugger`), as soon as a client cell's breakpoint is set while the page is up, and with `debug.pause { realm: "client" }` or `debug.evaluate { realm: "client" }`; a run waits for it 10 s at most. A breakpoint set before the page exists binds when it starts and the cell runs; conditions, hit conditions, logpoints, `debugger;` statements, edits and file moves behave as on server cells, through the same source maps and cell URLs; a logpoint prints to the cell's output through the page's console. The page's own code (`/ui/`) is skipped when stepping and left out of `debug.stack`. While a tab holds the client realm, nimbo cannot stop in it: a client cell's breakpoint stays, `verified: false` with a `reason` saying so, and the tab compiles it as a `debugger;` statement before the first statement on its line for the browser's DevTools (logpoints excepted); until the headless page holds the realm and js-debug is attached to it (the next client run), the `reason` says when it binds, or names the setting when `realm.headless` is off. Values read from the page (stack, scopes, variables, evaluations, a pause's text) are the page's code's writing, pass the daemon's redaction, and the CLI and MCP mark them as untrusted page content. Outside a pause nothing the page writes reaches the debugger's answers or events: a client breakpoint's condition or logpoint that throws gets a fixed `message` saying so (the page's own error text is read with `debug.evaluate` while paused there), and errors the page keeps for any breakpoint not of its own cells are ignored; a logpoint prints into the cell's output like the cell's own `console.log`. `debug.evaluate` in the page can do what a client cell can (it runs in the same page), and reaches nothing beyond the page.

**Two realms**: each pauses on its own; `debug.state.realms` says whether the debugger is `off`, `running` or `paused` on each, `pauses` lists every paused realm latest first, and `paused` is the latest, the one `debug.resume`, the steps, `debug.stack`, `debug.scope`, `debug.variables` and `debug.evaluate` act on unless their `realm` names the other. Both can be paused at once (a page paused while the kernel is paused by another run, a timer or an event); after the latest resumes, the other is `paused`. A client cell awaiting a server function the kernel is paused in is not paused itself: its page runs on, the kernel is the paused realm, and the call's `bridge.rpcTimeoutMs` does not count the time the kernel is paused, in a tab and in the headless page alike (the page follows the debugger's events). The time the headless page is paused counts against no wait of the daemon, and the page is not closed for `realm.headlessIdleMs` while paused or while js-debug holds it for client cells' breakpoints. `cell.snapshot` of a paused headless page is `NOT_AVAILABLE` (resume first). A request the paused page must answer ends what it paused in first, as `kernel.interrupt` ends a paused kernel's run: `kernel.interrupt` ends the paused client run `interrupted`; `kernel.restart` and `realm.restart` end it (the restart's reset reaches the page); a tab that takes the realm over ends the run `interrupted` (`PageGone`, `takenOver`), the debugger leaves the page before it closes, `realms.client` goes `off` and the client cells' breakpoints go unverified with their `reason`; closing the notebook or stopping the daemon while paused leaves no page, browser or js-debug behind.

**The debug window** (`debug.watch`) lets a person watch and drive a client-cell debug session. The daemon launches the headless realm's browser (`realm.headlessBrowser`, `realm.headlessSandbox`, the same flags and guards) with visible windows, without `--headless` and the automation infobar, one per daemon in a fresh profile under `.jsnb/window/`, whatever `realm.headless` says. Per notebook it opens two windows side by side: on the right the realm page (`/ui/headless.html`, started as the headless page is), which attaches as the daemon's own page with `takeover` and holds the client realm (`realm.status.kind: "window"`), so js-debug attaches to it as to the headless page and the person sees what the cells draw; on the left, in a browser context of its own (a renderer apart, so it never stops with the paused page), the notebook's page loaded as `/ui/<name>?watch` and given the token over the browser's pipe: it attaches nothing, its cells are read-only and its edits refused, and its Run and Debug view, gutter, toolbar and keys drive the debugger through the `debug.*` commands, Run Cell under the debugger included. The page that held the realm loses it as in a takeover (a tab turns view-only, the headless page closes; their client runs end `interrupted`); once the realm page is kept, the client cells that page ran run again in it as in a tab that loads afresh (`realm.rerunOnReload`), so their breakpoints stop there. While it is open a tab that attaches is refused (`REALM_ATTACHED`) and shown view-only, its banner and status bar naming the debug window and its Run and Debug view following the pause read-only; it takes the realm only with Take Over (`takeover`), which closes the window. The window never closes for being idle, and turning `realm.headless` off leaves it. Closing either window, quitting its browser, `debug.unwatch`, the notebook's close or move, a realm page that does not answer a reset in time and the daemon's stop close both: a paused run ends `interrupted` (`PageGone`), js-debug leaves first, `realms.client` goes `off` and the realm is free (a view-only tab takes it). A tab holding the realm offers Open Debug Window in Run and Debug once a client cell has a breakpoint or the debugger holds the client realm. Without a display (Linux with neither `DISPLAY` nor `WAYLAND_DISPLAY`) `debug.watch` is `NOT_AVAILABLE` at once; a browser not found, or one that does not start, is `REALM_NOT_ATTACHED` with `data.headless` as for the headless page, and the realm stays where it was.

| Command | Input | Output | Notes |
|---|---|---|---|
| `debug.state` | `{ notebook }` | `DebugState` | also `NotebookState.debug` |
| `debug.setBreakpoint` | `{ notebook, cell, line, condition?, hitCondition?, logMessage? }` | `Breakpoint` | mutating. On a server or client cell. Sets or changes the one on that line; `""` removes an option; a logpoint prints `logMessage` (`{expr}` interpolated, braces inside string and template literals taken as text) to the cell's output and never pauses; on a cell its realm has run, it answers once js-debug bound the breakpoint (1.5 s at most), with `verified` as it then stands |
| `debug.removeBreakpoint` | `{ notebook, breakpointId? , cell?, line?, all? }` | `{ removed }` | mutating. By id, a cell's line, a whole cell (no `line`), or `all` |
| `debug.pause` | `{ notebook, realm? }` | `{}` | mutating. Pauses at the next statement the kernel runs, or the headless page with `realm: "client"`; at the next statement of the cells' code: while the realm runs none (idle, or awaiting the other one), it pauses where a cell's code next runs; answers once paused, or after 1.5 s with the pause still asked for |
| `debug.resume` / `debug.stepOver` / `debug.stepInto` / `debug.stepOut` | `{ notebook, realm? }` | `{}` | mutating. On the latest paused realm, or `realm`; `NOT_PAUSED` unless it is paused |
| `debug.stack` | `{ notebook, realm? }` | `{ realm, frames: DebugFrame[] }` | innermost first; cell frames as `cell` and `line`, other user files as `file`; the kernel's, Node's and the page's own frames left out |
| `debug.scope` | `{ notebook, frameId?, realm? }` | `{ realm, scopes: DebugScope[] }` | js-debug's scopes (Local, Block, Closure, Global) with a `Notebook` scope of the cells' names (the kernel's `__scope` record, the page's record) before Global; an expensive scope (Global) lists no variables |
| `debug.variables` | `{ notebook, ref, realm? }` | `{ realm, variables: DebugVariable[] }` | the children of a scope, a variable or an evaluation |
| `debug.evaluate` | `{ notebook, expression, frameId?, realm? }` | `{ realm, repr, type?, ref }` | mutating. In `frameId` (default the innermost frame) of the paused realm or, nothing paused, the notebook's scope of the kernel (of the headless page with `realm: "client"`); the frame's own names read as they are, every other name from the cells' scope, so `x = 5` changes cell name `x`; TypeScript accepted; `await` only while the realm runs; a failure is its message with `type: "error"`; an error's `repr` has no stack |
| `debug.watch` | `{ notebook }` | `{ opened }` | mutating. Opens the notebook's debug window (above), or shows the one open (`opened: false`) |
| `debug.unwatch` | `{ notebook }` | `{ closed }` | mutating. Closes it, the client realm then free; `closed: false` when none was open |

```ts
type DebugRealm = "server" | "client";
type DebugStatus = "off" | "running" | "paused";
type Breakpoint = { breakpointId: string; cell: CellId; line: number; condition?: string; hitCondition?: string; logMessage?: string; realm: DebugRealm; verified: boolean; message?: string; reason?: string };
type DebugPause = { realm: DebugRealm; reason: string; description?: string; cell?: CellId; line?: number; text?: string; stale?: boolean };   // innermost cell frame
type DebugState = { state: DebugStatus; paused: DebugPause | null; pauses: DebugPause[]; realms: { server: DebugStatus; client: DebugStatus }; breakpoints: Breakpoint[] };
type DebugFrame = Frame & { frameId: string; stale?: boolean };
type DebugVariable = { name: string; value: string; type?: string; ref: number };   // ref 0: no children
type DebugScope = { name: string; ref: number; expensive: boolean; variables?: DebugVariable[] };
```

### 4.10 settings
VS Code's model: defaults in code, then the user file, then the workspace file. One Zod schema in `packages/core/src/settings/` (keys, defaults, titles) generates the Settings page, CLI and MCP.

| Command | Input | Output | Notes |
|---|---|---|---|
| `settings.get` | `{ key? }` | `{ values: Record<key, { value, source: "default" \| "user" \| "workspace", user?, workspace?, warnings? }> }` | Effective values, their source, what each file sets, and why a file's value does not apply (`warnings`: a user-only key written in the workspace file, an invalid value), which the Settings editor shows under the key and `nimbo config get` prints. |
| `settings.set` | `{ key, value?, scope: "user" \| "workspace" = "workspace", reset? }` | `{ value? }` | mutating. Validates, writes, applies at once; `reset` removes the key from that file. A user-only key (every `secrets.*` one, `scope: "user"` in the schema) written to the workspace file is `INVALID_PARAMS` saying so; `reset` there is allowed. |
| `settings.file` / `settings.writeFile` | `{ scope }` / `{ scope, text }` | `{ path, text }` / `{}` | internal, Settings (JSON): read the file as text; replace it once it parses and its known keys are valid. |
| `settings.schema` | `{}` | `{ schema: JsonSchema }` | |

Files: user `$XDG_CONFIG_HOME/nimbo/settings.json` (default `~/.config/nimbo/`, `%APPDATA%\nimbo\` on Windows), workspace `<workspace>/.jsnb/settings.json`; JSONC, watched (hand edits emit `settings.changed`); unknown keys kept as warnings. The `secrets.*` keys and `update.mode` are user-only, as VS Code's machine and application settings are: a workspace file, which a cloned repository can carry, cannot weaken them or switch installs on; a value it holds is ignored with a warning, `settings.writeFile` refuses one, and the Settings page's Workspace tab shows them read-only, marked User only.

| Key | Default | Notes |
|---|---|---|
| `bridge.rpcTimeoutMs` | `60000` | client wait for a server function |
| `bridge.maxBytesPerValue` | `5242880` | largest binary crossing the bridge whole (05-bridge §2) |
| `execution.autoRunDependents` | `false` | after a `cell.run` ends `ok`, run its stale dependents (04-kernel §4.1); `meta.manual` cells are left alone |
| `files.autoSave` | `"afterDelay"` | `afterDelay`, `onFocusChange`, `interval`, `off` |
| `files.autoSaveDelay` / `files.autoSaveMaxWait` | `1000` / `10000` | ms |
| `files.autoSaveInterval` | `120000` | ms |
| `files.mergeExternalChanges` | `true` | merge edits of an open notebook's file made outside nimbo into its session (07-file-format §5); `false`: the next save finds a conflict |
| `kernel.nodePath` | `null` | the Node binary kernels start on; `null`: `.nvmrc`'s or `.node-version`'s installed match, else the daemon's Node (§4.17) |
| `kernel.restartOnDeath` | `false` | a kernel that dies on its own is replaced at once and the server cells that had run well in it run again in order, ahead of the waiting runs, stopping at the first failure; the cell whose run it cut and the cells depending on a cell left are not run; at most 3 times a minute (04-kernel §6) |
| `realm.headless` | `false` | run client cells in a headless browser when no tab holds the notebook (§4.5) |
| `realm.headlessBrowser` | `null` | the Chrome, Chromium or Edge executable; `null` finds one (`CHROME_PATH`, then the usual install places) |
| `realm.headlessIdleMs` | `600000` | the headless page closes after this long unused |
| `realm.headlessSandbox` | `true` | `false` launches the browser with `--no-sandbox`, only where it cannot start sandboxed (02-architecture §8) |
| `realm.rerunOnReload` | `true` | a tab that attaches holding no client run runs the notebook's client cells again (§4.5) |
| `packages.manager` | `"auto"` | `auto` (lockfile), `pnpm`, `npm`, `yarn`, `bun` |
| `packages.searchRegistry` | `null` | the http or https registry `packages.search` asks; `null` asks the one installs use (`npm_config_registry`, `.npmrc`, a yarn workspace's `.yarnrc.yml`, else registry.npmjs.org) |
| `outputs.maxValueBytes` / `outputs.maxStreamBytes` | `262144` / `1048576` | truncation limits |
| `outputs.maxHeightPx` | `400` | output height cap in the page |
| `outputs.defaultView` | `"auto"` | `auto` / `tree` / `grid` / `raw` |
| `outputs.expandDepth` | `2` | tree levels expanded |
| `outputs.retainFullValue` / `outputs.retainMaxBytes` | `true` / `67108864` | the daemon keeps each cell's last whole value in memory (survives a kernel restart) for §4.3 reads and §7.5, up to the budget per notebook, oldest dropped first; sizing is sliced at 8 ms of event loop; a value its kernel cut is never retained; a kernel's budget is fixed at its start |
| `outputs.save` | `"auto"` | each cell's last run in the `.jsnb`: `auto` (only in a file that already has outputs), `always`, `never` (07-file-format §2) |
| `query.timeoutMs` | `5000` | one query, page and daemon |
| `query.sqlMaxRows` | `10000` | |
| `cells.titleFromFirstLine` | `false` | a cell with no `meta.title` is named by its first line with comment marks (`//`, `/* */`, `#`, `--`, `<!-- -->`) removed, before what it defines |
| `outline.showAllCells` | `false` | the Explorer's outline lists every cell; off, the markdown headings and the cells with a title, a run going, a failed run or an unreviewed agent edit |
| `editor.fontSize` / `editor.tabSize` | `13` / `2` | |
| `editor.wordWrap` | `true` | |
| `editor.intellisense` / `editor.diagnostics` | `true` / `true` | language-service features and diagnostics |
| `editor.quickSuggestions` / `editor.suggestOnTriggerCharacters` | `true` / `true` | the completion list opens while typing a name / after `.`, a quote or `/`; Trigger Suggest opens it either way |
| `editor.lineValues` | `true` | after a server cell runs, each top-level declaration or assignment shows the value its names hold now at the line's end, only in the cell that last set each name (elsewhere the value now is not what that line produced); a click opens the name in Variables |
| `editor.syntaxTheme` | `"vscode"` | `vscode`, `github`, `cursor`, `jetbrains`, `one`, `catppuccin`, `tokyo-night`, `nimbo` |
| `ui.theme` | `"system"` | `system` / `light` / `dark` |
| `tutorial.showOnHome` | `true` | the tutorial on Home: the lessons on an empty workspace, the row that continues it and the activity bar's icon; Help > Tutorial turns it on again (§4.11) |
| `git.enabled` | `true` | the Source Control view and the branch |
| `git.textconv` | `true` | the daemon keeps git's notebook text driver installed in the repository's local config and `info/attributes`, so plain `git diff`, `log -p` and `show` print notebooks as cells; off, it takes it back (§4.15.3) |
| `diffEditor.renderSideBySide` | `true` | diffs side by side; off, inline |
| `notebookDiff.hideOutputs` / `notebookDiff.showEntireNotebook` / `notebookDiff.rawMarkdown` / `notebookDiff.showMetadata` | `false` | the notebook diff's gear |
| `notebookDiff.contextCells` | `1` | unchanged cells shown around each change; 0 for the changed cells alone |
| `secrets.showInOutputs` | `false` | user-only. Cell outputs, values, errors, bindings in the Inspector and bridge results show `.env` secrets as they are (no "redacted a secret" warning); files and agents keep their own levers (04-kernel §10). One secret's `show` flag does the same for that secret alone |
| `secrets.redactFiles` | `true` | user-only. Saved `.jsnb` outputs, HTML exports, `cell.snapshot` and value downloads hold `***`; off, they hold what the outputs show |
| `secrets.redactForAgents` | `true` | user-only. Every answer and event the CLI and MCP read holds `***` (a cell's code and the settings excepted); off, agents read what the page does |
| `secrets.redactLogs` | `true` | user-only. The kernel log, the daemon's logs, package-manager output and debugger values hold `***` |
| `secrets.allowLiveKeys` | `false` | user-only. Pass live keys (values starting `sk_live_` or `rk_live_`, and secrets flagged `live`) to the kernel and client cells; off, they are held back and the first run names them (a variable of the daemon's own environment needs a kernel restart) |
| `secrets.matchKeyPrefixes` | `true` | user-only. Mask `sk_live_`, `sk_test_`, `rk_`, `whsec_` tokens anywhere, and keep public values holding one from client cells |
| `secrets.minLength` | `8` | user-only. The shortest `.env` value treated as a secret (4 to 1024) |
| `secrets.publicNames` | `["PUBLIC_*", "*_PUBLISHABLE_KEY"]` | user-only. `.env` names client cells read and redaction leaves alone; `*` any run of letters, digits, `_`, `.`, `-` |
| `update.mode` | `"auto"` | user-only. `auto` checks for a new release 10 s after the daemon starts and once a day, downloads and installs it in the background and offers Restart to Update; `notify` checks and shows the notice; `off` never checks (§4.18) |
| `secrets.patterns` | `[]` | user-only. Regular expressions (JavaScript, flag `g`) whose matches are masked too; at most 32, each at most 200 characters; one that does not compile, matches the empty string or `***`, or repeats a group that repeats itself (`(a+)+`) is refused with the reason |

CLI: `nimbo config get [key]`, `set <key> <value>`, `unset <key>` (each `[--user|--workspace]`, writes default to the workspace file, a user-only key's to the user file; `get --workspace` marks the user-only keys and the values the workspace file holds for them in vain), `path`, `schema` (07-file-format §6). MCP: `settings_get`, `settings_set`, `settings_schema`.

### 4.11 examples
The `.jsnb` files of `packages/server/examples/`, read-only: the tutorial's lessons in its `tutorial/` folder and the examples beside it. An empty workspace's Home is a welcome: what nimbo is, Start Tutorial first (then Continue with the lesson the tutorial goes on with; Enter runs it from the search field), New Notebook and Open Folder, the lessons on a path with their duration and progress, and the examples beside them. `ui.home.tutorial { name? }` opens the workspace's copy of the lesson `name`, else of the lesson last opened while it is not done (after a done one, the next lesson not done), copying every lesson when none has a copy, or only that lesson when its copy is gone. Once the workspace has notebooks, a row above them continues the tutorial while it is under way, the activity bar's Tutorial icon and Help > Tutorial show the same lessons as an editor tab (`ui.home.tutorial.show`), and a lesson's copy ends with its place in the tutorial and the next lesson. Hiding the tutorial from Home (`ui.home.tutorial.hide`, the setting `tutorial.showOnHome`) removes the lessons from the empty Home, the row and the icon; Help > Tutorial puts them back. File > New from Tutorial and New from Example copy one notebook.

**Progress** is the daemon's, in `.jsnb/tutorial.json` (07-file-format §7), heard from the event stream so the page, the CLI and an agent move it alike: a lesson is `started` once its copy at `tutorial/<lesson>.jsnb` is opened or a cell runs in it, `done` once every code cell of the shipped lesson finished a run there (any status: some fail on purpose). A copy at another path, a cell the learner added and a run that never ended count for nothing; nothing is ever reset by the app (deleting the file starts over).

| Command | Input | Output | Notes |
|---|---|---|---|
| `examples.list` | `{}` | `{ examples: { name, kind, title, purpose, cells, minutes, progress? }[] }` | the lessons first (`kind: "tutorial"`, `name` `tutorial/<lesson>`), then the examples (`kind: "example"`); `name` without `.jsnb`; `title` the first heading; `purpose` the intro's first sentence; `minutes` the intro's "About N minutes", else null; a lesson's `progress` `{ state: "new" \| "started" \| "done", ran, of, lastActive }`: `ran` of its `of` code cells finished a run in the copy, `lastActive` the last open or run there (null before). |
| `examples.copy` | `{ name }` | `{ path, paths }` | mutating. Copies into the workspace at the name's path, `<name>.jsnb` (a lesson under `tutorial/`), else `<name>-2.jsnb`, … (never overwriting); `name: "tutorial"` copies every lesson. `path` is the first copy, `paths` every copy in order. Unknown name, or a workspace `tutorial` that is not a folder (a file, a link), `INVALID_PARAMS`. |

### 4.12 feedback
The feedback-mode notes (Cmd Alt F) in `.jsnb/feedback/`.

| Command | Input | Output | Notes |
|---|---|---|---|
| `feedback.list` | `{ status? = "open" \| "done" \| "all", full? = false }` | `{ dir, notes: FeedbackNote[] }` | Newest first. `FeedbackNote`: `{ id, at, status, text, where, selector, page: { kind, path, notebook, cell? }, shots: { element?, viewport? }, app: { version, commit } }`, shots as absolute paths; `full` adds `element`, `components`, `area`. |
| `feedback.update` | `{ id, status?, text? }` | `{ note: FeedbackNote }` | mutating, idempotent. `feedback.jsonl` and `FEEDBACK.md` follow. Neither field: `INVALID_PARAMS` on `status`; unknown id: on `id`. |

### 4.13 keybindings
VS Code's model: the default keys in code (`core/settings/keybindingDefaults.ts`), then the user's `keybindings.json`, then the workspace's, beside each settings file (07-file-format §6). Each file is a JSONC list of rules `{ key, command, when?, args? }`, applied in order: a rule binds `key` to `command`; a rule whose command is `-<id>` removes the earlier bindings of `<id>` it matches (its `key`, `when` and `args` when given). Keys are written in VS Code's words for the platform (`cmd+shift+p`, `ctrl+k ctrl+s`, `escape`, `up`, `f1`; a chord's two combinations apart); `cmd` and `ctrl` are both read as the command key off macOS. A when clause is context keys joined by `&&`, each maybe negated with `!`: `home`, `notebook`, `commandMode` (no editor or field focused), `editMode`, `markdownEditing`, `fieldFocus` (a text field outside the cells, a menu or a dialog focused), `inDebugMode` (a run going under the debugger or the kernel paused in it), `debugRunning`, `debugPaused`; none means anywhere. The debugger's keys are VS Code's, each bound only where it acts so the browser keeps its own the rest of the time: Ctrl Shift F5 (`ui.debug.start`, the selected cell under the debugger; `notebook && !fieldFocus`), F5, F10, F11 and Shift F11 (continue and the steps; `notebook && debugPaused`), F6 (pause; `notebook && debugRunning && !fieldFocus`), Shift F5 (stop; `notebook && inDebugMode && !fieldFocus`) and F9 (a breakpoint on the caret's line; `notebook && editMode`). The cell editor's comment keys are bindings too, under `notebook && editMode`: Cmd / (`ui.editor.toggleLineComment`), Cmd K Cmd C or Cmd K C (`ui.editor.addLineComment`: every touched line, commented again if it already is), Cmd K Cmd U or Cmd K U (`ui.editor.removeLineComment`) and Shift Alt A (`ui.editor.toggleBlockComment`); a cell with no line comment (markdown) takes a block comment around its lines. Trigger Suggest is one too, Ctrl Space, Cmd I or Alt Esc under `notebook && editMode` (`ui.editor.triggerSuggest`): it opens the completion list whatever `editor.quickSuggestions` and `editor.suggestOnTriggerCharacters` say. Folding: Cmd K Cmd 0 (`ui.cells.foldAll`, every cell but the selected one folded, or all unfolded when they are) and Cmd K Cmd J (`ui.cells.unfold`) under `notebook`, beside Fold All Cells (`ui.cells.fold`), Unfold All Cells and Fold All Other Cells (`ui.cells.foldOthers`) in the cell menu, View and the palette. A chord's second key that completes no chord is dropped, as VS Code drops it. Where several bindings of a key hold, the clause with more terms wins, then the one defined last; two bindings of one key that can hold in the same place with as many terms conflict.

| Command | Input | Output | Notes |
|---|---|---|---|
| `keybindings.list` | `{ command?, key?, source? }` | `{ keybindings: { key, command, when, args?, source, conflicts: string[] }[], problems: { file, index, message }[] }` | The bindings in effect; `key` filters by keys as written (a chord's first key matches the chord); `problems` names the rules left out. |
| `keybindings.set` | `{ command, args?, when?, keys: string[], scope = "user" }` | as `keybindings.list` for the command | mutating, idempotent. Gives the command exactly `keys` under `when` (default: the clause its bindings have; two different ones is `INVALID_PARAMS`), writing VS Code's pairs into the file: a removal for each key it had that is not kept, a binding for each new key; the file's earlier rules for that command, args and clause are replaced; comments kept. An empty list, or `--keys ''` on the CLI, unbinds. |
| `keybindings.reset` | `{ command, args?, when?, scope? }` | as `keybindings.list` for the command | mutating, idempotent. Removes what the file (both with no scope) says about the command: every rule, or those of one clause and args. |
| `keybindings.rules` | `{}` | `{ user: Rule[], workspace: Rule[] }` | internal: the page applies the rules over the defaults itself. |
| `keybindings.file` / `keybindings.writeFile` | `{ scope }` / `{ scope, text }` | `{ path, text }` / `{}` | internal, Keyboard Shortcuts (JSON): the file as text; replaced once it is a list whose every rule reads. |

CLI: `nimbo keybindings list [--command <id>] [--key <keys>] [--source <s>]`, `set --command <id> --keys <keys>... [--args <json>] [--when <clause>] [--scope workspace]`, `reset --command <id> [--scope <s>]`. MCP: `keybindings_list`, `keybindings_set`, `keybindings_reset`.

### 4.14 cache
The package bundles of `.jsnb/cache/npm/` (07-file-format §7, 04-kernel §8.1).

| Command | Input | Output | Notes |
|---|---|---|---|
| `cache.clear` | `{}` | `{ entries, bytes }` | mutating, idempotent. Empties the cache while the daemon runs, notebooks open; each package is bundled again at its next import. `entries`: bundle folders removed; `bytes`: their size. One clear at a time. `nimbo cache clear`; MCP `cache_clear`. |

### 4.15 git
Source Control: the git repository the workspace folder is in, run through `git` itself (§4.15.1); paths relative to the workspace folder; whole files, or one hunk or one notebook cell (§4.15.2).

| Command | Input | Output | Notes |
|---|---|---|---|
| `git.status` | `{}` | `{ running, repo: null \| { root, prefix, branch: { name, oid, detached, upstream, ahead, behind }, state, staged: Change[], changes: Change[], conflicts: Change[], outside: { staged, changes } } }` | `null` outside a repository or without `git`. `Change`: `{ path, status: modified \| added \| deleted \| renamed \| untracked \| typeChanged \| conflicted, from?, notebook }`; `outside` counts what is staged or changed beyond a workspace that is a subfolder. `running`: the git write under way (from any page, the CLI or an agent), else `null`. |
| `git.diff` | `{ path, staged? = false, base?, commit?, cell?, content? = false }` | `{ path, from, to, kind: notebook \| text \| binary \| tooLarge \| submodule, reason?, digest?, notebook?, text?, submodule?, before?, after? }` | The index against the working tree (an open notebook's unsaved state included; line ends as git would add them where it converts CRLF), `HEAD` against the index with `staged`, a revision against the working tree with `base`, `commit` against its first parent (`from: "none"` for a root commit; a file the commit renamed against its old path, `renamedFrom`). A notebook cell by cell (rows with source hunks, type, meta and saved-run changes); a `.jsnb` that does not parse as text with `reason: "notebookUnreadable"`; over 1 MiB a side `tooLarge`; a submodule `submodule: { before, after }`, the commit each side records (the working side its checkout's HEAD). `renamedFrom`: a staged rename's old path. Rows are the changed cells only (`stats` counts the rest); `cell` narrows a notebook to one cell; `content` adds both sides' text and every row (the page's diff). `digest` (the working tree's and the staged diff of a text or notebook file): what both sides held, for a write of one change (§4.15.2). |
| `git.stage` / `git.unstage` | `{ paths }` | `{}` | mutating, idempotent. Open notebooks among the paths are saved first. |
| `git.discard` | `{ paths, confirm? = false }` | `{}` | destructive, needs `confirm`. A tracked file goes back to the index, an untracked one is deleted; an open notebook is saved, then its file merged back into it by cell (07-file-format §5), so the session ends as the index's version with no conflict. |
| `git.stageChange` / `git.unstageChange` | `{ path, hunk? \| lines? \| cell?, digest? }` | `{}` | mutating. One change into the index, or out of it (§4.15.2); the working tree untouched. |
| `git.discardChange` | `{ path, hunk? \| lines? \| cell?, digest?, confirm? = false }` | `{}` | destructive, needs `confirm`. One change of the working tree back to the index's version (§4.15.2); an open notebook is saved, then takes its file back by cell. |
| `git.commit` | `{ message?, all? = false, amend? = false, confirm? = false }` | `{ oid, branch, summary }` | mutating. As `git commit` (hooks, signing, identity); `message` required unless `amend`, which keeps the last one when left out; `all` stages every change under the folder first; amending a commit the upstream has needs `confirm`; a hook's failure is `GitFailed` with its message. |
| `git.init` | `{}` | `{ root, branch }` | mutating. `git init` in the workspace folder; `exists` when it is already in a repository. |
| `git.textconvStatus` | `{}` | `{ installed, command, attributes, attributesFile }` | Whether git prints notebooks through the text driver (§4.15.3), which the daemon keeps as `git.textconv` says: `command` the repository's `diff.nimbo.textconv` or `null`, `attributes` whether `*.jsnb` gets `diff=nimbo` there, `attributesFile` the repository's `info/attributes` (absolute) when it holds the line, else `null`; `installed` is both. Writes nothing. |
| `git.fetch` | `{ remote?, all? = false, prune? = false }` | `{}` | mutating, streaming. The branch's remote (else origin), `remote`, or every remote. |
| `git.pull` | `{ rebase?, confirm? = false }` | `{ strategy: merge \| rebase \| fastForwardOnly, result: upToDate \| fastForward \| merged \| rebased \| conflicts, conflicts }` | mutating, streaming. The configured strategy (`branch.<name>.rebase`, else `pull.rebase`; `pull.ff=only`) unless `rebase` picks one; tracked changes in the working tree need `confirm`. A pull that stops on conflicts answers `conflicts` with the files, the repository left merging or rebasing; divergent branches with nothing configured fail `diverged`. |
| `git.push` | `{}` | `{ branch, upstream }` | mutating, streaming. `git push` to the upstream (the user's `push.default`); `noUpstream` without one, `rejected` when the remote has commits the branch lacks. Never forces. |
| `git.publish` | `{ remote? }` | `{ branch, upstream }` | mutating, streaming. `git push --set-upstream` to `remote`, the only remote, else origin; `noRemote` without one. |
| `git.sync` | `{ rebase?, confirm? = false }` | `{ pull, pushed }` | mutating, streaming. `git.pull` then, unless it stopped on conflicts, `git.push`. |
| `git.cancel` | `{}` | `{ cancelled }` | Stops the write under way (a commit whose hook is slow as well as a pull), which fails `cancelled`, its message naming the state it left (merging, rebasing); `null` when none ran. |
| `git.abort` | `{ confirm? = false }` | `{ aborted: merge \| rebase \| cherryPick \| revert }` | destructive, needs `confirm`. The operation under way back to where it started; open notebooks take their files' changes by cell (§4.15.1). |
| `git.continue` | `{}` | `{ continued, result: done \| conflicts, conflicts }` | mutating. Once the conflicts are staged: the merge's commit, or `--continue` of the rebase, cherry-pick or revert, its message as git prepared it. |
| `git.branches` | `{}` | `{ current, local: { name, current, oid, upstream, gone, ahead, behind, date, subject }[], remote: { name, remote, oid, date, subject }[], remotes: { name, url, pushUrl }[] }` | Newest commit first; remote URLs redacted. |
| `git.branchCreate` | `{ name, start?, switch? = true }` | `{ branch }` | mutating. At `start` (a branch, a remote branch, which becomes its upstream, or a commit), else HEAD; `exists` when taken. |
| `git.switch` | `{ branch, stash? = false }` | `{ branch, stashed }` | mutating. A local branch, or a remote one (`origin/x` makes or reuses a local `x` tracking it). Changes it would overwrite fail `localChanges` with the files; `stash` first runs `git stash push -u` and leaves the stash; when the switch then fails, the changes are popped back, or, if that conflicts, kept in the stash, the failure's message saying which. |
| `git.branchRename` | `{ name?, to }` | `{ branch }` | mutating. The current branch by default. |
| `git.branchDelete` | `{ name, force? = false, confirm? = false }` | `{ branch, oid }` | mutating. `git branch -d`; `unmerged` when its commits are on no other branch or upstream; `force` (`-D`) needs `confirm`; never the current branch. |
| `git.stash` | `{ message?, untracked? = false }` | `{ created }` | mutating. Open notebooks' unsaved edits are saved first, then `git stash push`; `created: false` when there was nothing to stash. |
| `git.stashList` | `{}` | `{ stashes: { index, oid, message, date }[] }` | Newest first, `index` as in `stash@{index}`. |
| `git.stashApply` / `git.stashPop` | `{ index, oid? }` | `{ result: applied \| conflicts, conflicts }` | mutating. A conflicted pop keeps its stash; `oid`, when given, must still be that entry's. |
| `git.stashDrop` | `{ index, oid?, confirm? = false }` | `{ oid }` | destructive, needs `confirm`. |
| `git.log` | `{ ref?, path?, skip? = 0, limit? = 50 }` | `{ commits: { oid, short, parents, author, email, date, subject }[], more }` | `ref` (HEAD by default), newest first; `path` keeps the commits that changed it, following renames; `limit` at most 500. |
| `git.show` | `{ commit }` | `{ …commit, body, files: Change[], outside }` | The files it changed under the folder against its first parent (`outside` counts the rest). |

#### 4.15.1 How git runs
- **Version**: git 2.24 or later (`--end-of-options`); an older one answers every command with a `GitFailed` that says so.
- **Process**: the `git` binary with an argument vector, never a shell, without the daemon's `GIT_DIR`, `GIT_WORK_TREE`, `GIT_INDEX_FILE` or injected `GIT_CONFIG_PARAMETERS`/`GIT_CONFIG_KEY_*` (the user's config files stay); its own process group with no terminal, stdin closed (or the patch `git apply` reads), `GIT_TERMINAL_PROMPT=0` and no askpass (`GIT_ASKPASS`, `SSH_ASKPASS` empty, `SSH_ASKPASS_REQUIRE=never`, `GCM_INTERACTIVE=never`), so a credential git cannot get from the user's helper or SSH agent fails at once (`auth`); the editors are `true`. Credentials stay the user's git's: the daemon never stores them, and redacts `scheme://user:token@` from every message, event and remote URL it answers.
- **Writes** run the repository's hooks and configuration as the user's git does. **Reads** (`status`, `diff`, `log`, `show`, `branches`, `stashList`) run with `--no-pager`, `core.fsmonitor=false`, `core.hooksPath=/dev/null`, `GIT_OPTIONAL_LOCKS=0`, `--no-ext-diff --no-textconv` where they diff, and a 30 s timeout: no hook, fsmonitor, pager, external diff driver or textconv runs; `git status` runs the repository's clean and process filters (git-lfs), as the terminal does, and a filter slower than the timeout is named in the message.
- **Names**: paths stay inside the workspace folder and outside the repository's git directories: any `.git` folder (in any case, with the code points macOS ignores, `git~1`) and, by real path, the repository's own and common git directory (a separate git dir, a linked worktree's, the one a submodule's lives under), through symbolic links too; a name starting with `-` is a file's; a branch must pass `git check-ref-format --branch` and holds no space, control character or `@{`; a remote must be one of the repository's; no user-supplied name may start with `-`, and each follows `--` or `--end-of-options`; messages hold no control character but tab and line ends. A refused name is `InvalidParams`.
- **One at a time**: one write runs at a time; while it runs every other write fails `busy`, naming it, and `git.running` (§6) tells every page. Progress arrives as `git.progress` events; `git.cancel` sends its process group SIGTERM (git removes its locks), SIGKILL after 3 s. After a cancel, the `.merge_file_*` temporaries that appeared during the write are removed; a lock file that appeared is removed only when its git had to be killed and no other git process runs, else the answer names it for the user to delete. Stopping the daemon cancels the write under way the same way before the notebooks close.
- **Open notebooks**: a command that rewrites the working tree (pull, switch, stash, apply, pop, abort, continue) holds every open notebook's autosave while git runs; edits not on disk stay in the sessions, so git sees the files as they were last written and refuses an overwrite of a saved change as the terminal's git does (a stash first saves them, as an IDE does, so the stash takes what the page shows; one whose file also changed on disk refuses with `unsaved`). After it, each open notebook's file is merged into its session by cell, the merge of an external edit (07-file-format §5), with `files.mergeExternalChanges` on or off: the cells git changed change in place, a cell also edited in the session is held in conflict with the session's text (`notebook.conflict`, autosave suspended, a recovery copy), and the watch's own event for the same change merges nothing again. A file gone closes its notebook unless it holds edits; conflict markers keep its state (`unreadable`). Nothing typed before or while git runs is dropped.
- **Confirm**: a command that can lose work takes `confirm`; without it, it fails `GitFailed` with `reason: "confirm"` and says what would be lost. The page asks in a dialog whose button alone can say yes (a one-time token: no key binding, palette entry or URL carries one, and key bindings lose every yes-like argument), the CLI takes `--yes` (on a terminal it asks y/N with that message), an MCP agent passes `confirm: true`.

#### 4.15.2 One hunk or one cell
- **Naming the change**: exactly one of `hunk`, its index (from 0) in `git.diff`'s `text.hunks`; `lines: { before?: { from, to }, after?: { from, to } }`, the removed lines whose old numbers and the added lines whose new numbers fall in the spans (from 1, both ends included; a diff editor's chunk); `cell`, a notebook cell's id, its row's whole change (source, type, meta, its place when it moved, its saved run; the header's changes stay with whole-file staging). A notebook that parses on both sides is taken by cell only; one that does not (`notebookUnreadable`), and every other text file, by hunk or lines. Anything else is `InvalidParams`; a cell with no change there `CellNotFound`.
- **What is read**: `git.stageChange` and `git.discardChange` take the change from the working tree's diff (the index against the working tree, an open notebook's unsaved state included), `git.unstageChange` from the staged one (HEAD against the index). With `digest` (from that diff), a side that changed since refuses with `GitFailed { reason: "stale" }` and nothing is written.
- **What is written**: the side the change goes onto is rebuilt with that change alone (a hunk's lines; for a cell, the other side's cell put in place after the cells it follows there, or taken out, the file's other cells, header and saved runs as that side has them, written as the app writes a notebook), and git applies the whole of that side against the rebuilt one as a patch: `git apply --cached` for a stage, `--cached --reverse` for an unstage, `git apply --reverse` on the working tree for a discard. The patch carries every line of the side it changes, so git refuses it (again `stale`) if that side moved on meanwhile. A stage never writes the working tree. Line ends and a missing final newline are kept byte for byte; a file git converts CRLF for is staged as git would add it, and discarded whole only. A new file is staged line by line (its first change adds it to the index), an unstage that takes everything back leaves it untracked, and a deleted file's change stages its deletion; a discard of a new file's only change deletes it.
- **Whole files only**: a conflicted file, a binary or oversized one, a submodule and a symbolic link (`GitFailed`, its message naming the whole-file command).

#### 4.15.3 The notebook text driver
`git diff`, `git log -p` and `git show` print a `.jsnb` file as JSON unless the repository maps it to a text driver. While `git.textconv` and `git.enabled` are on and the workspace folder is in a repository, the daemon keeps the driver installed: at its start (after it listens, never delaying or failing it) and whenever either setting turns on; when one turns off, and at a start with it off, it takes back what it wrote. It writes only what stays on this machine and never shows as a change: `diff.nimbo.textconv` and `diff.nimbo.xfuncname` in the repository's own config, and the line `*.jsnb diff=nimbo` in the repository's `info/attributes` (`git rev-parse --git-path info/attributes`, shared by linked worktrees), the person's other lines there kept, and the file removed only when nothing else is left in it. Each person's nimbo installs it for their own clone; nothing is committed. A failure is logged once at debug level.

The command is the running nimbo's own, whatever is on PATH: the Node running the daemon and the CLI entry that started it (the CLI passes its `dist/main.js` to what it starts as `NIMBO_CLI_ENTRY`), each word quoted for git's shell, then `textconv`; from a release, `<version>/node/bin/node <version>/app/dist/main.js textconv`. It is checked to run (its `textconv` of a file that is no notebook exits 0) before it is written; with no entry, or one that does not run, nothing is installed. It is wrapped as `sh -c '<node> <entry> textconv "$1" 2>/dev/null || cat "$1"' nimbo`, so once that nimbo is gone from the disk git still diffs a notebook, as the file itself. A start whose command differs from the stored one (nimbo moved or was upgraded) rewrites it. A daemon started without the CLI (an MCP server an agent runs from its own entry) has no entry and installs nothing.

git runs it on each notebook blob it shows: every cell as a `# %% <type> <id> · <title>` line followed by its source as it is, its saved run as one `# saved run: <status>, <n> outputs` line, cells apart by a blank line; no JSON quoting, meta, timestamps or output values. `diff.nimbo.xfuncname` (`^# %% .*$`) makes each hunk header name its cell. A file it cannot read as a notebook prints unchanged and exits 0, so a broken notebook never breaks `git diff`. It reads the file and prints, with no daemon. The daemon's own reads pass `--no-textconv` and never use it.

CLI: `nimbo git <verb>` for each command (`stash-list`, `branch-create`, `stage-change`, `textconv-status`, …), `--yes` setting `confirm`, and the `nimbo diff` and `nimbo textconv` shortcuts (§8); log, branches, stash list, pull, sync and show print as git does, `--json` the output. MCP: `git_<verb>` (`git_stashPop`); each tool's description says what it does, then what it changes, read-only tools carry `readOnlyHint`.

### 4.16 sql
The daemon's DuckDB binding, which `cell.outputQuery { mode: "sql" }` runs on (11-query §3); the page's SQL runs on DuckDB-WASM and needs none of it. A release does not ship the binding: it is installed on demand into `<data>/duckdb/<version>/` (`<data>` is `$XDG_DATA_HOME/nimbo`, else `~/.local/share/nimbo`), outside any app version, so an upgrade keeps it. A checkout loads query-sql's own dev dependency. Without it, an SQL output query fails `SqlEngineMissing { version, folder }`, whose message names `nimbo sql install`.

| Command | Input | Output | Notes |
|---|---|---|---|
| `sql.status` | `{}` | `{ installed, version, source: dependency \| installed \| missing, folder }` | `version`: the pinned `@duckdb/node-api`. |
| `sql.install` | `{}` | as `sql.status` | mutating, streaming, idempotent. Downloads `@duckdb/node-api`, `@duckdb/node-bindings` and this platform's native package from the npm registry (`NIMBO_NPM_REGISTRY` overrides it), each checked against the sha512 integrity pinned from the lockfile, unpacked beside the folder and renamed into place; progress as `sql.progress`. Does nothing when installed. Failures: `SqlInstallFailed { package, reason }` (nothing changed; a registry silent for 30 s fails), `SqlPlatformUnsupported { platform }`, `InstallBusy` while another install holds the data folder's lock. One install at a time, across daemons too. |

CLI: `nimbo sql status`, `nimbo sql install`. MCP: `sql_status`, `sql_install`. The page's Settings show, under Query, an Install row while the binding is missing.

### 4.17 node
The Node the kernels run on (04-kernel §2): the `kernel.nodePath` setting when it is set; else the newest installed Node that the workspace root's `.nvmrc` (else `.node-version`) matches, when the kernels can run on it (26 or later); else the daemon's own. The file is read as nvm reads it: its first line that is neither blank nor a `#` comment, `v22.3.0`, `22.3`, `22`, `lts/*` (the newest LTS line installed), `lts/<name>` (by the names Node gave its lines, nvm's `alias/lts/` and the distribution index once read), `node` or `stable`; anything else matches nothing. A version that is not installed, or too old, leaves the kernels on the daemon's Node and is reported (`workspace.info`'s `nodeWanted`, `node.list`'s `wanted`), never blocking. The files are read again every 2 s (a missing version looked for again every 20 s) and the setting as it changes; a change emits `node.changed` and the next kernel to start takes it, while a running kernel keeps its Node until it restarts. The root `package.json`'s `engines.node` is reported, never followed.

**Discovery**, without a shell or a profile: the version folders of nvm (`$NVM_DIR`, else `~/.nvm` and `$XDG_CONFIG_HOME/nvm`), fnm (`$FNM_DIR`, else its default places), volta (`$VOLTA_HOME`, `~/.volta`), asdf (`$ASDF_DATA_DIR`, `~/.asdf`), mise (`$MISE_DATA_DIR`, `$XDG_DATA_HOME/mise`), n (`$N_PREFIX`, `/usr/local`) and Homebrew's Cellar (`node`, `node@NN`, under `$HOMEBREW_PREFIX`, `/opt/homebrew`, `/usr/local`, `/home/linuxbrew/.linuxbrew`), each folder of `PATH` (the managers' shims left out), and the daemon's own Node; on Windows nvm-windows (`$NVM_HOME`, `%APPDATA%\nvm`) and `%ProgramFiles%\nodejs`. A candidate counts only when it is a regular executable file; files reached through links are one entry with every source. A version comes from the folder name when the layout gives one; otherwise the binary is asked (`--version`, 3 s at most, no shell). Kept 5 s.

**Install**: nvm when `nvm.sh` is found (`$NVM_DIR`, `~/.nvm`, `$XDG_CONFIG_HOME/nvm`, Homebrew's `opt/nvm`), as `bash --noprofile --norc -c '. nvm.sh --no-use && nvm install "$1"' <version>` (else zsh, else sh); else fnm (`fnm install`), mise (`mise install node@<version>`) or asdf (`asdf install nodejs <version>`, `latest:<major>` for a partial one) when it is the only one found; volta is left out (its install changes the user's default). The version is checked against one to three numbers (`22`, `22.3`, `v22.3.0`) and passed as an argument, never written into a script. The manager runs in the home folder, in its own process group, with a minimal environment (home, `PATH`, the locale, the temporary folder, the proxy and certificate variables, its own folders, the mirror), never the npm configuration; 10 minutes at most (startServer's `installTimeoutMs`). No manager: `NodeManagerMissing { reason, page }` (nvm's install page); nimbo never downloads Node itself.

**Versions on offer** come from the distribution's `index.json` at `NVM_NODEJS_ORG_MIRROR`, else `FNM_NODE_DIST_MIRROR`, `N_NODE_MIRROR`, the npm configuration's `disturl`, else `https://nodejs.org/dist`; reached as `packages.search` reaches the registry (the configuration's proxy and certificates, `.yarnrc.yml`'s in a yarn workspace, §4.6) but never with a credential, 10 s and 4 MiB at most, no redirect; read as untrusted data (only semantic versions, LTS names of letters, dates of digits). A custom mirror is passed on to the manager.

| Command | Input | Output | Notes |
|---|---|---|---|
| `node.list` | `{}` | `{ nodes: { version, path, sources, usable, reason? }[], current: { version, path, from }, wanted: NodeWanted \| null, engines, minimum, installer, missing? }` | Newest first. `sources`: `daemon`, `nvm`, `fnm`, `volta`, `asdf`, `mise`, `n`, `homebrew`, `path`, `nvm-windows`, `program-files`. `reason`: `needs Node 26+`. `current.from`: `setting`, `.nvmrc`, `.node-version` or `daemon`; `current.version` is what its binary answers. `NodeWanted`: `{ file, spec, version, path, usable }`, `version` and `path` null when nothing installed matches. `installer`: the manager `node.install` runs, null with `missing` (`nvm not found`, or several managers and no nvm). |
| `node.use` | `{ path? , version?, reset? }` | `{ current }` | mutating, idempotent. One of them: `path` a Node binary (relative to the workspace), `version` the newest usable installed match (as `.nvmrc` reads it), `reset` removes the workspace's `kernel.nodePath`. A Node too old is `NodeUnusable { path, version, minimum }`, none found `NodeNotFound { version \| path }`. Choosing the Node the files or the daemon give anyway removes the setting instead of pinning a path. Running kernels keep their Node until `kernel.restart`; the page's picker restarts its notebook's kernel. |
| `node.pin` | `{ version? }` | `{ path: ".nvmrc", text }` | mutating, idempotent. Writes `.nvmrc` with the version the kernels' Node answers (or `version`); something at `.nvmrc` that is not a regular file (a link, a folder) is `NodePinRefused`. |
| `node.versions` | `{}` | `{ mirror, versions: { version, lts, date, usable }[] }` | The newest release of the newest line and of each LTS line released within a year of the index's newest; `NodeVersionsFailed { mirror, reason }` as `PackageSearchFailed`'s reasons. |
| `node.install` | `{ version }` | `{ manager, version, path }` | mutating, streaming (`node.progress`, `node.done`). One at a time (`NodeInstallBusy`). Failures after `node.done { ok: false }`: `NodeNotInstalled { version, manager, exitCode, output, reason?, remedy? }` (the manager's decisive line and what to do: no such version, the mirror unreachable, its certificate, the proxy, a corrupt download), `NodeInstallCancelled`, `NodeInstallTimedOut`, `DaemonStopping`. `path` null when the version cannot be found afterwards. Never automatic. |
| `node.cancel` | `{}` | `{ cancelled: string \| null }` | mutating. Kills the install's process group; it fails `NodeInstallCancelled`. |

CLI: `nimbo node <verb>`, and the `nimbo node install <version>` shortcut with the manager's lines on stderr (§8). MCP: `node_list`, `node_use`, `node_pin`, `node_versions`, `node_install`, `node_cancel`. The page: the kernel button of the notebook's toolbar (and the status bar's Node) opens the picker: the Nodes newest first, the current one checked, tagged by source and by the file that asks for it, too old ones dimmed with the reason; a version the file asks for and nothing matches on top with Install; then Install Node… (the versions on offer and a typed one; nvm's install page when no manager is found), Use .nvmrc (with a setting and a file) and Write .nvmrc. The toolbar shows a missing version beside the Node; an install's progress and Cancel are the installing banner's.

### 4.18 app and update
What runs, and the app's own update, as VS Code's Help > About, Check for Updates, Download Update and Restart to Update. The engine is `packages/install` (the one `nimbo upgrade` runs, §8), whose `readRelease` is the only place a release is accepted: the releases' `manifest.json` and its signature `manifest.json.sig` from the administrator's mirror (below), else `NIMBO_INSTALL_BASE` in the daemon's own environment, else the build's releases URL (never a setting); the signature verified against the keys the build trusts (`productSigningKeys`, 02 §10.1; nothing else can name a key or skip the check) before the manifest is even parsed; the manifest's name and version checked, and a latest release older than the running version refused; the tarball checked against the signed manifest's size and SHA-256 before anything is unpacked, unpacked only into `<data>/versions/<version>`, the launcher pointed at it, under the data folder's lock, which an update does not wait for (`InstallBusy`). A build that trusts no key (a checkout, a build made with `--keys none`) verifies no signature and says so (`signing`). Only the installer's installs update in place; a checkout, Homebrew's and a tarball unpacked by hand are not applicable, with the command that updates them.

The fetches go through the proxy the environment names, as curl reads it (`HTTPS_PROXY`, else `HTTP_PROXY` for http, in either case, skipped for a host `NO_PROXY` names), trusting Node's roots, the operating system's trust store and the file `NODE_EXTRA_CA_CERTS` names, so a proxy that inspects TLS works once its authority is trusted there; a few redirects are followed, to https only. A fetch a proxy or a certificate stops says so and what to set (`ReleaseUnavailable`: the certificate not trusted, with `NODE_EXTRA_CA_CERTS`; the proxy refusing the tunnel, 407 with its credentials; the proxy unreachable; the address not resolved).

**The administrator's switch.** A JSON file only an administrator can write, `/etc/nimbo/policy.json` on Linux and `/Library/Application Support/nimbo/policy.json` on macOS, holding `{ "updates": false }`, turns every update off for every user of the machine, whatever `update.mode` says: the state is `disabled` ("Updates are turned off by your administrator (<file>)."), nothing is fetched, and `update.check`, `update.install`, `update.restart` and `nimbo upgrade` fail with `UpdatesTurnedOff { by, what, todo }`. `"releases": "<http(s) URL>"` in the same file names a mirror in the releases' layout, read in place of `NIMBO_INSTALL_BASE` and the build's URL; its releases must still be signed by a key the build trusts. A file that is not that shape, or cannot be read, turns updates off. `NIMBO_UPDATES=off` in the environment turns them off too (for an image or a service account; a user can unset it, so the file is the switch a user cannot override). The file is read at every check; `nimbo doctor`'s `updates` line says which applies.

The daemon checks once 10 s after it starts (never delaying the start) and then once a day while it runs, under `update.mode`: `off` never checks, `notify` checks and says what it found, `auto` (the default, as VS Code's) also downloads and installs it in the background, then waits for a restart. A check reads `manifest.json` and its signature and nothing else, carrying nothing about the user, the workspace or a notebook. A background check or install that fails on the network (offline) is logged and leaves the state as it was; one asked for fails with its reason. A release refused (its signature missing, unreadable, by a key the build does not trust or not matching; its manifest for another product or version; older than the running version; its tarball not the one the signed manifest pins) is never quiet, found in the background or asked for: it is logged and the state is `failed` with `refused: true` and the refusal, since it means the release host may be compromised, and the page says it once. A ready update stays `ready` while a later check runs (no `checking`); only a newer release found replaces it. The state is the daemon's, the same in every tab and across reloads; each change is one `update.state` event. A newer version found already installed (another daemon installed it, or `nimbo upgrade`) is `ready` at once. A daemon started by Restart to Update removes the versions nothing runs from once the old version's daemon has gone (a minute at most), as `nimbo upgrade` does.

| State | Fields | |
|---|---|---|
| `idle` | | nothing newer known |
| `checking` | | |
| `available` | `version, date?, notes?, signedBy?` | `notes`: the release's notes page, when the manifest names one; `signedBy`: the id of the key that signed its manifest, null when the build trusts no key |
| `downloading` | `version, date?, notes?, signedBy?, received, total` | bytes; events at most five a second |
| `installing` | `version, …` | checked, being unpacked and linked |
| `ready` | `version, …` | installed beside the running version, the launcher on it; waits for `update.restart` |
| `restarting` | `version, …` | the daemon is stopping to start again on `version` |
| `failed` | `reason, retry: check \| install \| restart, version?, refused?` | what trying again does; `refused`: the release was refused, not unreachable |
| `disabled` | `reason, by` | the administrator turned updates off (`by`: the file or `NIMBO_UPDATES`) |
| `notApplicable` | `install: source \| homebrew \| tarball \| installer, reason, command` | `command` updates it (`git pull && pnpm install && pnpm run build`, `brew upgrade nimbo`, the installer's line) |

| Command | Input | Output | Notes |
|---|---|---|---|
| `app.about` | `{}` | `{ product, version, commit, date, apiVersion, node: { daemon, kernels }, platform, os, install: { kind, location }, notices: { name, path }[], signing: { keys, summary } }` | `commit` and `date` are the release's ("" from a checkout); `location` the version's folder (a checkout's root); `signing` the ids of the keys the build trusts and that in words ("releases must be signed by key …", or "verifies nothing: this build trusts no signing key"); `notices` the `LICENSE`, `NOTICE` and `THIRD-PARTY-NOTICES.txt` there, which the page opens at `path` (`/ui/notices/<name>`, page credentials). |
| `update.status` | `{}` | `UpdateStatus { current, mode, update: UpdateState, checkedAt, behind: { root, version }[], updatedFrom?, signing: { keys, summary } }` | `behind`: once a newer version is installed, the other recent workspaces whose daemon still runs an older one (until they restart, as `nimbo upgrade` names them); `updatedFrom`: this daemon was started by Restart to Update from that version. |
| `update.check` | `{}` | as `update.status` | idempotent. A check now, whatever the mode (a `ready` update stays ready unless a newer one is found); `notApplicable` answers without fetching. Its failure is thrown (`InstallFailed`, a refusal among them, `ReleaseUnavailable`, `UpdatesTurnedOff`) after the state says it. |
| `update.install` | `{}` | as `update.status` | mutating, streaming, idempotent. Checks first when nothing is known; downloads, checks, unpacks and links the newer release (`ready`), or answers the status when there is none. Failures: `InstallFailed { what, todo, details }` (a refused release, a tarball that is not the one its manifest pins, an incomplete download, a full disk), `InstallBusy`, `UpdateUnavailable` (not applicable), `UpdatesTurnedOff`. |
| `update.restart` | `{ force = false }` | `{ version }` | destructive. Needs a `ready` (or a failed restart's) version whose files are there and whose CLI answers `--version`; `RunsInProgress { running: { notebook, cell }[] }` while cells run or wait unless `force`; `UpdateUnavailable` otherwise. Answers, then stops as `workspace.stop` does (notebooks saved, kernels, js-debug and the headless and debug browsers stopped, the listener closed, `server.json` removed) and starts the new version's daemon (`<data>/versions/<v>/node/bin/node` on its `app/node_modules/@jsnb/server/dist/main.js`, its UI, `NIMBO_CLI_ENTRY` its `app/dist/main.js`) on the same port with the same token, given in its environment (`NIMBO_DAEMON_TOKEN`, taken out of it before anything starts) and never on a command line, so open pages reconnect by themselves. The outputs on screen come along: each open notebook whose file does not save outputs leaves them in `.jsnb/update-outputs-<id>.json` (07 §7), and the next daemon gives each cell whose code in the file is still the code that ran its last run back as a saved run (`restored: true`, the cell `idle`; `nimbo outputs` says "saved: an earlier session's run"), redacted as a file is, the notebook file unchanged; the kernel starts afresh. If it does not listen, the launcher points back, and this version's daemon starts again on the same port with `update.status` `failed { retry: "restart", reason }`, with the outputs too. When another program took that port meanwhile, it waits up to 5 s for it, then takes another port, which open pages cannot find: the reason, the log and a foreground terminal give the new address. The daemon exits 5 once either took the workspace over, 1 with an `UpdateRestartFailed` line when neither did. `UpdatesTurnedOff` where the administrator turned updates off. |

CLI: `nimbo app about`, `nimbo update status|check|install|restart [--force]` (restart asks y/N on a terminal), and `nimbo upgrade` (§8), which runs without a daemon. MCP: `app_about`, `update_status`, `update_check`, `update_install`, `update_restart`; the server's instructions say to install or restart only when the user asks. The page: a dot on the activity bar's gear while an update is found, under way, ready or refused, and the gear's last item following the state (Check for Updates…, Download Update, Downloading… 42%, Installing…, Restart to Update, Update Refused, which checks again; none when updates are turned off or not applicable); one toast when a version is found (Download, Later) or ready (Restart to Update, Later), never again for that version, and one when a release is refused; an update's toast goes only by its own buttons or its close, never by an Escape meant for something else; Help > Check for Updates… and About, a dialog with the details above (the keys the build trusts or that it verifies nothing, the key that signed the update offered or installed, the version it was updated from, the administrator's switch), the same button and Copy; Restart to Update while cells run asks first. A page whose daemon came back on another version than the page's build reloads, once per version.

## 5. Types

```ts
type CellType = "server" | "client" | "markdown";
type ExecStatus = "idle" | "queued" | "running" | "ok" | "error" | "interrupted";

type Cell = {
  id: CellId; type: CellType; source: string; index: number;
  meta: {                                              // file key order: 07-file-format §2
    title?: string;                                       // the cell's own name (≤ 200 chars), shown before any derived one
    showBindings?: boolean; collapsed?: boolean;
    headingCollapsed?: boolean;                           // a markdown heading's section collapsed on the page
    outputsHidden?: boolean;
    outputView?: "auto" | "tree" | "grid" | "raw";
    outputQuery?: { mode: "filter" | "jsonpath" | "jq" | "sql"; query: string; at?: string };   // 11-query §4
    outputHeight?: "capped" | "fit";
    outputColumns?: { hidden?: string[]; order?: string[] };   // the grid's column layout, keys as strings
    manual?: boolean;                                     // never run by execution.autoRunDependents (04-kernel §4.1)
    lastEdit?: EditInfo;                               // server-owned
  };
  status: ExecStatus; stale: boolean;
  staleWhy?: string;                                   // a stale cell's reason: "edited since its last run", "count changed in cell 2"
  lastExecution: ExecutionSummary | null;              // id, status, startedAt, count, durationMs, hasError, defines, requestedBy
};

type EditInfo = {
  by: "user" | "agent" | "external";                   // §7.1's rule: ui, cli with no agent → user; mcp, cli with an agent → agent; file → external
  client: "ui" | "cli" | "mcp" | "file";               // §7.1
  agent?: string;                                      // the agent's name: the MCP client's, or the one the CLI declares
  at: string;
  review?: { previousSource: string; previousType: CellType; lines: { from: number; to: number }[] };
};

type NotebookSummary = {
  path: string;
  title: string;          // first markdown cell's first line, marks removed; "" if none
  text: string;           // the paragraph after it, marks removed, ≤ 280 chars
  intro: string;          // the same paragraph as written, ≤ 600 chars
  titleCell: number | null;
  cells: { type: CellType; name: string; line: string; lines: number;
           peek: string[];                             // code: first 4 lines; markdown: first prose line; ≤ 200 chars each
           lastEdit: EditSummary | null }[];
  routes: string[]; exports: string[]; packages: string[]; secrets: string[]; missing: string[];
  lastResult: { cell: number; at: string; kind: "value" | "page" | "html" | "text"; lines: string[] } | null;
};
type EditSummary = Omit<EditInfo, "review"> & { unreviewed: boolean; lines: { from: number; to: number }[] };

type Execution = {
  id: ExecutionId; cell: CellId; status: ExecStatus;
  startedAt: string; endedAt?: string; durationMs?: number; timedOut?: boolean;
  paused?: DebugPause;                                 // a wait that answered because the kernel is paused in the debugger (§4.9); `timedOut` is true with it
  count?: number;                                      // Jupyter's execution count: the nth run to start since the kernel started (from 1 after a restart); none for a run that never started, a markdown cell's or a saved one
  outputs: Output[]; error?: ErrorInfo;
  stoppedBy?: CellId;                                  // notebook.run's stopOnError
  requestedBy?: { client: "ui" | "cli" | "mcp" | "file"; agent?: string };   // who asked (§7.1); an auto-run dependent's is that of the run that started it; saved with the run (07-file-format §2). Who it is follows the rule of EditInfo.by (§7.1)
  autoRun?: { cell: CellId; execution: ExecutionId };   // started by execution.autoRunDependents after that run (04-kernel §4.1)
  restored?: true;                                     // read from the file's saved outputs (07-file-format §2) or carried over Restart to Update (07 §7), not run by this kernel
};

type AutoRunReport = {                                 // cell.run's autoRun (§4.3.1)
  executions: Execution[]; pending: CellId[];
  skipped: { cell: CellId; reason: "manual" | "notRun" | "cycle" | "noPage" | "upstream" | "edited" | "ran" | "deleted" | "stopped"; by?: CellId }[];
};

type Output =
  | { kind: "stream"; stream: "stdout" | "stderr"; text: string }
  | { kind: "value"; json: unknown; repr: string; truncated: boolean }   // last expression
  | { kind: "display"; mime: string; data: string }
  | { kind: "dom"; html: string; text: string }                          // client cell container
  | { kind: "event"; name: string; data: unknown; at: string }           // route()/on() activity
  | { kind: "error"; error: ErrorInfo; when?: "run" | "during" | "after" }; // a callback's (handler, timer), during or after its run; "run": the run's own error as a host shows it

type ErrorInfo = { name: string; message: string; frames: Frame[]; raw: string; data?: Record<string, unknown> };
type Frame = { cell?: CellId; line: number; col: number; fn?: string; file?: string };
type NotebookState = { path: string; cells: Cell[]; kernel: KernelStatus; realm: RealmStatus; savedAt: string | null; dirty: boolean; conflict?: { cells: CellId[] }; recovered?: string; debug?: DebugState;   // §4.9
  autoRun?: { running: CellId | null; pending: CellId[] } };   // the cascade under way, waiting cells in run order (04-kernel §4.1)
type Binding = { name: string; kind: "const" | "let" | "var" | "function" | "class" | "import"; preview: string; definedBy: CellId; exported: boolean };
type BindingValue = Binding & { json: unknown; repr: string; truncated: boolean };
type Route = { spec: string; method: string; path: string; url: string; cell: CellId; registeredAt: string; hits: number };   // 04-kernel §8
```

**Review.** An agent's code change (`cell.add`, `cell.update` with `source` or `type`, any connection but `ui`) keeps in `review` the code from before the first unreviewed agent edit; `lines` are the 1-based lines of `source` differing from it (LCS line diff; a pure deletion marks the line after the gap). The review ends on the user's code change, `cell.markReviewed`, `cell.revert`, or an agent change restoring the previous code; meta-only changes leave it. The file stores `review` without `lines`.

Limits: `value.json` is capped at 256 KB (`truncated: true`); stream output at 1 MB per execution, then a final note.

## 6. Events

Envelope: `{ notebook, seq, ts, type, data }`; workspace-level events carry `notebook: ""`.

| Type | Data | When |
|---|---|---|
| `notebook.opened` / `notebook.closed` / `notebook.saved` | `{ path }` / `{ path }` / `{ savedAt }` | |
| `notebook.moved` | `{ path, to }` | an open notebook's file moved (`notebook.rename`, or a move outside nimbo the daemon followed, 07-file-format §5); last event under `path`: each subscriber of `path` now receives `to`, whose `seq` never steps back below `path`'s |
| `notebook.saveFailed` | `{ path, error: { code, message } }` | a write failed; state kept, retried (07-file-format §5) |
| `notebook.conflict` | `{ path, cells? }` | the file changed on disk and the session too: autosave suspended until reload or forced save; `cells` both sides changed, when an external edit's merge found them (07-file-format §5) |
| `notebook.conflictEnded` | `{ path }` | the conflict is over: resolved (reload, forced save) or ended by itself once the file stopped differing from the held cells; `notebook.get`'s `conflict` goes with it |
| `notebook.reconciled` | `{ path, outcome, changed, added, removed, kept, error? }` | an edit of the open notebook's file made outside nimbo: `merged` into the session (the cells it changed, added, removed; `kept`: unsaved edits stay on top and a save follows), `conflict` (its cells in `changed`; `notebook.conflict` too), or `unreadable` (the file does not parse, `error`; the session keeps its cells) |
| `cell.added` / `cell.updated` | `{ cell: Cell }` | `updated`: source, type, meta or review changed |
| `cell.moved` | `{ order: CellId[] }` | |
| `cell.deleted` | `{ cell: CellId }` | |
| `cell.status` | `{ cell, execution, status, count? }` | every transition; `count` once the run started |
| `cell.output` | `{ cell, execution, output: Output }` | as produced |
| `cells.stale` | `{ cells: CellId[] }` | the full stale list, when it changed |
| `cells.autoRun` | `{ running: CellId \| null, added: CellId[], removed: CellId[] }` | `execution.autoRunDependents`: a change of `NotebookState.autoRun`, at most one per step; `running` null and nothing waiting once done (04-kernel §4.1) |
| `cell.diagnostics` | `{ cell, diagnostics: Diagnostic[] }` | a warm notebook's cell got new diagnostics |
| `routes.changed` | `{ routes: Route[] }` | a route registered, replaced, disposed or hit |
| `bridge.activity` | `{ at }` | push events were emitted, delivered or dropped since the last one; at most one a second (`bridge.events` has new counts) |
| `kernel.status` / `realm.status` | `KernelStatus` / `RealmStatus` | |
| `debug.paused` | `DebugPause` | a realm (`realm`) paused under the debugger (§4.9) |
| `debug.resumed` | `{ realm, state: "running" \| "off", notice? }` | `realm` not paused any more; `running` also when the debugger attaches to it, `off` when it left; `notice` when js-debug died (the kernel or the page resumed) |
| `debug.breakpoints` | `{ breakpoints: Breakpoint[] }` | the list or a breakpoint's line or `verified` changed |
| `packages.progress` | `{ names, line, action }` | manager output; `action` `add` or `remove` (workspace-level) |
| `packages.done` | `{ names, ok, error?, errorName?, action }` | (workspace-level) |
| `sql.progress` | `{ step: download \| verify \| unpack \| ready, package, index, count }` | a step of `sql.install` (workspace-level) |
| `node.progress` | `{ version, manager, line }` | a line of `node.install`'s manager, redacted; a download's percentages at most four a second (workspace-level) |
| `node.done` | `{ version, manager, ok, error?, errorName? }` | (workspace-level) |
| `node.changed` | `{ from, path }` | the Node the next kernel starts on changed: the setting, `.nvmrc`, `.node-version`, an install (workspace-level) |
| `settings.changed` | `{ key, value, source, user?, workspace? }` | `settings.set` or a hand edit (workspace-level) |
| `keybindings.changed` | `{ user: Rule[], workspace: Rule[] }` | either keybindings file's rules changed: `keybindings.set`, `reset`, `writeFile` or a hand edit (workspace-level) |
| `git.changed` | `{ branch, counts }` | the repository's status may have changed: a git command of the daemon's, a notebook save, or the git directory's `index`, `HEAD`, `ORIG_HEAD` or `MERGE_HEAD` changing (workspace-level) |
| `git.progress` | `{ operation, line }` | a line of git's progress during a fetch, pull, push, publish or sync, redacted, at most ten a second (workspace-level) |
| `git.running` | `{ operation }` | a git write has run for a moment (`operation` its name), or ended (`null`); whoever started it (workspace-level) |
| `update.state` | `UpdateStatus` (as `update.status`) | the app's update moved: a check, the download's progress, the install, a restart, a failure (workspace-level, §4.18) |
| `notebooks.changed` | `{ notebooks }` (as `workspace.info`) | a create, first open, close, delete, rename, followed move or `examples.copy` changed the list, before the command answers; or a notebook file created, deleted, renamed or changed outside nimbo (the workspace watch, 07-file-format §5) (workspace-level) |

The UI store is a pure reducer over these events plus `notebook.get`.

## 7. Transport

### 7.1 Discovery and auth
- **server.json**: `<workspace>/.jsnb/server.json` (0600) `{ pid, port, token, startedAt, version, root }`, `root` the real path; `.jsnb/` is git-ignored on creation. A client ignores a daemon whose `root` is another folder; a daemon whose `root` vanished stops itself within seconds. It must stay in hidden `.jsnb/`, outside anything `/npm/` serves.
- **Network**: `127.0.0.1` only; a `Host` other than `127.0.0.1:<port>`/`localhost:<port>` or a foreign `Origin` gets a bare 403 (HTTP and upgrade); no CORS headers.
- **Token**: `Authorization: Bearer <token>` on HTTP, `?token=` on the upgrade. `nimbo open` opens `/ui/<name>?token=…`; the token stays in the page's address, where the page reads it for the socket's upgrade. Bad token: 401, or the socket is accepted then closed 4401 (a refused upgrade would look like a drop).
- **Page cookie**: the first `/ui/<name>?token=` load sets `nimbo-<port>=<page key>; HttpOnly; SameSite=Strict` for `Path=/ui/` and `Path=/npm/` (32 random bytes per start, never the token, never stored). `/ui/` and `/npm/` take bearer or cookie (cookie-only requests need `Sec-Fetch-Site: same-origin|none`); `/outputs/` and `/schema/settings.json` bearer only; `/rpc` never the cookie.
- **`/npm/`** (04-kernel §8.1): module source (`.vue` components included) of the workspace and linked packages, and packages Node resolves from it, with their asset files (WASM, styles, images, fonts; a linked package's assets only); never a hidden file or folder of the workspace or below a package's real folder (pnpm's `.pnpm` packages are served as themselves), never workspace data files; `/npm/_/<key>/…` only for recorded keys that still resolve; the cache is never read through a link. Cookies are per host, not port, so other local servers receive the page key under `/ui/` and `/npm/`.
- **Client declaration**: `?client=ui|cli|mcp|file&agent=<name>` on the upgrade, `X-Jsnb-Client`/`X-Jsnb-Agent` on HTTP; stamps `meta.lastEdit` and `requestedBy`. Undeclared counts as `cli`; `file` is what the daemon stamps on an edit it merged from disk. The agent's name is made one line (control and format characters become spaces), trimmed and cut to 64 characters; an empty one is none. Who that is, for edits and runs alike: `ui` is the user; `mcp` is an agent, named or not; `cli` is an agent only when it names one, else the person at a terminal, the user; `file` is external. An agent's edit waits for review; the user's does not. A stamp keeps the rule it was made under: one stored as an agent's stays reviewable.
- **User routes** `/n/<notebook-name>/…` (04-kernel §8) are unauthenticated by design. The daemon strips its credentials from what it forwards (the `nimbo-<port>` cookie and the token anywhere, raw or escaped) and drops CORS, hop-by-hop and `nimbo-<port>` cookies from answers. No notebook or kernel: 404; no answer in 30 s: 504; kernel failure: 502.

### 7.2 JSON-RPC 2.0 over WebSocket
- Endpoint `ws://127.0.0.1:<port>/rpc`.
- Request `{ "jsonrpc": "2.0", "id": 7, "method": "cell.run", "params": { ... } }`; response `{ "jsonrpc": "2.0", "id": 7, "result": { ... } }` or `{ "id": 7, "error": { "code", "message", "data" } }`.
- Events are notifications: `{ "jsonrpc": "2.0", "method": "event", "params": <Envelope> }`.
- Bidirectional: the server sends requests to an attached page (`realm.execute`, …), which answers normally.
- Calls may be concurrent on one socket (`id` matches them); runs are still queued per notebook.
- A call without `id` is a notification: carried out, nothing sent back (HTTP `204`), failures only logged. A batch (array) is `-32600`.

### 7.3 HTTP for one-shot calls
`POST /rpc` with the same JSON-RPC body, one call per request, same auth, no events. The CLI uses it for single commands and a WebSocket only for `--follow`.

### 7.4 Error codes
| Code | Name | `data` |
|---|---|---|
| -32700 / -32600 / -32601 / -32603 | parse / invalid request / method not found / internal | |
| -32602 | `INVALID_PARAMS` | Zod issues |
| 1001 | `NOTEBOOK_NOT_FOUND` | `{ path, closed? }` (`closed`: exists but not open) |
| 1002 | `CELL_NOT_FOUND` | `{ cell }` |
| 1003 | `KERNEL_DEAD` | `{ exitCode?, signal? }` |
| 1004 | `REALM_NOT_ATTACHED` | `{ notebook, headless? }`: `headless` says why the headless realm could not take the notebook; without it the setting is off |
| 1005 | `NOTEBOOK_EXISTS` | `{ path }` |
| 1006 | `UNAUTHORIZED` | |
| 1007 | `NOTEBOOK_CONFLICT` | `{ path }` |
| 1008 | `CONFLICT` | `{ id }` |
| 1009 | `NOT_AVAILABLE` | `{ feature, reason? }`: the debugger without js-debug, a snapshot image while a tab holds the realm (`reason` names the fix) |
| 1010 | `INTERRUPT_REFUSED` | `{ context: "Immediate" \| "Timeout" \| "TickObject" \| "AsyncResource" \| "Promise", cell? }` (04-kernel §6) |
| 1011 | `REALM_ATTACHED` | `{ notebook }` |
| 1012 | `NOTEBOOK_OPEN` | `{ path }` |
| 1013 | `GitFailed` | `{ command, code, message, reason? }`: git refused or failed (its own decisive lines: a hook's output, "nothing to commit", with what to do), or no repository (`command: "repository"`); `reason` is one of `busy`, `cancelled`, `confirm`, `auth`, `network`, `noUpstream`, `noRemote`, `rejected`, `diverged`, `localChanges`, `unmerged`, `unsaved`, `stale` (a diff read before its file changed, §4.15.2), `detached`, `exists` |
| 1014 | `NOT_PAUSED` | `{ command }`: a step, resume or read of the stack, a scope or variables while the realm it acts on (the latest paused, or the one `realm` names) is not paused |
| 1015 | `PAGE_TIMEOUT` | `{ notebook, request, timeoutMs }`: the attached page did not answer the daemon's request (`cell.snapshot`'s `realm.snapshot`, 10 s when a tab draws an image, or its image in the headless page) in time |
| 2001 | `BRIDGE_CALL_FAILED` | `{ error: ErrorInfo }`: the function threw or is not a current export (`ExportNotRun`, `KernelRestarted`, `NotExported`; 05 §4, §7) |

A named `JsnbError` without its own code (`OutputQueryFailed`, `Packages*`, `DaemonStopping`, `Notebook*` path errors, `Folder*`, `RenameRefused`, …) is `-32603` with `data: { name, data }`. Anything else thrown is a daemon bug: `-32603`, stack in `.jsnb/logs/daemon.log`.

A cell that throws is **not** a JSON-RPC error: `cell.run` succeeds with `status: "error"`. A server function throwing under `bridge.call` is a call failure, since the caller is the page's stub.

### 7.5 Full-value download
`GET /outputs/<execution>/<index>.json` (bearer only, same `Host` rules) streams one `value` output in full, regardless of `outputs.maxValueBytes`, while the daemon retains it; a value never cut is served from its own `json` even with retention off. Not retained: 404 with the JSON-RPC error body of `INVALID_PARAMS` naming `execution` or `index`. The page feeds it to DuckDB for SQL and to exports of truncated values; `nimbo outputs --full` uses it. Nothing else bypasses the 256 KB cap. A caller leaving mid-stream is logged at debug.

### 7.6 The typed client (`@jsnb/client`)
Used by the CLI, the MCP server and the UI.

- **Calls**: `client.<domain>.<verb>(input, { signal })` for non-internal commands, `client.call(descriptor, input)` for any. Results parsed with the output schema; an aborted signal is `CallAborted` (nothing cancelled on the daemon). `openingClosed` opens a closed notebook and retries (§4).
- **Repeatable**: tagged `idempotent`, or neither `mutating`, `destructive` nor `internal`.
- **HTTP retries**: a refused connection is retried for any command, other network failures only for repeatable calls (else `ConnectionDropped`); backoff 100 ms doubling to 2 s, five attempts, then `DaemonUnreachable`. JSON-RPC errors and 401 are never retried.
- **WebSocket**: `connecting` → `live` → `reconnecting` → … → `closed`; reconnect backoff 250 ms to 5 s, unlimited by default. Calls wait while not live; at a drop, repeatable in-flight calls are resent, others fail `ConnectionDropped`. 4401 ends with `Unauthorized`. Closing fails pending calls `ConnectionClosed`. Listener errors go to `reportError` (default: rethrown on a microtask).
- **Daemon requests** (`realm.*`) go to the page's handlers, params validated. A thrown `ApiError` keeps code and data; any other throw is `-32603` `data: { name }`; an unserialisable error is `-32603` `data: { name, unwritable }`; bad params `-32602`; no handler `-32601`; an unreadable frame `-32700`/`-32600`.
- **Subscriptions**: notebook (02-architecture §4.2): subscribe, `notebook.get`, then events with higher `seq` in order, once; a gap, a malformed envelope or a reconnect re-hydrates; unknown event types advance `seq` silently. Workspace (`{}`): `seq` per `notebook` value; a gap is reported `{ notebook, expected, received }` and the event still delivered. A throwing `onState`/`onEvent`/`onGap` closes it with `SubscriberFailed { callback }`; errors before the start reject the start.
- **Errors**: daemon errors become core's `ApiError` subclass for their code (§7.4). The client's own `JsnbError`s:

| Name | `data` | When |
|---|---|---|
| `DaemonUnreachable` | `{ url, attempts }` | attempts ran out; CLI exit 3 |
| `ConnectionDropped` | `{ method }` | drop during a non-repeatable call |
| `InvalidResponse` | `{ method, issues }` | not JSON-RPC, or a result or event failing its schema |
| `CallAborted` / `ConnectionClosed` | `{ method }` | caller's signal; owner closed |
| `SubscriberFailed` | `{ callback }` | a subscriber callback threw (`cause`) |
| `InvalidJson` / `InvalidRequest` / `MethodNotFound` / `InternalFailure` | daemon's | -32700 / -32600 / -32601 / -32603 |
| `UnrecognizedFailure` | daemon's, or `{ value }` | a code outside §7.4, or data not fitting it |

## 8. CLI mapping

`nimbo <domain> <verb> [flags]` for every non-internal command (e.g. `nimbo language rename --name total --new-name sum`, `nimbo feedback update --id <id> --status done`), plus the shortcuts of `packages/cli/src/shortcuts/`.

**Generation rules**
- Keys become `--kebab-case` flags; booleans `--flag/--no-flag`; arrays repeat. Object, record, union or `unknown` keys take JSON, else the raw text (`--select all`, `--select '{"above":"c_a1b2c3"}'`, `--after null`). Input is checked with the schema before any call.
- `source`: `--source '<text>'`, `--file <path>`, `--source -` (stdin). Secret values come from stdin or a no-echo prompt, never a flag.
- `--notebook / -n`: path from the workspace root (absolute inside it works). Default: `NIMBO_NOTEBOOK`, the only open notebook, the only `.jsnb`, else `NotebookNotChosen`.
- `--json` prints the output verbatim; failures are one stderr line `{ code, name, message, data }` (`code` null for local errors).
- Workspace: nearest ancestor with `.jsnb/`, else the cwd. No daemon: mutating commands start one and open their notebook; read-only and destructive ones exit 3 (stop: exit 0).
- Destructive commands confirm on a TTY (`--yes` skips); anything but yes prints `Cancelled.`, exit 0.
- Daemon messages naming an API command get its CLI form added.
- Help: `nimbo --help` says what nimbo is, the first commands to type, the shortcuts by purpose with one plain line each (no API name), and the domains as areas; `nimbo <domain> --help` what the area is for and each verb with the first sentence of its description; `nimbo <domain> <verb> --help` the first sentence as the summary, the usage, the rest of the description, the flags, the tags and the API name; a shortcut's `--help` its summary, usage, details, examples, flags (with the `--json` shape) and the API commands behind it. Every page is wrapped to the terminal's width (at most 120 columns, 80 when not a terminal).
- Agent: the CLI declares `X-Jsnb-Agent` from `--agent <name>` (anywhere before `--`; not for `nimbo mcp`, whose `install` has an `--agent` of its own), else `NIMBO_AGENT`, else the variable a known coding agent sets in the shells it runs commands in (`packages/cli/src/daemon/agent.ts`: `CLAUDECODE=1` is `claude-code`, and the others listed there). `--agent=` or an empty `NIMBO_AGENT` declares none, even there. Whether stdin or stdout is a terminal plays no part. Without a name the CLI is the user (§7.1). `nimbo status` and `nimbo doctor` say what it declares and why.
- Colour (help, error names, labels, the frame lines of `search`) only where the stream takes it: `--color=always|never` first, then `FORCE_COLOR` (`0` turns it off, any other value on), then `NO_COLOR` set and non-empty or `TERM=dumb` off, else when the stream is a terminal. The 16 basic colours, bold and dim only; `--json` output and anything piped carry no escape codes.

**Exit codes**: 0 ok (also a reader gone, `| head`); 1 a run ended `error` (`run`, and `check` with an error); 2 usage or `INVALID_PARAMS`; 3 daemon unreachable; 4 other API or client error; 130 Ctrl-C at the secret prompt.

**The CLI's own errors** (table with `data` in `packages/cli/README.md`): exit 2 `InvalidArguments`, `NotebookNotChosen`, `NotTabular`, `WorkingFolderGone`; exit 3 `DaemonNotRunning`, `DaemonUnresponsive` (`nimbo stop` and `nimbo workspace stop` of a live daemon that does not answer), `DaemonForeign` (another folder's `server.json`, or its folder is gone), `ServerFileUnreadable`, `DaemonStartFailed`; exit 4 `NoValueOutput`, `CellNotRun`, `ValueCut`, `QueryTruncated`, `QueryTimedOut` (json, ndjson and csv are whole answers only); exit 0 `Cancelled`, `OutputClosed`; exit 130 `Interrupted`.

**Shortcuts**
```
nimbo open [path] [--no-browser] [--background]
                                  create the file if needed, open the browser; no path: the -n default, else Home /ui/.
                                  No daemon running: it runs here in the foreground until Ctrl-C (02 §7); one running:
                                  used, and the command returns; --background: started detached, the command returns.
                                  In the foreground the daemon's log is on stderr, one `HH:MM:SS LEVEL message` line
                                  per event (NIMBO_LOG sets the level, info by default), coloured on a terminal
                                  unless NO_COLOR is set (FORCE_COLOR forces it).
                                  --json: { path, home, created, started, browser, url? }; log lines stay JSON
nimbo                              on a terminal inside a workspace: Home in the browser; otherwise root help (exit 2)
nimbo serve                        the daemon in the foreground, its log on the terminal as nimbo open's, no browser
                                  (Ctrl-C stops it)
nimbo stop [--force]               workspace.stop, then waits for the daemon to exit (15 s; DaemonStillRunning past it); a live daemon that
                                  does not answer is DaemonUnresponsive (exit 3), --force ends it by its pid once ps shows it is this
                                  workspace's daemon; --json: { stopped, workspace }
nimbo status                       workspace.info + kernel/realm per open notebook, and who the CLI calls as;
                                  --json adds cli: { agent, from }
nimbo ls                           cells: id, type, status, stale, edited by (you, agent, disk), first line; --json adds runBy, runAgent
nimbo cat <cell>                   a cell's source
nimbo outputs <cell> [--where <chips> [--at <jsonpath>] | --query <jsonpath> | --jq <program> | --sql <select>]
                    [--limit <n>] [--format json|pretty|csv|ndjson] [--index <n>] [--full]
                                  last outputs, the status line naming who asked for a run not from the page ("run
                                  by claude-code over MCP"); one query flag, run on the daemon (cell.outputQuery); --full streams
                                  the whole value (§7.5) with no query or format; csv is SQL rows or an array of
                                  records or equal-length arrays; pretty shows partial answers with a note
nimbo run <cell...>                cell.run each, waiting; lists the dependents auto-run (auto-run:), --no-wait-auto answers before them
nimbo run --all | --above <cell> | --deps <cell> | --stale    notebook.run; both take --timeout-ms
nimbo add <pkg...>                 packages.add; a ./ or ../ path is resolved from the working folder
nimbo search <query...> [--limit <n>] [--from <n>]
                                  packages.search, one line per package, framed as the packages' authors' text
nimbo node install <version>       node.install, the version manager's lines on stderr as they come, then
                                  `+ Node <version> (<manager>) <path>`; the other node verbs as generated
nimbo errors                       notebook.errors
nimbo export [file.html] [--no-outputs] [--theme light|dark]
                                  notebook.export; to the file (relative to the working folder), else stdout
nimbo check                        notebook.diagnostics as cell:line:col lines; exit 1 on an error
nimbo diff [path] [--staged] [--base <rev>] [--cell <id>] [--stat]
                                  git.diff of every changed file, or of one: a notebook cell by cell with its hunks
                                  and saved-run changes; --json prints git.diff's output (its digest included)
nimbo textconv <file>              a notebook as readable text (§4.15.3), read and printed without a daemon; a file
                                  that is not a notebook prints unchanged
nimbo events [--follow]            events as JSON lines; without --follow the position { notebook, seq }
nimbo config get|set|unset|path|schema    settings (§4.10)
nimbo mcp                          the MCP server on stdio (§9)
nimbo upgrade [--check] [--version <v>] [--yes]
                                  installer installs only (02 §10), with the engine the daemon's updates use (§4.18):
                                  the release's manifest (NIMBO_INSTALL_BASE, else release.json's releases URL), its
                                  signature verified against the keys the build trusts (02 §10.1; a build with none
                                  verifies nothing and says so), the installed and available versions and the signing
                                  key, a confirm, the build downloaded with progress beside the running one, size and
                                  SHA-256 checked against the signed manifest, the launcher switched; old versions
                                  removed unless a process runs from them, whose workspaces are named with the command
                                  to restart each (and restarted on a yes); --check only reports; --version must be a
                                  release version and the manifest must be that version; a latest release older than
                                  the installed one is refused unless --version names it; a refusal is InstallFailed
                                  naming the release and why; another install method gets the command that updates it
                                  (UpgradeElsewhere); the administrator's switch refuses it (UpdatesTurnedOff) and its
                                  mirror is read (§4.18); fetched through the environment's proxy, trusting the system's
                                  certificates and NODE_EXTRA_CA_CERTS; --json: { installed, latest, signedBy, action,
                                  removed, kept }, signedBy the key id or null. A running daemon also checks by itself
                                  under update.mode (§4.18)
nimbo uninstall [--purge] [--keep-mcp] [--yes]
                                  installer installs only: lists what goes (versions with sizes, DuckDB, the launcher,
                                  each profile's PATH line, the MCP registrations it made) and what stays (settings
                                  unless --purge, every workspace's .jsnb/), names the processes running from it and
                                  stops them (SIGTERM, notebooks saved) after a yes, a final confirm defaulting to No;
                                  a profile file the installer created and that is empty afterwards goes too; without
                                  a terminal it needs --yes; --json: { removed: [{ label, path? }], notes, purge,
                                  reinstall }
nimbo doctor [--json]             grouped checks (Install, Runtime, Components, Daemons, PATH, This folder) with the fix
                                  under each problem and a summary line: install method, place, version, the signing
                                  keys the build trusts (or that it verifies nothing), whether the administrator turned
                                  updates off or names a mirror, launcher, leftover unpack
                                  folders; Node, the bundled npm, the UI build; esbuild, TypeScript,
                                  DuckDB, js-debug (@jsnb/server/doctor); the recent workspaces' daemons and versions;
                                  PATH; this folder's package manager (a warning); exit 1 when a check fails;
                                  --json: { ok, checks: [{ name, level, detail }] }
nimbo mcp install [--agent <ids>] [--scope user|project|local] [--replace] [--print] [--yes]
                                  registers the MCP server (§9) with the agents chosen: Claude Code, VS Code, Cursor,
                                  Claude Desktop (those found are chosen; --agent claude-code,vscode,cursor,claude-desktop
                                  picks without asking); --json: { agents: [{ agent, tone, line }] }, with --print
                                  { claudeCode, vscode, mcpServers }
nimbo sql status | install        DuckDB for SQL from the CLI and agents (§4.16): its size and folder, a progress line,
                                  how to remove it; through the workspace's daemon when one runs, else on its own (no
                                  workspace needed); --json is the registry command's output, also with no daemon
```

`--version` prints `nimbo <version> (<commit>, <method>, API <n>)`, `<method>` one of `installer`, `homebrew`, `tarball`, `source`. Before anything else loads, the CLI refuses a Node older than 26 (exit 1).

The install commands ask only when stdin and stdout are terminals and neither `--yes` nor `--json` is given; otherwise each question takes its default (`uninstall` then needs `--yes`). Colour follows `NO_COLOR`, `FORCE_COLOR`, `TERM=dumb` and whether the stream is a terminal; the marks are ASCII outside a UTF-8 locale. Their failures say what failed and what to do (`InstallFailed { what, todo, details }`); one that finds the data folder's lock held (`<data>/.lock`, shared with the installer and `sql.install`) waits a few seconds (`upgrade` does not: a second one at once stops there), then fails `InstallBusy { pid, command, lock }`, whose message names the lock's path and how to remove it. With `--json`, stdout carries exactly one JSON document; what a person would read goes to stderr.

## 9. MCP mapping

- **Server**: `nimbo mcp` on stdio, in the project folder (`claude mcp add nimbo -- nimbo mcp`; elsewhere `sh -c 'cd <project> && exec nimbo mcp'`). `nimbo mcp install` registers it with the agents chosen: Claude Code (`claude mcp add --scope user nimbo -- <launcher> mcp`, `--scope` to change), VS Code (`code --add-mcp`), Cursor (`~/.cursor/mcp.json`) and Claude Desktop (its `claude_desktop_config.json`), and prints the `mcpServers` entry for any other client (`--print` only prints); a configuration file is edited in place, through a symlink to its target, with its mode, comments, indentation and other entries kept, and one that cannot be parsed is left untouched with the entry to add (or the one to remove, at uninstall) printed instead; an entry with another command is replaced only on a yes or `--replace`; what it registered is recorded in `<data>/mcp.json` for `uninstall`. The command is the launcher's absolute path, which upgrades keep. The server's `serverInfo` is `nimbo`, the product version, and the MCP Registry listing's title, description and website (`packages/mcp/src/server/listing.ts`); the MCP bundle (02 §10) runs this server through the installed `nimbo`. Finds the daemon per call as the CLI does: `mutating` tools start it, others answer `DaemonNotRunning` (`workspace_stop`: `{}`, or `DaemonUnresponsive` for a live daemon that does not answer).
- **Tools**: one per non-internal command, `.` → `_`. Unknown names: -32602 `Unknown tool: <name>`. Schemas are core's `commandJsonSchema`; arguments are checked first; `notebook` is required (no defaulting); a closed notebook is opened and the call retried.
- **Results**: success is `structuredContent` plus the same JSON as text; failure is `isError: true` with text `{ code, name, message, data }` and no `structuredContent`.
- **Size cap**: 128 KiB per result frame (`structuredContent` and text counted). Past it: `ResultTooLarge { tool, bytes, limit }`, whose message names the call that reads the same data in parts (a smaller `limit` or deeper `path`, a narrower query, the cell resources, per-cell `cell_outputs`, or the CLI with `--json`); for a mutating tool it says the change was made. Resource reads get the same error.
- **Annotations**: `readOnlyHint` when neither `mutating` nor `destructive`; `destructiveHint` when `destructive` or the input takes `confirm` (it can lose work once confirmed: `git_pull`, `git_sync`, `git_commit`, `git_branchDelete`); `idempotentHint` from `idempotent`; always given.
- **Resources**: `nimbo://notebook/<path>` (`NotebookState`) and `nimbo://cell/<path>/<id>` (source), segments percent-encoded, with templates `{+path}`; listed only while the workspace's daemon runs; reading starts none; unknown URI `-32002`.
- **Identity**: `client=mcp`, `agent` the client's `initialize` name (printable ASCII ≤ 200), so edits carry it.

## 10. Example: an agent session

```
$ nimbo open demo.jsnb --background
$ nimbo cell add --type server --source 'export const n = 41' --run --json
{"cell":{"id":"c_a1b2c3","type":"server","status":"ok",...},"execution":{"status":"ok","outputs":[],"durationMs":9}}
$ nimbo cell add --type server --source 'import Stripe from "stripe"' --run --json
{"cell":{"id":"c_d4e5f6",...},"execution":{"status":"error","error":{"name":"MissingPackage",...}}}
$ nimbo add stripe
$ nimbo run c_d4e5f6 --json
{"executions":[{"status":"ok","outputs":[],"durationMs":120}]}
```

Over MCP the same session is `cell_add`, `packages_add`, `cell_run` with identical JSON.

