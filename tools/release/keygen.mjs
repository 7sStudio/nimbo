// A new release signing key pair, for the owner: the secret key goes to the file named (created, mode 0600, never
// overwritten, never inside this repository) as PKCS#8 PEM, and the public key is printed as the entry config.json's
// signing.keys takes. Nothing else is done: the owner adds the entry and stores the secret.
//
//   node tools/release/keygen.mjs <path for the secret key> [--note <text>]
import { generateKeyPairSync } from "node:crypto";
import { closeSync, existsSync, mkdirSync, openSync, realpathSync, writeSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { publicOf } from "./keys.mjs";

const { values, positionals } = parseArgs({
  options: { note: { type: "string" } },
  allowPositionals: true,
});
if (positionals.length !== 1) {
  process.stderr.write(
    "usage: node tools/release/keygen.mjs <path for the secret key> [--note <text>]\n",
  );
  process.exit(2);
}
const repo = realpathSync(resolve(dirname(fileURLToPath(import.meta.url)), "../.."));
const path = resolve(positionals[0]);
// the folder may not exist yet: its nearest existing ancestor says where the key would land
let existing = dirname(path);
while (!existsSync(existing)) existing = dirname(existing);
const inside = relative(repo, resolve(realpathSync(existing), "x"));
if (!inside.startsWith("..")) {
  process.stderr.write(`${path} is inside the repository: keep the secret key outside it.\n`);
  process.exit(1);
}
mkdirSync(dirname(path), { recursive: true, mode: 0o700 });

const { privateKey } = generateKeyPairSync("ed25519");
let fd;
try {
  fd = openSync(path, "wx", 0o600);
} catch (error) {
  process.stderr.write(`${path}: ${error.code === "EEXIST" ? "exists already" : error.message}\n`);
  process.exit(1);
}
writeSync(fd, privateKey.export({ format: "pem", type: "pkcs8" }));
closeSync(fd);

const entry = {
  ...publicOf(privateKey),
  ...(values.note === undefined ? {} : { note: values.note }),
};
process.stdout.write(`${JSON.stringify(entry, null, 2)}\n`);
process.stderr.write(
  `The secret key is in ${path} (mode 0600). Add the entry above to signing.keys in tools/release/config.json.\n`,
);
