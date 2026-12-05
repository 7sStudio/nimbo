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

/** A description's first sentence, and the rest after it (empty when it is one sentence). */
function sentences(description: string): { readonly first: string; readonly rest: string } {
  const end = /[.!?](?=\s+[A-Z`(])/u.exec(description);
  if (end === null) return { first: description, rest: "" };
  return {
    first: description.slice(0, end.index + 1),
    rest: description.slice(end.index + 1).trim(),
  };
}

/** `nimbo <area> <verb> --help`: the first sentence as the summary, the usage, then the rest of the description. */
export function commandHelp(command: AnyCommand): Block[] {
  const { first, rest } = sentences(command.description);
  return [
    text(first),
    heading("Usage:"),
    rows([[`nimbo ${wordsOf(command)} [flags]`, ""]]),
    ...(rest === "" ? [] : [blank, text(rest)]),
    heading("Flags:"),
    ...flagBlocks(command),
    blank,
    text(
      `Tags: ${tagsOf(command)}${command.tags.destructive ? " (asks y/N on a terminal; --yes skips it)" : ""}`,
    ),
    note(`API: ${command.name}. Global flags: --json, --yes / -y, --help / -h, --color.`),
  ];
}

/** What each area's commands are for, in a few words; an area missing here still has its page. */
const areaSummaries: Readonly<Record<string, string>> = {
  workspace: "the workspace and its daemon: info, stop, recent folders, switch folder",
  notebook: "create, open, run, save, export, rename and close notebooks",
  bridge: "read the events server cells emitted",
  cell: "add, edit, move, run and read cells and their outputs",
  kernel: "the server kernel: status, interrupt, restart, scope, log, routes",
  realm: "the page that runs client cells: status and restart",
  packages: "list, add, remove and search packages",
  node: "list, choose and install Node versions for the kernels",
  secrets: "list and set the secrets in the workspace's .env",
  debug: "debug cells: breakpoints, stepping, the stack and variables",
  settings: "read and change settings",
  keybindings: "list and change keyboard shortcuts",
  examples: "list and copy the example notebooks",
  feedback: "read and update the feedback notes left on the app",
  git: "source control: status, diff, stage, commit, branches, pull and push",
  cache: "clear the cache of package bundles",
  sql: "check or install DuckDB, for SQL queries from the CLI and agents",
  language: "rename a name across the notebook's cells",
};

/** The line under an area's commands where code reads what they manage: how a cell reads a secret. */
const areaUsage: Readonly<Record<string, string>> = {
  secrets:
    "A server cell reads a secret as env.NAME; a client cell reads only PUBLIC_* and *_PUBLISHABLE_KEY names, also as env.NAME.",
};

/** `nimbo <area> --help`; undefined for an area with no public command. */
export function domainHelp(domain: string): Block[] | undefined {
  const commands = commandsByDomain().get(domain);
  if (commands === undefined) return undefined;
  return [
    text(areaSummaries[domain] ?? `the ${domain} commands`),
    heading("Usage:"),
    rows([[`nimbo ${domain} <verb> [flags]`, ""]]),
    heading("Commands:"),
    rows(commands.map((command) => [verbOf(command), sentences(command.description).first])),
    blank,
    ...(areaUsage[domain] === undefined ? [] : [text(areaUsage[domain]), blank]),
    note(
      `Run nimbo ${domain} <verb> --help for a command's whole description and flags. A verb is the API command's name in kebab-case: cell.outputQuery is nimbo cell output-query.`,
    ),
  ];
}
