# Changelog

All notable changes to **nimbo** are documented in this file.

## [Unreleased]

### New

- **Local history**: nimbo keeps every version of a notebook by itself, with who made each one: you, an agent (and what it was asked) or another program. The new **History** view lists them by day, shows what each changed, and brings back the whole notebook, one cell, or a cell you deleted; a restore can be undone. Search finds code that is gone, **Cell History** is in every cell's menu, and Home has **Recently Deleted** notebooks.
- **Go back to before any message** in the agent chat: the clock on a message compares the notebook with how it was, and restores it. **Undo** on a turn now works long after the chat forgot what the turn changed.
- History lives on your machine, outside the project, for 30 days or 100 MB a workspace (`history.keepDays`, `history.maxMegabytes`, `history.enabled`). Outputs are not kept, and the secrets in `.env` are kept as their names, not their values.
- Agents and scripts have `nimbo history list`, `diff`, `restore`, `deleted-cells`, `deleted-notebooks` and `restore-notebook`, the first three also in the default MCP tools. No command lets an agent erase history, or change how long it is kept.
- **Keep or undo an agent's edit change by change**, right in the code: the lines it removed show in red over the lines it added in green, each change with a check to keep it and an arrow to undo it (`Alt+Shift+Y`, `Alt+Shift+N` at the caret), and the same for the whole cell under its code. `Cmd/Ctrl+Z` takes an undone change back, with the changes still open left open, and **Undo** in the chat still undoes the whole turn. Agents and scripts have `nimbo cell review-change`.

### Improved

- **App Mode** has a small toolbar of icons (Run All, Export as HTML, Edit Notebook) in place of its three words, and buttons across the app are icons that say their name and shortcut when you point at them. Notices keep their words, with an icon before them.
- The list of MCP tools is smaller for the agents that read it, even with three more of them.

### Fixed

- **OpenCode 2** answers in the chat, with its steps and its errors, needs no setup, and with Notebook access has nimbo's tools and nothing else.
- **Notebook access is only offered where it is kept.** Antigravity, Cursor, Gemini and Grok can run commands and edit files whatever they are told, so the menu says Workspace for them.
- **Connect Nimbo MCP** writes a command that a nimbo upgrade does not break, and is offered again when an earlier one did.
- In the chat, **Keep** shows for the edits an agent made in the file itself, no longer accepts an edit made outside the chat since, and such an edit is listed for review.
- **Undo** on a turn no longer says "kept" for a cell you already put back.
- An agent that changes a cell's type as well as its code has both to review.
- The inline prompt on a long selection opens at its first line and stays inside the notebook as you scroll.
- **App Mode** shows the text of markdown cells folded in the notebook.
- An agent's edit of a markdown cell can be kept or undone where it is: under the rendered text, or change by change while you edit it.
- Undoing a turn leaves an earlier turn's changes of the same cell open to review, where it used to accept them.
- A prompt that could not start is no longer lost: it is back in the composer, or first in the queue.
- **Stop** ends an HTTP agent's turn at once; it used to finish every tool call of the model's last answer.
- **Summarize notebook** and **Explain selection** no longer leave the chat in Ask mode.
- The model menu reads an HTTP endpoint's models again as soon as its address or model changes in Settings.
- `Option+Shift+N` and other keys type their letter on keyboards that have one there, when nimbo has nothing to do with them.
- A click on a cell's header in a diff opens the cell in the notebook.
- **Compare**, for a notebook that changed on disk and in the page, shows the code on both sides again; the cells were empty.

## [0.9.2]

### Improved

- **Quieter outputs**: a result says its count or size only when you cannot see it yourself. No more "12 characters", "2 lines", "38 B" or "Page, 40 characters of text" over a short output, and the line under a long one is just "Lines 1–7 of 42".

### Fixed

- **Codex** runs in a folder that is not a git repository, and takes the effort you pick the way its current version expects.
- **Grok** gets the model you pick, runs Ask and Plan in its own read-only mode, and lists its current models. In Agent mode it works without stopping to ask for approval, as Cursor and Gemini do.

## [0.9.1]

### Improved

- **Releases reach npm by themselves**: every new version is published to npm by the same GitHub workflow that makes the GitHub release and updates Homebrew, with npm's provenance showing the commit it was built from.

## [0.9.0]

### New

