// A release folder's index. manifest.json is the root of trust: the version, the commit, the commit's date, the notes
// page, when it was written, per target its tarball's name, size and SHA-256, and the size and SHA-256 of every other
// file published (the installer, the Homebrew formula, the MCP bundle and its server.json, which mcpb.mjs wrote, and
// SHA256SUMS), so that one signature over it (sign.mjs) covers the whole release. SHA256SUMS lists every file but manifest.json and its
// signature, for `sha256sum -c`. install.sh gets the public keys the build trusts written into it. build.mjs calls it
// for the targets it built; the release workflow calls it once more over the tarballs every runner built.
//
//   node tools/release/manifest.mjs <release folder>
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { formula } from "./homebrew/formula.mjs";
import { bundleName } from "./mcpb.mjs";
import { keysOfBuild } from "./sign.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const sha256 = (file) => createHash("sha256").update(readFileSync(file)).digest("hex");

/** install.sh with `keys` in place of its empty key list: what that installer trusts. */
function installerWith(keys) {
  const source = readFileSync(join(root, "tools/release/install.sh"), "utf8");
  const empty = '  trusted_keys=""\n';
  if (source.split(empty).length !== 2)
    throw new Error("install.sh has no single empty trusted_keys line");
  return source.replace(
    empty,
    `  trusted_keys="${keys.map(({ id, key }) => `${id}:${key}`).join(" ")}"\n`,
  );
}

/** Writes install.sh, the formula, SHA256SUMS and manifest.json into `dir`, from the `<tarball>.json` entries there. */
export function writeManifest(dir, meta) {
  const config = JSON.parse(readFileSync(join(root, "tools/release/config.json"), "utf8"));
  const prefix = `${meta.name}-${meta.version}-`;
  const entries = readdirSync(dir)
    .filter((name) => name.startsWith(prefix) && name.endsWith(".json"))
    .map((name) => JSON.parse(readFileSync(join(dir, name), "utf8")));
  if (entries.length === 0) throw new Error(`${dir} holds no ${prefix}<target>.json entry`);
  const targets = Object.fromEntries(
    entries
      .sort((a, b) => a.target.localeCompare(b.target))
      .map(({ target, file, size, unpacked, sha256: sum }) => {
        if (sha256(join(dir, file)) !== sum) throw new Error(`${file} does not match its entry`);
        return [
          target,
          { file, size, ...(unpacked === undefined ? {} : { unpacked }), sha256: sum },
        ];
      }),
  );
  const installer = installerWith(keysOfBuild(dir));
  if (!installer.includes(`"${config.releases}"`)) {
    throw new Error(`install.sh's default releases URL is not config.json's ${config.releases}`);
  }
  writeFileSync(join(dir, "install.sh"), installer);
  writeFileSync(join(dir, `${meta.name}.rb`), formula({ ...meta, targets }, config));
  const mcp = [bundleName(meta.version), "server.json"];
  const absent = mcp.filter((name) => !existsSync(join(dir, name)));
  if (absent.length > 0)
    throw new Error(`${dir} holds no ${absent.join(" or ")} (tools/release/mcpb.mjs)`);
  const listing = JSON.parse(readFileSync(join(dir, "server.json"), "utf8"));
  if (
    listing.version !== meta.version ||
    listing.packages[0]?.fileSha256 !== sha256(join(dir, mcp[0]))
  ) {
    throw new Error(`server.json does not describe ${mcp[0]}`);
  }
  const others = ["install.sh", `${meta.name}.rb`, ...mcp];
  const sums = [...others, ...Object.values(targets).map((t) => t.file)]
    .sort()
    .map((name) => `${sha256(join(dir, name))}  ${name}`);
  writeFileSync(join(dir, "SHA256SUMS"), `${sums.join("\n")}\n`);
  const files = Object.fromEntries(
    [...others, "SHA256SUMS"]
      .sort()
      .map((name) => [
        name,
        { size: statSync(join(dir, name)).size, sha256: sha256(join(dir, name)) },
      ]),
  );
  const manifest = {
    name: meta.name,
    version: meta.version,
    commit: meta.commit,
    ...(meta.date === undefined ? {} : { date: meta.date }),
    notes: `${config.releases}/tag/v${meta.version}`,
    published: new Date().toISOString().replace(/\.\d+Z$/u, "Z"),
    targets,
    files,
  };
  writeFileSync(join(dir, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  rmSync(join(dir, "manifest.json.sig"), { force: true });
  return manifest;
}

if (import.meta.main) {
  const dir = resolve(process.argv[2] ?? "");
  const part = readdirSync(dir).find((name) => /-(darwin|linux)-(arm64|x64)\.json$/u.test(name));
  if (part === undefined) throw new Error(`${dir} holds no tarball entry`);
  const { name, version, commit, date } = JSON.parse(readFileSync(join(dir, part), "utf8"));
  writeManifest(dir, { name, version, commit, date });
}
