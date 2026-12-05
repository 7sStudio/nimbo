// The workspace .env: KEY=value lines with an optional `export `, single or double quotes
// (double quotes unescape \" \\ and \n, as secrets.set writes them), # comment lines, blank lines, CRLF tolerated,
// no expansion; and which names the client realm may see.
import { publicNameMatcher } from "@jsnb/core";

/** The most a .env may hold: no dotenv file is that large, and it is read before every run. */
export const maxEnvBytes = 1024 * 1024;

// dotAll: a value may hold a carriage return or a line separator (only \n ends a line).
const assignment = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_.-]*)\s*=\s*(.*?)\s*$/s;
const skipped = /^\s*(?:#.*)?$/;

/** The text between double quotes with `\"`, `\\` and `\n` unescaped, or undefined when no quote closes it. */
function doubleQuoted(raw: string): string | undefined {
  let out = "";
  for (let index = 1; index < raw.length; index += 1) {
    const char = raw.charAt(index);
    if (char === '"') return out;
    if (char !== "\\" || index + 1 === raw.length) {
      out += char;
      continue;
    }
    const next = raw.charAt(index + 1);
    out += next === "n" ? "\n" : next === '"' || next === "\\" ? next : `\\${next}`;
    index += 1;
  }
  return undefined;
}

/** A value as written after `=`: quoted forms lose their quotes, an unquoted value is kept as is. */
function valueOf(raw: string): string {
  if (raw.startsWith('"')) return doubleQuoted(raw) ?? raw;
  if (raw.startsWith("'")) {
    const end = raw.indexOf("'", 1);
    return end === -1 ? raw : raw.slice(1, end);
  }
  return raw;
}

/** The variables of a `.env` text; a line that is not an assignment is skipped; a later line wins. */
export function parseDotenv(text: string): Readonly<Record<string, string>> {
  const values: Record<string, string> = {};
  for (const line of text.split("\n")) {
    const content = line.endsWith("\r") ? line.slice(0, -1) : line;
    const match = skipped.test(content) ? null : assignment.exec(content);
    if (match?.[1] !== undefined) values[match[1]] = valueOf(match[2] ?? "");
  }
  return values;
}

/** The public names of secrets.publicNames' default. */
const defaultPublicNames: readonly string[] = ["PUBLIC_*", "*_PUBLISHABLE_KEY"];

/** True for the names a client cell may read: those `publicNames` matches (`PUBLIC_*` and `*_PUBLISHABLE_KEY`). */
export function isPublicEnvName(
  name: string,
  publicNames: readonly string[] = defaultPublicNames,
): boolean {
  return publicNameMatcher(publicNames)(name);
}

/** The values of the non-public names: what redaction masks. */
export function secretValues(
  values: Readonly<Record<string, string>>,
  publicNames: readonly string[] = defaultPublicNames,
): readonly string[] {
  const isPublic = publicNameMatcher(publicNames);
  return Object.entries(values).flatMap(([name, value]) => (isPublic(name) ? [] : [value]));
}
