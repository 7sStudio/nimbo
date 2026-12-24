// Builds the self-contained, publishable `@7sstudio/nimbo` npm package tarball in `dist-npm/` suitable for npmjs,
// corporate Artifactory mirrors, `npx @7sstudio/nimbo`, and Homebrew (`7sStudio/homebrew-nimbo`).
// Internal `@jsnb/*` packages are bundled in `node_modules/@jsnb/*` via `bundleDependencies`, while
// standard third-party runtime dependencies (esbuild, typescript, pele, etc.) remain regular `dependencies`
// so native binaries match each user's OS/CPU and corporate mirrors resolve them normally.
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const outRoot = join(root, "dist-npm");
const stage = join(outRoot, "nimbo");

const internalPackages = [
  "cli",
  "client",
  "core",
  "kernel-node",
  "language",
  "mcp",
  "output-view",
  "query-json",
  "server",
  "transform",
  "ui",
];

// The name and the version come from @jsnb/core's built product.js.
const coreProduct = await import(join(root, "packages/core/dist/product.js"));
const { productPackage, productVersion: version } = coreProduct;

// Collect third-party Node runtime dependencies from all server/CLI packages.
const nodeRuntimePackages = [
  "cli",
  "client",
  "core",
  "kernel-node",
  "language",
  "mcp",
  "query-json",
  "server",
  "transform",
];
const thirdPartyDeps = {};
for (const pkg of nodeRuntimePackages) {
  const manifest = JSON.parse(readFileSync(join(root, "packages", pkg, "package.json"), "utf8"));
  for (const [name, range] of Object.entries(manifest.dependencies ?? {})) {
    if (!name.startsWith("@jsnb/")) thirdPartyDeps[name] = range;
  }
}

rmSync(outRoot, { recursive: true, force: true });
mkdirSync(join(stage, "bin"), { recursive: true });
mkdirSync(join(stage, "node_modules", "@jsnb"), { recursive: true });

const bundledNames = [];
for (const pkg of internalPackages) {
  const srcDir = join(root, "packages", pkg);
  const dstDir = join(stage, "node_modules", "@jsnb", pkg);
  const manifest = JSON.parse(readFileSync(join(srcDir, "package.json"), "utf8"));
  // Omit `dependencies` from bundled `@jsnb/*` manifests: npm's Arborist marks transitive
  // dependencies of `bundleDependencies` as `inBundle: true` during `npm install -g`, which skips
  // unpacking third-party packages like `zod` and `esbuild`. Every runtime dependency is declared
  // on the root `nimbo` manifest instead so global, npx, and Homebrew installs unpack them all.
  const cleanManifest = {
    name: manifest.name,
    version,
    license: manifest.license ?? "Apache-2.0",
    type: manifest.type ?? "module",
    ...(manifest.main === undefined ? {} : { main: manifest.main }),
    ...(manifest.bin === undefined ? {} : { bin: manifest.bin }),
    ...(manifest.exports === undefined ? {} : { exports: manifest.exports }),
  };
  mkdirSync(dstDir, { recursive: true });
  writeFileSync(join(dstDir, "package.json"), `${JSON.stringify(cleanManifest, null, 2)}\n`);
  const distDir = join(srcDir, "dist");
  if (!existsSync(distDir)) {
    throw new Error(`Missing built dist/ for @jsnb/${pkg}. Run \`pnpm build\` first.`);
  }
  cpSync(distDir, join(dstDir, "dist"), {
    recursive: true,
    filter: (source) => !source.endsWith(".map") && !source.endsWith(".d.ts"),
  });
  if (pkg === "server" && existsSync(join(srcDir, "examples"))) {
    cpSync(join(srcDir, "examples"), join(dstDir, "examples"), { recursive: true });
  }
  bundledNames.push(manifest.name);
}

const binFile = join(stage, "bin", "nimbo.js");
writeFileSync(binFile, '#!/usr/bin/env node\nimport "../node_modules/@jsnb/cli/dist/main.js";\n');
chmodSync(binFile, 0o755);

if (existsSync(join(root, "README.md"))) cpSync(join(root, "README.md"), join(stage, "README.md"));
if (existsSync(join(root, "LICENSE"))) cpSync(join(root, "LICENSE"), join(stage, "LICENSE"));

const allDeps = { ...thirdPartyDeps };
for (const name of bundledNames) {
  allDeps[name] = version;
}
const sortedDeps = Object.fromEntries(
  Object.entries(allDeps).sort(([a], [b]) => a.localeCompare(b)),
);

const rootPkg = {
  name: productPackage,
  version,
  description:
    "Local full-stack JavaScript & TypeScript notebook: Node.js server cells, browser client cells, typed RPC bridge, SQL, Mermaid, App Mode, CLI & MCP.",
  license: "Apache-2.0",
  homepage: "https://github.com/7sStudio/nimbo",
  repository: { type: "git", url: "git+https://github.com/7sStudio/nimbo.git" },
  bugs: "https://github.com/7sStudio/nimbo/issues",
  keywords: ["notebook", "typescript", "javascript", "jupyter", "repl", "mcp", "ai", "agents"],
  publishConfig: { access: "public" },
  type: "module",
  engines: { node: ">=24.0.0 <26.0.0 || >=26.15.1" },
  bin: { nimbo: "./bin/nimbo.js" },
  files: ["bin", "README.md", "LICENSE"],
  dependencies: sortedDeps,
  bundleDependencies: bundledNames.sort(),
};
writeFileSync(join(stage, "package.json"), `${JSON.stringify(rootPkg, null, 2)}\n`);

const packOut = execFileSync("npm", ["pack", "--pack-destination", outRoot], {
  cwd: stage,
  encoding: "utf8",
  env: { ...process.env, npm_config_cache: join(outRoot, ".npm-cache") },
}).trim();
rmSync(join(outRoot, ".npm-cache"), { recursive: true, force: true });

// npm names the file after the scope too; the release, the formula and the docs call it nimbo-<version>.tgz
const tarball = join(outRoot, `nimbo-${version}.tgz`);
renameSync(join(outRoot, packOut.split("\n").at(-1).trim()), tarball);
const sha256 = createHash("sha256").update(readFileSync(tarball)).digest("hex");
const formula = [
  "class Nimbo < Formula",
  '  desc "Local full-stack JavaScript & TypeScript notebook with Live Agent, SQL, and App Mode"',
  '  homepage "https://github.com/7sStudio/nimbo"',
  `  url "https://github.com/7sStudio/nimbo/releases/download/v${version}/nimbo-${version}.tgz"`,
  `  sha256 "${sha256}"`,
  '  license "Apache-2.0"',
  "",
  '  depends_on "node"',
  "",
  "  def install",
  '    system "npm", "install", *std_npm_args',
  '    bin.install_symlink Dir["#{libexec}/bin/*"]',
  "  end",
  "",
  "  test do",
  '    assert_match version.to_s, shell_output("#{bin}/nimbo --version")',
  "  end",
  "end",
  "",
].join("\n");
writeFileSync(join(outRoot, "nimbo.rb"), formula);
console.log(`Built publishable npm tarball: ${tarball} (sha256: ${sha256})`);
console.log(`Generated Homebrew formula: ${join(outRoot, "nimbo.rb")}`);
