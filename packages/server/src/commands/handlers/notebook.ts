// The notebook commands (notebook.run joins with the runs): create, open, get, save, reload, close,
// errors and graph, each on the workspace's open notebooks.
import {
  hasNestedQuantifier,
  InvalidParams,
  notebookClose,
  notebookCompareDisk,
  notebookCreate,
  notebookErrors,
  notebookExport,
  notebookGet,
  notebookGraph,
  notebookOpen,
  notebookReload,
  notebookSave,
  notebookSearch,
  textHash,
} from "@jsnb/core";
import type { CellId, CellType } from "@jsnb/core";

import type { Bound } from "../bind.js";
import { bind } from "../bind.js";
import type { Services } from "../services.js";

const maxRegexLineLength = 8192;
const maxMatchLineLength = 1000;

function clipLine(line: string): string {
  return line.length > maxMatchLineLength ? `${line.slice(0, maxMatchLineLength - 3)}...` : line;
}

function compileSearchMatcher(
  query: string,
  regex: boolean,
  caseSensitive: boolean,
): (line: string) => boolean {
  if (regex) {
    if (hasNestedQuantifier(query)) {
      throw new InvalidParams({
        issues: [
          {
            path: ["query"],
            message:
              "Regex repeats a group that repeats itself and may cause catastrophic backtracking.",
          },
        ],
      });
    }
    let pattern: RegExp;
    try {
      pattern = new RegExp(query, caseSensitive ? "" : "i");
    } catch (error: unknown) {
      throw new InvalidParams({
        issues: [
          {
            path: ["query"],
            message: `Invalid regex: ${error instanceof Error ? error.message : String(error)}`,
          },
        ],
      });
    }
    return (line) =>
      pattern.test(line.length > maxRegexLineLength ? line.slice(0, maxRegexLineLength) : line);
  }
  const needle = caseSensitive ? query : query.toLowerCase();
  return (line) => (caseSensitive ? line : line.toLowerCase()).includes(needle);
}

export function notebookHandlers({ workspace, bus }: Services): readonly Bound[] {
  const { notebooks } = workspace;
  return [
    bind(notebookCreate, async ({ path }) => ({
      notebook: (await notebooks.create(path)).state(),
    })),
    bind(notebookOpen, async ({ path }) => ({ notebook: (await notebooks.open(path)).state() })),
    bind(notebookGet, async ({ notebook }) => {
      const session = await notebooks.require(notebook);
      const result = { notebook: session.state(), seq: bus.seqOf(session.ref) };
      return result;
    }),
    bind(notebookSave, async ({ notebook, force }) => ({
      savedAt: await (await notebooks.require(notebook)).save(force),
    })),
    bind(notebookReload, async ({ notebook }) => ({
      notebook: await (await notebooks.require(notebook)).reload(),
    })),
    bind(notebookCompareDisk, async ({ notebook, content }) =>
      (await notebooks.require(notebook)).compareDisk(content),
    ),
    bind(notebookClose, async ({ notebook }) => {
      await notebooks.close(notebook);
      return {};
    }),
    bind(notebookErrors, async ({ notebook }) => (await notebooks.require(notebook)).errors()),
    bind(notebookGraph, async ({ notebook }) => (await notebooks.require(notebook)).graph()),
    bind(notebookSearch, async ({ notebook, query, regex, caseSensitive, types, maxMatches }) => {
      const open = await notebooks.require(notebook);
      const matchesLine = compileSearchMatcher(query, regex, caseSensitive);
      const typeFilter = types === undefined ? undefined : new Set(types);
      const matches: {
        readonly cell: CellId;
        readonly type: CellType;
        readonly title?: string;
        readonly line: number;
        readonly text: string;
        readonly textHash: string;
      }[] = [];
      let truncated = false;
      outer: for (const cell of open.state().cells) {
        if (typeFilter !== undefined && !typeFilter.has(cell.type)) continue;
        const lines = cell.source.split(/\r?\n/u);
        let hash: string | undefined;
        const title = cell.meta.title;
        for (let i = 0; i < lines.length; i += 1) {
          const line = lines[i] ?? "";
          if (!matchesLine(line)) continue;
          if (matches.length >= maxMatches) {
            truncated = true;
            break outer;
          }
          hash ??= textHash(cell.source);
          matches.push({
            cell: cell.id,
            type: cell.type,
            ...(title !== undefined && title !== "" ? { title } : {}),
            line: i + 1,
            text: clipLine(line),
            textHash: hash,
          });
        }
      }
      return { matches, truncated };
    }),
    bind(notebookExport, async ({ notebook, format, outputs, app, theme, path }) =>
      (await notebooks.require(notebook)).exportPage({ format, outputs, app, theme, path }),
    ),
  ];
}
