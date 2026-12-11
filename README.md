<div align="center">

<h1>nimbo</h1>

<p><strong>A local full-stack notebook for JavaScript &amp; TypeScript — built for humans and coding agents.</strong><br/>
Server code runs in Node.js, UI code runs in the browser with React TSX or Vue, and a built-in Live Agent writes, installs, runs, and debugs cells right in front of you — with zero API keys.</p>

<p>
  <a href="LICENSE"><img alt="License: Apache 2.0" src="https://img.shields.io/badge/license-Apache%202.0-blue" /></a>
  <img alt="Node 22+ LTS" src="https://img.shields.io/badge/Node-22%2B%20LTS-339933?logo=nodedotjs&amp;logoColor=white" />
  <img alt="Plain-text .nimbo.ts" src="https://img.shields.io/badge/format-.nimbo.ts-3178c6" />
  <img alt="MCP 26 Tools" src="https://img.shields.io/badge/MCP-26%20tools-7c3aed" />
</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/hero-dark.png" />
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/readme/hero-light.png" />
  <img alt="Nimbo notebook running SQL, HTTP inspector, typed bridge, and live agent bar" src="docs/assets/readme/hero-dark.png" width="100%" />
</picture>

</div>

---

## Install

Requires **Node.js 22+**. Works out of the box on macOS, Linux, and corporate npm/Artifactory mirrors.

```sh
# Try immediately with npx
npx nimbo

# Or install globally with npm / pnpm
npm install -g nimbo

# Or install on macOS via Homebrew
brew install 7sStudio/nimbo/nimbo
```

### Quick Start

```sh
nimbo                        # open the workspace Home page
nimbo open hello.nimbo.ts    # create or open a plain-text TypeScript notebook
nimbo app hello.nimbo.ts     # launch it in App Mode (clean interactive dashboard, no code chrome)
```

---

## At a Glance

<div align="center">
  <img alt="Nimbo features bento grid" src="docs/assets/readme/bento-dark.png" width="100%" />
</div>

---

## What Makes Nimbo Different

### 1. Live In-UI Agent — Zero API Keys Required

Type what you want in the bottom prompt bar (`⌘L`), pick a starter on an empty notebook, or press `⌘⇧K` / click **Fix with Agent** on any errored cell.

- **Uses your existing login**: auto-detects local authenticated CLIs (**Claude Code**, **Cursor CLI**, **Codex**, **Gemini CLI**, **Grok Build**, **OpenCode**) and plugs Nimbo's MCP server into them automatically.
- **Works on company laptops**: notebook-scoped by default (strict Nimbo MCP tools only, zero hidden shell commands), plus an optional built-in **HTTP driver** for OpenAI-compatible gateways (LiteLLM, Ollama, Azure, Bedrock proxies) or Anthropic configured in User Settings.
- **Full transparency & review**: watch packages install, cells appear, errors self-heal, and every agent edit highlighted in the gutter (`Mark reviewed`, `Revert`, `Full diff`, and `run by <agent> over MCP`).

### 2. Server + Browser TypeScript in One Plain-Text `.nimbo.ts` File

Notebooks are plain TypeScript files separated by `// %% [server]`, `// %% [client]`, and `// %% [markdown]` markers (legacy `.jsnb` JSON files still open seamlessly). Edit them in Nimbo, VS Code, Cursor, or Neovim with clean Git diffs.

````ts
// %% [markdown] id=c_ap0001
/*
# Orders Explorer
```mermaid
flowchart LR
  SQL["Server SQL (node:sqlite)"] --> RPC["Typed Bridge RPC"] --> CHART["Live Chart"]
````

*/

// %% [server] id=c_ap0002
sql.from("orders", [
{ city: "Paris", category: "Hardware", revenue: 420 },
{ city: "Tokyo", category: "Software", revenue: 920 },
]);

export function queryRevenue(minRevenue: number) {
return sql`SELECT city, SUM(revenue) AS total FROM orders WHERE revenue >= ${minRevenue} GROUP BY city ORDER BY total DESC`;
}

