// The daemon's own redaction: the rules kernel-node applies (non-public .env values of the minimum length or more, as
// written and escaped, the key-prefix tokens, the extra patterns) plus the daemon's token and page key, which are masked
// everywhere whatever the settings. It knows every .env value it has read in this daemon's life, so a secret printed
// before it left the file is still masked on its way to a file or an agent. `.env` and `.nimbo/secrets.json` are looked
// at again when their identity changed, at most every 250 ms of use and at once after `refresh()`. The settings and the
// secrets' flags decide, through core's secretsPolicy, what each consumer gets: `view(consumer)` masks every secret, or
// every one but those flagged `show` where that consumer may see them, or only the token where it may see them all.
import { statSync } from "node:fs";
import { inspect } from "node:util";

import type {
  SecretFlags,
  SecretMeta,
  SecretsConsumer,
  SecretsPolicy,
  SecretsSettings,
  WeakeningFlag,
} from "@jsnb/core";
import { resolveSecretFlags, secretKinds, secretsPolicy, settingsDefaults } from "@jsnb/core";
import type { KernelSecrets, Redact } from "@jsnb/kernel-node";
import { createRedactor, maxEnvBytes, parseDotenv } from "@jsnb/kernel-node";

import { readRegularFileSync } from "../regularFile.js";
import type { SecretsMeta } from "./meta.js";

/** The flags file as read, and what of it waits for the person. */
type FlagsState = {
  readonly entries: ReadonlyMap<string, SecretMeta>;
  readonly pending: ReadonlyMap<string, readonly WeakeningFlag[]>;
  readonly warnings: readonly string[];
};

export type DaemonRedactor = {
  /** Every secret masked, whatever the settings. */
  readonly redact: (text: string) => string;
  /** What `consumer` gets under the settings of the moment (the function reads them at each call). */
  readonly view: (consumer: SecretsConsumer) => (text: string) => string;
  /** The values `.env` holds now, by name. */
  readonly values: () => Readonly<Record<string, string>>;
  /** The current settings' and flags' decision. */
  readonly policy: () => SecretsPolicy;
  /** What a kernel is sent: the page's view, the rules and flags, and the token and page key to mask always. */
  readonly kernelSecrets: () => KernelSecrets;
  /** The longest form of any .env secret known (as written or escaped): what a page that may hold secrets as they are
   * drops before each cut it makes, since it knows no such secret to keep clear of. */
  readonly longest: () => number;
  /** Applies new secrets.* settings. */
  readonly configure: (settings: SecretsSettings) => void;
  /** Reads `.env` and the flags file again now, where they changed (after a write, before a run). */
  readonly refresh: () => void;
  /** The flags file as read now. */
  readonly flags: () => FlagsState;
  /** Hears each change of the flags that apply (a write, or a hand edit noticed); returns the end of listening. */
  readonly onFlagsChange: (listener: () => void) => () => void;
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

export type DaemonRedactorOptions = {
  /** The workspace's flags file; absent, no secret has flags. */
  readonly meta?: SecretsMeta;
  /** The clock, injectable for tests. */
  readonly now?: () => number;
};

/** A redactor over the `.env` at `envPath`, the flags of `meta` and the `always` strings (the token). */
export function createDaemonRedactor(
  envPath: string,
  always: readonly string[],
  options: DaemonRedactorOptions = {},
): DaemonRedactor {
  const { meta } = options;
  const now = options.now ?? performance.now.bind(performance);
  let seen: string | undefined;
  let metaVersion = -1;
  let checkedAt = Number.NEGATIVE_INFINITY;
  let settings: SecretsSettings = settingsDefaults();
  let flagsState: FlagsState = { entries: new Map(), pending: new Map(), warnings: [] };
  let applied: Readonly<Record<string, SecretFlags>> = {};
  let policy = secretsPolicy(settings);
  const listeners = new Set<() => void>();
  /** Every value each name has held in .env since the daemon started. */
  const history = new Map<string, Set<string>>();
  /** The value each name holds now. */
  let latest: Readonly<Record<string, string>> = {};
  let full: Redact = createRedactor([], { always });
  let flagged: Redact = full;
  let longest = 0;
  const alwaysOnly: Redact = createRedactor([], { always, reveal: true });
  const rebuild = (): void => {
    const kinds = secretKinds(policy.rules);
    const named = [...history].filter(([name]) => !kinds.isPublic(name));
    const secrets = named.flatMap(([, values]) => [...values]);
    full = createRedactor(secrets, { ...policy.rules, always });
    // shown: a flagged name's value now, unless held back; every other value it held stays masked
    const shown = named.flatMap(([name]) => {
      const value = latest[name];
      return value !== undefined && kinds.shows(name) && !kinds.heldBack(name, value)
        ? [value]
        : [];
    });
    const hidden = secrets.filter((secret) => !shown.includes(secret));
    flagged = createRedactor(hidden, { ...policy.rules, always, shown });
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
  };
  /** The flags that apply under the settings now; true when they changed. */
  const resolve = (): boolean => {
    const read = meta?.read();
    const resolved = read
      ? resolveSecretFlags(read.entries, read.trusted, settings["secrets.publicNames"])
      : { flags: {}, pending: new Map<string, readonly WeakeningFlag[]>() };
    flagsState = {
      entries: read?.entries ?? new Map(),
      pending: resolved.pending,
      warnings: read?.warnings ?? [],
    };
    const changed = JSON.stringify(resolved.flags) !== JSON.stringify(applied);
    applied = resolved.flags;
    policy = secretsPolicy(settings, applied);
    return changed;
  };
  const check = (): void => {
    checkedAt = now();
    let changed = false;
    let flagsChanged = false;
    if (meta) {
      meta.look();
      if (meta.version() !== metaVersion) {
        metaVersion = meta.version();
        flagsChanged = resolve();
        changed = true;
      }
    }
    const identity = identityOf(envPath);
    if (identity !== seen) {
      seen = identity;
      const read = readRegularFileSync(envPath, maxEnvBytes);
      // A .env that cannot be read keeps the secrets read last, as kernel-node's log redaction does.
      if (read.kind === "read" || read.kind === "missing") {
        latest = read.kind === "read" ? parseDotenv(read.text) : {};
        for (const [name, value] of Object.entries(latest)) {
          const values = history.get(name) ?? new Set<string>();
          values.add(value);
          history.set(name, values);
        }
        changed = true;
      }
    }
    if (changed) rebuild();
    if (flagsChanged) for (const listener of listeners) listener();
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
    view: (consumer) => (text) => {
      if (policy.reveals(consumer)) return token(text);
      current();
      return policy.showsFlagged(consumer) ? flagged(text) : full(text);
    },
    values: () => {
      current();
      return latest;
    },
    policy: () => {
      current();
      return policy;
    },
    longest: () => {
      current();
      return longest;
    },
    kernelSecrets: () => {
      current();
      return {
        reveal: policy.reveals("page"),
        revealLogs: policy.reveals("log"),
        always,
        ...policy.rules,
      };
    },
    configure: (next) => {
      settings = next;
      const flagsChanged = resolve();
      rebuild();
      if (flagsChanged) for (const listener of listeners) listener();
    },
    refresh: check,
    flags: () => {
      current();
      return flagsState;
    },
    onFlagsChange: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
