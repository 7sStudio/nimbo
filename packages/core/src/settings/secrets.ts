// The secrets rules every realm and the daemon share, and the one place that decides from the secrets.* settings and
// each secret's flags what each consumer of an output sees: the page, the files nimbo writes, the agents on the CLI and
// MCP, the logs.

/** The key-prefix tokens redacted wherever they appear, in .env or not, with secrets.matchKeyPrefixes on. */
export const keyPrefixPattern = String.raw`\b(?:sk_live_|sk_test_|rk_|whsec_|sk-ant-|sk-proj-|ghp_|gho_|ghu_|ghs_|github_pat_|xoxb-|xoxp-|xapp-|npm_|AIza|AKIA[0-9A-Z]{16})[\w-]*`;

/** The redaction mask. */
export const secretMask = "***";

/** A value that says itself it is live (Stripe's secret and restricted keys): live whatever its flags say. */
export const isLiveKey = (value: string): boolean => /^(?:sk|rk)_live_/u.test(value);

/** The longest extra pattern, in characters, and the most of them. */
export const patternMaxLength = 200;
export const patternsMax = 32;

const curlyQuantifier = /^\{(\d+)(?:,(\d*))?\}/u;

function quantifierSpan(
  source: string,
  at: number,
): { readonly len: number; readonly repeats: boolean } {
  const ch = source[at];
  if (ch === "+" || ch === "*") {
    return { len: source[at + 1] === "?" ? 2 : 1, repeats: true };
  }
  if (ch === "?") {
    return { len: source[at + 1] === "?" ? 2 : 1, repeats: false };
  }
  if (ch === "{") {
    const match = curlyQuantifier.exec(source.slice(at));
    if (match) {
      const min = Number(match[1]);
      const maxPart = match[2];
      const repeats = maxPart === undefined ? min > 1 : maxPart === "" || Number(maxPart) > 1;
      const baseLen = match[0].length;
      return { len: source[at + baseLen] === "?" ? baseLen + 1 : baseLen, repeats };
    }
  }
  return { len: 0, repeats: false };
}

// A quantified group with a repetition quantifier inside at any group nesting depth (`(a+)+`, `((a)+)+`, `((a+))+`).
export function hasNestedQuantifier(source: string): boolean {
  let inCharClass = false;
  const stack: { hasInnerQuantifier: boolean }[] = [];
  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i];
    if (ch === "\\") {
      i += 1;
      continue;
    }
    if (inCharClass) {
      if (ch === "]") inCharClass = false;
      continue;
    }
    if (ch === "[") {
      inCharClass = true;
      continue;
    }
    if (ch === "(") {
      stack.push({ hasInnerQuantifier: false });
      if (source[i + 1] === "?") i += 1;
      continue;
    }
    if (ch === ")") {
      const group = stack.pop();
      const after = quantifierSpan(source, i + 1);
      if (after.repeats) {
        if (group?.hasInnerQuantifier === true) return true;
        const parent = stack.at(-1);
        if (parent !== undefined) parent.hasInnerQuantifier = true;
      } else if (group?.hasInnerQuantifier === true) {
        const parent = stack.at(-1);
        if (parent !== undefined) parent.hasInnerQuantifier = true;
      }
      i += after.len;
      continue;
    }
    const quant = quantifierSpan(source, i);
    if (quant.len > 0) {
      if (quant.repeats) {
        const top = stack.at(-1);
        if (top !== undefined) top.hasInnerQuantifier = true;
      }
      i += quant.len - 1;
    }
  }
  return false;
}

/** Why an extra pattern is refused, or undefined for one that redaction can use. */
export function patternProblem(source: string): string | undefined {
  if (source.length === 0) return "a pattern may not be empty";
  if (source.length > patternMaxLength)
    return `a pattern may be at most ${String(patternMaxLength)} characters long`;
  let compiled: RegExp;
  try {
    compiled = new RegExp(source);
  } catch (error) {
    return `${source} is not a regular expression: ${error instanceof Error ? error.message : String(error)}`;
  }
  if (hasNestedQuantifier(source))
    return `${source} repeats a group that repeats itself, which can take forever to match: write it without the nested quantifier`;
  if (compiled.test(""))
    return `${source} matches the empty string, so it would mask every position`;
  if (compiled.test(secretMask)) return `${source} matches ${secretMask}, the mask itself`;
  return undefined;
}

