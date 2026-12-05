// Release signing end to end, on real release folders made by the release tools: key pairs from keygen.mjs, the
// manifest, SHA256SUMS and the stamped installer from manifest.mjs, the signature from sign.mjs, then the installer as
// a user runs it (sh, the system's tools only, a scratch home) installing from those folders, the CLI's verifier on
// the same files, and the built bin's doctor. The payload is a small tarball, so no full release build is needed.
import { execFileSync, spawnSync } from "node:child_process";
import { createHash, createPrivateKey, sign } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import type { SigningKey } from "@jsnb/core";
import { afterAll, describe, expect, it } from "vitest";

import { verifyRelease } from "./signature.js";

const repo = fileURLToPath(new URL("../../../..", import.meta.url));
const tools = join(repo, "tools/release");
const bin = join(repo, "packages/cli/dist/main.js");
const host = `${process.platform}-${process.arch}`;
const scratch = mkdtempSync(join(tmpdir(), "nimbo-signing-"));
afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
});

const node = (args: readonly string[], env: Record<string, string> = {}) =>
  spawnSync(process.execPath, args, {
    encoding: "utf8",
    env: { PATH: process.env.PATH ?? "", TMPDIR: tmpdir(), ...env },
  });

/** `node <args>`, which must succeed: the release folders are made before the tests that use them. */
function tool(args: readonly string[], env: Record<string, string> = {}): string {
  const run = node(args, env);
  if (run.status !== 0) throw new Error(`${args.join(" ")} failed:\n${run.stderr}`);
  return `${run.stdout}${run.stderr}`;
}

type Pair = { readonly key: SigningKey; readonly secret: string };

function keygen(name: string): Pair {
  const path = join(scratch, `${name}.pem`);
  const made = node([join(tools, "keygen.mjs"), path]);
  if (made.status !== 0 || (statSync(path).mode & 0o777) !== 0o600)
    throw new Error(`keygen failed:\n${made.stderr}`);
  const { id, key } = JSON.parse(made.stdout) as SigningKey;
  return { key: { id, key }, secret: readFileSync(path, "utf8") };
}

const sha256 = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

/** A release folder <root>/download/v<version> as the release build lays it out, signed by `signer` if given. */
function release(
  root: string,
  version: string,
  keys: readonly SigningKey[],
  signer?: Pair,
): string {
  const folder = join(root, "download", `v${version}`);
  const top = `nimbo-${version}-${host}`;
  const stage = join(root, "stage", version);
  mkdirSync(join(stage, top, "bin"), { recursive: true });
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(stage, top, "bin/nimbo"), `#!/bin/sh\necho "nimbo ${version}"\n`, {
    mode: 0o755,
  });
  const file = `${top}.tar.gz`;
  execFileSync("tar", ["-czf", join(folder, file), "-C", stage, top]);
  const tarball = readFileSync(join(folder, file));
  const entry = { name: "nimbo", version, commit: "test", target: host, file };
  writeFileSync(
    join(folder, `${top}.json`),
    JSON.stringify({ ...entry, size: tarball.byteLength, sha256: sha256(tarball), keys }),
  );
  const bundle = Buffer.from(`bundle ${version}`);
  writeFileSync(join(folder, `nimbo-mcp-${version}.mcpb`), bundle);
  writeFileSync(
    join(folder, "server.json"),
    JSON.stringify({ version, packages: [{ fileSha256: sha256(bundle) }] }),
  );
  tool([join(tools, "manifest.mjs"), folder]);
  if (signer !== undefined) {
    const said = tool([join(tools, "sign.mjs"), "sign", folder], {
      NIMBO_SIGNING_KEY: signer.secret,
    });
    if (said.includes(secretBody(signer))) throw new Error("sign.mjs printed the secret key");
  }
  return folder;
}

const secretBody = (pair: Pair): string =>
  pair.secret.split("\n").find((line) => !line.startsWith("-----")) ?? "";

/** Points <root>/latest/download at `version`'s folder, as GitHub's latest release. */
function latest(root: string, version: string): void {
  mkdirSync(join(root, "latest"), { recursive: true });
  rmSync(join(root, "latest/download"), { force: true });
  symlinkSync(`../download/v${version}`, join(root, "latest/download"));
}

const home = join(scratch, "home");
const launcher = join(home, "bin/nimbo");

/** The installer `script` from the releases at `root`, as `curl | sh` runs it but from a file. */
function install(script: string, root: string, ...args: string[]) {
  const run = spawnSync(
    "sh",
    [script, "--yes", "--no-modify-path", "--no-mcp", "--no-duckdb", ...args],
    {
      encoding: "utf8",
      input: "",
      env: {
        HOME: home,
        PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
        LANG: "en_US.UTF-8",
        TMPDIR: tmpdir(),
        XDG_DATA_HOME: join(home, "data"),
        XDG_CONFIG_HOME: join(home, "config"),
        NIMBO_BIN_DIR: join(home, "bin"),
        NIMBO_INSTALL_BASE: `file://${root}`,
      },
    },
  );
  return { status: run.status, output: `${run.stdout}${run.stderr}` };
}

