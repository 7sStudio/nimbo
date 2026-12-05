// Redaction of what leaves the page. The page knows no secret value (the client env has none), so it masks what it can
// match: the key-prefix tokens, the user's extra patterns, the daemon's token; the daemon masks the .env values on its
// side. The secrets.* settings come with each run: with `reveal` only the token is masked; whenever the page may receive
// a secret as it is (every one revealed, or some flagged `show`), every cut it makes drops the length of the longest
// secret before it, so a secret it received as it is (a bridge result) is never left half shown, where no later
// redaction could recognise it.
import type { ErrorInfo, Frame, Output, RealmSecrets } from "@jsnb/core";
import { compilePatterns, keyPrefixPattern, publicNameMatcher, secretMask } from "@jsnb/core";

const defaults: RealmSecrets = {
  reveal: false,
  always: [],
  matchKeyPrefixes: true,
  publicNames: ["PUBLIC_*", "*_PUBLISHABLE_KEY"],
  patterns: [],
};

type Compiled = { readonly detect: readonly RegExp[]; readonly mask: readonly RegExp[] };

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function compile(rules: RealmSecrets): Compiled {
  const always = rules.always
    .filter((text) => text !== "")
    .map((text) => new RegExp(escapeRegExp(text), "g"));
  const tokens = rules.matchKeyPrefixes ? [new RegExp(keyPrefixPattern, "g")] : [];
  const detect = [...always, ...tokens, ...compilePatterns(rules.patterns)];
  return { detect, mask: rules.reveal ? always : detect };
}

let rules = defaults;
let compiled = compile(defaults);

/** The settings of the run about to start (absent: the defaults). */
export function configureRedaction(next: RealmSecrets | undefined): void {
  rules = next ?? defaults;
  compiled = compile(rules);
}

/** The public names of the current settings. */
export const publicNames = (): readonly string[] => rules.publicNames;

/** Whether a client cell may read `name`: its public flag, else the public names. */
export const isPublicName = (name: string): boolean => {
  const flags = rules.publicFlags;
  return flags !== undefined && Object.hasOwn(flags, name)
    ? flags[name] === true
    : publicNameMatcher(rules.publicNames)(name);
};

const masked = (match: string): string => (match === "" ? "" : secretMask);
const maxRounds = 16;

export const redact = (text: string): string => {
  let current = text;
  for (let round = 0; round < maxRounds; round += 1) {
    let next = current;
    for (const pattern of compiled.mask) next = next.replace(pattern, masked);
    if (next === current) return current;
    current = next;
  }
  return current;
};

/** The largest end, at most `end`, at which `text` can be cut without leaving part of a secret before it. */
export function safeEnd(text: string, end: number): number {
  if (end >= text.length) return end;
  let at = Math.max(0, end - Math.max(0, (rules.longest ?? 0) - 1));
  const spans = compiled.detect.flatMap((pattern) =>
    [...text.matchAll(pattern)].map(
      (match) => [match.index, match.index + match[0].length] as const,
    ),
  );
  for (;;) {
    const split = spans.filter(([start, stop]) => start < at && at < stop);
    if (split.length === 0) return at;
    at = Math.min(...split.map(([start]) => start));
  }
}

/** Text another module already cut (a snapshot's): the longest secret's length dropped from its end, when given. */
export const clearOfCut = (head: string): string =>
  head.slice(0, Math.max(0, head.length - Math.max(0, (rules.longest ?? 0) - 1)));

/** True when `text` holds something the page masks (the client env drops such a value). */
export const looksSecret = (text: string): boolean =>
  compiled.detect.some((pattern) => {
    pattern.lastIndex = 0;
    return pattern.test(text);
  });

const isPlain = (value: object): boolean => {
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
};

/** Every string inside JSON-like data (arrays and plain objects); anything else is left as it is. */
function redactDeep(value: unknown, depth = 0): unknown {
  if (typeof value === "string") return redact(value);
  if (typeof value !== "object" || value === null || depth > 32) return value;
  if (Array.isArray(value)) return value.map((item: unknown) => redactDeep(item, depth + 1));
  if (!isPlain(value)) return value;
  const entries = Object.entries(value).map(([key, item]) => [key, redactDeep(item, depth + 1)]);
  return Object.fromEntries(entries);
}

const redactFrame = (frame: Frame): Frame => ({
  ...frame,
  ...(frame.fn === undefined ? {} : { fn: redact(frame.fn) }),
  ...(frame.file === undefined ? {} : { file: redact(frame.file) }),
});

export function redactInfo(info: ErrorInfo): ErrorInfo {
  const data = info.data === undefined ? undefined : redactDeep(info.data);
  return {
    name: redact(info.name),
    message: redact(info.message),
    frames: info.frames.map(redactFrame),
    raw: redact(info.raw),
    ...(typeof data === "object" && data !== null ? { data: { ...data } } : {}),
  };
}

/** An output on its way out; a `value` output's json was redacted by `encode` itself, its repr is redacted here. */
export function redactOutput(output: Output): Output {
  switch (output.kind) {
    case "stream":
      return { ...output, text: redact(output.text) };
    case "value":
      return { ...output, repr: redact(output.repr) };
    case "dom":
      return { ...output, html: redact(output.html), text: redact(output.text) };
    case "error":
      return { ...output, error: redactInfo(output.error) };
    default:
      return output;
  }
}