/** The compiled extra patterns, each global; the settings refuse a pattern that does not compile. */
export const compilePatterns = (patterns: readonly string[]): readonly RegExp[] =>
  patterns.flatMap((source) =>
    patternProblem(source) === undefined ? [new RegExp(source, "g")] : [],
  );

/** The characters a public name pattern may hold: an environment name's, and `*` for any run of them. */
export const publicNamePattern = /^[A-Za-z0-9_.*-]+$/u;

/** A matcher of `.env` names against `PUBLIC_*`-style patterns, `*` any run of characters. */
export function publicNameMatcher(patterns: readonly string[]): (name: string) => boolean {
  const compiled = patterns.map(
    (pattern) =>
      new RegExp(
        `^${pattern
          .split("*")
          .map((part) => part.replaceAll(".", "\\."))
          .join(".*")}$`,
        "u",
      ),
  );
  return (name) => compiled.some((each) => each.test(name));
}

/** A secret's flags as `.nimbo/secrets.json` holds them, under its `.env` name: never a value. */
export type SecretMeta = {
  /** A live (production) credential, held back while secrets.allowLiveKeys is off. */
  readonly live?: boolean;
  /** Client cells may read it and redaction leaves it alone; absent, secrets.publicNames decide. */
  readonly public?: boolean;
  /** Printed as it is in the page's outputs. */
  readonly show?: boolean;
  /** The person's own words about it; never interpreted. */
  readonly note?: string;
};

/** The flags the realms and the daemon's views apply: the ones honoured, without the note. */
export type SecretFlags = {
  readonly live?: true | undefined;
  readonly public?: boolean | undefined;
  readonly show?: true | undefined;
};

/** The flags that weaken a protection: honoured only once the person set or accepted them through nimbo, since the
 * file can arrive with a cloned repository. */
export const weakeningFlags = ["public", "show"] as const;
export type WeakeningFlag = (typeof weakeningFlags)[number];

/** The longest note, in characters. */
export const secretNoteMax = 200;

/** A control character or a line separator: what would break a note's one line. */
const breaksLine = /[\p{Cc}\u2028\u2029]/u;

/** Why `note` may not be kept, or undefined: too long, more than one line, or holding a secret's value. */
export function noteProblem(
  note: string,
  values: readonly string[],
  minLength: number,
): string | undefined {
  if (note.length > secretNoteMax)
    return `a note may be at most ${String(secretNoteMax)} characters long`;
  if (breaksLine.test(note)) return "a note is one line of text, without control characters";
  if (values.some((value) => value.length >= minLength && note.includes(value)))
    return "a note may not hold a secret's value";
  return undefined;
}

const flagOf = (
  flags: Readonly<Record<string, SecretFlags>>,
  name: string,
): SecretFlags | undefined => (Object.hasOwn(flags, name) ? flags[name] : undefined);

/** The redaction rules a realm or the daemon applies, from the secrets.* settings and the secrets' flags. */
export type SecretsRules = {
  /** The shortest `.env` value treated as a secret. */
  readonly minLength: number;
  /** Redact the key-prefix tokens wherever they appear, and keep values holding one from the page. */
  readonly matchKeyPrefixes: boolean;
  /** Names client cells may read and redaction leaves alone. */
  readonly publicNames: readonly string[];
  /** The user's own regular expressions, redacted too. */
  readonly patterns: readonly string[];
  /** Pass live keys to the kernel and the page. */
  readonly allowLiveKeys: boolean;
  /** Each secret's honoured flags, by name. */
  readonly flags: Readonly<Record<string, SecretFlags>>;
};

/** What the rules make of one `.env` variable. */
export type SecretKinds = {
  /** Its flag, else secrets.publicNames. */
  readonly isPublic: (name: string) => boolean;
  /** A live key prefix in the value always makes it live; the flag can only add one more. */
  readonly isLive: (name: string, value: string) => boolean;
  /** Kept from the kernel and the page: live while secrets.allowLiveKeys is off. */
  readonly heldBack: (name: string, value: string) => boolean;
  /** Shown as it is in the page's outputs: its flag, on a name that is not public (a public value is no secret). */
  readonly shows: (name: string) => boolean;
};