const linked = (): string => readlinkSync(launcher);

describe("a signed release", () => {
  const owner = keygen("owner");
  const backup = keygen("backup");
  const stranger = keygen("stranger");
  const keys = [owner.key];
  const good = join(scratch, "good");
  const v1 = release(good, "1.0.0", keys, owner);
  const installer = join(v1, "install.sh");

  it("is signed over manifest.json, which pins every other file, and the CLI's verifier accepts it", () => {
    const manifest = JSON.parse(readFileSync(join(v1, "manifest.json"), "utf8")) as {
      published: string;
      files: Record<string, { sha256: string }>;
    };
    expect(manifest.published).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/u);
    expect(Object.keys(manifest.files)).toEqual([
      "SHA256SUMS",
      "install.sh",
      "nimbo-mcp-1.0.0.mcpb",
      "nimbo.rb",
      "server.json",
    ]);
    expect(manifest.files["install.sh"]?.sha256).toBe(sha256(readFileSync(join(v1, "install.sh"))));
    expect(readFileSync(installer, "utf8")).toContain(
      `trusted_keys="${owner.key.id}:${owner.key.key}"`,
    );
    const document = readFileSync(join(v1, "manifest.json"));
    const signature = readFileSync(join(v1, "manifest.json.sig"));
    const expected = { name: "nimbo", version: undefined, installed: undefined };
    expect(verifyRelease({ document, signature, keys, expected })).toMatchObject({
      kind: "verified",
      key: owner.key.id,
    });
    const verified = node([
      join(tools, "sign.mjs"),
      "verify",
      v1,
      "--keys",
      keysFile(keys),
      "--all",
    ]);
    expect(verified.status, verified.stderr).toBe(0);
  });

  it("installs with the installer, which says it verified the signature", () => {
    latest(good, "1.0.0");
    const run = install(installer, good);
    expect(run.status, run.output).toBe(0);
    expect(run.output).toContain(`Signature verified  manifest.json signed by key ${owner.key.id}`);
    expect(linked()).toContain("/versions/1.0.0/bin/nimbo");
  });

  it("is refused when the tarball, the manifest or the signature is not the one signed, and nothing changes", () => {
    const cases: [string, (folder: string) => void, string][] = [
      [
        "1.1.0",
        (folder) => {
          const file = join(folder, `nimbo-1.1.0-${host}.tar.gz`);
          const bytes = readFileSync(file);
          const middle = Math.floor(bytes.byteLength / 2);
          bytes.writeUInt8(bytes.readUInt8(middle) ^ 0xff, middle);
          writeFileSync(file, bytes);
        },
        "does not match its checksum",
      ],
      [
        "1.1.1",
        (folder) => {
          const file = join(folder, "manifest.json");
          writeFileSync(
            file,
            readFileSync(file, "utf8").replace('"commit": "test"', '"commit": "evil"'),
          );
        },
        `its signature by ${owner.key.id} does not match its manifest`,
      ],
      [
        "1.1.2",
        (folder) => {
          unlinkSync(join(folder, "manifest.json.sig"));
        },
        "it carries no signature (manifest.json.sig)",
      ],
      [
        "1.1.3",
        (folder) => {
          const document = readFileSync(join(folder, "manifest.json"));
          const by = sign(null, document, createPrivateKey(stranger.secret)).toString("base64");
          writeFileSync(join(folder, "manifest.json.sig"), `ed25519 ${stranger.key.id} ${by}\n`);
        },
        `it is signed by ${stranger.key.id}, a key this installer does not trust (it trusts ${owner.key.id})`,
      ],
      [
        "1.1.4",
        (folder) => {
          writeFileSync(join(folder, "manifest.json.sig"), "-----BEGIN SIGNATURE-----\n");
        },
        "manifest.json.sig is not a signature",
      ],
    ];
    for (const [version, tamper, says] of cases) {
      const root = join(scratch, `bad-${version}`);
      const folder = release(root, version, keys, owner);
      tamper(folder);
      latest(root, version);
      const run = install(installer, root);
      expect(run.status, run.output).toBe(1);
      expect(run.output).toContain(says);
      expect(run.output).toContain("Nothing was installed.");
      expect(linked()).toContain("/versions/1.0.0/bin/nimbo");
      const sideways = install(installer, root, "--version", version);
      expect(sideways.status, sideways.output).toBe(1);
    }
  });

  it("refuses an older signed release offered as the latest, unless that version is named", () => {
    const root = join(scratch, "replay");
    release(root, "2.0.0", keys, owner);
    release(root, "1.5.0", keys, owner);
    latest(root, "2.0.0");
    expect(install(installer, root).status).toBe(0);
    expect(linked()).toContain("/versions/2.0.0/bin/nimbo");
    latest(root, "1.5.0");
    const replayed = install(installer, root);
    expect(replayed.status, replayed.output).toBe(1);
    expect(replayed.output).toContain("it is nimbo 1.5.0, older than the installed 2.0.0");
    expect(linked()).toContain("/versions/2.0.0/bin/nimbo");
    const asked = install(installer, root, "--version", "1.5.0");
    expect(asked.status, asked.output).toBe(0);
    expect(linked()).toContain("/versions/1.5.0/bin/nimbo");
  });

  it("installs a release signed by any key the installer carries, the backup key too", () => {
    const root = join(scratch, "rotation");
    const folder = release(root, "3.0.0", [owner.key, backup.key], backup);
    latest(root, "3.0.0");
    const run = install(join(folder, "install.sh"), root);
    expect(run.status, run.output).toBe(0);
    expect(run.output).toContain(`signed by key ${backup.key.id}`);
  });
});

