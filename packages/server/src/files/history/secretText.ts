// A cell's code as history keeps it: the value of a `.env` secret is never written, only the name it has there, so the
// code comes back whole while `.env` still holds that value. A secret no name stands for (an old value, a key by its
// prefix) is masked for good.
import { textHash } from "@jsnb/core";

export type Secrets = {
  readonly redact: (text: string) => string;
  /** The values `.env` holds now, by name. */
  readonly values: () => Readonly<Record<string, string>>;
};

export type Kept = { readonly body: string; readonly masked: boolean };

const mark = "\u0000";
const named = new RegExp(`${mark}([^${mark}]*)${mark}`, "gu");

/** `source` without its secrets; `masked` when it does not come back whole. */
export function withoutSecrets(source: string, { redact, values }: Secrets): Kept {
  if (redact(source) === source) return { body: source, masked: false };
  if (source.includes(mark)) return { body: redact(source), masked: true };
  const secrets = Object.entries(values())
    .filter(([, value]) => value !== "" && redact(value) !== value)
    .sort(([, a], [, b]) => b.length - a.length);
  let left: readonly string[] = [source]; // the odd places hold names
  for (const [name, value] of secrets)
    left = left.flatMap((part, at) =>
      at % 2 === 1
        ? [part]
        : part.split(value).flatMap((text, nth) => (nth === 0 ? [text] : [name, text])),
    );
  const texts = left.map((part, at) => (at % 2 === 1 ? `${mark}${part}${mark}` : redact(part)));
  const masked = left.some((part, at) => at % 2 === 0 && texts[at] !== part);
  return { body: texts.join(""), masked };
}

/** The code `body` was made from, whose textHash is `stamp`; with `***` for each secret that is no longer known. */
export function withSecrets(
  body: string,
  stamp: string,
  values: Readonly<Record<string, string>>,
): { readonly source: string; readonly whole: boolean } {
  if (textHash(body) === stamp) return { source: body, whole: true };
  const source = body.replace(named, (_, name: string) => values[name] ?? "***");
  if (textHash(source) === stamp) return { source, whole: true };
  return { source: body.replace(named, "***"), whole: false };
}
