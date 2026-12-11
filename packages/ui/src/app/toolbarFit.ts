// Which of the notebook toolbar's items fit the width the bar has, as VS Code's notebook toolbar drops its labels
// and JetBrains' toolbars send what does not fit to a "more" button: the lowest priority goes first, the kernel never.
// Pure: the widths come from the page's measuring row, so the result never feeds back into what is measured.
import type { Component } from "vue";

export type ToolKey =
  | "addServer"
  | "addClient"
  | "addMarkdown"
  | "runAll"
  | "runStale"
  | "interrupt"
  | "restart"
  | "clear"
  | "lastRun";

/** An item with its words, its icon alone (a label kept for screen readers), one "+" for the three add buttons, or
 * its entry in the "…" menu. */
type Form = "label" | "icon" | "merged" | "menu";

export type Forms = Readonly<Record<ToolKey, Form>>;

export type FitInput = {
  /** The bar's content box. */
  readonly available: number;
  readonly gap: number;
  /** A separator with its margins. */
  readonly rule: number;
  readonly more: number;
  readonly plus: number;
  readonly inspector?: number;
  readonly kernel: number;
  /** The items shown now (Run Stale while some cells are stale, the cell run last once one ran): each one's width with
   * its words and with its icon alone. */
  readonly tools: Partial<
    Readonly<Record<ToolKey, { readonly label: number; readonly icon: number }>>
  >;
};

export const adds = ["addServer", "addClient", "addMarkdown"] as const;
export const runs = ["runAll", "runStale", "interrupt", "restart", "clear"] as const;
/** Every item, in the bar's order. */
export const toolKeys: readonly ToolKey[] = [...adds, ...runs, "lastRun"];

/** An icon of an item: a component with its classes and props. */
type ToolIcon = {
  readonly is: Component;
  readonly class: string;
  readonly props?: Readonly<Record<string, unknown>>;
};

/** What an item draws (ToolbarButton.vue). */
export type Tool = {
  readonly label: string;
  /** Words kept with the icon alone (the cell run last: "cell 3"). */
  readonly short?: string;
  /** A count beside the words (the stale cells). */
  readonly chip?: string;
  readonly icons: readonly ToolIcon[];
  readonly disabled: boolean;
  readonly muted?: boolean;
};

/** What gives way first, then next: words before items, the cell run last and Run Stale before the rest, Restart and
 * Clear All before the add buttons, which first become one "+", and Run All and Interrupt last of all. */
const steps: readonly (readonly [keys: readonly ToolKey[], form: Form])[] = [
  [["lastRun"], "icon"],
  [["interrupt"], "icon"],
  [["runStale"], "icon"],
  [["clear"], "icon"],
  [["restart"], "icon"],
  [["lastRun"], "menu"],
  [["runStale"], "menu"],
  [adds, "icon"],
  [["runAll"], "icon"],
  [["clear"], "menu"],
  [["restart"], "menu"],
  [adds, "merged"],
  [adds, "menu"],
  [["interrupt"], "menu"],
  [["runAll"], "menu"],
];

const everyLabel: Forms = {
  addServer: "label",
  addClient: "label",
  addMarkdown: "label",
  runAll: "label",
  runStale: "label",
  interrupt: "label",
  restart: "label",
  clear: "label",
  lastRun: "label",
};

/** Where the separators show: between two groups that both have something in the bar. */
export function rulesOf(forms: Forms, present: ReadonlySet<ToolKey>) {
  const inBar = (key: ToolKey) => present.has(key) && forms[key] !== "menu";
  const add = adds.some(inBar);
  const run = runs.some(inBar);
  return {
    afterAdd: add && run,
    // the "…" button always shows, so the last group on the left is always followed by it
    beforeMore: add || run,
    beforeKernel: inBar("lastRun"),
  };
}

/** A line of "…" that never has a button in the bar. */
export type Fixed =
  | "runAbove"
  | "runBelow"
  | "restartRunAll"
  | "restartAll"
  | "restartPage"
  | "clearCell"
  | "collapseAll"
  | "expandAll";

/** What "…" holds, in groups: the items the bar does not show now and the actions that never have a button. Run
 * Stale is there while it is in the menu or has no button (nothing is stale); empty groups are left out. */
export function moreOf(
  forms: Forms,
  present: ReadonlySet<ToolKey>,
): readonly (readonly (ToolKey | Fixed)[])[] {
  const away = (key: ToolKey) => present.has(key) && forms[key] === "menu";
  const groups: (ToolKey | Fixed)[][] = [
    adds.filter(away),
    [
      ...(away("runAll") ? (["runAll"] as const) : []),
      ...(away("runStale") || !present.has("runStale") ? (["runStale"] as const) : []),
      "runAbove",
      "runBelow",
      ...(away("interrupt") ? (["interrupt"] as const) : []),
    ],
    [
      ...(away("restart") ? (["restart"] as const) : []),
      "restartRunAll",
      "restartAll",
      "restartPage",
    ],
    ["clearCell", ...(away("clear") ? (["clear"] as const) : [])],
    ["collapseAll", "expandAll"],
    away("lastRun") ? ["lastRun"] : [],
  ];
  return groups.filter((group) => group.length > 0);
}

/** The bar's width with `forms`: the items in it, the separators, "…", the spacer and the kernel, with the gaps. */
export function widthOf(forms: Forms, input: FitInput): number {
  const present = new Set(toolKeys.filter((key) => input.tools[key] !== undefined));
  const widths: number[] = [];
  const add = (key: ToolKey) => {
    const tool = input.tools[key];
    const form = forms[key];
    if (tool === undefined || form === "menu" || form === "merged") return;
    widths.push(form === "label" ? tool.label : tool.icon);
  };
  if (adds.some((key) => present.has(key) && forms[key] === "merged")) widths.push(input.plus);
  else adds.forEach(add);
  const rules = rulesOf(forms, present);
  if (rules.afterAdd) widths.push(input.rule);
  runs.forEach(add);
  if (rules.beforeMore) widths.push(input.rule);
  widths.push(input.more, 0);
  add("lastRun");
  if (rules.beforeKernel) widths.push(input.rule);
  if (input.inspector !== undefined && input.inspector > 0) widths.push(input.inspector);
  widths.push(input.kernel);
  return widths.reduce((sum, each) => sum + each, 0) + input.gap * (widths.length - 1);
}

/** The forms that fit: every item with its words when they all fit, else the steps taken in order until the bar fits
 * (or none is left: the kernel and "…" stay whatever the width). */
export function fit(input: FitInput): Forms {
  let forms = everyLabel;
  for (const [keys, form] of steps) {
    if (widthOf(forms, input) <= input.available) return forms;
    const next = { ...forms };
    for (const key of keys) next[key] = form;
    forms = next;
  }
  return forms;
}
