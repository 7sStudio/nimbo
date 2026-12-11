// The workspace secrets: names from `.env` (never values, never process.env) with their flags from
// `.nimbo/secrets.json`, one key set, flagged or removed at a time, and the client's public env that goes with every
// realm.execute. A flag that weakens a protection (public, show) set here is recorded as the person's own; one the file
// holds without that record waits as pending until accepted.
import type { SecretInfo, SecretMeta, SecretsPolicy, WeakeningFlag } from "@jsnb/core";
import {
  compilePatterns,
  InvalidParams,
  isLiveKey,
  keyPrefixPattern,
  noteProblem,
  publicNameMatcher,
  secretKinds,
} from "@jsnb/core";
import { parseDotenv } from "@jsnb/kernel-node";

import { readEnvText, removeEnvValue, setEnvValue } from "../../files/secrets/dotenv.js";
import type { MetaWrite, SecretsMeta } from "../../files/secrets/meta.js";
import type { DaemonRedactor } from "../../files/secrets/redactor.js";
import type { TrustChange } from "../../files/secrets/trust.js";

/** The flags a call changes; one left out stays as it is. */
type FlagChange = {
  readonly live?: boolean | undefined;
  readonly public?: boolean | undefined;
  readonly show?: boolean | undefined;
  readonly note?: string | undefined;
};

export type SecretsService = {
  /** The `.env` names, in file order. */
  readonly names: () => Promise<readonly string[]>;
  readonly list: () => Promise<{
    readonly secrets: readonly SecretInfo[];
    readonly warnings: readonly string[];
  }>;
  readonly set: (name: string, value: string, flags: FlagChange) => Promise<SecretInfo>;
  readonly flag: (name: string, flags: FlagChange) => Promise<SecretInfo>;
  readonly accept: (
    name: string,
  ) => Promise<{ readonly accepted: readonly WeakeningFlag[]; readonly secret: SecretInfo }>;
  readonly remove: (name: string) => Promise<void>;
  /** The public names with their values, re-read per call: never one holding a key prefix (while
   * secrets.matchKeyPrefixes is on) or an extra pattern's match, nor a live key held back. */
  readonly publicEnv: () => Promise<Readonly<Record<string, string>>>;
};

/** Whether `value` of `name` may reach the page under `policy`. */
function passes(name: string, value: string, policy: SecretsPolicy): boolean {
  const { rules } = policy;
  if (secretKinds(rules).heldBack(name, value)) return false;
  if (rules.matchKeyPrefixes && new RegExp(keyPrefixPattern, "u").test(value)) return false;
  return compilePatterns(rules.patterns).every((pattern) => {
    pattern.lastIndex = 0;
    return !pattern.test(value);
  });
}

const invalid = (path: string, message: string): InvalidParams =>
  new InvalidParams({ issues: [{ path: [path], message }] });

const unwritable = (): InvalidParams =>
  invalid(
    "name",
    ".nimbo/secrets.json cannot be read whole, so nimbo does not write it: fix it by hand first (see the warnings of secrets.list)",
  );

const notInEnv = (name: string): InvalidParams =>
  invalid(
    "name",
    `${name} is not in the workspace .env; set it first (nimbo secrets set --name ${name})`,
  );

/** The entry of `name` with `change` applied, the trust it changes, or why it cannot be. */
function changed(
  read: { readonly entries: ReadonlyMap<string, SecretMeta> },
  secret: { readonly name: string; readonly value: string },
  change: FlagChange,
  context: { readonly policy: SecretsPolicy; readonly values: readonly string[] },
): { readonly meta: SecretMeta; readonly trust: readonly TrustChange[] } {
  const { name, value } = secret;
  const { rules } = context.policy;
  if (change.live === false && isLiveKey(value))
    // the prefixes are not named: an agent's read masks them
    throw invalid(
      "live",
      `${name} is live whatever its flag says: its value starts with a live key prefix`,
    );
  if (change.note !== undefined) {
    const problem = noteProblem(change.note, context.values, rules.minLength);
    if (problem !== undefined) throw invalid("note", problem);
  }
  const before = read.entries.get(name) ?? {};
  const next: { live?: boolean; public?: boolean; show?: boolean; note?: string } = { ...before };
  const trust: TrustChange[] = [];
  if (change.live !== undefined) next.live = change.live;
  if (change.public !== undefined) {
    // public is kept only where it differs from secrets.publicNames: a ticked box on a PUBLIC_* name says nothing more
    if (change.public === publicNameMatcher(rules.publicNames)(name)) delete next.public;
    else next.public = change.public;
    trust.push({ name, flag: "public", on: next.public === true });
  }
  if (change.show !== undefined) {
    next.show = change.show;
    trust.push({ name, flag: "show", on: change.show });
  }
  if (change.note !== undefined) next.note = change.note;
  return { meta: next, trust };
}

