// Throwaway X.509 certificates for TLS tests, made in memory with node:crypto: a certificate authority and a server
// certificate it signs for some DNS names and 127.0.0.1, P-256 keys, ECDSA with SHA-256. Nothing is written to disk
// but what a test writes itself, and no key outlives the test process.
import type { KeyObject } from "node:crypto";
import { generateKeyPairSync, randomBytes, sign } from "node:crypto";

const length = (size: number): Buffer => {
  if (size < 0x80) return Buffer.from([size]);
  const bytes: number[] = [];
  for (let rest = size; rest > 0; rest >>= 8) bytes.unshift(rest & 0xff);
  return Buffer.from([0x80 | bytes.length, ...bytes]);
};
const tlv = (tag: number, ...content: Buffer[]): Buffer => {
  const body = Buffer.concat(content);
  return Buffer.concat([Buffer.from([tag]), length(body.length), body]);
};
const sequence = (...items: Buffer[]) => tlv(0x30, ...items);
const set = (...items: Buffer[]) => tlv(0x31, ...items);
const explicit = (tag: number, item: Buffer) => tlv(0xa0 | tag, item);
const integer = (bytes: Buffer) =>
  tlv(0x02, (bytes[0] ?? 0) & 0x80 ? Buffer.concat([Buffer.from([0]), bytes]) : bytes);
const octets = (bytes: Buffer) => tlv(0x04, bytes);
const utf8 = (text: string) => tlv(0x0c, Buffer.from(text, "utf8"));
const time = (date: Date) =>
  tlv(0x17, Buffer.from(`${date.toISOString().slice(2, 19).replace(/[-T:]/gu, "")}Z`, "ascii"));

function oid(dotted: string): Buffer {
  const [first = 0, second = 0, ...rest] = dotted.split(".").map(Number);
  const bytes = [first * 40 + second];
  for (const part of rest) {
    const group = [part & 0x7f];
    for (let value = part >> 7; value > 0; value >>= 7) group.unshift(0x80 | (value & 0x7f));
    bytes.push(...group);
  }
  return tlv(0x06, Buffer.from(bytes));
}

const ecdsaSha256 = sequence(oid("1.2.840.10045.4.3.2"));
const name = (common: string) => sequence(set(sequence(oid("2.5.4.3"), utf8(common))));
const extension = (id: string, critical: boolean, value: Buffer) =>
  sequence(oid(id), ...(critical ? [tlv(0x01, Buffer.from([0xff]))] : []), octets(value));

const pem = (der: Buffer): string =>
  `-----BEGIN CERTIFICATE-----\n${(der.toString("base64").match(/.{1,64}/gu) ?? []).join("\n")}\n-----END CERTIFICATE-----\n`;

type Signed = { readonly cert: string; readonly key: string };

function certificate(options: {
  readonly subject: string;
  readonly issuer: string;
  readonly publicKey: KeyObject;
  readonly signingKey: KeyObject;
  readonly extensions: readonly Buffer[];
}): string {
  const now = Date.now();
  const serial = randomBytes(8);
  serial[0] = ((serial[0] ?? 0) | 0x01) & 0x7f;
  const tbs = sequence(
    explicit(0, integer(Buffer.from([2]))),
    integer(serial),
    ecdsaSha256,
    name(options.issuer),
    sequence(time(new Date(now - 3_600_000)), time(new Date(now + 86_400_000))),
    name(options.subject),
    options.publicKey.export({ type: "spki", format: "der" }),
    explicit(3, sequence(...options.extensions)),
  );
  const signature = sign("sha256", tbs, { key: options.signingKey, dsaEncoding: "der" });
  return pem(sequence(tbs, ecdsaSha256, tlv(0x03, Buffer.concat([Buffer.from([0]), signature]))));
}

const keys = () => generateKeyPairSync("ec", { namedCurve: "P-256" });
const keyPem = (key: KeyObject) => key.export({ type: "pkcs8", format: "pem" });

/** A new certificate authority, and a server certificate it signs for `hosts` and 127.0.0.1. */
export function testCertificates(hosts: readonly string[]): {
  readonly ca: string;
  readonly server: Signed;
} {
  const authority = keys();
  const caName = `nimbo test authority ${randomBytes(4).toString("hex")}`;
  const ca = certificate({
    subject: caName,
    issuer: caName,
    publicKey: authority.publicKey,
    signingKey: authority.privateKey,
    extensions: [extension("2.5.29.19", true, sequence(tlv(0x01, Buffer.from([0xff]))))],
  });
  const leaf = keys();
  const names = sequence(
    ...hosts.map((host) => tlv(0x82, Buffer.from(host, "ascii"))),
    tlv(0x87, Buffer.from([127, 0, 0, 1])),
  );
  const cert = certificate({
    subject: hosts[0] ?? "localhost",
    issuer: caName,
    publicKey: leaf.publicKey,
    signingKey: authority.privateKey,
    extensions: [extension("2.5.29.19", true, sequence()), extension("2.5.29.17", false, names)],
  });
  return { ca, server: { cert, key: keyPem(leaf.privateKey) } };
}