- **On npm as `@7sstudio/nimbo`**: `npm install -g @7sstudio/nimbo`; the command is still `nimbo`. The plain `nimbo` package on npm is not this project: if you installed it, run `npm uninstall -g nimbo` first.
- **Full Auto**: one access setting (`agent.access`: Notebook, Workspace, Full Auto) replaces scope and tool access. Full Auto lets the agent do anything without asking, in Plan and Ask too.
- **Outputs come back**: a `.nimbo.ts` opens with its last outputs, kept redacted in `.nimbo/state/` and never in the file (`outputs.save: never` keeps none).

### Improved

- **Agent chat**: one composer box with a mode menu and a model menu, one line for what the agent is doing, answers of a sentence after an edit, and **Keep** or **Undo** beside the changed cells.
- **Inline edit** (`Cmd/Ctrl+Shift+K`) opens in room of its own above the selected lines and covers no code.
- **App Mode** shows prose and results only, without cell heads, sizes or toolbars.
- `sql.load` reads tables of `.sqlite` and `.db` files, and `sql.from` keeps any column name.

### Fixed

- **Undo of an agent's turn** takes back the agent's changes only: cells you edited or added meanwhile stay, and code that held a secret is never replaced by `***`.
- **Code above the first `// %%` marker** is kept as a cell instead of being dropped at the next save.
- **Every cell has an id**: a cell without one, with an invalid one or with another cell's gets its own in the file when it is opened, and an editor that drops the ids no longer duplicates the cells.
- **Ask and Plan are read-only** with Claude, Antigravity, Cursor, Codex, Gemini and OpenCode, by each one's own read-only mode, unless Full Auto is on.
- An agent stopped mid-turn, or an HTTP agent after a restart, keeps the conversation; two tabs can no longer start two runs at once.
- `display.chart()` as a cell's last line no longer prints `SVGSVGElement {}` under the chart.
- An exported `.ts` script runs outside nimbo when it uses `display` or `env`.

## [0.8.1]

### Improved

- **Floating selection-scoped inline AI edit (`Cmd/Ctrl+Shift+K`)**: When code is selected inside a cell, `CellPromptBar` now floats directly above the selected lines (flipping below when near the top of the viewport and tracking scroll/resize) instead of docking at the cell top, so editing near the bottom of long cells never jumps your scroll position on open or `Escape`.
- **Uncluttered single-element Agent chat footer**: Replaced the 3 native `<select>` dropdowns (Provider, Model, Effort) with one compact unified trigger pill and a 2-level Reka UI popover featuring 4 clearly explained sections (**Mode**, **Engine & model** submenus, **Scope**, and **Tool access**) with active checkmarks.
- **Clear AI chat (`/clear` + `/new`)**: Added `/clear` alongside `/new` and unified both with the header clear-chat button to reset conversation turns, draft, mentions, queued follow-ups, pinned selection, and context banner cleanly.

## [0.8.0]

### New

- **Selection-aware AI edit & floating editor action pill**: Selecting code in any cell surfaces a floating `Edit` (`Cmd/Ctrl+Shift+K`) / `Chat` (`Cmd/Ctrl+L`) pill above the selection. Inline edit (`CellPromptBar`) scopes to the selected line range with a removable `Lstart–Lend` badge and 1-click presets (`Fix`, `Refactor`, `Explain`, `Add types`), while Chat pins a blur-safe selection pill (`Cell N · Lstart–Lend`) into the composer and sends a structured `SELECTED CODE RANGE` block (with persisted secret redaction) to the agent.
- **Unified Agent Mode, Scope & Tool Access popover (`AgentModeMenu`)**: Replaced separate scope/tool toggles with a compact Reka UI popover menu featuring **Mode** (`Agent` / `Plan` / `Ask`, cycleable via `Shift+Tab` inside the composer with 1-click **Implement plan** on completed plan turns), **Scope** (`Notebook only` / `Workspace`), and **Tool access** (`Safe tools` / `Full tools`).
- **Rich `@` cell tagging & `@errors` context mentions**: Ranked fuzzy mention picker (`@cell-N`, title/heading, exports, first line, or cell ID) with grouped **Cells**, **Notebook** (`@errors`), **Variables**, and **Files**, cell type icons, line counts, error badges, clickable structured composer chips, a `@` quick-attach button, and enriched server hydration (1-based line numbers, diagnostics, errors, and outputs).
- **Non-blocking follow-up queue & Cursor-style chat ergonomics**: Keep typing while the agent runs (`Enter` queues follow-ups as removable pills, `Cmd/Ctrl+Enter` interrupts and steers immediately), plus `/plan`, `/ask`, and `/context` slash commands, `ArrowUp`/`ArrowDown` prompt history, contextual empty-state quick chips, and clickable `changedCells` diff jump pills.
- **Surgical MCP & CLI agent tools**: Added `cell.patch` (`nimbo cell patch` — unique-match search/replace edits with `base` conflict detection and review tracking), `notebook.search` (`nimbo notebook search` — cross-cell source search returning `textHash`), promoted `kernel.scope` into the curated core set (29 tools, `19.3 KiB`), deduplicated `coreToolCommands` in `@jsnb/core`, and added protocol-enforced `--tools=readonly` (16 read-only tools, `9.7 KiB`) used automatically in `Plan` and `Ask` modes.

