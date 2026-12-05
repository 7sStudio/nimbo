// The release signing keys: Ed25519, a public key written as its SubjectPublicKeyInfo DER in base64 (the body of
// `openssl pkey -pubout`), named by a short id, the first 8 bytes of the SHA-256 of its 32 raw bytes in hex. The keys a
// build trusts are config.json's `signing.keys`, or another list for a test build; the secret key is PKCS#8, as PEM
// or as the base64 of its DER, and is only ever held in memory.
import { createHash, createPrivateKey, createPublicKey, sign, verify } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const spkiHeader = Buffer.from("302a300506032b6570032100", "hex");

/** The id of a public key, or undefined when it is not a well-formed Ed25519 key. */
export function keyIdOf(key) {
  if (typeof key !== "string") return undefined;
  const der = Buffer.from(key, "base64");
  if (der.byteLength !== 44 || !der.subarray(0, 12).equals(spkiHeader)) return undefined;
  if (der.toString("base64") !== key) return undefined;
  return createHash("sha256").update(der.subarray(12)).digest("hex").slice(0, 16);
}

/** `list` as trusted keys `{ id, key }`: each well-formed, its id its own, none twice; `where` names the list. */
export function trustedKeys(list, where) {
  if (!Array.isArray(list)) throw new Error(`${where} is not a list of keys`);
  const keys = list.map((entry, index) => {
    const id = keyIdOf(entry?.key);
    if (id === undefined)
      throw new Error(`${where}[${String(index)}].key is not an Ed25519 public key`);
    if (entry.id !== id)
      throw new Error(
        `${where}[${String(index)}].id is ${String(entry.id)}; that key's id is ${id}`,
      );
    return { id, key: entry.key };
  });
  const ids = keys.map((key) => key.id);
  if (new Set(ids).size !== ids.length) throw new Error(`${where} lists a key twice`);
  return keys;
}

/** The keys a build trusts: config.json's, none (`"none"`), or the list in the JSON file `option` names. */
export function buildKeys(option) {
  if (option === "none") return [];
  if (option === undefined) {
    const config = JSON.parse(readFileSync(join(root, "tools/release/config.json"), "utf8"));
    return trustedKeys(config.signing?.keys, "config.json signing.keys");
  }
  return trustedKeys(JSON.parse(readFileSync(resolve(option), "utf8")), option);
}

/** The secret key in `text` (PKCS#8 PEM, or the base64 of its DER). Its content never reaches an error message. */
export function secretKey(text) {
  let key;
  try {
    const trimmed = text.trim();
    key = trimmed.startsWith("-----BEGIN")
      ? createPrivateKey({ key: trimmed, format: "pem" })
      : createPrivateKey({ key: Buffer.from(trimmed, "base64"), format: "der", type: "pkcs8" });
  } catch {
    throw new Error("the signing key is not a PKCS#8 private key (PEM or base64 DER)");
  }
  if (key.asymmetricKeyType !== "ed25519") throw new Error("the signing key is not an Ed25519 key");
  return key;
}

/** The public half of a secret key, as a trusted key `{ id, key }`. */
export function publicOf(secret) {
  const key = createPublicKey(secret).export({ format: "der", type: "spki" }).toString("base64");
  return { id: keyIdOf(key), key };
}

/** One line of a signature file: `ed25519 <key id> <base64 signature>`. */
export const signatureLine = (document, secret) =>
  `ed25519 ${publicOf(secret).id} ${sign(null, document, secret).toString("base64")}\n`;

/**
 * The trusted key that signed `document` according to the signature file `text`, or why none did: the same rules as
 * the CLI and the installer (every line well-formed, one naming a trusted key and verifying).
 */
export function signerOf(document, text, keys) {
  const lines = text.split("\n").filter((line) => line.trim() !== "");
  const parsed = lines.map((line) => /^ed25519 ([0-9a-f]{16}) ([A-Za-z0-9+/]{86}==)$/u.exec(line));
  if (parsed.length === 0 || parsed.some((match) => match === null))
    return { error: "the signature file is not one" };
  const named = parsed.filter((match) => keys.some((key) => key.id === match[1]));
  if (named.length === 0)
    return {
      error: `signed by ${parsed.map((m) => m[1]).join(", ")}, not a trusted key (${keys.map((k) => k.id).join(", ")})`,
    };
  for (const match of named) {
    const { key } = keys.find((candidate) => candidate.id === match[1]);
    const publicKey = createPublicKey({
      key: Buffer.from(key, "base64"),
      format: "der",
      type: "spki",
    });
    if (verify(null, document, publicKey, Buffer.from(match[2], "base64"))) return { id: match[1] };
  }
  return { error: `the signature by ${named.map((m) => m[1]).join(", ")} does not match` };
}
