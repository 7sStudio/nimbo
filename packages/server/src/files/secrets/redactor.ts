// The daemon's own redaction: the rules kernel-node applies (non-public .env values of the minimum length or more, as
// written and escaped, the key-prefix tokens, the extra patterns) plus the daemon's token and page key, which are masked
// everywhere whatever the settings. It knows every .env value it has read in this daemon's life, so a secret printed
// before it left the file is still masked on its way to a file or an agent. `.env` is looked at again when its identity
// changed, at most every 250 ms of use and at once after `refresh()` (a secrets.set). The settings decide, through
// core's secretsPolicy, what each consumer gets: `view(consumer)` masks every secret, or only the token where that
// consumer may see secrets as they are.
import { statSync } from "node:fs";
import { inspect } from "node:util";

import type { SecretsConsumer, SecretsPolicy } from "@jsnb/core";
import { publicNameMatcher, secretsPolicy, settingsDefaults } from "@jsnb/core";
import type { KernelSecrets, Redact } from "@jsnb/kernel-node";
import { createRedactor, maxEnvBytes, parseDotenv } from "@jsnb/kernel-node";

import { readRegularFileSync } from "../regularFile.js";

export type DaemonRedactor = {
  /** Every secret masked, whatever the settings. */
  readonly redact: (text: string) => string;
  /** What `consumer` gets under the settings of the moment (the function reads them at each call). */
  readonly view: (consumer: SecretsConsumer) => (text: string) => string;
  /** The current settings' decision. */
  readonly policy: () => SecretsPolicy;
  /** What a kernel is sent: the page's view, the rules, and the token and page key to mask always. */
  readonly kernelSecrets: () => KernelSecrets;
  /** The longest form of any .env secret known (as written or escaped): what a page that holds secrets as they are
   * drops before each cut it makes, since it knows no such secret to keep clear of. */
  readonly longest: () => number;
  /** Applies new secrets.* settings. */
  readonly configure: (policy: SecretsPolicy) => void;
  /** Reads `.env` again now (after the daemon wrote it). */
  readonly refresh: () => void;
};

const everyMs = 250;

/** The .env's identity: missing, or its type, inode, mtime and size. */
function identityOf(path: string): string {
  try {
    const stats = statSync(path, { throwIfNoEntry: false });
    return stats ? [stats.isFile(), stats.ino, stats.mtimeMs, stats.size].join(":") : "missing";
  } catch (error) {
    return `unreadable:${error instanceof Error ? error.message : String(error)}`;
  }
}

/** A redactor over the `.env` at `envPath` and the `always` strings (the token); `now` is injectable for tests. */
export function createDaemonRedactor(
  envPath: string,
  always: readonly string[],
  now: () => number = performance.now.bind(performance),
): DaemonRedactor {
  let seen: string | undefined;
  let checkedAt = Number.NEGATIVE_INFINITY;
  let policy = secretsPolicy(settingsDefaults());
  /** Every value each name has held in .env since the daemon started. */
  const history = new Map<string, Set<string>>();
  let full: Redact = createRedactor([], { always });
  let longest = 0;
  let alwaysOnly: Redact = createRedactor([], { always, reveal: true });
  const rebuild = (): void => {
    const isPublic = publicNameMatcher(policy.rules.publicNames);
    const secrets = [...history].flatMap(([name, values]) => (isPublic(name) ? [] : [...values]));
    full = createRedactor(secrets, { ...policy.rules, always });
    // the page matches the token itself; the .env values it cannot, so its cuts keep this far from them
    longest = Math.max(
      0,
      ...secrets
        .filter((secret) => secret.length >= policy.rules.minLength)
        .flatMap((secret) => [
          secret.length,
          JSON.stringify(secret).length - 2,
          inspect(secret).length - 2,
        ]),
    );
    alwaysOnly = createRedactor([], { always, reveal: true });
  };
  const check = (): void => {
    checkedAt = now();
    const identity = identityOf(envPath);
    if (identity === seen) return;
    seen = identity;
    const read = readRegularFileSync(envPath, maxEnvBytes);
    // A .env that cannot be read keeps the secrets read last, as kernel-node's log redaction does.
    if (read.kind !== "read") return;
    for (const [name, value] of Object.entries(parseDotenv(read.text))) {
      const values = history.get(name) ?? new Set<string>();
      values.add(value);
      history.set(name, values);
    }
    rebuild();
  };
  const current = (): void => {
    if (now() - checkedAt >= everyMs) check();
  };
  const redact = (text: string): string => {
    current();
    return full(text);
  };
  const token = (text: string): string => alwaysOnly(text);
  return {
    redact,
    view: (consumer) => (text) => (policy.reveals(consumer) ? token(text) : redact(text)),
    policy: () => policy,
    longest: () => {
      current();
      return longest;
    },
    kernelSecrets: () => ({
      reveal: policy.reveals("page"),
      revealLogs: policy.reveals("log"),
      always,
      ...policy.rules,
    }),
    configure: (next) => {
      policy = next;
      rebuild();
    },
    refresh: check,
  };
}
