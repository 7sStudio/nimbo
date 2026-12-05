// The release signature: signs a release folder's manifest.json, which pins every other file of the release, with the
// secret key in NIMBO_SIGNING_KEY, writes manifest.json.sig and checks it as the installer and the CLI will, against
// the keys the build trusts (the `keys` of its tarball entries). The secret is read from the environment only, never
// written anywhere, never printed. `verify` checks a release folder, a downloaded release too, against config.json's
// keys: the signature, then every file the manifest pins that is in the folder (`--all`: every one must be).
//
//   node tools/release/sign.mjs sign <release folder> [--release]
//   node tools/release/sign.mjs verify <release folder> [--keys <file>] [--all]
//
// `--release` is a real release: the build must trust a key. Without it a build that trusts none is left unsigned.
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

import { buildKeys, publicOf, secretKey, signatureLine, signerOf, trustedKeys } from "./keys.mjs";

const signatureName = "manifest.json.sig";
const log = (text) => process.stderr.write(`${text}\n`);

/** The keys the build of the tarballs in `dir` trusts, the same in every tarball's entry. */
export function keysOfBuild(dir) {
  const entries = readdirSync(dir)
    .filter((name) => /-(darwin|linux)-(arm64|x64)\.json$/u.test(name))
    .map((name) => [name, JSON.parse(readFileSync(join(dir, name), "utf8"))]);
  if (entries.length === 0) throw new Error(`${dir} holds no tarball entry`);
  const lists = entries.map(([name, entry]) => trustedKeys(entry.keys ?? [], name));
  const first = JSON.stringify(lists[0]);
  if (lists.some((list) => JSON.stringify(list) !== first))
    throw new Error(`the tarballs in ${dir} do not trust the same keys`);
  return lists[0];
}

/** Every file the manifest pins, with what it must be. */
const pinned = (manifest) => [
  ...Object.values(manifest.targets ?? {}).map(({ file, size, sha256 }) => ({
    file,
    size,
    sha256,
  })),
  ...Object.entries(manifest.files ?? {}).map(([file, { size, sha256 }]) => ({
    file,
    size,
    sha256,
  })),
];

/** Checks the folder's signature against `keys` and the files it pins; returns the signer and the files missing. */
export function verifyFolder(dir, keys, all = false) {
  if (keys.length === 0) throw new Error("no trusted key to verify against");
  const document = readFileSync(join(dir, "manifest.json"));
  if (!existsSync(join(dir, signatureName))) throw new Error(`${dir} holds no ${signatureName}`);
  const signer = signerOf(document, readFileSync(join(dir, signatureName), "utf8"), keys);
  if (signer.error !== undefined) throw new Error(`manifest.json: ${signer.error}`);
  const manifest = JSON.parse(document.toString("utf8"));
  const missing = [];
  for (const { file, size, sha256 } of pinned(manifest)) {
    if (file.includes("/") || !existsSync(join(dir, file))) {
      missing.push(file);
      continue;
    }
    const bytes = readFileSync(join(dir, file));
    const found = createHash("sha256").update(bytes).digest("hex");
    if (bytes.byteLength !== size || found !== sha256)
      throw new Error(`${file} is not the file manifest.json pins`);
  }
  if (all && missing.length > 0) throw new Error(`missing: ${missing.join(", ")}`);
  return { signer: signer.id, manifest, missing };
}

/** Signs `dir`'s manifest.json; with no trusted key, leaves it unsigned unless `release`. */
export function signRelease(dir, { release = false } = {}) {
  const keys = keysOfBuild(dir);
  const signature = join(dir, signatureName);
  rmSync(signature, { force: true });
  if (keys.length === 0) {
    if (release)
      throw new Error(
        "this release trusts no signing key: list one in signing.keys of tools/release/config.json first",
      );
    log("not signed: this build trusts no signing key, so it verifies nothing");
    return undefined;
  }
  const text = process.env.NIMBO_SIGNING_KEY ?? "";
  delete process.env.NIMBO_SIGNING_KEY;
  if (text.trim() === "") {
    throw new Error(
      `NIMBO_SIGNING_KEY is not set: this build trusts ${keys.map((key) => key.id).join(", ")}, so its release must be signed`,
    );
  }
  const secret = secretKey(text);
  const { id } = publicOf(secret);
  if (!keys.some((key) => key.id === id)) {
    throw new Error(
      `the key in NIMBO_SIGNING_KEY is ${id}, not one this build trusts (${keys.map((key) => key.id).join(", ")})`,
    );
  }
  writeFileSync(signature, signatureLine(readFileSync(join(dir, "manifest.json")), secret));
  try {
    const { missing } = verifyFolder(dir, keys);
    if (missing.length > 0)
      throw new Error(`manifest.json pins files not here: ${missing.join(", ")}`);
  } catch (error) {
    rmSync(signature, { force: true });
    throw error;
  }
  log(`signed manifest.json with ${id}, checked against every file it pins`);
  return id;
}

if (import.meta.main) {
  const { values, positionals } = parseArgs({
    options: {
      release: { type: "boolean", default: false },
      keys: { type: "string" },
      all: { type: "boolean", default: false },
    },
    allowPositionals: true,
  });
  const [command, folder] = positionals;
  if ((command !== "sign" && command !== "verify") || folder === undefined) {
    log(
      "usage: sign.mjs sign <release folder> [--release] | verify <release folder> [--keys <file>] [--all]",
    );
    process.exit(2);
  }
  const dir = resolve(folder);
  if (!statSync(dir).isDirectory()) throw new Error(`${dir} is not a folder`);
  if (command === "sign") signRelease(dir, { release: values.release });
  else {
    const { signer, manifest, missing } = verifyFolder(dir, buildKeys(values.keys), values.all);
    log(
      `${manifest.name} ${manifest.version}: signed by ${signer}, every file here as manifest.json pins it${missing.length > 0 ? ` (not here: ${missing.join(", ")})` : ""}`,
    );
  }
}
