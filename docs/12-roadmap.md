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
- **Signed checksums or provenance** (S to M): a signature over `SHA256SUMS`, or build provenance attested by the release workflow.
- **Signed MCP bundle** (S): `mcpb sign` with the organisation's certificate, so clients show the bundle as signed rather than unsigned.

## 4. Source Control

Next, in the order users ask for them: a three-way merge editor for conflicted notebooks; output diffs through the viewer; blame; adding and removing remotes, clone, tags and force push; several repositories and submodules in one workspace.
