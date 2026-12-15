# Nimbo Architecture

Nimbo is a local JavaScript/TypeScript notebook: **server cells** run in a persistent Node.js kernel, **client cells** run in the browser page (supporting TSX/React, Vue 3 SFCs, `.css` imports, SVG charts, and reactive controls), and exported server functions cross a typed RPC bridge to client cells while keeping secrets on the server.

## Packages (`packages/`)

| Package | Responsibility |
| --- | --- |
| `core` | Notebook model, `.nimbo.ts` plain-text + legacy `.jsnb` parsers/serializers, dependency graph, staleness, wire serializer/redactor, settings schema, command registry |
| `transform` | Cell compiler (`ts.createSourceFile` lexical scope walk + LRU cache; automatic `react/jsx-runtime` support for client cells) |
| `kernel-node` | Persistent Node.js child kernel per notebook: same-thread inspector interrupt, secrets redaction, HTTP `route()` host, `module.registerHooks` transitive workspace hot-reload |
| `runtime-web` | Browser client realm: cell containers, Vue/React root auto-unmount, `display.chart()`, reactive controls, content-hashed `/npm/` module imports, RPC bridge client |
| `language` | TypeScript language service over 1-line-prefixed virtual `.ts`/`.tsx` cell files, workspace `tsconfig.json`, `ModuleResolutionCache`, shared `DocumentRegistry` |
| `query-json` | Filter chips, RFC 9535 JSONPath, and safe plain-JS expression (`createJsExprEngine`) query engines |
| `output-view` | Reusable Tree / Grid / Raw output viewer & query bar |
| `tokens` | `--nimbo-*`-prefixed design tokens & theme sheets |
| `server` | Local workspace daemon (`127.0.0.1`), HTTP/WS RPC & event stream, `/npm/` esbuild bundler (`.ts`/`.tsx`/`.vue`/`.css`), `/n/` sandboxed routes, `.nimbo/state/` sidecar persistence, language worker thread |
| `client` | Typed HTTP/WS API client + shared Node daemon discovery helpers |
| `ui` | Event-sourced Vue 3 workbench (lazy-mounted CodeMirror 6, Home, Settings, Keybindings, Diff, and `?app` App Mode) |
| `cli` | `nimbo` CLI (`open`, `app`, `run`, `ls`, `outputs`, `check`, `add`, `export`, `mcp`, `stop`) |
| `mcp` | Stdio MCP server strictly enforcing 26 curated core tools by default (`--tools=all` for full registry; mirrored by the Live Agent UI's **Safe tools** vs **Full tools** toggle) |

## File Format & Workspace Layout

- **Canonical format**: `.nimbo.ts` — valid TypeScript with `// %% [server]`, `// %% [client]`, and `// %% [markdown]` (`/* ... */`) cell markers. Legacy `.jsnb` JSON files remain readable and writable.
- **Transient UI/review state**: Stored in gitignored `.nimbo/state/<hash>.json` so collapsing cells, changing output views, or marking agent reviews never dirties `.nimbo.ts` source files.
- **Secrets**: Values live in `.env` (never committed); flags live in `.nimbo/secrets.json` (pending acceptance when cloned).

## Security Boundaries

- Daemon binds strictly to `127.0.0.1`, validates `Host`/`Origin` against DNS rebinding, authenticates with constant-time workspace tokens, and strips `?token=` from the address bar into `sessionStorage` on boot.
- `/ui/` and `/npm/` accept bearer tokens or a per-port `HttpOnly; SameSite=Strict` cookie with `Sec-Fetch-Site` checks.
- User HTTP routes under `/n/<notebook>/` run with `Content-Security-Policy: sandbox allow-scripts allow-forms` (opaque origin) and `X-Content-Type-Options: nosniff`.
- CJS export probing and `.vue` compilation run in isolated Node `--permission` child processes.
