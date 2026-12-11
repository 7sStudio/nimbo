# `@jsnb/mcp`

The Nimbo MCP server over stdio (`nimbo mcp`).

## Tool Surface

By default `nimbo mcp` exposes **24 curated core tools** (`<20 KiB` total `tools/list` payload, without verbose `outputSchema`) covering notebook/cell CRUD, execution, outputs, JSONPath/filter queries, client snapshots, TypeScript diagnostics & rename, package install, secrets listing, and kernel control.

Pass `--tools=all` (or set `NIMBO_MCP_TOOLS=all`) to expose every public command in `@jsnb/core`'s registry.

## Client Setup

```sh
claude mcp add --scope user nimbo -- nimbo mcp
```

```json
{
  "mcpServers": {
    "nimbo": { "command": "nimbo", "args": ["mcp"] }
  }
}
```
