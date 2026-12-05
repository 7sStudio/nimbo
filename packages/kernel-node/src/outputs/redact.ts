// Redaction: the exact non-public .env values of at least the minimum length, longest first, the key-prefix tokens and
// the user's own patterns; every match becomes ***, repeated until nothing matches. With `reveal` only the `always`
// strings (the daemon's token) are masked, but every cut still keeps clear of the secrets: a cap never leaves the start
// of one behind, which no later redaction could recognise.
import { inspect } from "node:util";

import { compilePatterns, keyPrefixPattern, secretMask } from "@jsnb/core";

export type Redact = {
  (text: string): string;
  /** The largest end, at most `end`, at which `text` can be cut without splitting a secret. */
  readonly safeEnd: (text: string, end: number) => number;
  /** util.inspect text, whose strings inspect itself may have cut: a secret's start left before such a cut is masked. */
  readonly inspected: (text: string) => string;
};

/** Shorter values (`3000`, `debug`) would mask ordinary output; GitLab masks variables from 8 characters too. */
export const minSecretLength = 8;

export type RedactorOptions = {
  /** Masked even with `reveal`, whatever their length: the daemon's token and page key. */
  readonly always?: Iterable<string>;
  readonly minLength?: number;
  /** The key-prefix tokens; default on. */
  readonly matchKeyPrefixes?: boolean;
  /** The user's own regular expressions (already validated by the settings). */
  readonly patterns?: readonly string[];
  /** Leave the secrets as they are (only `always` is masked); cuts still keep clear of them. */
  readonly reveal?: boolean;
};

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Captured when the module loads: a cell that replaces JSON.stringify cannot unmask a secret. */
const stringify = JSON.stringify.bind(JSON);

/** A secret as it appears in outputs: as is, escaped inside JSON text, escaped inside util.inspect text. */
const variants = (secret: string): readonly string[] => [
  secret,
  stringify(secret).slice(1, -1),
  inspect(secret).slice(1, -1),
];

const literalsOf = (secrets: Iterable<string>): readonly string[] =>
  [...new Set([...secrets].flatMap(variants))].sort((a, b) => b.length - a.length);

/** An alternation of `literals` and `extra` sources, or undefined when there is nothing to match. */
function alternation(literals: readonly string[], extra: readonly string[]): RegExp | undefined {
  const sources = [...literals.map(escapeRegExp), ...extra];
  return sources.length === 0 ? undefined : new RegExp(sources.join("|"), "g");
}

/** Rounds of replacement before giving up: a pattern can never grow the text, but a pathological set could cycle. */
const maxRounds = 16;

const masked = (match: string): string => (match === "" ? "" : secretMask);

function replaceAll(text: string, patterns: readonly RegExp[]): string {
  let current = text;
  for (let round = 0; round < maxRounds; round += 1) {
    let next = current;
    for (const pattern of patterns) next = next.replace(pattern, masked);
    if (next === current) return current;
    current = next;
  }
  return current;
}

// inspect's own cut of a long string: `'abc'... 120 more characters`
const inspectCut = /(['"`])\.\.\. \d+ more characters?/g;

/** The shortest secret start masked before an inspect cut: three characters say nothing of a secret. */
const minPartial = 4;

/** `before` with a secret's start at its end masked, or `before` itself. */
function maskPartial(before: string, literals: readonly string[]): string {
  let longest = 0;
  for (const literal of literals) {
    for (
      let length = Math.min(literal.length - 1, before.length);
      length >= minPartial;
      length -= 1
    ) {
      if (length <= longest) break;
      if (before.endsWith(literal.slice(0, length))) {
        longest = length;
        break;
      }
    }
  }
  return longest === 0 ? before : `${before.slice(0, before.length - longest)}${secretMask}`;
}

/**
 * A redactor over `secrets` plus the token prefixes and the patterns. Secrets come first in the alternation, so a
 * secret that starts like a token is masked whole; replacing until nothing matches means no secret survives a join.
 */
export function createRedactor(secrets: Iterable<string>, options: RedactorOptions = {}): Redact {
  const minLength = options.minLength ?? minSecretLength;
  const always = literalsOf(options.always ?? []);
  const values = literalsOf([...secrets].filter((secret) => secret.length >= minLength));
  const tokens = options.matchKeyPrefixes === false ? [] : [keyPrefixPattern];
  const extra = compilePatterns(options.patterns ?? []);
  const all = alternation(
    [...always, ...values].sort((a, b) => b.length - a.length),
    tokens,
  );
  const detect = [...(all ? [all] : []), ...extra];
  const alwaysOnly = alternation(always, []);
  const mask = options.reveal === true ? (alwaysOnly ? [alwaysOnly] : []) : detect;
  const literals = [...always, ...values];
  const redact = (text: string): string => replaceAll(text, mask);
  const safeEnd = (text: string, end: number): number => {
    if (end >= text.length || detect.length === 0) return end;
    const spans = detect.flatMap((pattern) =>
      [...text.matchAll(pattern)].map(
        (match) => [match.index, match.index + match[0].length] as const,
      ),
    );
    let at = end;
    for (;;) {
      const split = spans.filter(([start, stop]) => start < at && at < stop);
      if (split.length === 0) return at;
      at = Math.min(...split.map(([start]) => start));
    }
  };
  const inspected = (text: string): string => {
    if (literals.length === 0) return text;
    let out = "";
    let from = 0;
    for (const match of text.matchAll(inspectCut)) {
      out += maskPartial(text.slice(from, match.index), literals);
      from = match.index;
    }
    return out + text.slice(from);
  };
  return Object.assign(redact, { safeEnd, inspected });
}

/** No redaction: kernel log notices, which the daemon side redacts line by line. */
export const noRedaction: Redact = Object.assign((text: string) => text, {
  safeEnd: (_text: string, end: number) => end,
  inspected: (text: string) => text,
});
