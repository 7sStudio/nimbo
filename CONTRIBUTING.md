# Contributing

## Toolchain

Node 24+ LTS (or Node 26 via `.nvmrc` / `nvm use`) and pnpm 12.26.0, the version pinned in `packageManager`. Install pnpm globally if needed (`npm i -g pnpm@12.26.0`), then run `pnpm install` once, `pnpm hooks` once to install the git hooks (there is no lifecycle script), and `pnpm run ci` to run the full pipeline locally before a pull request; `STAGES=lint,typecheck pnpm run ci` runs a subset, and every stage is also a root script (`pnpm lint`, `pnpm format:check`, `pnpm knip`, `pnpm depcruise`, `pnpm typecheck`, `pnpm test`, `pnpm build`, `pnpm test:integration`, `pnpm test:browser`, `pnpm test:contract`, `pnpm size`, `pnpm test:security`, `pnpm test:acceptance`).

## Branches

`main` is protected: work on a branch and open a pull request. A git worktree under `.worktrees/` (git-ignored) keeps the main checkout clean:

```sh
git worktree add .worktrees/<branch> -b <branch> main
```

## Commits

Conventional Commits with the package or repository area as scope (enforced by `commitlint.config.js`). The scopes are the thirteen packages (`core`, `tokens`, `transform`, `language`, `kernel-node`, `runtime-web`, `server`, `client`, `output-view`, `query-json`, `ui`, `cli`, `mcp`) plus `repo`, `docs`, `tools` and `ui-theme`; the subject starts in lower case; commitlint rejects anything else. Examples:

```
feat(kernel-node): interrupt through the inspector
fix(output-view): keep the grid header sticky while scrolling
chore(repo): pin pnpm 12.26.0
```

One unit of work per commit: a feature with its tests and docs. A user-visible change ships with a changeset (`pnpm changeset`); `output-view` and `query-json` are versioned on their own, and the rest ships together.

## Code and tests

Follow the conventions and gates in [AGENTS.md](AGENTS.md) and [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): `pnpm lint` (ESLint, Stylelint), `pnpm format:check`, `pnpm typecheck`, `pnpm knip`, and `pnpm depcruise` must be green. Coverage is 90 % lines for the kernel and the backend data logic (`core`, `transform`, `kernel-node`, `query-json`), never lowered there; no other package has a floor, and the UI is verified live with Playwright journeys at a 14 inch laptop and a large display. Coverage counts every source file of a floored package, tested or not, so an untested file is 0 %. `kernel-node` is unit-tested in-process (its `scope/`, `outputs/`, `builtins/` and `ipc/` modules import without forking; only its `main.ts` is excluded), and `runtime-web` runs in Chromium through Vitest browser mode; Playwright end-to-end runs never count toward the floor.

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for package responsibilities, file formats, and security boundaries.

While iterating, run only the affected tests (see [AGENTS.md](AGENTS.md)); every feature that adds or changes a command, a setting or a file the app writes is checked for the CLI and the MCP server in the same change.
