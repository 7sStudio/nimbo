<div align="center">

<h1>nimbo: a Jupyter-style notebook for JavaScript and TypeScript</h1>

<p><strong>Server code and browser code live in the same notebook: server cells run in Node.js, client cells run in the page, and a client cell calls a server cell's functions with their types.</strong></p>

<p>
<a href="https://github.com/7sStudio/nimbo/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/7sStudio/nimbo?label=release&amp;color=2ea44f"></a>
<a href="https://github.com/7sStudio/nimbo/actions/workflows/ci.yml?query=branch%3Amain"><img alt="CI status on main" src="https://github.com/7sStudio/nimbo/actions/workflows/ci.yml/badge.svg?branch=main"></a>
<a href="LICENSE"><img alt="Licence: Apache 2.0" src="https://img.shields.io/badge/licence-Apache%202.0-blue"></a>
<img alt="Platforms: macOS and Linux" src="https://img.shields.io/badge/platform-macOS%20%7C%20Linux-lightgrey">
<img alt="Node 24+ LTS" src="https://img.shields.io/badge/Node-24%2B%20LTS-339933?logo=nodedotjs&amp;logoColor=white">
<a href="https://www.npmjs.com/package/@7sstudio/nimbo"><img alt="npm version" src="https://img.shields.io/npm/v/%407sstudio%2Fnimbo?color=cb3837"></a>
<img alt="Status: early" src="https://img.shields.io/badge/status-early-orange">
</p>

<p>
<a href="#install">Install</a> ·
<a href="#learn-nimbo">Tutorial</a> ·
<a href="#features">Features</a> ·
<a href="#use-it-with-your-coding-agent">Agents</a> ·
<a href="#cli-at-a-glance">CLI</a> ·
<a href="#how-it-works">How it works</a>
</p>

</div>

```sh
npm install -g @7sstudio/nimbo  # or: brew install 7sStudio/nimbo/nimbo
nimbo open hello.nimbo.ts       # a plain-text TypeScript notebook in your browser
nimbo mcp install               # let your coding agent work in it too
```

<img alt="nimbo at a glance, a Jupyter-style notebook for JavaScript and TypeScript, in fourteen cards. Server and browser, one notebook: client cells in the page call what server cells in Node export, with their types. Ask your data: tree, grid, raw or chart, with Filter, JSONPath and built-in SQLite. A notebook is an app: App Mode hides the code and shows controls, charts, React and Vue. A cell is an endpoint: route() answers real HTTP. Typed across cells: hover, completion, rename. Dark and light themes. Secrets stay secret: from .env, shown as ***. One line to install: npm or Homebrew on Node 24 and up. Ask, and watch it built: Claude, Codex, Cursor or Gemini in the page or over MCP, each change kept or undone. Keyboard first: VS Code and Jupyter keys. Stale, never re-run: Run Stale catches up. Any npm package: a missing import offers to install it. Just TypeScript: .nimbo.ts opens and diffs anywhere. Local, no telemetry: a token per workspace, no account, Apache-2.0." src="docs/assets/readme/bento-dark.png">

<details>
<summary>The cards as text</summary>

- **Server and browser. One notebook.** Client cells in the page call what server cells in Node export, with their
  types.
- **Ask your data.** Tree, grid, raw or chart, with Filter, JSONPath and built-in SQLite.
- **A notebook is an app.** App Mode hides the code: controls, charts, React and Vue, live in one click.
- **A cell is an endpoint.** `route()` answers real HTTP.
- **Typed across cells.** Hover, completion, rename.
- **Dark. Light.** Both themes, and several code colour themes.
- **Secrets stay secret.** From `.env`, shown as `***`.
- **One line to install.** npm or Homebrew, on Node 24 and up. `upgrade` and `doctor` built in.
- **Ask, and watch it built.** Claude, Codex, Cursor or Gemini, in the page or over MCP. Keep or undo each change.
- **Keyboard first.** VS Code and Jupyter keys, and a shortcuts editor.
- **Stale, never re-run.** Run Stale catches up.
- **Any npm package.** A missing import offers to install it.
- **Just TypeScript.** `.nimbo.ts` opens and diffs anywhere.
- **Local. No telemetry.** A token per workspace, no account. Apache-2.0.

</details>

nimbo is a local notebook. **Server cells** run in a Node kernel, **client cells** run in the browser page and draw
UI, and a client cell calls any function a server cell exports as if it were local, with its TypeScript types. The
same notebook is driven from the page, from the `nimbo` command line and from an MCP server, so your coding agent can
work in it beside you.

