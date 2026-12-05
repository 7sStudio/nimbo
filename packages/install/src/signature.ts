// A release's signature. manifest.json is the one document that pins every file of a release (each tarball, the MCP
// bundle, the installer, the formula and SHA256SUMS by size and SHA-256), with the release's name, version and
// publication time; manifest.json.sig beside it holds one Ed25519 signature over its exact bytes per line:
//
//   ed25519 <key id> <signature in base64>
//
// A build that trusts keys accepts a manifest only when a line names one of them and verifies, before the manifest is
// even parsed; a build that trusts none (a checkout, a build made without keys) verifies nothing and says so. Either
// way the manifest must name this product and the version asked for, and an update is never older than what is
// installed unless that version was asked for by name.
import { createHash, createPublicKey, verify } from "node:crypto";

import type { SigningKey } from "@jsnb/core";
import { productName, productSigningKeys } from "@jsnb/core";

import { InstallFailed } from "./errors.js";
import { compareVersions, isReleaseVersion } from "./versions.js";

/** What this build verifies: the ids of the keys it trusts, and that in words. */
export function buildSigning(): { readonly keys: readonly string[]; readonly summary: string } {
  const keys = productSigningKeys.map((key) => key.id);
  return {
    keys,
    summary:
      keys.length === 0
        ? "verifies nothing: this build trusts no signing key"
        : `releases must be signed by key ${keys.join(" or ")}`,
  };
}

/** The file beside manifest.json that holds its signatures. */
export const signatureName = "manifest.json.sig";

// An Ed25519 SubjectPublicKeyInfo is this fixed DER header followed by the 32 bytes of the key.
const spkiHeader = Buffer.from("302a300506032b6570032100", "hex");

/** The short id of a public key (base64 SubjectPublicKeyInfo DER): the first 8 bytes of the SHA-256 of its raw 32. */
export function keyIdOf(key: string): string | undefined {
  const der = Buffer.from(key, "base64");
  if (der.byteLength !== 44 || !der.subarray(0, 12).equals(spkiHeader)) return undefined;
  if (der.toString("base64") !== key) return undefined;
  return createHash("sha256").update(der.subarray(12)).digest("hex").slice(0, 16);
}

type Line = { readonly id: string; readonly signature: Buffer };

/** The signature lines, or undefined when the file is not one. */
function signatureLines(bytes: Uint8Array): readonly Line[] | undefined {
  if (bytes.byteLength > 4096) return undefined;
  const lines: Line[] = [];
  for (const line of new TextDecoder().decode(bytes).split("\n")) {
    if (line.trim() === "") continue;
    const match = /^ed25519 ([0-9a-f]{16}) ([A-Za-z0-9+/]{86}==)$/u.exec(line);
    if (match?.[1] === undefined || match[2] === undefined) return undefined;
    lines.push({ id: match[1], signature: Buffer.from(match[2], "base64") });
  }
  return lines.length === 0 ? undefined : lines;
}

export type Refusal =
  | "unsigned"
  | "unreadable-signature"
  | "untrusted-key"
  | "bad-signature"
  | "unreadable-manifest"
  | "other-product"
  | "other-version"
  | "older"
  | "bad-download";

export type ReleaseVerdict =
  | {
      readonly kind: "verified";
      readonly version: string;
      readonly published: string;
      readonly key: string;
    }
  | { readonly kind: "unverified"; readonly version: string; readonly published: string }
  | { readonly kind: "refused"; readonly reason: Refusal; readonly detail: string };

export type ReleaseExpectation = {
  /** The product the manifest must name. */
  readonly name: string;
  /** The version asked for by name; undefined for the latest. */
  readonly version: string | undefined;
  /** The version installed now, when this is an update: the latest may not be older. */
  readonly installed: string | undefined;
};

const refused = (reason: Refusal, detail: string): ReleaseVerdict => ({
  kind: "refused",
  reason,
  detail,
});

