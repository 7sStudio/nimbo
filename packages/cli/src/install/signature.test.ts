// The release signature: Ed25519 key pairs made here, manifests signed with them, and every way a manifest and its
// signature file can fail to be the release its publisher signed.
import { generateKeyPairSync, sign } from "node:crypto";
import type { KeyObject } from "node:crypto";

import type { SigningKey } from "@jsnb/core";
import { describe, expect, it } from "vitest";

import { keyIdOf, releaseRefused, verifyRelease } from "./signature.js";

type Pair = { readonly trusted: SigningKey; readonly secret: KeyObject };

function pair(): Pair {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const key = publicKey.export({ format: "der", type: "spki" }).toString("base64");
  const id = keyIdOf(key);
  if (id === undefined) throw new Error("no id for a fresh key");
  return { trusted: { id, key }, secret: privateKey };
}

const encode = (text: string): Uint8Array => new TextEncoder().encode(text);

const manifestOf = (version: string, name = "nimbo"): Uint8Array =>
  encode(
    `${JSON.stringify({ name, version, commit: "abc1234", published: "2026-12-05T10:00:00Z", targets: {} }, null, 2)}\n`,
  );

const signatureOf = (document: Uint8Array, ...signers: readonly Pair[]): Uint8Array =>
  encode(
    signers
      .map(
        (signer) =>
          `ed25519 ${signer.trusted.id} ${sign(null, document, signer.secret).toString("base64")}\n`,
      )
      .join(""),
  );

const latest = { name: "nimbo", version: undefined, installed: "0.2.0" };

describe("a signed release", () => {
  it("is accepted when signed by a trusted key, and names the key", () => {
    const owner = pair();
    const document = manifestOf("0.3.0");
    const verdict = verifyRelease({
      document,
      signature: signatureOf(document, owner),
      keys: [owner.trusted],
      expected: latest,
    });
    expect(verdict).toEqual({
      kind: "verified",
      version: "0.3.0",
      published: "2026-12-05T10:00:00Z",
      key: owner.trusted.id,
    });
  });

  it("is accepted when signed by any key of the list, the backup key as the primary", () => {
    const [primary, backup] = [pair(), pair()];
    const document = manifestOf("0.3.0");
    const keys = [primary.trusted, backup.trusted];
    for (const signer of [primary, backup]) {
      const verdict = verifyRelease({
        document,
        signature: signatureOf(document, signer),
        keys,
        expected: latest,
      });
      expect(verdict).toMatchObject({ kind: "verified", key: signer.trusted.id });
    }
    const both = verifyRelease({
      document,
      signature: signatureOf(document, pair(), backup),
      keys,
      expected: latest,
    });
    expect(both).toMatchObject({ kind: "verified", key: backup.trusted.id });
  });
});

