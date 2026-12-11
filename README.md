<div align="center">

<h1>nimbo — a Jupyter-style notebook for JavaScript and TypeScript</h1>

<p><strong>Server code and browser code live in the same plain-text TypeScript file: server cells run in Node.js, client cells run in the page with TSX/React or Vue, and client cells call exported server functions with full TypeScript types.</strong></p>

<p>
<a href="LICENSE"><img alt="License: Apache 2.0" src="https://img.shields.io/badge/license-Apache%202.0-blue"></a>
<img alt="Node 22+ LTS" src="https://img.shields.io/badge/Node-22%2B%20LTS-339933?logo=nodedotjs&amp;logoColor=white">
<img alt="Plain-text .nimbo.ts" src="https://img.shields.io/badge/format-.nimbo.ts-3178c6">
</p>

</div>

```sh
pnpm install && pnpm build
alias nimbo="node $PWD/packages/cli/dist/main.js"

nimbo open hello.nimbo.ts   # open or create a plain-text TypeScript notebook
nimbo app hello.nimbo.ts    # run it in App Mode (markdown + live outputs only)
nimbo mcp                   # curated 24-tool MCP server over stdio
```

## Why nimbo

- **Server and browser in one file.** Server cells run in a persistent Node.js kernel; client cells run in the browser page. `export` a function in a server cell and `await` it in a client cell across a typed RPC bridge while secrets stay on the server.
- **Plain-text `.nimbo.ts` format.** Notebooks are valid TypeScript files separated by `// %% [server]`, `// %% [client]`, and `// %% [markdown]` markers (with legacy `.jsnb` JSON read support). Open them in VS Code, Cursor, or Neovim, and review clean git diffs. Transient UI chrome (collapsed cells, output views, agent review diffs) lives in gitignored `.nimbo/state/`.
- **First-class TSX / React, Vue 3 SFCs, and CSS.** Write React JSX directly in client cells with automatic `react/jsx-runtime`, import workspace `.tsx`, `.vue`, and `.css` files, and let Nimbo clean up mounted roots, timers, and listeners on re-run.
- **Built-in visuals, reactive controls, and App Mode.** Render zero-dependency SVG charts with `display.chart()`, wire interactive controls with `display.slider()`, `display.select()`, `display.input()`, and `display.checkbox()`, and launch any notebook as a standalone local app with `nimbo app <file>` (`?app`).
- **Full TypeScript IntelliSense & local module hot-reload.** Cross-cell and cross-bridge completions, hover, signature help, go-to-definition, rename, and diagnostics honor your workspace's `tsconfig.json` (including `paths` aliases). Editing local `./lib/*.ts` files hot-reloads in both client and server cells and marks dependent cells stale.
- **HTTP routes in one line.** `route("POST /webhook", handler)` serves real Fetch `Request`/`Response` endpoints at `/n/<notebook>/<path>` with live request logs under the cell.
- **Built for coding agents.** Every workflow works over the CLI (`--json`) and a curated **24-tool MCP server** (`<20 KiB` schema payload by default; `--tools=all` exposes the full registry). Agent edits are tracked for review and one-click revert.

## Plain-text `.nimbo.ts` example

```ts
// %% [markdown] id=c_000001
/*
# Orders Explorer
*/

// %% [server] id=c_000002 title="Load orders"
const orders = [
  { customer: "Ada", region: "EU", total: 420, status: "paid" },
  { customer: "Grace", region: "US", total: 180, status: "paid" },
  { customer: "Linus", region: "EU", total: 990, status: "paid" },
];

export function byRegion(minTotal: number) {
  return orders.filter((o) => o.total >= minTotal);
}

// %% [client] id=c_000003
const min = display.slider({ label: "Min total", min: 0, max: 1000, step: 50, value: 100 });
const chartHost = display.div();

async function render(threshold: number) {
  const rows = await byRegion(threshold);
  chartHost.replaceChildren();
  display.chart(rows, { type: "bar", x: "customer", y: "total", title: `Orders ≥ ${threshold}` });
}

min.onChange((v) => void render(v));
await render(min.value);
```