const keysFile = (keys: readonly SigningKey[]): string => {
  const path = join(scratch, `keys-${String(keys.length)}-${keys[0]?.id ?? "none"}.json`);
  writeFileSync(path, JSON.stringify(keys));
  return path;
};

describe("a build that trusts no key", () => {
  it("installs a release unsigned and says it verified nothing", () => {
    const root = join(scratch, "unsigned");
    const folder = release(root, "4.0.0", []);
    latest(root, "4.0.0");
    const run = install(join(folder, "install.sh"), root);
    expect(run.status, run.output).toBe(0);
    expect(run.output).toContain("Not verified: this installer carries no signing key.");
    expect(linked()).toContain("/versions/4.0.0/bin/nimbo");
  });

  it("is what a checkout's built CLI is, and doctor says it verifies nothing", () => {
    const doctor = spawnSync(process.execPath, [bin, "doctor", "--json"], {
      cwd: scratch,
      encoding: "utf8",
      env: {
        PATH: process.env.PATH ?? "",
        HOME: home,
        XDG_CONFIG_HOME: join(home, "config"),
        XDG_DATA_HOME: join(home, "data"),
      },
    });
    const report = JSON.parse(doctor.stdout) as {
      checks: { name: string; level: string; detail: string }[];
    };
    expect(report.checks.find((check) => check.name === "signatures")).toEqual({
      name: "signatures",
      level: "ok",
      detail: "verifies nothing: this build trusts no signing key",
    });
  });
});

describe("the signing step", () => {
  const owner = keygen("signer");
  const other = keygen("other");

  it("refuses to leave a release that trusts keys unsigned, or to sign it with another key", () => {
    const root = join(scratch, "signer");
    const folder = release(root, "5.0.0", [owner.key]);
    const unset = node([join(tools, "sign.mjs"), "sign", folder]);
    expect(unset.status).not.toBe(0);
    expect(unset.stderr).toContain(
      `NIMBO_SIGNING_KEY is not set: this build trusts ${owner.key.id}, so its release must be signed`,
    );
    const wrong = node([join(tools, "sign.mjs"), "sign", folder], {
      NIMBO_SIGNING_KEY: other.secret,
    });
    expect(wrong.status).not.toBe(0);
    expect(wrong.stderr).toContain(
      `the key in NIMBO_SIGNING_KEY is ${other.key.id}, not one this build trusts`,
    );
    expect(wrong.stderr).not.toContain(secretBody(other));
    const garbage = node([join(tools, "sign.mjs"), "sign", folder], {
      NIMBO_SIGNING_KEY: "not a key at all",
    });
    expect(garbage.stderr).toContain("the signing key is not a PKCS#8 private key");
    expect(garbage.stderr).not.toContain("not a key at all");
  });

  it("refuses a real release that trusts no key, and the verify command a changed file", () => {
    const root = join(scratch, "nokeys");
    const folder = release(root, "6.0.0", []);
    const real = node([join(tools, "sign.mjs"), "sign", folder, "--release"]);
    expect(real.status).not.toBe(0);
    expect(real.stderr).toContain("this release trusts no signing key");
    const signed = release(join(scratch, "sums"), "6.1.0", [owner.key], owner);
    writeFileSync(join(signed, "SHA256SUMS"), "changed\n");
    const verified = node([
      join(tools, "sign.mjs"),
      "verify",
      signed,
      "--keys",
      keysFile([owner.key]),
    ]);
    expect(verified.status).not.toBe(0);
    expect(verified.stderr).toContain("SHA256SUMS is not the file manifest.json pins");
  });
});