### Improved

- **Fast quartic ease-out scroll-to-result & scroll-up**: Replaced slow constant-speed scrolling with a `160 ms` quartic ease-out scroll utility across **Scroll to result**, symmetric **Scroll to top**, and all cell/diff/settings jump actions (instant under `prefers-reduced-motion` and immediately cancelled on manual wheel/touch/pointer input).
- **Memoized Agent turn cards**: Extracted `AgentTurnCard` with per-turn markdown memoization so typing or streaming never re-parses historical turns, and unified `SelectionPill`, `ContextChip`, and `cellMeta` across inline edit, composer, and turn history.

### Fixed

- **Test suite determinism & anti-flake guardrails**: Replaced wall-clock `< Nms` assertions, `setTimeout` cell races, `ps` CPU-polling probes, and `waitForTimeout` sleeps across `query-json`, `runtime-web`, `server`, `ui`, and `tools/test/pacedDownloads` with structural proofs, loopback gates, and fake timers; added the `jsnb/no-flaky-timing` ESLint rule and `CI=true` 2-worker caps with 30 s process-spawning test timeouts.

## [0.7.1]

### Security

- **Node.js CVE-2026-143945 (`JSON.parse` use-after-free) protection**: Updated `engines.node` to `>=24.0.0 <26.0.0 || >=26.15.1` to exclude vulnerable Node `26.0.0`–`26.15.0` builds, pinned CI Node 26 testing to `26.15.1`, and added a `nimbo doctor` security warning when running on affected Node 26 versions.

### Fixed

- **Home screen alignment & shared shell primitives**: Fixed the Home screen's activity rail top/left misalignment (`pbs-1` vertical offset and `pe-1.5` vs `px-1.5` horizontal offset) and Explorer/Tutorial header heights (`34px` → `36px`) by extracting shared `AppShell`, `ActivityRail`, `RegionHead`, and `PageTab` components driven by a single `--nimbo-band` (`2.25rem`) token across both Home and Notebook views.

## [0.7.0]

### New

- **UI Agent tool mode toggle**: Switch between **Safe tools** (curated 26-tool allowlist) and **Full tools** (all notebook commands) directly in the Agent chat panel, backed by the user-only `agent.tools` setting.
- **Strict MCP `--tools=core` enforcement**: MCP `tools/call` now strictly rejects commands outside the 26-tool core allowlist when running in default safe mode, and rejects invalid `--tools` values with exit code 2.
- **Redesigned notebook tabs & aligned workbench chrome**: Seamless tonal notebook tabs flush with the toolbar below, crisp top ink indicator and notebook icons, and unified top alignment across the left activity bar, Explorer/Inspector headers, tab bar, Settings/Diff tabs, and collapsed Inspector rail.

### Security

- **Hardened `createJsExprEngine` worker isolation**: Isolated JSON JS expression evaluation inside terminating dual workers (`node:vm` on Node + locked Web Worker in the browser) with strict lexical validation, timeout/abort termination + respawn, sandbox-escape blocking, and non-mutating input guarantees.
- **UI anti-spoofing & `Origin: null` boundary**: `X-Jsnb-Client: ui` now requires both the daemon page cookie and same-origin headers on `/rpc` and `/outputs/`; URL normalization runs before the `Origin: null` guard so traversal paths like `/n/../rpc` are blocked with 403 while webhook routes under `/n/` remain reachable.
- **Scoped `/npm/` permissions & secret redaction**: Scoped `--allow-fs-read` and identifier validation for `/npm/` CJS/Vue probe workers; streaming `streamCut` holds back partial AWS `AKIA...` keys, key prefixes, `.env` secrets, and custom patterns even when `secrets.showInOutputs` is enabled so split chunks stay masked for agents, CLI, and exports; fixed secret-pattern ReDoS, binary redaction, `.env` `\r` escaping, and Live Agent secret redaction.

### Performance

