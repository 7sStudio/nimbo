// The workspace .env as the kernel holds it: read at start and before every run into the env built-in, process.env and
// the redaction set; a key that leaves the file gets its earlier value back. Only a regular file of at most 1 MiB is
// read, opened without blocking: anything else (a FIFO that would block the kernel for good, a directory) is
// EnvUnreadable at once, which ends a start before `ready` and a run before its cell. While secrets.allowLiveKeys is off
// a live key (its value's prefix, or its flag) is held back: it reaches neither `env` nor process.env, nor a value
// nimbo's own environment gave the same name, and its name is announced once per kernel.
import { join } from "node:path";

import { secretKinds } from "@jsnb/core";

import { maxEnvBytes, parseDotenv } from "./builtins/dotenv.js";
import { EnvUnreadable } from "./builtins/errors.js";
import { createEnv } from "./builtins/env.js";
import { readRegularFileSync } from "./ipc/regularFile.js";
import type { KernelSecrets } from "./ipc/messages.js";
import { defaultSecrets } from "./ipc/messages.js";
import type { Redact } from "./outputs/redact.js";
import { createRedactor } from "./outputs/redact.js";

export type ProcessEnv = Record<string, string | undefined>;

export type Environment = {
  /** The `env` built-in. */
  readonly env: Readonly<Record<string, unknown>>;
  /** Reads `.env` again (a missing file is empty). */
  readonly reload: () => void;
  /** What outputs get: the secrets of the latest read masked but those flagged `show`, or only the daemon's token
   * while every one is revealed. */
  readonly redact: Redact;
  /** Everything masked whatever the settings: for what leaves the app with no output (a route's own 500 text). */
  readonly strict: Redact;
  /** Applies the secrets.* settings the daemon sent. */
  readonly configure: (secrets: KernelSecrets) => void;
  /** The names held back and not yet announced, marked announced: each is said once per kernel. */
  readonly unannounced: () => readonly string[];
};

function readValues(path: string): Readonly<Record<string, string>> {
  const read = readRegularFileSync(path, maxEnvBytes);
  if (read.kind === "missing") return {};
  if (read.kind === "refused") throw new EnvUnreadable({ path, reason: read.reason });
  return parseDotenv(read.text);
}

function restore(processEnv: ProcessEnv, key: string, before: string | undefined): void {
  if (before === undefined) Reflect.deleteProperty(processEnv, key);
  else processEnv[key] = before;
}

/** The environment of `workspace`, read once now; `heldBack` names the daemon's own variables left out of the child. */
export function createEnvironment(
  workspace: string,
  processEnv: ProcessEnv,
  heldBack: readonly string[] = [],
): Environment {
  const builtin = createEnv();
  const path = join(workspace, ".env");
  /** The value each key had in process.env before .env set it. */
  const before = new Map<string, string | undefined>();
  let secrets = defaultSecrets();
  let read: Readonly<Record<string, string>> = {};
  let redact = createRedactor([]);
  let strict = createRedactor([]);
  const announced = new Set<string>();
  const held = new Set(heldBack);
  /** The latest read applied under the current settings. */
  const apply = (): void => {
    const kinds = secretKinds(secrets);
    const passed: Record<string, string> = {};
    const holding = new Set<string>();
    for (const [key, value] of Object.entries(read)) {
      if (kinds.heldBack(key, value)) holding.add(key);
      else passed[key] = value;
    }
    for (const [key, previous] of before) {
      if (Object.hasOwn(passed, key)) continue;
      restore(processEnv, key, previous);
      before.delete(key);
    }
    for (const [key, value] of Object.entries(passed)) {
      if (!before.has(key)) before.set(key, processEnv[key]);
      processEnv[key] = value;
    }
    for (const key of holding) {
      held.add(key);
      Reflect.deleteProperty(processEnv, key);
    }
    builtin.replace(passed, holding);
    // a held-back value is still masked, never shown: it is a secret whether or not it reached the kernel
    const secretOnes = Object.entries(read).filter(([key]) => !kinds.isPublic(key));
    const shows = ([key]: readonly [string, string]): boolean =>
      kinds.shows(key) && !holding.has(key);
    const shown = secretOnes.filter(shows).map(([, value]) => value);
    const hidden = secretOnes.filter((entry) => !shows(entry)).map(([, value]) => value);
    redact = createRedactor(hidden, { ...secrets, shown });
    strict = createRedactor([...hidden, ...shown], { ...secrets, reveal: false });
  };
  const reload = (): void => {
    read = readValues(path);
    apply();
  };
  reload();
  return {
    env: builtin.env,
    reload,
    redact: Object.assign((text: string) => redact(text), {
      safeEnd: (text: string, end: number) => redact.safeEnd(text, end),
      inspected: (text: string) => redact.inspected(text),
      streamCut: (text: string) => redact.streamCut(text),
    }),
    strict: Object.assign((text: string) => strict(text), {
      safeEnd: (text: string, end: number) => strict.safeEnd(text, end),
      inspected: (text: string) => strict.inspected(text),
      streamCut: (text: string) => strict.streamCut(text),
    }),
    configure: (next) => {
      // live keys held back now: what nimbo's own environment passed at the kernel's start goes too
      const kinds = secretKinds(next);
      for (const [key, value] of Object.entries(processEnv)) {
        if (value !== undefined && kinds.heldBack(key, value))
          Reflect.deleteProperty(processEnv, key);
      }
      secrets = next;
      if (next.allowLiveKeys) held.clear();
      apply();
    },
    unannounced: () => {
      const names = [...held].filter((name) => !announced.has(name));
      for (const name of names) announced.add(name);
      return names;
    },
  };
}
