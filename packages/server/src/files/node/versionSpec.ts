// The version an .nvmrc or a .node-version asks for, read as nvm reads it: the first line that is neither blank nor a
// comment, `v22.3.0`, `22.3`, `22`, `lts/*`, `lts/<name>`, `node` or `stable`; and the installed Node that best matches
// it, the newest one that does. An LTS line is known by its name from the names Node gave its lines so far, from nvm's
// own aliases and from the distribution's index once read; `lts/*` is the newest line known to be LTS, else the newest
// even major.

export type Version = {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
  /** `22.3.0`, without the v. */
  readonly text: string;
};

/** `22.3.0` or `v22.3.0` as a version; undefined for anything else. */
export function parseVersion(text: string): Version | undefined {
  const match = /^v?(\d{1,4})\.(\d{1,6})\.(\d{1,6})$/u.exec(text.trim());
  if (match === null) return undefined;
  const [major, minor, patch] = [Number(match[1]), Number(match[2]), Number(match[3])];
  return { major, minor, patch, text: `${String(major)}.${String(minor)}.${String(patch)}` };
}

/** Newest first. */
export const newestFirst = (a: Version, b: Version): number =>
  b.major - a.major || b.minor - a.minor || b.patch - a.patch;

export type VersionSpec =
  | { readonly kind: "version"; readonly parts: readonly number[] }
  | { readonly kind: "latest" }
  | { readonly kind: "lts"; readonly name: string };

/** The spec of one line of an .nvmrc; undefined when nvm would not read it as a Node version. */
export function parseSpec(text: string): VersionSpec | undefined {
  const spec = text.trim().toLowerCase();
  if (spec === "node" || spec === "stable") return { kind: "latest" };
  const lts = /^lts\/(\*|[a-z]{2,20})$/u.exec(spec);
  if (lts !== null) return { kind: "lts", name: lts[1] ?? "*" };
  const numbers = /^v?(\d{1,4})(?:\.(\d{1,6}))?(?:\.(\d{1,6}))?$/u.exec(spec);
  if (numbers === null) return undefined;
  const parts = [numbers[1], numbers[2], numbers[3]]
    .filter((part): part is string => part !== undefined)
    .map(Number);
  return { kind: "version", parts };
}

/** The spec an .nvmrc or a .node-version's text holds: its first line that is neither blank nor a comment, cut at a
 * `#`; undefined when there is none. */
export function specText(text: string): string | undefined {
  for (const raw of text.split(/\r?\n/u)) {
    const line = raw.replace(/#.*$/u, "").trim();
    if (line !== "") return line.length > 64 ? undefined : line;
  }
  return undefined;
}

/** The names of Node's LTS lines by major, as nvm's `lts/<name>` aliases say them. */
const knownLines: ReadonlyMap<number, string> = new Map([
  [4, "argon"],
  [6, "boron"],
  [8, "carbon"],
  [10, "dubnium"],
  [12, "erbium"],
  [14, "fermium"],
  [16, "gallium"],
  [18, "hydrogen"],
  [20, "iron"],
  [22, "jod"],
  [24, "krypton"],
  [26, "lithium"],
]);

/** The LTS lines by major: the names known here, and the ones nvm's aliases or the distribution index added. */
export type LtsLines = ReadonlyMap<number, string>;

export const ltsLines = (more: LtsLines = new Map()): LtsLines => new Map([...knownLines, ...more]);

/** The major `lts/<name>` names, `lts/*` the newest known line among `installed` (else the newest even major). */
function ltsMajor(
  name: string,
  lines: LtsLines,
  installed: readonly Version[],
): number | undefined {
  if (name !== "*") return [...lines].find(([, line]) => line === name)?.[0];
  const majors = [...new Set(installed.map((version) => version.major))].sort((a, b) => b - a);
  return majors.find((major) => lines.has(major)) ?? majors.find((major) => major % 2 === 0);
}

/** The newest of `installed` that `spec` matches, or undefined. */
export function bestMatch<T extends Version>(
  spec: VersionSpec,
  installed: readonly T[],
  lines: LtsLines = ltsLines(),
): T | undefined {
  const sorted = [...installed].sort(newestFirst);
  if (spec.kind === "latest") return sorted[0];
  if (spec.kind === "lts") {
    const major = ltsMajor(spec.name, lines, sorted);
    return major === undefined ? undefined : sorted.find((version) => version.major === major);
  }
  const [major, minor, patch] = spec.parts;
  return sorted.find(
    (version) =>
      version.major === major &&
      (minor === undefined || version.minor === minor) &&
      (patch === undefined || version.patch === patch),
  );
}