export function secretKinds(
  rules: Pick<SecretsRules, "publicNames" | "allowLiveKeys" | "flags">,
): SecretKinds {
  const matches = publicNameMatcher(rules.publicNames);
  const isPublic = (name: string): boolean => flagOf(rules.flags, name)?.public ?? matches(name);
  const isLive = (name: string, value: string): boolean =>
    isLiveKey(value) || flagOf(rules.flags, name)?.live === true;
  return {
    isPublic,
    isLive,
    heldBack: (name, value) => !rules.allowLiveKeys && isLive(name, value),
    shows: (name) => flagOf(rules.flags, name)?.show === true && !isPublic(name),
  };
}

/**
 * Who receives an output: the notebook's page (and its Inspector), a file nimbo writes (the .jsnb's saved outputs, an
 * HTML export, a snapshot, a value download), an agent on the CLI or MCP, a log (the kernel and daemon logs,
 * package-manager output, debugger values).
 */
export type SecretsConsumer = "page" | "file" | "agent" | "log";

export type SecretsSettings = {
  readonly "secrets.showInOutputs": boolean;
  readonly "secrets.redactFiles": boolean;
  readonly "secrets.redactForAgents": boolean;
  readonly "secrets.redactLogs": boolean;
  readonly "secrets.allowLiveKeys": boolean;
  readonly "secrets.matchKeyPrefixes": boolean;
  readonly "secrets.minLength": number;
  readonly "secrets.publicNames": readonly string[];
  readonly "secrets.patterns": readonly string[];
};

export type SecretsPolicy = {
  readonly rules: SecretsRules;
  /** Whether `consumer` may see every secret as it is. */
  readonly reveals: (consumer: SecretsConsumer) => boolean;
  /** Whether `consumer`, when it does not see every secret, sees the ones flagged `show` as they are. */
  readonly showsFlagged: (consumer: SecretsConsumer) => boolean;
  /** Whether the page's outputs (so what the daemon keeps of them) may hold a secret as it is. */
  readonly pageHoldsSecrets: boolean;
  /**
   * Whether an agent's read must be redacted on its way out: the page or the logs may hold secrets as they are (so what
   * the daemon keeps may too) and agents are not let see them.
   */
  readonly agentReadsNeedRedaction: boolean;
};

/**
 * The decision. Outputs are produced once, for the page: as they are with secrets.showInOutputs on, else redacted but
 * for the secrets flagged `show`. A file or an agent then gets what the page got only where its own lever lets it; the
 * logs have their own lever, since a log line is no output.
 */
export function secretsPolicy(
  settings: SecretsSettings,
  flags: Readonly<Record<string, SecretFlags>> = {},
): SecretsPolicy {
  const page = settings["secrets.showInOutputs"];
  const lever: Readonly<Record<SecretsConsumer, boolean>> = {
    page: true,
    file: !settings["secrets.redactFiles"],
    agent: !settings["secrets.redactForAgents"],
    log: !settings["secrets.redactLogs"],
  };
  const revealed: Readonly<Record<SecretsConsumer, boolean>> = {
    page,
    file: page && lever.file,
    agent: lever.agent,
    log: lever.log,
  };
  const rules: SecretsRules = {
    minLength: settings["secrets.minLength"],
    matchKeyPrefixes: settings["secrets.matchKeyPrefixes"],
    publicNames: settings["secrets.publicNames"],
    patterns: settings["secrets.patterns"],
    allowLiveKeys: settings["secrets.allowLiveKeys"],
    flags,
  };
  const kinds = secretKinds(rules);
  const flagged = Object.keys(flags).some((name) => kinds.shows(name));
  const pageHoldsSecrets = page || flagged;
  return {
    rules,
    reveals: (consumer) => revealed[consumer],
    showsFlagged: (consumer) => flagged && lever[consumer],
    pageHoldsSecrets,
    agentReadsNeedRedaction: !revealed.agent && (pageHoldsSecrets || revealed.log),
  };
}