## Features

### Execution & reactivity

- **Persistent Node.js kernel** per notebook with top-level `await`, cross-cell scope, safe same-thread interrupt (preserves kernel state), and restart.
- **Dependency graph & staleness tracking** with optional `execution.autoRunDependents` (respecting `manual` cells).
- **Push events**: `emit("progress", data)` in server cells streams live to `on("progress", fn)` in client cells.
- **Secrets management**: `.env` values are read via `env.NAME`, redacted across outputs, streams, logs, and bridge responses, with multi-provider key-prefix detection (AWS, GitHub, OpenAI, Anthropic, Slack, Google, npm, Stripe) and user-only security policies.

### Data exploration

- **Output viewer** with **Tree**, **Grid**, and **Raw** views, search, copy/export (JSON, NDJSON, CSV, HTML), and large-value truncation with on-demand full download.
- **Query bar & API** supporting Filter chips, RFC 9535 **JSONPath**, and safe **JavaScript expressions** (`$.filter(...)`).

### CLI at a glance

| Command                                | What it does                                                    |
| -------------------------------------- | --------------------------------------------------------------- |
| `nimbo`                                | Open Home (workspace notebook list)                             |
| `nimbo open [file.nimbo.ts]`           | Open or create a notebook in the browser                        |
| `nimbo app [file.nimbo.ts]`            | Open a notebook in App Mode (markdown + live outputs only)      |
| `nimbo ls`                             | List cells with ID, type, status, stale state, and last editor  |
| `nimbo run <cell> \| --all \| --stale` | Run cells and print outputs                                     |
| `nimbo outputs <cell>`                 | Read or query cell outputs (`--query` JSONPath, `--format csv`) |
| `nimbo check`                          | Run TypeScript diagnostics across all cells                     |
| `nimbo add <package>`                  | Install npm packages into the workspace                         |
| `nimbo export page.html`               | Export a notebook as a standalone HTML page                     |
| `nimbo mcp [--tools=core\|all]`        | Run the MCP server over stdio (24 core tools by default)        |
| `nimbo stop`                           | Stop the workspace daemon cleanly                               |

## Using with coding agents (MCP)

```sh
claude mcp add --scope user nimbo -- nimbo mcp
```

Or in `.mcp.json` / Cursor / Claude Desktop:

```json
{
  "mcpServers": {
    "nimbo": { "command": "nimbo", "args": ["mcp"] }
  }
}
```

By default `nimbo mcp` exposes 24 focused core tools (`notebook_*`, `cell_*`, `kernel_*`, `language_diagnostics`, `language_rename`, `packages_add`, `secrets_list`, etc.) without verbose `outputSchema` bloat. Pass `--tools=all` (or `NIMBO_MCP_TOOLS=all`) to expose every public registry command.

## Architecture

- One local **daemon** per workspace listening on `127.0.0.1` with constant-time bearer tokens, `Host`/`Origin` DNS-rebinding guards, `HttpOnly; SameSite=Strict` page cookies, and opaque-origin sandboxed `/n/` routes.
- Each open notebook runs its own **Node.js kernel** child process with `module.registerHooks` workspace hot-reload.
- The **browser UI** is a pure event-sourced mirror over the daemon's sequenced event stream, with lazy-mounted CodeMirror 6 editors and `--nimbo-*`-prefixed CSS custom properties.

## Requirements & building from source

Requires **Node 22+ LTS** and **pnpm 12**.

```sh
pnpm install
pnpm hooks
pnpm build
```

See [AGENTS.md](AGENTS.md) for package layout, conventions, and targeted test commands, and [docs/00-overview.md](docs/00-overview.md) for the specification.

## License

Apache License 2.0. Copyright 2026 7sStudio. See [LICENSE](LICENSE) and [NOTICE](NOTICE).