If you are looking for a Jupyter notebook for JavaScript, TypeScript or Node.js, nimbo works the way you expect:
cells, a kernel that keeps its state, rich outputs, Markdown, Shift+Enter to run. It adds the browser as a second
place to run code, a typed bridge between the two, and a plain-text file that diffs well.

## Contents

- [Why nimbo](#why-nimbo)
- [Install](#install)
- [Learn nimbo](#learn-nimbo)
- [Your first notebook](#your-first-notebook)
- [Features](#features)
  - [Write](#write)
  - [Run](#run)
  - [Explore data](#explore-data)
  - [Build UIs and App Mode](#build-uis-and-app-mode)
  - [Work with agents](#work-with-agents)
  - [Plain-text files and exports](#plain-text-files-and-exports)
  - [Keyboard and workspace](#keyboard-and-workspace)
- [Use it with your coding agent](#use-it-with-your-coding-agent)
- [Examples](#examples)
- [CLI at a glance](#cli-at-a-glance)
- [How it works](#how-it-works)
- [Security and privacy](#security-and-privacy)
- [Status and roadmap](#status-and-roadmap)
- [Update and uninstall](#update-and-uninstall)
- [Requirements](#requirements)
- [Building from source](#building-from-source)
- [Contributing](#contributing)
- [Licence](#licence)

## Why nimbo

- **Backend and frontend in one plain-text TypeScript file.** Server cells run in Node.js, client cells run in the
  browser with React TSX or Vue 3, and exported server functions cross a typed bridge while secrets stay on the server.
- **TypeScript that knows the whole notebook.** Completion, hover, diagnostics, formatting, and rename work across
  cells and across the bridge, honoring your workspace's `tsconfig.json` and `node_modules`.
- **Look at data, then ask it questions.** Every result opens as a tree, a grid, or raw JSON with a Filter & JSONPath
  query bar, built-in SQLite SQL, one-click charts, and **App Mode**.
- **Serve it.** `route("POST /webhook", handler)` turns a cell into an HTTP endpoint you can `curl` or point a webhook
  at.
- **Built for humans and agents.** Describe what you want in the **Live In-UI Agent** (`Cmd/Ctrl+L`) using your local
  authenticated CLI (Claude Code, Cursor, Codex, Gemini, OpenCode — zero API keys) or connect any coding agent over
  MCP; every edit is yours to keep or undo.

## Install

Requires **Node.js 24+ LTS** on macOS or Linux. Works out of the box behind corporate proxies and Artifactory mirrors.

```sh
# Try immediately with npx
npx @7sstudio/nimbo

# Or install globally with npm / pnpm
npm install -g @7sstudio/nimbo

# Or install via Homebrew (macOS / Linux)
brew install 7sStudio/nimbo/nimbo
```

The package is `@7sstudio/nimbo` and the command is `nimbo`; plain `nimbo` on npm is an unrelated package. For an
air-gapped machine, each [release](https://github.com/7sStudio/nimbo/releases/latest) also has the package as a `.tgz`
to `npm install -g`.

Check your installation and optionally register the MCP server with your coding agents:

```sh
nimbo doctor
nimbo mcp install   # registers nimbo with Claude Code / VS Code and prints JSON for Cursor & others
```

Behind a company proxy, npm and nimbo respect `.npmrc`, `HTTPS_PROXY`, `NO_PROXY`, and `NODE_EXTRA_CA_CERTS`. Windows
is not supported yet.

## Learn nimbo

nimbo ships an interactive tutorial: seven short notebooks you run and edit, from your first cell to outputs,
TypeScript, client/bridge, packages & secrets, HTTP routes, and working with agents. `nimbo open` in an empty folder
offers **Start Tutorial** on its Home page, then **Continue** where you left off; the Tutorial icon in Home's activity
bar and Help > Tutorial show the lessons with your progress later. From a terminal, `nimbo examples copy --name
tutorial` copies the lessons into `tutorial/`, and `nimbo examples list` says how far you went in each.

## Your first notebook

A few minutes, from an empty folder to a notebook with a typed bridge, a query and an HTTP endpoint.

**1. Open a notebook.**

```sh
mkdir hello && cd hello
nimbo open hello.nimbo.ts
```

nimbo runs in this terminal until you press Ctrl+C, creates `hello.nimbo.ts` (a valid plain-text TypeScript file) and
opens it in your browser. Any folder can be a workspace.

**2. Add data on the server.** Click **+ Server** in the toolbar, paste this and press Shift+Enter:

```ts
const orders = [
  { id: 1, customer: "Ada", total: 42.5, status: "paid" },
  { id: 2, customer: "Grace", total: 18, status: "refunded" },
  { id: 3, customer: "Linus", total: 99.9, status: "paid" },
  { id: 4, customer: "Ada", total: 12.25, status: "pending" },
];
orders;
```

The last expression is the cell's result: four rows in a grid. `orders` now lives in the kernel, and every later
server cell can use it.

**3. Export a function.** Add a second server cell and run it:

```ts
export function revenue(status: string) {
  const matching = orders.filter((order) => order.status === status);
  const total = matching.reduce((sum, order) => sum + order.total, 0);
  return { status, count: matching.length, total };
}
```

`export` is what makes `revenue` callable from the page.

**4. Call it from the browser.** Click **+ Client** and run:

```ts
const paid = await revenue("paid");
display.div().innerHTML = `<b>${paid.count}</b> paid orders, <b>${paid.total} €</b>`;
paid;
```

This cell runs in the browser tab, `revenue` runs in Node, and the result comes back as plain data. Under the cell you
get the HTML it drew, **2 paid orders, 142.4 €**, and the value `{ status: "paid", count: 2, total: 142.4 }`. The editor
knows `paid`'s type, and the Inspector's Bridge section shows the call.

**5. Query a result.** Hover the first cell's result, click **Query** (the funnel), pick **JSONPath** and press Enter on:

```text
$[?@.status == 'paid'].customer
```

It answers `["Ada", "Linus"]`. Or switch to **Filter** to add interactive filter chips (`status = paid`, `total > 40`).
The same queries work from a second terminal, for scripts and agents: `nimbo ls` lists the cell ids, then
`nimbo outputs <cell-id> --query "$[?@.status == 'paid']"`.

**6. Add a package and serve an endpoint.** Add a server cell:

```ts
import { z } from "zod";

const NewOrder = z.object({ customer: z.string(), total: z.number().positive() });

route("GET /orders", () => orders);
route("POST /orders", async (req) => {
  const order = { id: orders.length + 1, status: "pending", ...NewOrder.parse(await req.json()) };
  orders.push(order);
  return order;
});
routeUrl("/orders");
```

Run it. `zod` is not installed yet, so the cell stops and offers **Install** (`nimbo add zod` does the same from a
terminal). Install it and run the cell again: its result is the endpoint's address, such as
`http://127.0.0.1:63195/n/hello/orders`.

**7. Call it.**

```sh
curl -s http://127.0.0.1:63195/n/hello/orders \
  -H 'content-type: application/json' -d '{"customer":"Alan","total":30}'
```

```json
{ "id": 5, "status": "pending", "customer": "Alan", "total": 30 }
```

Use the address your cell shows (the port is picked at start). Each request appears under the cell with its status and
time; a body that fails the schema answers 500 with zod's message. The route and `revenue` share the kernel's
`orders`, so `revenue("pending")` now counts two orders.

Where next: run `nimbo` with no arguments to open Home, then start the [tutorial](#learn-nimbo) or open one of the [examples](#examples).

## Features

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/hero-dark.png">
  <img alt="A nimbo notebook, a Jupyter-style notebook for TypeScript, in the browser: a server cell exports totalsByRegion, a client cell below calls it and draws a bar chart of sales by region; the Inspector on the right lists the server's variables and shows that cell 4 calls totalsByRegion over the bridge." src="docs/assets/readme/hero-light.png">
</picture>

### Write

- **Server cells** run in a long-lived Node 24+ kernel, one per notebook: top-level `await`, and names stay defined from
  cell to cell.
- **Client cells** run in the page with `document`, `window` and every browser API; `display.div()` gives each cell a
  container that is emptied when it runs again.
- **Markdown cells** for the prose, with a heading outline, foldable sections, and fast client-side **Mermaid diagrams**
  rendered via Pele.
- **TypeScript everywhere**, with a language service honoring your workspace's `tsconfig.json` (including `paths`
  aliases): completion, hover, signature help, go to definition, diagnostics, formatting (`Alt+Shift+F`, plus optional
  `editor.formatOnRun`), and rename across cells and across the bridge (`nimbo check`, `nimbo language rename`), holding
  while a line is still half typed. The list opens as you type, or with Ctrl+Space or Cmd+I (`editor.quickSuggestions`
  and `editor.suggestOnTriggerCharacters` turn the automatic list off).
- **npm packages** in both kinds of cells: a missing import offers Install, or `nimbo add <pkg>` (a local folder or
  `.tgz` too); the page gets client packages bundled from your workspace's `node_modules`.
- **Search npm** from the Packages panel (results as you type, each with Add), `nimbo search <query>` or MCP; only the
  query is sent, to the registry installs use, reached as your package manager reaches it (see
  [behind a company proxy](#requirements)), or to the one the `packages.searchRegistry` setting names. A registry
  without search is asked for the package of that exact name.
- **Secrets** in the workspace's `.env`, or `nimbo secrets set --name STRIPE_SECRET_KEY` (it asks for the value): a server
  cell reads `env.STRIPE_SECRET_KEY`, redacted from every output, log and bridge result. Client cells see only
  `PUBLIC_*` and `*_PUBLISHABLE_KEY` names. Settings > Secrets (user settings only, so a cloned repository cannot change
  them) holds the levers: show secrets in outputs while saved files, exports and agents keep `***`, multi-provider
  key-prefix detection (AWS, GitHub, OpenAI, Anthropic, Slack, Google, npm, Stripe), your own patterns, and
  `secrets.allowLiveKeys`, without which live keys never reach the kernel. Each secret can carry flags, set in the
  Secrets form or with `nimbo secrets flag`: Live, Public (client cells read it), Show in outputs, and a note. They live
  in `.nimbo/secrets.json`, names only; Public and Show from a cloned repository wait for you to accept them. The
  Secrets, Packages, Routes and Bridge sections show the line of code that uses each one, ready to copy.

### Run

- Run a cell, all, everything above, a cell and its dependents, or only the stale ones; interrupt (preserving kernel
  state) and restart the kernel.
- A dependency graph marks the cells whose inputs changed as **stale**; nothing re-runs behind your back unless
  `execution.autoRunDependents` is on: then a cell's run re-runs its stale dependents, except cells marked manual.
- **Workspace hot-reload**: editing imported `./lib/*.ts` or `./lib/*.tsx` modules invalidates the module cache on both
  the server kernel and browser and marks dependent cells stale.
- The **bridge**: exported functions become async calls from client cells, exported values arrive as copies, and
  anything that cannot cross (a class instance, a live client) is refused with an error naming it.
- **Push events**: `emit("progress", data)` in a server cell reaches `on("progress", (data) => …)` in a client
  cell, live, for progress bars and dashboards fed by a loop or a timer.
- **HTTP routes** with standard `Request` and `Response`, served at `/n/<notebook>/<path>`; every request is logged
  under its cell and in the Activity log.
- Reload or leave the page and come back: the kernel keeps its state and the outputs stay, after a restart of nimbo
  too; run client cells again to rebuild what they drew. Notebooks autosave.

<img alt="Two cells: a server cell exports totalsByRegion, and a client cell awaits it and draws four bars; the Inspector's Bridge section shows the function's TypeScript signature, its caller cell 4 and the last call." src="docs/assets/readme/bridge-server-and-client-cells.png">

### Explore data

- One viewer for every result: **tree**, **grid** and **raw** views, search, copy as JSON, JavaScript or CSV, export
  to JSON, NDJSON, CSV or HTML, full screen.
- A **query bar** with interactive **Filter** chips and RFC 9535 **JSONPath** (`$[?@.amount > 250]`); pin a query to
  keep it on the cell.
- Built-in **SQL** in server cells via Node's native SQLite (`sql`), plus `display.table()`, `display.chart()`, and `display.http()` request/response cards with automatic secret redaction.
- Large values stay usable: the page receives the first part, the daemon keeps the whole value for queries and
  downloads.
- The **Inspector** lists every name the server and the page define, with the cell that defined it.

<img alt="A grid of 240 sales records with the query bar open in JSONPath mode; the query keeps the amounts over 250 and shows 70 matching rows." src="docs/assets/readme/output-viewer-query.png">

### Build UIs and App Mode

- **React TSX** directly in client cells with automatic `react/jsx-runtime`, **Vue 3** (`import { createApp } from "vue"`,
  or single-file components: `import Counter from "./Counter.vue"`), plain DOM, CSS imports, or any browser library from
  npm.
- **Reactive controls & charts**: `display.slider()`, `display.select()`, `display.input()`, `display.checkbox()`, and
  `display.chart()` wire live interactive dashboards in a few lines.
- **App Mode**: click **App Mode** in the toolbar (or run `nimbo app dashboard.nimbo.ts` / `?app`) to hide code cells
  and chrome and run any notebook as a clean local web app.
- Timers, listeners, mounted roots, and routes a cell registers are cleaned up when it runs again (`dispose(fn)` for
  your own). `display.iframe()` isolates a cell when needed.

<img alt="A notebook in App Mode: a title, a diagram, a table and an HTTP response without any code, with controls below." src="docs/assets/readme/app-mode.png">

### Work with agents

- **Live In-UI Agent** (`Cmd/Ctrl+L`): describe what you want and watch cells appear, packages install and code run in
  front of you. It answers in a line, since the cells show the rest, and lists what it changed to **Keep** or **Undo**;
  Undo takes back the agent's changes only, never what you wrote meanwhile. Select code and press `Cmd/Ctrl+Shift+K` to
  edit just those lines, or click **Fix with Agent** on a failing cell.
- **Agent, Plan or Ask**, and how far it may go: **Notebook** (its cells), **Workspace** (your files too) or **Full
  Auto** (everything, without asking, in every mode). Plan and Ask change nothing unless Full Auto is on. Claude Code,
  Codex, OpenCode 2 and HTTP endpoints can be held to the notebook; the other CLIs have a shell whatever they are told,
  so the menu shows **Workspace** for them.
- **Zero API keys required**: nimbo auto-detects local authenticated coding CLIs (**Claude Code**, **Antigravity CLI
  (`agy`)**, **Cursor CLI / Grok Build**, **Codex**, **Gemini CLI**, **OpenCode**) and wires them straight to
  `nimbo mcp`, or connects via HTTP to OpenAI-compatible / Ollama / corporate gateways and Anthropic endpoints.
- Every operation goes through one command registry, as a `nimbo` subcommand and as an **MCP** tool: add, edit, patch,
  move, format, search and run cells, read outputs as JSON, query them, type-check, rename, install packages, and check
  secrets. MCP serves a curated core set by default; `--tools=readonly` only looks and `--tools=all` serves everything.
- Each cell records who edited it last: you (the page, or the CLI with no agent named) or an agent (Live Agent, MCP, or
  the CLI naming one). An agent's edit that you have not reviewed keeps the code it replaced, shows both in the cell,
  removed lines in red over the added ones in green, with **Keep** and **Undo** on each change (`Alt+Shift+Y`,
  `Alt+Shift+N`) and on the whole cell; the Agent view streams live tool steps, surfaces missing
  secrets with one-click **Add secret**, and lists every edit to review.
- Each run keeps who asked for it, saved with the outputs: an agent's badge beside the execution count, `"run by
claude-code over MCP"` in `nimbo outputs` and HTML exports.
- An agent reads what a client cell renders: `nimbo cell snapshot <cell>` (MCP `cell_snapshot`) answers its visible
  text, its sanitised HTML with `--html`, and a PNG of it with `--image`, drawn by the tab or the headless page holding
  it. With `nimbo config set realm.headless true`, an agent working alone runs client cells in headless Chrome/Chromium.

<img alt="The Agent chat asks for paid orders only, a product filter and the biggest region first. In the notebook, cell 3 shows three changes: removed lines in red over the added lines in green, each with a check to keep it and an arrow to undo it; the row under the code does the same for the whole cell. A new cell with a product menu waits for review too." src="docs/assets/readme/agent-edit-review.png">

### Go back in time

- **Local history** keeps every version of a notebook by itself, no commits: what you typed, what an agent changed and
  what another program wrote to the file, by day, each with who made it and, for an agent, what it was asked. A click
  shows what changed; an arrow brings back the whole notebook or one cell, and that can be undone too.
- **Deleted cells** and, on Home, **deleted notebooks** wait to be restored. Search finds code that is long gone, and
  **Cell History** in a cell's menu shows one cell alone.
- In the chat, the clock on any message shows the notebook as it was **before that message**, to compare or go back to.
- Agents have it as well (`nimbo history`, `history_list`, `history_diff`, `history_restore`): ask one to bring back the
  cell you deleted yesterday. No command lets them erase it, and only you can change how long it is kept.
- It stays on your machine, outside the project (`~/.local/share/nimbo/history`), so `git clean` or a fresh clone does not
  lose it and it is never shared with the folder. Versions go after 30 days, or past 100 MB a workspace, the oldest first
  (`history.keepDays`, `history.maxMegabytes`, `history.enabled`, in your own settings). Outputs are not kept. A secret in `.env` is kept as its name, not its value, and one you move there from a cell is taken out of the older versions too; a value shorter than `secrets.minLength` (8) is not treated as a secret.

<img alt="The History view lists a notebook's versions of the day: cells you added and deleted, what Claude was asked, an edit made by another program, each with its lines added and removed. One of Claude's versions is open beside it, the old code of a cell on the left and the new on the right. A deleted cell waits below the list." src="docs/assets/readme/local-history.png">

### Plain-text files and exports

- A **`.nimbo.ts`** notebook is a valid plain-text TypeScript file separated by `// %% [server]`, `// %% [client]`, and
  `// %% [markdown]` markers. Open notebooks directly in VS Code, Cursor, or Neovim and review clean, line-by-line
  `git diff`s with zero merge-tool setup. Every cell has an id: write a cell by hand without one and nimbo adds it when
  it opens the file.
- Secrets never enter the notebook file; the last outputs, collapsed cells, pinned views and agent reviews live in
  gitignored `.nimbo/state/`.
- `nimbo export` writes a notebook as a standalone single-file HTML page (`nimbo export page.html`), App Mode HTML
  (`nimbo export app.html --app`), or plain TypeScript (`nimbo export script.ts --ts`).

### Keyboard and workspace

- VS Code's keys (`Cmd/Ctrl+Shift+P`, `Cmd/Ctrl+L` for Live Agent, `Cmd/Ctrl+Shift+K` for inline cell prompt,
  `Alt+Shift+F` to format cell, `Cmd/Ctrl+Enter`, `Shift+Enter`, `Cmd/Ctrl+/` and `Shift+Alt+A` to comment) and
  Jupyter's command-mode keys (`A`, `B`, `D D`, `Shift+S` for a server cell, `Shift+C` for a client cell), every one
  rebindable in the Keyboard Shortcuts editor (`Cmd/Ctrl+K Cmd/Ctrl+S`) or `keybindings.json`.
- Optional **`editor.formatOnRun`** automatically prettifies cells before executing them.
- Drag cells to reorder them, give them titles, fold them (Fold All Cells, Unfold All Cells, Fold All Other Cells), and
  collapse a heading's whole section.
- Find in a cell's editor and in any output, with the match count in the field; every icon names itself in a tooltip.
- **Help search & Command Palette**: search across **Settings**, **Commands**, **Keyboard Shortcuts**, and **Cells**
  directly from the **Help** menu or `Cmd/Ctrl+Shift+P` and jump straight to any option.
- Light and dark themes, several code colour themes, and settings at user and workspace scope, as in VS Code (a
  Settings page, or `nimbo config`).
- **Home** lists the workspace's notebooks with search and a preview, and opens the tutorial and the examples.

## Use it with your coding agent

Register the MCP server once (or use the built-in Live Agent directly inside nimbo):

```sh
nimbo mcp install
```

It adds nimbo to Claude Code (user scope) and VS Code when they are installed, and prints the JSON entry for Claude
Desktop, Cursor and other MCP clients. By default `nimbo mcp` exposes a **focused core set** (`notebook_*`, `cell_*`,
`kernel_*`, `language_diagnostics`, `language_rename`, `packages_add`, `secrets_list`, etc.) to keep prompt context
lean; pass `--tools=all` (or `NIMBO_MCP_TOOLS=all`) to expose every public command.

The server works on the workspace of the folder the agent runs in, and starts nimbo when a tool needs it. Agents that
prefer a shell can use the `nimbo` CLI directly: every command takes `--json`. Over MCP an agent's edits always wait for
your review. Over the CLI they do when an agent is named: nimbo recognises Claude Code, Codex, Gemini CLI, Cursor / Grok
Build, Qwen Code, OpenCode, Kilo Code, Crush, Goose, Copilot and Amp by the variables they set in their shells, and any
other names itself with `NIMBO_AGENT=<name>` or `--agent <name>`. Without a name, the CLI is you at a terminal.
`nimbo status` says which it is.

To add it by hand instead, the server is the command `nimbo mcp` over stdio:

```sh
claude mcp add --scope user nimbo -- nimbo mcp     # Claude Code
```

```json
{
  "mcpServers": {
    "nimbo": { "command": "nimbo", "args": ["mcp"] }
  }
}
```

The JSON form goes in Claude Desktop's `claude_desktop_config.json`, Cursor's `~/.cursor/mcp.json` or any client that
reads `mcpServers`. `nimbo mcp install --print` prints these with the full path of your install.

Then ask, for example:

> Open `sales.nimbo.ts`, add a server cell that groups orders by region with SQLite, and add a client cell with a bar
> chart and min-total slider.

> Run every stale cell in `report.nimbo.ts`, then list the cells that still fail and fix the type errors.

> Snapshot the rendered chart in cell 4 of `dashboard.nimbo.ts` and verify every region label is visible.

The agent reads and writes cells, runs them and gets the outputs as JSON, never by scraping the page. Its edits show
in the page as they happen, marked with its name for you to review. Client cells run in the browser, so they need the
notebook open in a tab, or the setting `realm.headless` on, which runs them in a headless Chrome on your machine.

## Examples

Six notebooks ship with nimbo. Open one from Home (**Examples**), or copy it into the workspace from a terminal:

```sh
nimbo examples copy --name 06-app-dashboard && nimbo open 06-app-dashboard.nimbo.ts
```

| Example                | What it shows                                                                                                        |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `01-data`              | 3,000 generated orders through the tree, the grid, raw JSON, Filter chips, and JSONPath                              |
| `02-client-ui`         | A small interface in client cells: drawing, events, shared state and a timer that cleans up                          |
| `03-payments`          | A Stripe payment end to end: a server cell, a webhook route and a client cell (works without keys, with sample data) |
| `04-routes-and-agents` | A small HTTP API called with `curl`, the Activity log, failures, and an agent's edit to review                       |
| `05-vue`               | Vue 3 components, state shared across cells and a server function called from a component                            |
| `06-app-dashboard`     | Plain-text `.nimbo.ts` full-stack dashboard: SQLite SQL, `display.http()`, reactive controls, charts, and App Mode   |

## CLI at a glance

| Command                                           | What it does                                                    |
| ------------------------------------------------- | --------------------------------------------------------------- |
| `nimbo`                                           | Open Home, the list of the workspace's notebooks                |
| `nimbo open [file.nimbo.ts]`                      | Open a notebook, creating it if needed; runs nimbo until Ctrl+C |
| `nimbo app [file.nimbo.ts]`                       | Open a notebook in App Mode (markdown and live outputs only)    |
| `nimbo ls`                                        | The cells: id, type, status, stale, who edited it               |
| `nimbo cell add --type server --source '…' --run` | Add a cell and run it                                           |
| `nimbo cell format --cell <id>`                   | Format a cell's TypeScript / TSX code                           |
| `nimbo run <cell>` · `--all` · `--stale`          | Run cells and print their outputs                               |
| `nimbo outputs <cell> --query '$[?@.total > 50]'` | Read or query an output (JSONPath, `--format csv`)              |
| `nimbo check`                                     | Type errors, without running anything                           |
| `nimbo add <package>`                             | Install npm packages into the workspace                         |
| `nimbo search <query>`                            | Search the npm registry                                         |
| `nimbo history list` · `restore --version <n>`    | Earlier versions of a notebook, and bringing one back           |
| `nimbo export page.html [--app \| --ts]`          | Export as standalone HTML, App Mode HTML, or plain TypeScript   |
| `nimbo config set ui.theme dark`                  | Change a setting (`--user` or `--workspace`)                    |
| `nimbo mcp [--tools=core\|readonly\|all]`         | Run the MCP server over stdio (the core tools by default)       |
| `nimbo stop`                                      | Stop nimbo for this workspace                                   |

`nimbo --help` lists everything; `nimbo <command> --help` gives each one's flags. The CLI reference is in
[packages/cli/README.md](packages/cli/README.md) and the MCP server's in [packages/mcp/README.md](packages/mcp/README.md).

## How it works

- `nimbo open` starts one **daemon** per workspace folder, listening on 127.0.0.1 with a token.
- Each open notebook gets its own **Node kernel**, a child process: a runaway loop never freezes the daemon, Interrupt
  keeps the kernel's state, Restart starts a fresh one.
- The **page** is a client of the daemon and runs the client cells. The CLI, the MCP server, and the Live In-UI Agent
  are clients too; all go through one registry of commands, so none can do what the others cannot.
- A client cell's call to a server function goes page → daemon → kernel and back, its arguments and result copied and
  the result redacted on the way.
- The **`.nimbo.ts`** file is plain-text TypeScript next to your code; secrets live in `.env`.

```mermaid
flowchart LR
  page["Browser page<br/>client cells"]
  cli["nimbo CLI"]
  agent["Coding agent /<br/>Live Agent"] --> mcp["nimbo mcp"]
  daemon["nimbo daemon<br/>127.0.0.1, one per workspace"]
  k1["Node kernel<br/>notebook A"]
  k2["Node kernel<br/>notebook B"]
  files[("hello.nimbo.ts<br/>.env")]
  web["curl, webhooks"]
  page <-->|"WebSocket, token"| daemon
  cli -->|"HTTP, token"| daemon
  mcp -->|"HTTP, token"| daemon
  web -->|"/n/notebook/path"| daemon
  daemon <--> k1
  daemon <--> k2
  daemon --- files
```

## Security and privacy

- nimbo listens on 127.0.0.1 only. Its API needs the workspace's token and checks the `Host` and `Origin` headers;
  the page's address carries the token (`HttpOnly; SameSite=Strict` cookie + `Sec-Fetch-Site` checks).
- Routes under `/n/<notebook>/…` answer without a token, so that webhook senders can reach them. They are still on
  127.0.0.1 unless you forward them yourself (for example with `stripe listen`).
- Secrets stay in `.env`, out of the notebook file, and are redacted from outputs, logs and bridge results. Showing them
  in the page is your choice (`secrets.showInOutputs`); saved files, exports and what agents read stay redacted unless
  you turn that off too, and live keys (by prefix, or flagged Live) stay out of the kernel until you allow them. A
  `.nimbo/secrets.json` that comes with a repository can only add protection until you accept what it relaxes.
- No telemetry and no account: nimbo sends nothing about you or your notebooks anywhere. It uses the network only where
  a feature needs it (installing and searching packages, or the AI backend you choose when using Live Agent), and your
  cells do whatever their code does.
- A notebook runs code with your permissions. Open only notebooks you trust, and review what an agent changed.

## Status and roadmap

nimbo is early. The kernel, the bridge, routes, the output viewer and query engine, plain-text `.nimbo.ts`
format, React TSX / Vue 3 support, App Mode, Live Agent, the CLI, and the MCP server are built and tested against the
real components (Node kernel, language service, Playwright browser journeys). Expect rough edges in the UI and changes
before 1.0.

Known limits today:

- `.vue` files take plain CSS (no Sass or Less, no `<style module>`), no custom blocks and no JSX; server cells
  cannot import them (no server-side rendering).

Planned, not yet available:

- A desktop app
- Windows support

## Update and uninstall

```sh
nimbo upgrade   # detects Homebrew, npm, pnpm, yarn, or bun automatically (alias: nimbo update)
```

Or update / uninstall directly with your package manager:

```sh
# npm
npm update -g @7sstudio/nimbo
npm uninstall -g @7sstudio/nimbo

# Homebrew
brew upgrade 7sStudio/nimbo/nimbo
brew uninstall nimbo
```

Neither touches your notebooks, nor their local history in `~/.local/share/nimbo/history`.

## Requirements

- macOS or Linux, arm64 or x64, with **Node.js 24+ LTS**.
- A current Chromium-based browser, Firefox or Safari, on a laptop or desktop screen.

**Behind a company proxy.** nimbo reaches the npm registry as your package manager does: the registry, proxy,
certificates (`cafile`, `ca`, `NODE_EXTRA_CA_CERTS`, the system's trust store) and credentials of `.npmrc` and the
`npm_config_*` variables, or of `.yarnrc.yml` in a yarn workspace; `HTTPS_PROXY` and `NO_PROXY` work too.

## Building from source

For contributors. You need **Node 24+ LTS** and **pnpm 12**.

```sh
pnpm install && pnpm hooks
pnpm build
alias nimbo="node $PWD/packages/cli/dist/main.js"
```

After a change under `packages/ui`, `pnpm --filter @jsnb/ui build` and a reload of the tab are enough; any other
package needs `pnpm build` and a restart of nimbo. Run `pnpm pack:npm` to build a standalone publishable tarball in
`dist-npm/`. See [AGENTS.md](AGENTS.md) and [CONTRIBUTING.md](CONTRIBUTING.md) for conventions, package boundaries, and
test commands.

## Contributing

Issues are welcome: bugs with the steps to reproduce them, rough edges you hit, and features you miss. For a larger
change, open an issue first so we can agree on the shape. See [CONTRIBUTING.md](CONTRIBUTING.md).

## Licence

Apache License 2.0. Copyright 2026 7sStudio. See [LICENSE](LICENSE) and [NOTICE](NOTICE).

Jupyter is a trademark of LF Charities; nimbo is not affiliated with Project Jupyter.
