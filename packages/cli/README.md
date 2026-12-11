# `@jsnb/cli`

The `nimbo` command-line interface. Every command supports `--json` and talks to the workspace daemon over `127.0.0.1` with the workspace bearer token (`.nimbo/server.json`).

## Common Shortcuts

| Command                                                                                 | Description                                                    |
| --------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| `nimbo`                                                                                 | Open Home (workspace notebook list)                            |
| `nimbo open [path] [--app] [--no-browser] [--background]`                               | Open or create a `.nimbo.ts` notebook in the browser           |
| `nimbo app [path]`                                                                      | Open a notebook in App Mode (markdown + live outputs only)     |
| `nimbo ls`                                                                              | List cells with ID, type, status, stale state, and last editor |
| `nimbo cat <cell>`                                                                      | Print a cell's exact source                                    |
| `nimbo run <cell...> \| --all \| --above <c> \| --deps <c> \| --stale`                  | Run cells and stream outputs                                   |
| `nimbo outputs <cell> [--where ...] [--query ...] [--format pretty\|json\|ndjson\|csv]` | Read or query cell outputs                                     |
| `nimbo check`                                                                           | Run TypeScript diagnostics across all cells                    |
| `nimbo add <pkg...>` / `nimbo search <query>`                                           | Install or search npm packages                                 |
| `nimbo export <out.html>`                                                               | Export a notebook as standalone HTML                           |
| `nimbo mcp [--tools=core\|all]`                                                         | Run the stdio MCP server                                       |
| `nimbo config get\|set\|unset`                                                          | Read or change user/workspace settings                         |
| `nimbo status` / `nimbo stop` / `nimbo serve` / `nimbo doctor` / `nimbo upgrade`        | Inspect, manage, or upgrade nimbo                              |

Run `nimbo --help` or `nimbo <command> --help` for full flags and generated domain commands (`notebook`, `cell`, `kernel`, `language`, `packages`, `secrets`, `settings`, `examples`, `cache`).
