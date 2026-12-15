// Which names a cell sees and where each comes from, in the scope's lookup order: its own
// names, other cells of its realm, the bridge (client cells), the built-ins. Types follow document order: the nearest
// cell above that defines a name, else the nearest below.
import type { CellId } from "@jsnb/core";

import { clientBuiltinNames, serverBuiltinNames } from "./builtins.js";
import type { CellDeclarations, NameKind } from "./declarations.js";
import { isBridgeName } from "./declarations.js";

export type Realm = "server" | "client";

export type ScannedCell = {
  readonly id: CellId;
  readonly realm: Realm;
  readonly declarations: CellDeclarations;
};

type BridgeName = {
  readonly name: string;
  readonly provider: CellId;
  readonly kind: NameKind;
  readonly elementKind?: string | undefined;
  readonly genericSource?: { readonly cell: CellId; readonly name: string } | undefined;
};

export type Visibility = {
  /** Provider cell → the names imported from it, in first-seen order. */
  readonly imports: ReadonlyMap<CellId, readonly string[]>;
  /** Server exports a client cell reaches through the bridge. */
  readonly bridge: readonly BridgeName[];
  /** The built-ins nothing above shadows. */
  readonly builtins: readonly string[];
};

/** The cell of `cells` that provides `name` to the cell at `index`: the nearest above, else the nearest below. */
function provider(
  cells: readonly ScannedCell[],
  index: number,
  has: (cell: ScannedCell) => boolean,
): ScannedCell | undefined {
  for (let i = index - 1; i >= 0; i -= 1) {
    const cell = cells[i];
    if (cell && has(cell)) return cell;
  }
  for (let i = index + 1; i < cells.length; i += 1) {
    const cell = cells[i];
    if (cell && has(cell)) return cell;
  }
  return undefined;
}

const unique = (lists: Iterable<Iterable<string>>): string[] => {
  const seen = new Set<string>();
  for (const list of lists) for (const name of list) seen.add(name);
  return [...seen];
};

/** Rule 2: for each name another cell of the realm declares and the cell does not, its provider. */
function sameRealmImports(cells: readonly ScannedCell[], cell: ScannedCell): Map<CellId, string[]> {
  const own = cell.declarations.names;
  const imports = new Map<CellId, string[]>();
  const sameRealm = cells.filter((other) => other.realm === cell.realm);
  const here = sameRealm.indexOf(cell);
  for (const name of unique(sameRealm.map((other) => other.declarations.names.keys()))) {
    const from = own.has(name)
      ? undefined
      : provider(sameRealm, here, (other) => other.declarations.names.has(name));
    if (from) imports.set(from.id, [...(imports.get(from.id) ?? []), name]);
  }
  return imports;
}

type ExportInfo = {
  readonly kind: NameKind;
  readonly elementKind?: string | undefined;
  readonly genericSource?: { readonly cell: CellId; readonly name: string } | undefined;
};

/** Resolves each server cell's exported names, including cross-cell `export { x }` and `export { x as y }`. */
function resolvedServerExports(
  cells: readonly ScannedCell[],
): ReadonlyMap<CellId, ReadonlyMap<string, ExportInfo>> {
  const servers = cells.filter((other) => other.realm === "server");
  const result = new Map<CellId, Map<string, ExportInfo>>();
  servers.forEach((cell, serverIndex) => {
    const map = new Map<string, ExportInfo>();
    const clauseByExported = new Map(
      cell.declarations.exportClauses.map((clause) => [clause.exported, clause]),
    );
    for (const [name, kind] of cell.declarations.exported) {
      const clause = clauseByExported.get(name);
      const localName = clause?.local ?? name;
      const elementKind = cell.declarations.elementKinds.get(localName);
      const genericSource =
        kind !== "type" && cell.declarations.genericSignatures.has(localName)
          ? { cell: cell.id, name: localName }
          : undefined;
      map.set(name, { kind, elementKind, genericSource });
    }
    for (const clause of cell.declarations.exportClauses) {
      if (!isBridgeName(clause.exported) || map.has(clause.exported)) continue;
      if (cell.declarations.names.has(clause.local)) continue;
      const origin = provider(servers, serverIndex, (other) =>
        other.declarations.names.has(clause.local),
      );
      const localKind = origin?.declarations.names.get(clause.local);
      if (!origin || !localKind) continue;
      const kind: NameKind = clause.typeOnly ? "type" : localKind;
      const elementKind = origin.declarations.elementKinds.get(clause.local);
      const genericSource =
        kind !== "type" && origin.declarations.genericSignatures.has(clause.local)
          ? { cell: origin.id, name: clause.local }
          : undefined;
      map.set(clause.exported, { kind, elementKind, genericSource });
    }
    result.set(cell.id, map);
  });
  return result;
}

/** Rule 3: the server exports a client cell sees that nothing of its own realm provides. */
function bridgeNames(
  cells: readonly ScannedCell[],
  index: number,
  hidden: (name: string) => boolean,
): BridgeName[] {
  const exportsByCell = resolvedServerExports(cells);
  const allExported = unique([...exportsByCell.values()].map((map) => map.keys()));
  const isExporter = (name: string) => (other: ScannedCell) =>
    other.realm === "server" && exportsByCell.get(other.id)?.has(name) === true;
  return allExported.flatMap((name) => {
    if (hidden(name)) return [];
    const from = provider(cells, index, isExporter(name));
    const info = from ? exportsByCell.get(from.id)?.get(name) : undefined;
    return from && info
      ? [
          {
            name,
            provider: from.id,
            kind: info.kind,
            elementKind: info.elementKind,
            genericSource: info.genericSource,
          },
        ]
      : [];
  });
}

/** What the cell at `index` of `cells` (the notebook's code cells in document order) sees from the others. */
export function visibility(cells: readonly ScannedCell[], index: number): Visibility {
  const cell = cells[index];
  if (!cell) return { imports: new Map(), bridge: [], builtins: [] };
  const own = cell.declarations.names;
  const imports = sameRealmImports(cells, cell);
  const imported = new Set([...imports.values()].flat());
  const bridge =
    cell.realm === "client"
      ? bridgeNames(cells, index, (name) => own.has(name) || imported.has(name))
      : [];
  const bridged = new Set(bridge.map((b) => b.name));
  const layer = cell.realm === "server" ? serverBuiltinNames : clientBuiltinNames;
  const builtins = layer.filter(
    (name) => !own.has(name) && !imported.has(name) && !bridged.has(name),
  );
  return { imports, bridge, builtins };
}

/** The names a cell of the other realm declares that `cell` cannot see: the cross-realm messages. */
export function otherRealmNames(cells: readonly ScannedCell[], realm: Realm): ReadonlySet<string> {
  const others = cells.filter((cell) => cell.realm !== realm);
  return new Set(unique(others.map((cell) => cell.declarations.names.keys())));
}
