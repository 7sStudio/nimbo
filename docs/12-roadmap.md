# 12 · Roadmap

What is open. Each item gets its design in the document that owns the topic when its work starts. Sizes: **S** up to 3 days, **M** about a week, **L** two weeks or more.

---

## 1. Kernel, realms and execution

- **`cell.snapshot` HTML in other browsers** (S): the allowlist serialiser and its hostile-shape tests run in Chromium only; run them in Firefox and WebKit too.
- **JSX and TSX** (M): client cells and `.vue` files (`<script lang="tsx">`) have no JSX; Vue's JSX through its Babel plugin, or React's through esbuild's automatic runtime, in cells and workspace modules.
- **Server-side rendering of `.vue` files** (M): a server cell's import of a `.vue` file fails with `ClientOnlyModule`; the kernel would compile it through a module hook, for `vue/server-renderer`.

## 2. Product and distribution

- **Remote mode** (L): hosting the daemon on one's own server behind a TLS proxy, with an allowed-host setting and real authentication; multi-user use stays out of scope.
- **Desktop app** (L): the daemon and the page in one installable app.
- **Windows** (L): the kernel, the daemon's files and the installer on Windows.

## 3. Releases

- **Linux verification** (S): `tools/release/check.sh` on the Linux tarballs in a container.
- **Signed MCP bundle** (S): a code-signing certificate for the organisation, given to the release workflow's `release` environment (02 §10.1); the `mcpb sign` step is in place and skipped until then, so clients show the bundle as unsigned.

## 4. Source Control

Next, in the order users ask for them: a three-way merge editor for conflicted notebooks; output diffs through the viewer; blame; adding and removing remotes, clone, tags and force push; several repositories and submodules in one workspace.
