// The help of the generated surface: a domain's verbs with the first sentence of each description, and a command's
// whole description (the registry's), its flags with type, default and whether each is required, and its tags.
import type { AnyCommand } from "@jsnb/core";

import type { Block, Row } from "../io/helpPage.js";
import { blank, heading, note, rows, text } from "../io/helpPage.js";
import type { Flag } from "./flags.js";
import { flagsOf } from "./flags.js";
import { commandsByDomain, verbOf, wordsOf } from "./names.js";

const notebookDefault =
  "the notebook's path from the workspace root, whatever the working folder; defaults to NIMBO_NOTEBOOK, else the only open notebook, else the only .jsnb file";

function flagLabel(flag: Flag): string {
  const name = flag.short === undefined ? `--${flag.flag}` : `-${flag.short}, --${flag.flag}`;
  if (flag.kind === "boolean") return `${name}, --no-${flag.flag}`;
  if (flag.kind === "list") return `${name} <${flag.type}>...`;
  return `${name} <${flag.type}>`;
}

/** A flag's notes, in the order the help prints them: each says something or nothing (undefined). */
const noteRules: readonly ((flag: Flag) => string | undefined)[] = [
  (flag) => (flag.required && flag.key !== "notebook" ? "required" : undefined),
  (flag) => (flag.key === "notebook" ? notebookDefault : undefined),
  (flag) =>
    flag.defaults === undefined ? undefined : `default ${JSON.stringify(flag.defaults.value)}`,
  (flag) => (flag.kind === "list" ? "repeat for more" : undefined),
  (flag) =>
    flag.kind === "json"
      ? `takes ${flag.forms ?? "<any JSON>"} (JSON other than a string, else the text itself)`
      : undefined,
  (flag) =>
    flag.key !== "notebook" && flag.type === "path" ? "from the workspace root" : undefined,
  (flag) => (flag.kind === "source" ? "- reads stdin; or --file <path>" : undefined),
];

const flagNotes = (flag: Flag): string =>
  noteRules
    .map((rule) => rule(flag))
    .filter((each) => each !== undefined)
    .join("; ");

/** The flag blocks of a command; a secret key is a note instead, since it is never a flag. */
function flagBlocks(command: AnyCommand): Block[] {
  const flags = flagsOf(command);
  const flagRows: Row[] = flags
    .filter((flag) => flag.kind !== "secret")
    .map((flag) => [flagLabel(flag), flagNotes(flag)]);
  const secrets = flags
    .filter((flag) => flag.kind === "secret")
    .map((flag) =>
      text(`The ${flag.key} is read from stdin, or asked for on a terminal; it is never a flag.`),
    );
  const lists = flags.flatMap((flag) =>
    flag.values === undefined
      ? []
      : [text(`<${flag.type}> is one of: ${flag.values.join(", ")}`, 2)],
  );
  return [flagRows.length === 0 ? text("(none)", 2) : rows(flagRows), ...lists, ...secrets];
}

/** `mutating, destructive, idempotent, streaming, planned`, or `read-only`. */
function tagsOf(command: AnyCommand): string {
  const { mutating, destructive, idempotent, streaming, planned } = command.tags;
  const named = Object.entries({ mutating, destructive, idempotent, streaming, planned })
    .filter(([, on]) => on)
    .map(([name]) => name);
  return mutating || destructive ? named.join(", ") : ["read-only", ...named].join(", ");
}

/** `nimbo <domain> <verb> --help`. */
export function commandHelp(command: AnyCommand): Block[] {
  return [
    text(command.description),
    heading("Usage:"),
    rows([[`nimbo ${wordsOf(command)} [flags]`, ""]]),
    heading("Flags:"),
    ...flagBlocks(command),
    blank,
    text(
      `Tags: ${tagsOf(command)}${command.tags.destructive ? " (asks y/N on a terminal; --yes skips it)" : ""}`,
    ),
    note(
      `Registry command: ${command.name}. Global flags: --json, --yes / -y, --help / -h, --color.`,
    ),
  ];
}

/** A description's first sentence: what a list of verbs shows, the verb's own help the rest. */
function firstSentence(description: string): string {
  const end = /[.!?](?=\s+[A-Z`(])/u.exec(description);
  return end === null ? description : description.slice(0, end.index + 1);
}

/** `nimbo <domain> --help`; undefined for a domain with no public command. */
export function domainHelp(domain: string): Block[] | undefined {
  const commands = commandsByDomain().get(domain);
  if (commands === undefined) return undefined;
  return [
    text(`The ${domain} commands of the registry.`),
    heading("Usage:"),
    rows([[`nimbo ${domain} <verb> [flags]`, ""]]),
    heading("Verbs:"),
    rows(commands.map((command) => [verbOf(command), firstSentence(command.description)])),
    blank,
    note(
      `Run nimbo ${domain} <verb> --help for a verb's whole description and its flags. A verb is the registry's name in kebab-case (cell.outputQuery is nimbo cell output-query).`,
    ),
  ];
}