- **Output Viewer scaling for large datasets**: Virtualized `ValueRaw` with bounded iterative serialization, iterative 5k-depth tree flattening/search with a 25k Expand All cap, lazy CSV serialization with sampled eligibility checks, lazy ECharts payload preparation with `zoomOnMouseWheel: "shift"`, `Set`-based grid selection, and cached date parsing during grid sorts.
- **Runtime & UI responsiveness**: Coalesced reactive control scheduling (`createControlScheduler`), reduced reconnect RPC traffic via `notebook.get` sequence hydration, cached language service `activeConfig()`, and singleton Prettier formatting.

### Fixed

- **Kernel, Transform & Language**: Fixed Node 24 static `.json` imports (`with { type: "json" }`), SQLite queries starting with `--` comments, CSV leading-zero strings / >53-bit integers / quoted whitespace / duplicate header deduplication, streaming UTF-8 `stdio` decoding, superseded run byte budgets, `disposeCell` RPC cleanup, symlinked workspace hooks, `export { fn }` dependency tracking, trailing type declarations preserving return values, TSX/hoisted `var`/aliased-bridge language scans, and external-file rename.
- **Server, Client & CLI**: Preserved sidecar state across reloads and external edits, added pre-body route existence checks, hardened `git.ts` with `--no-optional-locks` and timeouts, added POSIX process-group cleanup and persisted checkpoints for Live Agent runs, capped retained outputs and reaped idle sessions, fixed CLI `--color` + `--json` flag ordering, `export <file> --json` file writes, and `doctor` executable checks.
- **UI & Runtime-Web**: Consolidated UI styles into a single `index-*.css` bundle and restored Tailwind v4 `@theme` scales, fixed `display.div()` listener leaks on re-runs, awaited `display.mermaid()`/`display.react()` snapshots, fixed Firefox/Safari stack parsing, fixed App Mode error display and warm-server skips, and fixed CodeMirror recycling undo/selection and pinned query re-runs on `source.json` updates.

## [0.6.0]

### New

- **Update checker & `updates.mode` setting**: Background version check against GitHub Releases with configurable `updates.mode` (`notify` or `off`), compact About dialog, and dismissible update notice.
- **Read-only Git info & diff view**: Inspect repository branch/status and open read-only diffs directly inside the workbench.
- **Long-cell scroll jump & inline tab rename**: Jump back to the top of long cells while scrolling, double-click notebook tabs to rename inline, subtle muted dirty-dot indicator, and case-sensitivity icon in Search.

### Improved

- **Live Agent polish**: Refined live step display, 3-dot working pulse, clearer tooltips, and provider icons across Claude Code, Codex, Gemini CLI, Cursor, and Antigravity.

### Fixed

- Fixed positional arguments in `nimbo check` and `nimbo errors`, agent step detail rendering, and stuck dirty-state indicators.

## [0.5.2]

### Fixed

- Removed tooltip pointer arrows app-wide and switched Result Footer actions to compact icon buttons.
- Prevented light/dark theme flash across page navigations and aligned `nimbo` local storage keys.

## [0.5.1]

### New

- **Split Packages and Secrets panels**: Separated Packages and Secrets into dedicated sidebar views with a debounced package search loader.
- **Center-column notebook tabs & Quick Switcher**: Moved notebook tabs above the notebook toolbar with a unified search-or-create Quick Switcher.
- **Streamlined Agent panel**: Compact Agent header with grouped model effort picker, `/` slash command menu, collapsible execution steps, and concise app-context prompts.

### Fixed

- Rendered continuous depth-colored indent guides across multi-line code cells.

## [0.5.0]

### New

- **Interactive Agent chat panel**: Replaced the floating composer with a full sidebar Agent chat panel supporting provider-aware sessions, live model lists, `@` mentions, turn undo, persisted chat history, and scoped MCP configuration.
- **Multi-notebook tabs & Quick Switcher**: Open, switch, and manage multiple notebooks concurrently without stopping kernels.
- **Lazy ECharts charts & 1-click table charts**: Added `display.chart()` powered by lazy-loaded ECharts plus 1-click charting from tabular outputs.
- **Parameterized runs & data file drag-and-drop**: Pass parameters to `nimbo run` and drag-and-drop data files directly into notebooks.
- **Local server module hot-reload**: Hot-reload local workspace server modules with transitive cell invalidation.
- **Workspace `tsconfig.json` & Markdown export**: Language service honors workspace `tsconfig.json`; added rendered Markdown export.
- **1-click Copy Node Inspector URL**: Toolbar button to copy the active Node inspector URL for DevTools/VS Code/Cursor.

### Performance & Refactors

