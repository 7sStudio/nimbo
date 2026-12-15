// Redaction: the exact non-public .env values of at least the minimum length, longest first, the key-prefix tokens and
// the user's own patterns; every match becomes ***, repeated until nothing matches. With `reveal` only the `always`
// strings (the daemon's token) are masked; with `shown`, those values are left as they are (any other secret inside one
// still masked) and the rest masked. Every cut keeps clear of the secrets, shown or not: a cap never leaves the start
// of one behind, which no later redaction could recognise.
import { inspect } from "node:util";

import { compilePatterns, keyPrefixPattern, secretMask } from "@jsnb/core";

export type Redact = {
  (text: string): string;
  /** The largest end, at most `end`, at which `text` can be cut without splitting a secret. */
  readonly safeEnd: (text: string, end: number) => number;
  /** util.inspect text, whose strings inspect itself may have cut: a secret's start left before such a cut is masked. */
  readonly inspected: (text: string) => string;
  /** Prefix length of a non-final stream chunk safe to flush immediately without splitting a secret across chunks. */
  readonly streamCut: (text: string) => number;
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
  /** Secrets left as they are when not every one is (those flagged `show`); a value `secrets` holds too is masked. */
  readonly shown?: Iterable<string>;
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

/** `before` with a secret's start (or partial AWS IAM key) at its end masked, or `before` itself. */
const partialAwsTail = /\bAKIA[0-9A-Z]{0,15}$/;

function maskPartial(before: string, literals: readonly string[], checkAwsPrefix: boolean): string {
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
  if (checkAwsPrefix) {
    const awsMatch = partialAwsTail.exec(before);
    if (awsMatch !== null && awsMatch[0].length > longest) longest = awsMatch[0].length;
  }
  return longest === 0 ? before : `${before.slice(0, before.length - longest)}${secretMask}`;
}

/** Where each occurrence of `literals` starts and ends, overlapping ones included. */
function spansOf(
  text: string,
  literals: readonly string[],
): readonly (readonly [number, number])[] {
  if (literals.length === 0) return [];
  const any = new RegExp(`(?=(${literals.map(escapeRegExp).join("|")}))`, "g");
  return [...text.matchAll(any)].map(
    (match) => [match.index, match.index + (match[1] ?? "").length] as const,
  );
}

/**
 * `text` masked but for the occurrences of `kept`: one is left as it is unless a secret it does not wholly hold
 * crosses it, and a secret inside it is masked still.
 */
function redactKeeping(
  text: string,
  parts: {
    readonly kept: RegExp;
    readonly hidden: readonly string[];
    readonly inside: RegExp | undefined;
    readonly mask: readonly RegExp[];
  },
): string {
  const hidden = spansOf(text, parts.hidden);
  let out = "";
  let from = 0;
  for (const match of text.matchAll(parts.kept)) {
    const start = match.index;
    const end = start + match[0].length;
    const crossed = hidden.some(([a, b]) => a < end && start < b && (a < start || b > end));
    if (crossed) continue;
    out += replaceAll(text.slice(from, start), parts.mask);
    out += parts.inside ? replaceAll(match[0], [parts.inside]) : match[0];
    from = end;
  }
  return out + replaceAll(text.slice(from), parts.mask);
}

/**
 * A redactor over `secrets` plus the token prefixes and the patterns. Secrets come first in the alternation, so a
 * secret that starts like a token is masked whole; replacing until nothing matches means no secret survives a join.
 */
export function createRedactor(secrets: Iterable<string>, options: RedactorOptions = {}): Redact {
  const minLength = options.minLength ?? minSecretLength;
  const always = literalsOf(options.always ?? []);
  const values = literalsOf([...secrets].filter((secret) => secret.length >= minLength));
  const maskedLiterals = new Set([...always, ...values]);
  const kept = literalsOf(
    [...(options.shown ?? [])].filter((secret) => secret.length >= minLength),
  ).filter((literal) => !maskedLiterals.has(literal));
  const tokens = options.matchKeyPrefixes === false ? [] : [keyPrefixPattern];
  const extra = compilePatterns(options.patterns ?? []);
  const literals = [...always, ...values];
  const hidden = [...literals].sort((a, b) => b.length - a.length);
  const all = alternation(hidden, tokens);
  const mask = [...(all ? [all] : []), ...extra];
  // cuts keep clear of the shown secrets too: half of one is no longer recognised as shown
  const withKept = alternation(
    [...hidden, ...kept].sort((a, b) => b.length - a.length),
    tokens,
  );
  const detect = [...(withKept ? [withKept] : []), ...extra];
  const alwaysOnly = alternation(always, []);
  const keeping = options.reveal !== true && kept.length > 0 ? alternation(kept, []) : undefined;
  const inside = alternation(hidden, []);
  const redact = (text: string): string => {
    if (options.reveal === true) return alwaysOnly ? replaceAll(text, [alwaysOnly]) : text;
    if (keeping === undefined) return replaceAll(text, mask);
    return redactKeeping(text, { kept: keeping, hidden, inside, mask });
  };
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
  const prefixHeads =
    options.matchKeyPrefixes === false
      ? []
      : [
          "sk_live_",
          "sk_test_",
          "rk_",
          "whsec_",
          "sk-ant-",
          "sk-proj-",
          "ghp_",
          "gho_",
          "ghu_",
          "ghs_",
          "github_pat_",
          "xoxb-",
          "xoxp-",
          "xapp-",
          "npm_",
          "AIza",
          "AKIA",
        ];
  const inspectedLiterals = options.reveal === true ? always : [...literals, ...prefixHeads];
  const checkAwsInInspected = options.reveal !== true && options.matchKeyPrefixes !== false;
  const inspected = (text: string): string => {
    if (inspectedLiterals.length === 0 && !checkAwsInInspected) return text;
    let out = "";
    let from = 0;
    for (const match of text.matchAll(inspectCut)) {
      out += maskPartial(text.slice(from, match.index), inspectedLiterals, checkAwsInInspected);
      from = match.index;
    }
    return out + text.slice(from);
  };
  // Stream flushes keep clear of all secrets, key prefixes, and custom patterns even with `reveal: true`,
  // because the daemon re-redacts stored stream chunks individually for agents, exports, and saved files.
  const checkKeyPrefixesInStream = options.matchKeyPrefixes !== false;
  const activeTokenTail = checkKeyPrefixesInStream ? new RegExp(`${keyPrefixPattern}$`) : undefined;
  const streamCandidates = [...hidden, ...kept, ...prefixHeads];
  const streamExtra = extra;
  const patternMayMatchNewline = streamExtra.some((re) => /\\(?:n|r|s)|\[\^/u.test(re.source));
  const maxPatternHold = 256;
  const streamCut = (text: string): number => {
    if (
      text.length === 0 ||
      (streamCandidates.length === 0 && activeTokenTail === undefined && streamExtra.length === 0)
    ) {
      return text.length;
    }
    let hold = 0;
    if (activeTokenTail !== undefined) {
      const match = activeTokenTail.exec(text);
      if (match !== null && match[0].length > hold) hold = match[0].length;
      const awsMatch = partialAwsTail.exec(text);
      if (awsMatch !== null && awsMatch[0].length > hold) hold = awsMatch[0].length;
    }
    for (const candidate of streamCandidates) {
      const max = Math.min(candidate.length - 1, text.length);
      for (let len = max; len > hold; len -= 1) {
        if (text.endsWith(candidate.slice(0, len))) {
          hold = len;
          break;
        }
      }
    }
    if (streamExtra.length > 0) {
      if (patternMayMatchNewline) {
        hold = Math.max(hold, Math.min(text.length, maxPatternHold));
      } else {
        const lastNewline = text.lastIndexOf("\n");
        const tailLen = lastNewline === -1 ? text.length : text.length - (lastNewline + 1);
        hold = Math.max(hold, Math.min(tailLen, maxPatternHold));
      }
    }
    return text.length - hold;
  };
  return Object.assign(redact, { safeEnd, inspected, streamCut });
}

/** No redaction: kernel log notices, which the daemon side redacts line by line. */
export const noRedaction: Redact = Object.assign((text: string) => text, {
  safeEnd: (_text: string, end: number) => end,
  inspected: (text: string) => text,
  streamCut: (text: string) => text.length,
});