/** The key id that signed `document`, or the refusal; `keys` is not empty. */
function signedBy(
  document: Uint8Array,
  signature: Uint8Array | undefined,
  keys: readonly SigningKey[],
): { readonly key: string } | ReleaseVerdict {
  if (signature === undefined)
    return refused("unsigned", `it carries no signature (${signatureName})`);
  const lines = signatureLines(signature);
  if (lines === undefined)
    return refused("unreadable-signature", `${signatureName} is not a signature`);
  const trusted = lines.filter((line) => keys.some((key) => key.id === line.id));
  if (trusted.length === 0) {
    const by = [...new Set(lines.map((line) => line.id))].join(", ");
    const known = keys.map((key) => key.id).join(", ");
    return refused(
      "untrusted-key",
      `it is signed by ${by}, a key this ${productName} does not trust (it trusts ${known})`,
    );
  }
  for (const line of trusted) {
    const key = keys.find((candidate) => candidate.id === line.id);
    if (key === undefined || keyIdOf(key.key) !== key.id) continue;
    const publicKey = createPublicKey({
      key: Buffer.from(key.key, "base64"),
      format: "der",
      type: "spki",
    });
    if (verify(null, document, publicKey, line.signature)) return { key: key.id };
  }
  return refused(
    "bad-signature",
    `its signature by ${trusted.map((line) => line.id).join(", ")} does not match its manifest`,
  );
}

type Signed = { readonly name: string; readonly version: string; readonly published: string };

function readManifest(document: Uint8Array): Signed | undefined {
  try {
    const json: unknown = JSON.parse(new TextDecoder().decode(document));
    if (typeof json !== "object" || json === null) return undefined;
    const field = (key: string): unknown => Reflect.get(json, key);
    const [name, version, published] = [field("name"), field("version"), field("published")];
    if (typeof name !== "string" || typeof version !== "string" || typeof published !== "string")
      return undefined;
    return isReleaseVersion(version) ? { name, version, published } : undefined;
  } catch {
    // Not JSON: refused below like any other unreadable manifest.
    return undefined;
  }
}

/**
 * Whether the release whose manifest is `document` may be installed: its signature (`undefined` when there is no
 * signature file) by one of `keys`, then what it names against what was asked.
 */
export function verifyRelease(input: {
  readonly document: Uint8Array;
  readonly signature: Uint8Array | undefined;
  readonly keys: readonly SigningKey[];
  readonly expected: ReleaseExpectation;
}): ReleaseVerdict {
  const { document, signature, keys, expected } = input;
  let key: string | undefined;
  if (keys.length > 0) {
    const signer = signedBy(document, signature, keys);
    if ("kind" in signer) return signer;
    key = signer.key;
  }
  const manifest = readManifest(document);
  if (manifest === undefined)
    return refused("unreadable-manifest", "its manifest does not have the expected shape");
  if (manifest.name !== expected.name)
    return refused("other-product", `its manifest is for ${manifest.name}, not ${expected.name}`);
  if (expected.version !== undefined && manifest.version !== expected.version) {
    return refused(
      "other-version",
      `it is ${manifest.name} ${manifest.version}, not the ${expected.version} asked for`,
    );
  }
  if (
    expected.version === undefined &&
    expected.installed !== undefined &&
    compareVersions(manifest.version, expected.installed) < 0
  ) {
    return refused(
      "older",
      `it is ${manifest.name} ${manifest.version}, older than the installed ${expected.installed}`,
    );
  }
  const { version, published } = manifest;
  return key === undefined
    ? { kind: "unverified", version, published }
    : { kind: "verified", version, published, key };
}

/** A release refused before anything of it was used: its signature, or what it names, is not what was asked. */
export class ReleaseRefused extends InstallFailed {
  readonly refusal: Refusal;
  constructor(
    refusal: Refusal,
    data: { readonly what: string; readonly todo: string; readonly details?: readonly string[] },
  ) {
    super(data);
    this.refusal = refusal;
  }
}

/** The ReleaseRefused for a refused release, naming the release folder's manifest and why. */
export function releaseRefused(
  verdict: Extract<ReleaseVerdict, { kind: "refused" }>,
  url: string,
): ReleaseRefused {
  const todo =
    verdict.reason === "older"
      ? `Nothing was installed. To go back to an older version on purpose, name it: ${productName} upgrade --version <version>.`
      : verdict.reason === "unreadable-manifest" ||
          verdict.reason === "other-product" ||
          verdict.reason === "other-version"
        ? "Nothing was installed. The release looks wrong; report it."
        : "Nothing was installed. The release is not the one its publisher signed: do not install it by other means, and report it.";
  return new ReleaseRefused(verdict.reason, {
    what: `The release at ${url} was refused: ${verdict.detail}.`,
    todo,
  });
}