- Recycled off-screen CodeMirror editors to keep large notebooks fast and memory-light.
- Simplified `/npm/` bundler modules and hardened corporate Artifactory / registry support.

## [0.4.4]

### New

- Added `nimbo upgrade` (alias `nimbo update`) CLI command to upgrade nimbo cleanly from the terminal.

### Fixed

- Broke an infinite `agent.state` reactive watcher loop in the UI and added UI responsiveness Playwright regression checks.
- Ignored `.nimbo.ts` files in Prettier and fixed command summary and release metadata handling.

## [0.4.3]

### New

- Added top-bar App Mode toggle, fixed App Mode auto-run on open, and exposed all 4 export formats (`html`, `htmlApp`, `ts`, `markdown`).

### Changed

- Converted all shipped examples to the `.nimbo.ts` plain-text notebook format and removed user-facing `.jsnb` references.

## [0.4.2]

### New

- Added skills.sh-style CLI auto-detection and Antigravity CLI (`agy`) support in the Live In-UI Agent.
- Minimized floating AI chat to a corner toggle and added Help / Command Palette settings search.

### Improved

- Modernized runtime baseline for Node 24+ LTS and parallelized CI and Vitest execution.

## [0.4.1]

### Fixed

- Fixed global `npm install` of `bundleDependencies` in the published `nimbo` tarball and updated CI/Release tarball smoke checks.
- Supported Node 22/24 in CI with Playwright Chromium installed for client realm tests.
- Updated README bento grid and documentation for v0.4.

## [0.4.0]

### New

- **Plain-text `.nimbo.ts` format & `.nimbo/` sidecar**: Notebooks are stored as clean TypeScript files with execution state kept in gitignored `.nimbo/state` (migrated metadata folder from `.jsnb` to `.nimbo`).
- **Live In-UI Agent**: Chat with local coding CLIs (auto-detected) or HTTP providers directly inside the notebook UI, plus inline cell prompt bar.
- **App Mode, `display.chart`, reactive controls & JS expression queries**: Present notebooks as interactive apps without code chrome, mount JSX/React elements automatically, wire cross-cell reactive controls, and query JSON outputs with JS expressions.
- **Built-in SQLite (`sql`) & `display.http` inspector**: Query in-memory/CSV/workspace data with Node's built-in `node:sqlite` and inspect HTTP requests/responses visually.
- **First-class TSX/JSX, `.css` imports & Pele Mermaid rendering**: Import `.tsx`/`.jsx`/`.css` directly, render Mermaid diagrams with Pele in live cells and static HTML exports, and export via `--app` and `--ts`.
- **Zero-dependency cell formatting**: Added built-in TS/TSX formatting with `editor.formatOnRun`.
- **Standalone npm & Homebrew distribution**: Added `tools/pack-npm.mjs` and automated GitHub Release / npm / Homebrew tap publishing.

### Improved

- Curated default MCP tools to the core set and deduplicated the daemon client.
- Prefixed all CSS custom properties with `--nimbo-` and optimized transform, dependency graph, language service, and UI scaling.
- Hot-reloaded transitive workspace modules and marked dependent cells stale automatically.
- Streamlined the codebase by removing DuckDB/jq-wasm engines, vendored DAP/js-debug UI, in-browser Git GUI, custom Node version manager, and custom binary updater in favor of Node built-ins and standard npm/Homebrew distribution.

### Fixed

- Resolved atomic write races, route XSS, token leaks, secret redaction gaps, browser layout/focus issues, and App Mode tooltips.

## [0.1.1]

### New

- **MCP Bundle (`.mcpb`) & MCP Registry listing**: Added cross-platform MCPB packaging (`nimbo-mcp-<version>.mcpb`) and automated `io.github.7sStudio/nimbo` publishing to the official MCP Registry, with matching `serverInfo` metadata in `nimbo mcp`.

### Docs & Tooling

- Added README bento feature overview, Jupyter comparison, Homebrew tap install instructions, table of contents, release/CI badges, and `llms.txt`.
- Updated release workflow GitHub Actions to Node 24-compatible major versions.

## [0.1.0]

### New

- **Initial public release of nimbo**: Local JavaScript/TypeScript notebook with a Node.js server kernel, browser client realm, typed server↔client RPC bridge, HTTP `route()` handlers, interactive Output Viewer, `.env` secret redaction, TypeScript IntelliSense across cells, `nimbo` CLI, and `nimbo mcp` server.

### Fixed

- Left `F5` to the browser unless paused in the debugger, aligned virtual module and internal names to `nimbo`, and fixed release workflow caching and build setup.