describe("a release refused", () => {
  const owner = pair();
  const keys = [owner.trusted];

  it("without a signature, with a signature file that is not one, or by a key not trusted", () => {
    const document = manifestOf("0.3.0");
    const check = (signature: Uint8Array | undefined) =>
      verifyRelease({ document, signature, keys, expected: latest });
    expect(check(undefined)).toMatchObject({ kind: "refused", reason: "unsigned" });
    expect(check(encode(""))).toMatchObject({ kind: "refused", reason: "unreadable-signature" });
    expect(check(encode("-----BEGIN SIGNATURE-----\n"))).toMatchObject({
      reason: "unreadable-signature",
    });
    const stranger = pair();
    const verdict = check(signatureOf(document, stranger));
    expect(verdict).toMatchObject({ kind: "refused", reason: "untrusted-key" });
    expect(JSON.stringify(verdict)).toContain(stranger.trusted.id);
  });

  it("when one byte of the manifest changed after it was signed", () => {
    const document = manifestOf("0.3.0");
    const signature = signatureOf(document, owner);
    const tampered = new Uint8Array(document);
    tampered[tampered.indexOf(0x61)] = 0x62;
    expect(verifyRelease({ document: tampered, signature, keys, expected: latest })).toMatchObject({
      kind: "refused",
      reason: "bad-signature",
    });
  });

  it("when a trusted key's id names another key's signature", () => {
    const document = manifestOf("0.3.0");
    const forged = new TextDecoder()
      .decode(signatureOf(document, pair()))
      .replace(/^ed25519 [0-9a-f]{16}/u, `ed25519 ${owner.trusted.id}`);
    const verdict = verifyRelease({ document, signature: encode(forged), keys, expected: latest });
    expect(verdict).toMatchObject({ kind: "refused", reason: "bad-signature" });
  });

  it("when the signed manifest is for another version than the one asked for", () => {
    const document = manifestOf("0.3.0");
    const verdict = verifyRelease({
      document,
      signature: signatureOf(document, owner),
      keys,
      expected: { name: "nimbo", version: "0.4.0", installed: "0.2.0" },
    });
    expect(verdict).toMatchObject({ kind: "refused", reason: "other-version" });
  });

  it("when an older signed release is offered as the latest, unless that version is asked for", () => {
    const document = manifestOf("0.1.0");
    const signature = signatureOf(document, owner);
    expect(verifyRelease({ document, signature, keys, expected: latest })).toMatchObject({
      kind: "refused",
      reason: "older",
      detail: "it is nimbo 0.1.0, older than the installed 0.2.0",
    });
    expect(
      verifyRelease({
        document,
        signature,
        keys,
        expected: { name: "nimbo", version: "0.1.0", installed: "0.2.0" },
      }),
    ).toMatchObject({ kind: "verified", version: "0.1.0" });
    expect(
      verifyRelease({
        document,
        signature,
        keys,
        expected: { name: "nimbo", version: undefined, installed: "0.1.0" },
      }),
    ).toMatchObject({ kind: "verified" });
  });

  it("when the signed document is not a manifest of this product", () => {
    for (const document of [
      encode("not json"),
      encode('{"name":"nimbo","version":"../x","published":"now"}'),
      encode('{"name":"nimbo","version":"0.3.0"}'),
      manifestOf("0.3.0", "other"),
    ]) {
      const verdict = verifyRelease({
        document,
        signature: signatureOf(document, owner),
        keys,
        expected: latest,
      });
      expect(verdict.kind).toBe("refused");
    }
  });

  it("says what failed and what to do", () => {
    const failure = releaseRefused(
      { kind: "refused", reason: "bad-signature", detail: "its signature does not match" },
      "https://example.test/manifest.json",
    );
    expect(failure.data.what).toBe(
      "The release at https://example.test/manifest.json was refused: its signature does not match.",
    );
    expect(failure.data.todo).toMatch(/^Nothing was installed\./u);
  });
});

describe("a build that trusts no key", () => {
  it("verifies nothing and says so, but still checks what the manifest names", () => {
    const document = manifestOf("0.3.0");
    const expected = latest;
    expect(verifyRelease({ document, signature: undefined, keys: [], expected })).toEqual({
      kind: "unverified",
      version: "0.3.0",
      published: "2026-12-05T10:00:00Z",
    });
    expect(
      verifyRelease({ document: manifestOf("0.1.0"), signature: undefined, keys: [], expected }),
    ).toMatchObject({ kind: "refused", reason: "older" });
  });
});

describe("a key's id", () => {
  it("is 16 hex characters of a well-formed Ed25519 key, and nothing for anything else", () => {
    expect(pair().trusted.id).toMatch(/^[0-9a-f]{16}$/u);
    expect(keyIdOf("MCowBQYDK2VwAyEA")).toBeUndefined();
    const { publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    expect(
      keyIdOf(publicKey.export({ format: "der", type: "spki" }).toString("base64")),
    ).toBeUndefined();
  });
});