/** The values of `env` that are secrets: those of the names that are not public. */
const secretValuesOf = (
  env: Readonly<Record<string, string>>,
  policy: SecretsPolicy,
): readonly string[] => {
  const { isPublic } = secretKinds(policy.rules);
  return Object.entries(env).flatMap(([name, value]) => (isPublic(name) ? [] : [value]));
};

const hasChange = (change: FlagChange): boolean =>
  [change.live, change.public, change.show, change.note].some((each) => each !== undefined);

/** The secrets of the `.env` at `path`, the flags of `meta` under `redactor`'s settings; `onWrite` hears every write. */
export function createSecrets(
  path: string,
  deps: { readonly redactor: DaemonRedactor; readonly meta: SecretsMeta | undefined },
  onWrite: () => void,
): SecretsService {
  const { redactor, meta } = deps;
  const values = async (): Promise<Readonly<Record<string, string>>> =>
    parseDotenv(await readEnvText(path));
  const info = (name: string, value: string): SecretInfo => {
    const policy = redactor.policy();
    const kinds = secretKinds(policy.rules);
    const { entries, pending } = redactor.flags();
    const note = entries.get(name)?.note;
    const isPublic = kinds.isPublic(name);
    return {
      name,
      live: kinds.isLive(name, value),
      livePrefix: isLiveKey(value),
      heldBack: kinds.heldBack(name, value),
      public: isPublic,
      client: isPublic && passes(name, value, policy),
      show: kinds.shows(name),
      // a note written by hand may hold anything: it goes out redacted like any text
      ...(note === undefined ? {} : { note: redactor.redact(note) }),
      pending: [...(pending.get(name) ?? [])],
    };
  };
  const written = (): void => {
    redactor.refresh();
    onWrite();
  };
  /** Writes `change` of `name` to the flags file, its `.env` names `names`. */
  const writeFlags = (
    secret: { readonly name: string; readonly value: string },
    change: FlagChange,
    env: Readonly<Record<string, string>>,
  ): Promise<void> => {
    if (meta === undefined) return Promise.resolve();
    const policy = redactor.policy();
    return meta.update((read): MetaWrite & { answer: undefined } => {
      const next = changed(read, secret, change, { policy, values: secretValuesOf(env, policy) });
      const entries = new Map(read.entries).set(secret.name, next.meta);
      return { entries, names: Object.keys(env), trust: next.trust, answer: undefined };
    });
  };
  return {
    names: async () => Object.keys(await values()),
    list: async () => {
      redactor.refresh();
      const env = await values();
      return {
        secrets: Object.entries(env).map(([name, value]) => info(name, value)),
        warnings: [...redactor.flags().warnings],
      };
    },
    set: async (name, value, flags) => {
      const env = { ...(await values()), [name]: value };
      if (hasChange(flags)) {
        // checked before .env changes, so a refused flag writes nothing
        if (meta?.read().unreadable === true) throw unwritable();
        changed(redactor.flags(), { name, value }, flags, {
          policy: redactor.policy(),
          values: secretValuesOf(env, redactor.policy()),
        });
      }
      await setEnvValue(path, name, value);
      if (hasChange(flags)) await writeFlags({ name, value }, flags, env);
      written();
      return info(name, value);
    },
    flag: async (name, flags) => {
      const env = await values();
      const value = env[name];
      if (value === undefined) throw notInEnv(name);
      if (hasChange(flags)) await writeFlags({ name, value }, flags, env);
      written();
      return info(name, value);
    },
    accept: async (name) => {
      redactor.refresh();
      const value = (await values())[name];
      if (value === undefined) throw notInEnv(name);
      const accepted = [...(redactor.flags().pending.get(name) ?? [])];
      if (meta !== undefined && accepted.length > 0)
        await meta.trust(accepted.map((flag) => ({ name, flag, on: true })));
      written();
      return { accepted, secret: info(name, value) };
    },
    remove: async (name) => {
      if (!(await removeEnvValue(path, name))) throw notInEnv(name);
      const env = await values();
      const trust: readonly TrustChange[] = [
        { name, flag: "public", on: false },
        { name, flag: "show", on: false },
      ];
      // a flags file nimbo may not write keeps the entry, which applies to no variable any more
      if (meta?.read().unreadable === true) await meta.trust(trust);
      else
        await meta?.update((read) => ({
          entries: read.entries,
          names: Object.keys(env),
          trust,
          answer: undefined,
        }));
      written();
    },
    publicEnv: async () => {
      redactor.refresh();
      const env = await values();
      const policy = redactor.policy();
      const { isPublic } = secretKinds(policy.rules);
      return Object.fromEntries(
        Object.entries(env).filter(
          ([name, value]) => isPublic(name) && passes(name, value, policy),
        ),
      );
    },
  };
}
