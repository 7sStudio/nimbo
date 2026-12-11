// The query input's grammars ("syntax highlighting per mode"), as CodeMirror stream parsers,
// and the highlight style that paints their tokens with the viewer's colors.
import type { QueryMode } from "@jsnb/core";
import type { StreamParser, StringStream } from "@codemirror/language";
import { HighlightStyle, StreamLanguage } from "@codemirror/language";
import { tags } from "@lezer/highlight";

const words = (list: string): ReadonlySet<string> => new Set(list.split(" "));

const filterOps = words("contains startsWith exists matches");

/** Strings, numbers, true/false/null: the tokens every mode shares. */
function literal(stream: StringStream): string | null {
  if (stream.match(/^'(?:[^'\\]|\\.)*'?/) || stream.match(/^"(?:[^"\\]|\\.)*"?/)) return "string";
  if (stream.match(/^-?\d+(?:\.\d+)?(?:[eE][-+]?\d+)?/)) return "number";
  if (stream.match(/^(?:true|false|null)\b/)) return "atom";
  return null;
}

const parser = (rest: (stream: StringStream) => string | null): StreamParser<unknown> => ({
  token: (stream) => {
    if (stream.eatSpace()) return null;
    const token = literal(stream) ?? rest(stream);
    if (token === null) stream.next();
    return token;
  },
});

function word(stream: StringStream, keywords: ReadonlySet<string>, other: string): string | null {
  const match = stream.match(/^[A-Za-z_][\w]*/);
  if (!Array.isArray(match)) return null;
  return keywords.has(match[0].toLowerCase()) || keywords.has(match[0]) ? "keyword" : other;
}

const operator = (stream: StringStream, pattern: RegExp): string | null =>
  stream.match(pattern) ? "operator" : null;

const grammars: Readonly<Record<QueryMode, StreamParser<unknown>>> = {
  jsonpath: parser(
    (s) =>
      (s.match(/^[$@]/) ? "variableName" : null) ??
      operator(s, /^(?:==|!=|<=|>=|&&|\|\||[<>!?*])/) ??
      word(s, words("length count match search value"), "propertyName"),
  ),
  filter: parser((s) => operator(s, /^(?:!=|>=|<=|[=<>])/) ?? word(s, filterOps, "propertyName")),
};

/** The language of a mode's input. */
export const queryLanguage = (mode: QueryMode): StreamLanguage<unknown> =>
  StreamLanguage.define(grammars[mode]);

/** The viewer's token colors for the query input. */
export const queryHighlight = HighlightStyle.define([
  { tag: tags.keyword, color: "var(--nimbo-bool)" },
  { tag: tags.string, color: "var(--nimbo-str)" },
  { tag: tags.number, color: "var(--nimbo-num)" },
  { tag: tags.atom, color: "var(--nimbo-bool)" },
  { tag: tags.operator, color: "var(--nimbo-fn)" },
  { tag: tags.propertyName, color: "var(--nimbo-key)" },
  { tag: tags.variableName, color: "var(--nimbo-typ)" },
]);
