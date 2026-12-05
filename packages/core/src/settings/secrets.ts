// The secrets rules every realm and the daemon share, and the one place that decides from the secrets.* settings what
// each consumer of an output sees: the page, the files nimbo writes, the agents on the CLI and MCP, the logs.

/** The key-prefix tokens redacted wherever they appear, in .env or not, with secrets.matchKeyPrefixes on. */
export const keyPrefixPattern = String.raw`\b(?:sk_live_|sk_test_|rk_|whsec_)\w*`;

/** The redaction mask. */
export const secretMask = "***";

/** Live payment keys: held back from the kernel and the page while secrets.allowLiveKeys is off. */
export const isLiveKey = (value: string): boolean => /^(?:sk|rk)_live_/u.test(value);

/** The longest extra pattern, in characters, and the most of them. */
export const patternMaxLength = 200;
export const patternsMax = 32;

// A quantified group with a quantifier inside, `(a+)+` or `(\w*)*`: the classic catastrophic backtracking shape.
const nestedQuantifier = /\((?:[^()\\]|\\.)*[+*}](?:[^()\\]|\\.)*\)(?:[+*]|\{\d+,\d*\})/u;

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
  if (nestedQuantifier.test(source))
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

/** The redaction rules a realm or the daemon applies, from the secrets.* settings. */
export type SecretsRules = {
  /** The shortest `.env` value treated as a secret. */
  readonly minLength: number;
  /** Redact the key-prefix tokens wherever they appear, and keep values holding one from the page. */
  readonly matchKeyPrefixes: boolean;
  /** Names client cells may read and redaction leaves alone. */
  readonly publicNames: readonly string[];
  /** The user's own regular expressions, redacted too. */
  readonly patterns: readonly string[];
  /** Pass live payment keys to the kernel and the page. */
  readonly allowLiveKeys: boolean;
};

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
  /** Whether `consumer` may see a secret as it is. */
  readonly reveals: (consumer: SecretsConsumer) => boolean;
  /**
   * Whether an agent's read must be redacted on its way out: the page or the logs may hold secrets as they are (so what
   * the daemon keeps may too) and agents are not let see them.
   */
  readonly agentReadsNeedRedaction: boolean;
};

/**
 * The decision. Outputs are produced once, for the page: as they are with secrets.showInOutputs on, redacted
 * otherwise. A file or an agent then gets them as they are only when the page does and its own lever lets it; the logs
 * have their own lever, since a log line is no output.
 */
export function secretsPolicy(settings: SecretsSettings): SecretsPolicy {
  const page = settings["secrets.showInOutputs"];
  const log = !settings["secrets.redactLogs"];
  const revealed: Readonly<Record<SecretsConsumer, boolean>> = {
    page,
    file: page && !settings["secrets.redactFiles"],
    agent: !settings["secrets.redactForAgents"],
    log,
  };
  return {
    rules: {
      minLength: settings["secrets.minLength"],
      matchKeyPrefixes: settings["secrets.matchKeyPrefixes"],
      publicNames: settings["secrets.publicNames"],
      patterns: settings["secrets.patterns"],
      allowLiveKeys: settings["secrets.allowLiveKeys"],
    },
    reveals: (consumer) => revealed[consumer],
    agentReadsNeedRedaction: !revealed.agent && (page || log),
  };
}
