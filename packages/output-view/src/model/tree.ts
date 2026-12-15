// Flattens a wire-form value into the rows the tree view renders, walking only open nodes iteratively
// (explicit stack, safe at arbitrary nesting depth) with a node ceiling on auto-expansion.
import type { Path } from "@jsnb/core";

import type { Expansion } from "./expansion.js";
import { deepOf, expansion, isOpen, maxExpandAllNodes } from "./expansion.js";
import { segmentText } from "./path.js";
import type { RowKey, WireKind } from "./wire.js";
import { childCount, children, isContainer, kindOf } from "./wire.js";

/** A node of the value: `id` is its path in the copy-path form, `value` its wire-form node. */
export type NodeRow = {
  readonly role: "node";
  readonly id: string;
  readonly path: Path;
  readonly depth: number;
  readonly key: RowKey;
  readonly value: unknown;
  readonly kind: WireKind;
  readonly hasChildren: boolean;
  readonly count: number;
  readonly expanded: boolean;
  readonly selected: boolean;
};

/** The closing bracket line of an open container. */
export type CloseRow = {
  readonly role: "close";
  readonly id: string;
  readonly path: Path;
  readonly depth: number;
  readonly kind: WireKind;
};

/** "n hidden": the children of `path` a search or an "Only matches" query left out. */
export type HiddenRow = {
  readonly role: "hidden";
  readonly id: string;
  readonly path: Path;
  readonly depth: number;
  readonly count: number;
};

export type Row = NodeRow | CloseRow | HiddenRow;

/**
 * Rows to bring forward: `ids` are selected (search matches, query results), `within` are their ancestors, opened so
 * the selection is visible; with `only`, nodes neither selected, above a selection nor inside one are hidden.
 */
export type Focus = {
  readonly ids: ReadonlySet<string>;
  readonly within: ReadonlySet<string>;
  readonly only: boolean;
};

export type FlattenOptions = {
  readonly expansion?: Expansion;
  readonly focus?: Focus;
  /** Maximum nodes emitted before auto-expansion pauses; defaults to `maxExpandAllNodes`. */
  readonly maxNodes?: number;
};

type At = {
  readonly id: string;
  readonly path: Path;
  readonly depth: number;
  readonly key: RowKey;
  readonly inherited: boolean | undefined;
  readonly inside: boolean;
};

type Frame =
  | { readonly tag: "visit"; readonly node: unknown; readonly at: At }
  | {
      readonly tag: "hidden";
      readonly id: string;
      readonly path: Path;
      readonly depth: number;
      readonly count: number;
    }
  | {
      readonly tag: "close";
      readonly id: string;
      readonly path: Path;
      readonly depth: number;
      readonly kind: WireKind;
    };

const segmentsText = (segments: Path): string => {
  let text = "";
  for (const segment of segments) text += segmentText(segment);
  return text;
};

const isShown = (focus: Focus | undefined, id: string, inside: boolean): boolean =>
  focus === undefined || !focus.only || inside || focus.ids.has(id) || focus.within.has(id);

/**
 * The rows of a value: the root first, then the children of every open node in order, a closing row after each open
 * container and an "n hidden" row where a focus left children out. Closed nodes are not walked, so the cost follows
 * what is shown, not the size of the value. Runs iteratively so deeply nested values never overflow the call stack.
 */
export function flatten(json: unknown, options: FlattenOptions = {}): Row[] {
  const rows: Row[] = [];
  const state = options.expansion ?? expansion();
  const focus = options.focus;
  const maxNodes = options.maxNodes ?? maxExpandAllNodes;
  let emittedNodes = 0;

  const stack: Frame[] = [
    {
      tag: "visit",
      node: json,
      at: {
        id: "$",
        path: [],
        depth: 0,
        key: { kind: "root" },
        inherited: undefined,
        inside: false,
      },
    },
  ];

  while (stack.length > 0) {
    const frame = stack.pop();
    if (frame === undefined) break;

    if (frame.tag === "close") {
      rows.push({
        role: "close",
        id: frame.id,
        path: frame.path,
        depth: frame.depth,
        kind: frame.kind,
      });
      continue;
    }

    if (frame.tag === "hidden") {
      rows.push({
        role: "hidden",
        id: frame.id,
        path: frame.path,
        depth: frame.depth,
        count: frame.count,
      });
      continue;
    }

    const { node, at } = frame;
    const kind = kindOf(node);
    const count = isContainer(kind) ? childCount(node, kind) : 0;
    const selected = focus?.ids.has(at.id) ?? false;
    const reveal = focus?.within.has(at.id) ?? false;
    const explicitlyOpened = state.overrides.get(at.id) === true;
    const wantsOpen = count > 0 && isOpen(state, at, at.inherited, reveal);
    const open = wantsOpen && (emittedNodes < maxNodes || explicitlyOpened || reveal);

    emittedNodes += 1;
    rows.push({
      role: "node",
      id: at.id,
      path: at.path,
      depth: at.depth,
      key: at.key,
      value: node,
      kind,
      hasChildren: count > 0,
      count,
      expanded: open,
      selected,
    });

    if (!open) continue;

    const inherited = deepOf(state, at.id, at.inherited);
    const inside = at.inside || selected;
    stack.push({ tag: "close", id: `${at.id}#close`, path: at.path, depth: at.depth, kind });

    const shownChildren: Frame[] = [];
    let hidden = 0;
    for (const child of children(node, kind)) {
      const id = at.id + segmentsText(child.segments);
      if (!isShown(focus, id, inside)) {
        hidden += 1;
        continue;
      }
      shownChildren.push({
        tag: "visit",
        node: child.node,
        at: {
          id,
          path: [...at.path, ...child.segments],
          depth: at.depth + 1,
          key: child.key,
          inherited,
          inside,
        },
      });
    }

    if (hidden > 0) {
      stack.push({
        tag: "hidden",
        id: `${at.id}#hidden`,
        path: at.path,
        depth: at.depth + 1,
        count: hidden,
      });
    }

    for (let i = shownChildren.length - 1; i >= 0; i -= 1) {
      const childFrame = shownChildren[i];
      if (childFrame !== undefined) stack.push(childFrame);
    }
  }

  return rows;
}