// %% [client] id=c_ap0003
const minRev = display.slider({ label: "Min order ($)", min: 0, max: 900, step: 50, value: 0 });

// %% [client] id=c_ap0004
const rows = await queryRevenue(minRev.value);
display.chart(rows, { type: "bar", x: "city", y: "total", title: `Revenue (min $${minRev.value})` });

````

### 3. Batteries Included — Zero Boilerplate
- **Built-in SQLite (`sql`)**: zero-dependency SQL powered by Node's native `node:sqlite` — query arrays (`sql.from`), CSV/JSON files (`sql.load("sales", "sales.csv")`), and parameterized templates (`` sql`SELECT ...` ``).
- **React JSX / TSX & Vue 3**: return a JSX or DOM element directly from a client cell to auto-mount it (or call `display.react(el)`), with automatic unmount & timer cleanup on re-run.
- **Reactive Controls & App Mode**: `display.slider()`, `display.select()`, `display.input()`, and `display.checkbox()` automatically re-run downstream dependent cells. Run `nimbo app <file>` to present any notebook as a clean local app:

<div align="center">
  <img alt="Nimbo App Mode interactive dashboard" src="docs/assets/readme/app-mode.png" width="90%" />
</div>

- **HTTP Inspector & Secret Guards**: `display.http(response)` renders status badges, latency, expandable headers, and formatted JSON while automatically masking `authorization`, `cookie`, and API keys as `***`. Workspace `.env` secrets are never leaked into outputs, logs, exports, or agent contexts.
- **Pele Mermaid Diagrams**: crisp, fast Mermaid diagrams in Markdown cells, `display.mermaid()`, and static HTML exports.
- **TypeScript IntelliSense & Code Formatting**: cross-cell & cross-bridge hover, completions, signature help, go-to-definition, symbol rename, `tsconfig.json` `paths` support, local `./lib/*.ts` hot-reload, plus built-in TS/TSX formatting (`Alt+Shift+F` / **Auto-prettify on run** setting).
- **Flexible Exports**:
  - `nimbo export report.html` — self-contained HTML page (strict CSP, zero `<script>`, inline Pele SVG diagrams, redacted secrets)
  - `nimbo export --app dashboard.html` — clean App Mode report with code blocks hidden
  - `nimbo export --ts script.ts` — standalone runnable TypeScript server script

---

## CLI & External MCP Usage

| Command | What it does |
| --- | --- |
| `nimbo` / `nimbo open <file.nimbo.ts>` | Open Home or a notebook in your browser |
| `nimbo app <file.nimbo.ts>` | Launch a notebook in App Mode (`?app`) |
| `nimbo run --all` / `--stale` | Execute cells from the terminal (`--json` supported) |
| `nimbo check` | Run TypeScript diagnostics across all cells |
| `nimbo add <pkg>` | Install npm packages into the workspace |
| `nimbo cell format` | Prettify one or all code cells |
| `nimbo export [--app \| --ts] <out>` | Export HTML, App Mode HTML, or runnable `.ts` |
| `nimbo mcp [--tools=core \| all]` | Start the curated **26-tool** MCP server over stdio |
| `nimbo stop` | Stop the local workspace daemon |

Connect Nimbo to external coding agents (Claude Code, Cursor, Codex, etc.):

```sh
claude mcp add --scope user nimbo -- nimbo mcp
````

```json
{
  "mcpServers": {
    "nimbo": { "command": "nimbo", "args": ["mcp"] }
  }
}
```

---

## Contributing & Development

Nimbo is a pnpm TypeScript monorepo (`Node 22+`, `pnpm 12`). See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the package graph.

```sh
pnpm install && pnpm hooks
pnpm build                  # build all packages + UI
pnpm typecheck && pnpm lint # strict TS, ESLint (0 warnings), Stylelint
pnpm depcruise              # verify package boundaries
pnpm pack:npm               # build standalone publishable dist-npm/nimbo-*.tgz
```

## License

Apache-2.0 — see [LICENSE](LICENSE).
