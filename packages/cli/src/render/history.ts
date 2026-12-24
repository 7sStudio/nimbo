// The local history commands as a person reads them: the versions one line each, the latest first; a version's diff
// cell by cell with its changed lines; the deleted cells and notebooks with what brings each back.
import type { DiffRow, HistoryChange, HistoryVersion } from "@jsnb/core";
import {
  historyDeletedCells,
  historyDeletedNotebooks,
  historyDiff,
  historyList,
  historyRestore,
} from "@jsnb/core";

import { firstLine, table } from "./table.js";

const signs = { added: "+", edited: "~", deleted: "-" } as const;
const kinds = { first: "as it was found", edit: "", restore: "restored", undo: "undone" } as const;

/** `2026-12-24 22:51`, in the terminal's own time zone. */
function timeOf(iso: string): string {
  const at = new Date(iso);
  const two = (value: number): string => String(value).padStart(2, "0");
  return `${String(at.getFullYear())}-${two(at.getMonth() + 1)}-${two(at.getDate())} ${two(at.getHours())}:${two(at.getMinutes())}`;
}

const whoOf = ({ by, agent }: { readonly by: string; readonly agent?: string | undefined }) =>
  agent ?? (by === "user" ? "you" : by === "external" ? "another program" : by);

const changeOf = ({ cell, change, name }: HistoryChange): string =>
  `${signs[change]}${name === "" ? cell : firstLine(name, 30)}`;

function whatOf(version: HistoryVersion): string {
  const how = version.from === undefined ? kinds[version.kind] : `restored ${String(version.from)}`;
  const shown = version.changes.slice(0, 5).map(changeOf);
  const more = version.changes.length - shown.length;
  return [
    how,
    ...shown,
    ...(more > 0 ? [`and ${String(more)} more`] : []),
    ...(version.moved ? ["moved"] : []),
    ...(version.prompt === undefined ? [] : [`· ${firstLine(version.prompt, 60)}`]),
  ]
    .filter((part) => part !== "")
    .join(" ");
}

function rowText({ status, before, after, changes, moved }: DiffRow): string {
  const cell = after ?? before;
  const type = changes.type === undefined ? "" : ` ${changes.type.from} to ${changes.type.to}`;
  const what = status === "unchanged" && moved !== undefined ? "moved" : status;
  const meta = (changes.meta ?? []).map(
    ({ key, from, to }) =>
      `  ${key}: ${JSON.stringify(from ?? null)} to ${JSON.stringify(to ?? null)}\n`,
  );
  const lines = (changes.source?.hunks ?? []).map((hunk) =>
    hunk
      .map(
        (line) =>
          `  ${line.kind === "added" ? "+" : line.kind === "removed" ? "-" : " "} ${line.text}\n`,
      )
      .join(""),
  );
  const large =
    before?.large === true || after?.large === true ? "  code too large to keep in history\n" : "";
  return `${cell?.id ?? ""} ${what}${type}\n${meta.join("")}${large}${lines.join("  …\n")}`;
}

function listText(output: unknown): string | undefined {
  const parsed = historyList.output.safeParse(output);
  if (!parsed.success) return undefined;
  const { versions, more } = parsed.data;
  if (versions.length === 0) return "No versions.\n";
  const rows = versions.map((version) => [
    String(version.id),
    timeOf(version.at),
    whoOf(version),
    whatOf(version),
  ]);
  const last = versions.at(-1);
  return `${table(rows)}${more && last !== undefined ? `More: --before ${String(last.id)}\n` : ""}`;
}

function diffText(output: unknown): string | undefined {
  const parsed = historyDiff.output.safeParse(output);
  if (!parsed.success) return undefined;
  const { version, against, notebook } = parsed.data;
  const rows = notebook.rows.filter((row) => row.status !== "unchanged" || row.moved !== undefined);
  const head = `${String(version.id)} ${timeOf(version.at)} ${whoOf(version)}${against === "now" ? ", to now" : ""}\n`;
  return `${head}${rows.length === 0 ? "No changes.\n" : rows.map(rowText).join("")}`;
}

function restoreText(output: unknown): string | undefined {
  const parsed = historyRestore.output.safeParse(output);
  if (!parsed.success) return undefined;
  const { changed, kept, masked, version } = parsed.data;
  const touched = [...changed, ...masked];
  if (touched.length === 0 && kept.length === 0)
    return "Nothing to restore: the notebook is already so.\n";
  const as = version === null ? "" : ` as version ${String(version)}`;
  return [
    ...(touched.length === 0 ? [] : [`Restored${as}: ${touched.join(" ")}\n`]),
    ...(masked.length === 0
      ? []
      : [
          `Not whole, with *** for a secret or empty for code too large to keep: ${masked.join(" ")}\n`,
        ]),
    ...(kept.length === 0
      ? []
      : [`Left as they are, history has not their whole code: ${kept.join(" ")}\n`]),
  ].join("");
}

function deletedCellsText(output: unknown): string | undefined {
  const parsed = historyDeletedCells.output.safeParse(output);
  if (!parsed.success) return undefined;
  if (parsed.data.cells.length === 0) return "No deleted cells.\n";
  return `${table(
    parsed.data.cells.map((cell) => [
      cell.cell,
      timeOf(cell.at),
      whoOf(cell),
      firstLine(cell.source, 50),
      `--version ${String(cell.version)} --cells ${cell.cell}`,
    ]),
  )}Bring one back: nimbo history restore with the flags of its line.\n`;
}

function deletedNotebooksText(output: unknown): string | undefined {
  const parsed = historyDeletedNotebooks.output.safeParse(output);
  if (!parsed.success) return undefined;
  if (parsed.data.notebooks.length === 0) return "No deleted notebooks.\n";
  return `${table(
    parsed.data.notebooks.map(({ id, path, at, cells }) => [
      String(id),
      timeOf(at),
      path,
      `${String(cells)} ${cells === 1 ? "cell" : "cells"}`,
    ]),
  )}Bring one back: nimbo history restore-notebook --id <id>\n`;
}

const texts: Readonly<Record<string, (output: unknown) => string | undefined>> = {
  [historyList.name]: listText,
  [historyDiff.name]: diffText,
  [historyRestore.name]: restoreText,
  [historyDeletedCells.name]: deletedCellsText,
  [historyDeletedNotebooks.name]: deletedNotebooksText,
};

/** What a local history command prints; undefined for any other command. */
export const historyText = (name: string, output: unknown): string | undefined =>
  texts[name]?.(output);
