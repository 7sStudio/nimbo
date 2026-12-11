// `.nimbo/secrets.json`: each secret's flags under its `.env` name, never a value. Read strictly: an entry with an unknown
// flag or a wrong type is ignored with a warning naming it, keeping only what of it adds protection (`live: true`,
// `public: false`); a file that is not one JSON object is malformed as a whole. Written with the names sorted, the flags
// in one order, a flag at its default left out, an entry with nothing left out, and no file at all when nothing is left.
import type { SecretFlags, SecretMeta, WeakeningFlag } from "./secrets.js";
import { publicNameMatcher, secretNoteMax } from "./secrets.js";

/** The file's name in the workspace's `.nimbo/` folder. */
export const secretsFileName = "secrets.json";

/** The most the file may hold: names and a few flags each. */
export const secretsFileMaxBytes = 256 * 1024;

/** A name as `.env` spells one. */
const envName = /^[A-Za-z_][A-Za-z0-9_.-]*$/u;

const flagNames: ReadonlySet<string> = new Set(["live", "public", "show", "note"]);

export type SecretsFileRead = {
  /** The entries read, by name. */
  readonly entries: ReadonlyMap<string, SecretMeta>;
  readonly warnings: readonly string[];
  /** The file is not one JSON object of entries: none of it is read. */
  readonly malformed: boolean;
};

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The entry `raw` holds, or why it holds none. */
function entryOf(raw: unknown): SecretMeta | string {
  if (!isRecord(raw)) return "it is not an object of flags";
  for (const [flag, value] of Object.entries(raw)) {
    if (!flagNames.has(flag)) return `${flag} is not a flag (live, public, show, note)`;
    if (flag === "note") {
      if (typeof value !== "string") return "note is not text";
      if (value.length > secretNoteMax) return `note is over ${String(secretNoteMax)} characters`;
    } else if (typeof value !== "boolean") return `${flag} is not true or false`;
  }
  const flag = (key: string) => (typeof raw[key] === "boolean" ? { [key]: raw[key] } : {});
  return {
    ...flag("live"),
    ...flag("public"),
    ...flag("show"),
    ...(typeof raw.note === "string" ? { note: raw.note } : {}),
  };
}

/** What of an entry that cannot be read still protects. */
function protectiveOf(raw: unknown): SecretMeta {
  if (!isRecord(raw)) return {};
  return {
    ...(raw.live === true ? { live: true } : {}),
    ...(raw.public === false ? { public: false } : {}),
  };
}

/** What a file that cannot be read whole says, and what applies instead. */
export const unreadableWarning = (why: string): string =>
  `.nimbo/${secretsFileName} is not read: ${why}. The key prefixes, secrets.publicNames and the live and public: false flags read before still apply; fix it by hand.`;

const malformed = (why: string): SecretsFileRead => ({
  entries: new Map(),
  warnings: [unreadableWarning(why)],
  malformed: true,
});

/** The file's text, read. */
export function parseSecretsFile(text: string): SecretsFileRead {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    return malformed(`it is not JSON (${error instanceof Error ? error.message : String(error)})`);
  }
  if (!isRecord(parsed)) return malformed("it is not one object of secret names");
  const entries = new Map<string, SecretMeta>();
  const warnings: string[] = [];
  for (const [name, raw] of Object.entries(parsed)) {
    const entry = envName.test(name) ? entryOf(raw) : "it is not a .env name";
    if (typeof entry !== "string") {
      entries.set(name, entry);
      continue;
    }
    const problem = entry;
    warnings.push(`.nimbo/${secretsFileName}: the entry ${name} is ignored: ${problem}`);
    const kept = protectiveOf(raw);
    if (envName.test(name) && Object.keys(kept).length > 0) entries.set(name, kept);
  }
  return { entries, warnings, malformed: false };
}

/** `meta` with each flag at its default left out, the flags in their order. */
function normalized(meta: SecretMeta): SecretMeta {
  return {
    ...(meta.live === true ? { live: true } : {}),
    ...(meta.public === undefined ? {} : { public: meta.public }),
    ...(meta.show === true ? { show: true } : {}),
    ...(meta.note === undefined || meta.note === "" ? {} : { note: meta.note }),
  };
}

/** The file's text for `entries`, those of `names` (the `.env`'s) only; undefined when nothing is left to write. */
export function secretsFileText(
  entries: ReadonlyMap<string, SecretMeta>,
  names: readonly string[],
): string | undefined {
  const present = new Set(names);
  const kept = [...entries]
    .filter(([name]) => present.has(name))
    .map(([name, meta]) => [name, normalized(meta)] as const)
    .filter(([, meta]) => Object.keys(meta).length > 0)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  if (kept.length === 0) return undefined;
  return `${JSON.stringify(Object.fromEntries(kept), null, 2)}\n`;
}

/** The weakening flags the person set or accepted through nimbo, by name. */
export type TrustedFlags = ReadonlyMap<string, ReadonlySet<WeakeningFlag>>;

export type ResolvedSecretFlags = {
  /** The flags applied, by name. */
  readonly flags: Readonly<Record<string, SecretFlags>>;
  /** The weakening flags the file holds that nobody accepted: not applied until accepted. */
  readonly pending: ReadonlyMap<string, readonly WeakeningFlag[]>;
};

/**
 * What applies of `entries`: `live: true` and `public: false` add protection and apply at once; `public: true` and
 * `show: true` apply only once trusted, unless they change nothing (a name secrets.publicNames already makes public).
 */
export function resolveSecretFlags(
  entries: ReadonlyMap<string, SecretMeta>,
  trusted: TrustedFlags,
  publicNames: readonly string[],
): ResolvedSecretFlags {
  const matches = publicNameMatcher(publicNames);
  const flags: [string, SecretFlags][] = [];
  const pending = new Map<string, WeakeningFlag[]>();
  for (const [name, meta] of entries) {
    const accepted = trusted.get(name);
    const waiting: WeakeningFlag[] = [];
    let isPublic = matches(name);
    const applied: { live?: true; public?: boolean; show?: true } = {};
    if (meta.live === true) applied.live = true;
    if (meta.public === false) {
      applied.public = false;
      isPublic = false;
    } else if (meta.public === true && !isPublic) {
      if (accepted?.has("public") === true) {
        applied.public = true;
        isPublic = true;
      } else waiting.push("public");
    }
    if (meta.show === true && !isPublic) {
      if (accepted?.has("show") === true) applied.show = true;
      else waiting.push("show");
    }
    if (Object.keys(applied).length > 0) flags.push([name, applied]);
    if (waiting.length > 0) pending.set(name, waiting);
  }
  return { flags: Object.fromEntries(flags), pending };
}
