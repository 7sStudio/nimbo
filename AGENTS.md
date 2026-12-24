# Working on nimbo

Guidance for contributors and coding agents. Nimbo is a local notebook for JavaScript and TypeScript: server cells run in a Node.js kernel, client cells run in the browser page, and humans (browser UI) and agents (`nimbo` CLI / `nimbo mcp`) drive the same notebook.

## Build, run and test

- **Node 24+ LTS** and **pnpm 12**: `pnpm install`, then `pnpm hooks` once for git hooks.
- `pnpm build` builds every package and the UI. Run the built CLI with `node packages/cli/dist/main.js open <file>.nimbo.ts`.
- While iterating, run only what a change touches:
  - `./node_modules/.bin/tsc -b packages/<pkg>` (and `./node_modules/.bin/vue-tsc --noEmit -p packages/ui/tsconfig.json` for UI);
  - `./node_modules/.bin/vitest run --project <project>` (see `tools/vitest-projects.ts`);
  - `./node_modules/.bin/playwright test --project browser-mbp14 -g <journey>` for live UI flows.
- `pnpm test:agents` checks the flags nimbo passes to the agent CLIs installed on this machine against their own help; `.github/workflows/agent-clis.yml` does it every day with the latest of all of them.
- `pnpm lint`, `pnpm knip`, and `pnpm depcruise` check style, unused code, and package boundaries (`.dependency-cruiser.cjs`).
- `pnpm run ci` (`tools/ci.sh`) runs the full verification pipeline.

## Conventions

- **Units**: sizes in `rem`, `em`, `%`, and viewport utilities via Tailwind; `px` only for hairlines, outlines, and shadows. CSS custom properties are prefixed `--nimbo-*`.
- **Icons before words**: an action in the UI is an icon button (`IconButton`), its tooltip saying the word and the shortcut. Never a bare word as a button. Words stay only beside an icon, where it is the main action of an empty state or a dialog's answer, or where no icon is clear enough; the icon goes first. One icon means one thing across the app: look for the one already used before picking another. Toolbars group their icons in one surface, with a separator between kinds.
- **Comments**: sparse, only for non-obvious "why". Never reference doc paths or section numbers in comments.
- **No artificial file-size limits**: split modules for clarity, not arbitrary line counts. Keep the UI bundle under the size tripwire (`node tools/size.mjs`).
- **Tests**: test tricky logic (kernel, transform, graph, bridge, format, query engine, security boundaries) against real components, never mocks of our own packages. Verify the UI live with Playwright.
- **Agent surfaces**: keep CLI and MCP accurate; MCP exposes a curated default toolset (`packages/mcp/src/tools/tools.ts`, `--tools=all` opt-in).
- **Commits**: Conventional Commits with package scope (`commitlint.config.js`), lowercase subject, one commit per unit of work.
