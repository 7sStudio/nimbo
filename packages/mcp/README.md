# `@jsnb/mcp`

The Nimbo MCP server over stdio (`nimbo mcp`).

## Tool Surface

By default `nimbo mcp` exposes **32 curated core tools** (`<20 KiB` total `tools/list` payload, without verbose `outputSchema`) covering notebook/cell CRUD & surgical `cell_patch`, cross-cell `notebook_search`, execution, outputs, JSONPath/filter queries, client snapshots, TypeScript diagnostics, live `kernel_scope`, package install, secrets listing, earlier versions (`history_list`, `history_diff`, `history_restore`), and kernel control.

Pass `--tools=readonly` (or `NIMBO_MCP_TOOLS=readonly`) to expose only the read-only core subset (16 tools, hard-blocking mutations), or `--tools=all` (or `NIMBO_MCP_TOOLS=all`) to expose every public command in `@jsnb/core`'s registry.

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
