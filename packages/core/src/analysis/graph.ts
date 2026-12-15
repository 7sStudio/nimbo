// The dependency graph of a notebook: O(N * M) build with provider Maps and O(N + E) cached closure traversal.
import type { CellType } from "../model/cell.js";
import type { CellId } from "../model/ids.js";
import type { CellAnalysis } from "../model/analysis.js";

export type GraphInput = {
  readonly id: CellId;
  readonly type: CellType;
  readonly analysis: CellAnalysis;
};

export type GraphCell = {
  readonly id: CellId;
  readonly type: CellType;
  readonly defines: readonly string[];
  /** The cell's free names that another cell defines or exports (realm globals never appear). */
  readonly uses: readonly string[];
  readonly exports: readonly string[];
  readonly dependsOn: readonly CellId[];
};

export type Graph = { readonly cells: readonly GraphCell[] };

type Provider = { readonly id: CellId; readonly order: number };

function addProvider(map: Map<string, Provider[]>, name: string, provider: Provider): void {
  const list = map.get(name);
  if (list) list.push(provider);
  else map.set(name, [provider]);
}

function resolvePriorProvider(
  providers: readonly Provider[] | undefined,
  selfId: CellId,
  selfOrder: number,
  out: Set<CellId>,
): boolean {
  if (!providers || providers.length === 0) return false;
  let nearestBefore: Provider | undefined;
  for (const p of providers) {
    if (p.id === selfId || p.order >= selfOrder) continue;
    if (nearestBefore === undefined || p.order > nearestBefore.order) nearestBefore = p;
  }
  if (nearestBefore === undefined) return false;
  out.add(nearestBefore.id);
  return true;
}

/** Resolves providers for `name` read by cell at `order`: prefers nearest preceding cell in the same realm when
 * multiple cells redefine the same name (preventing false mutual cycles), falling back to later cells if none precedes. */
function resolveProviders(
  providers: readonly Provider[] | undefined,
  selfId: CellId,
  selfOrder: number,
  out: Set<CellId>,
): boolean {
  if (!providers || providers.length === 0) return false;
  let nearestBefore: Provider | undefined;
  const after: Provider[] = [];
  for (const p of providers) {
    if (p.id === selfId) continue;
    if (p.order < selfOrder) {
      if (nearestBefore === undefined || p.order > nearestBefore.order) nearestBefore = p;
    } else {
      after.push(p);
    }
  }
  if (nearestBefore !== undefined) {
    out.add(nearestBefore.id);
    return true;
  }
  if (after.length > 0) {
    for (const p of after) out.add(p.id);
    return true;
  }
  return false;
}

/** Builds the graph in notebook order in O(N * M); markdown cells have no names and no edges. */
export function buildGraph(cells: readonly GraphInput[]): Graph {
  const serverDefines = new Map<string, Provider[]>();
  const serverExports = new Map<string, Provider[]>();
  const clientDefines = new Map<string, Provider[]>();
  const orderById = new Map<CellId, number>();

  cells.forEach((cell, order) => {
    orderById.set(cell.id, order);
    if (cell.type === "server") {
      const p: Provider = { id: cell.id, order };
      for (const name of cell.analysis.defines) addProvider(serverDefines, name, p);
      for (const name of cell.analysis.exports) addProvider(serverExports, name, p);
    } else if (cell.type === "client") {
      const p: Provider = { id: cell.id, order };
      for (const name of cell.analysis.defines) addProvider(clientDefines, name, p);
    }
  });

  return {
    cells: cells.map((cell, order) => {
      if (cell.type === "markdown") {
        return { id: cell.id, type: cell.type, defines: [], uses: [], exports: [], dependsOn: [] };
      }
      const uses: string[] = [];
      const depIds = new Set<CellId>();
      for (const name of cell.analysis.uses) {
        if (cell.type === "server") {
          if (resolveProviders(serverDefines.get(name), cell.id, order, depIds)) uses.push(name);
        } else {
          // A prior client cell binding shadows server bridge exports of the same name.
          if (resolvePriorProvider(clientDefines.get(name), cell.id, order, depIds)) {
            uses.push(name);
          } else {
            const exported = serverExports.get(name);
            if (exported && exported.length > 0) {
              for (const p of exported) depIds.add(p.id);
              uses.push(name);
            } else if (resolveProviders(clientDefines.get(name), cell.id, order, depIds)) {
              uses.push(name);
            }
          }
        }
      }
      const dependsOn = [...depIds].sort(
        (a, b) => (orderById.get(a) ?? 0) - (orderById.get(b) ?? 0),
      );
      return {
        id: cell.id,
        type: cell.type,
        defines: cell.analysis.defines,
        uses,
        exports: cell.analysis.exports,
        dependsOn,
      };
    }),
  };
}

type GraphIndex = {
  readonly byId: ReadonlyMap<CellId, GraphCell>;
  readonly reverse: ReadonlyMap<CellId, readonly CellId[]>;
};

const indexCache = new WeakMap<Graph, GraphIndex>();

function indexOf(graph: Graph): GraphIndex {
  const cached = indexCache.get(graph);
  if (cached) return cached;
  const byId = new Map<CellId, GraphCell>();
  const reverse = new Map<CellId, CellId[]>();
  for (const cell of graph.cells) {
    byId.set(cell.id, cell);
    for (const dep of cell.dependsOn) {
      const list = reverse.get(dep);
      if (list) list.push(cell.id);
      else reverse.set(dep, [cell.id]);
    }
  }
  const built: GraphIndex = { byId, reverse };
  indexCache.set(graph, built);
  return built;
}

/** Transitive closure over `next`, in graph order, excluding `start` unless it is reached through a cycle. */
function closure(
  graph: Graph,
  start: CellId,
  next: (id: CellId) => readonly CellId[] | undefined,
): CellId[] {
  const reached = new Set<CellId>();
  const pending = [start];
  while (pending.length > 0) {
    const id = pending.pop();
    if (id === undefined) break;
    for (const target of next(id) ?? []) {
      if (reached.has(target)) continue;
      reached.add(target);
      pending.push(target);
    }
  }
  return graph.cells.map((c) => c.id).filter((id) => reached.has(id));
}

/** Every cell that depends on `id`, directly or through other cells, in notebook order. */
export function dependentsOf(graph: Graph, id: CellId): CellId[] {
  const { reverse } = indexOf(graph);
  return closure(graph, id, (cellId) => reverse.get(cellId));
}

/** Every cell `id` depends on, directly or through other cells, in notebook order. */
export function dependenciesOf(graph: Graph, id: CellId): CellId[] {
  const { byId } = indexOf(graph);
  return closure(graph, id, (cellId) => byId.get(cellId)?.dependsOn);
}
