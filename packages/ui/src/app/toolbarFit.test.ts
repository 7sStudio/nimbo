// The notebook toolbar's fit: which items keep their words, show their icon alone, merge into "+" or move to "…" for
// a given width, lowest priority first, the kernel always there.
import { describe, expect, it } from "vitest";

import type { FitInput, Forms } from "./toolbarFit";
import { fit, moreOf, rulesOf, toolKeys, widthOf } from "./toolbarFit";

const tools: FitInput["tools"] = {
  addServer: { label: 80, icon: 40 },
  addClient: { label: 75, icon: 40 },
  addMarkdown: { label: 100, icon: 40 },
  runAll: { label: 80, icon: 30 },
  runStale: { label: 100, icon: 50 },
  interrupt: { label: 80, icon: 30 },
  restart: { label: 80, icon: 30 },
  clear: { label: 85, icon: 30 },
  lastRun: { label: 110, icon: 60 },
};
const base = { gap: 2, rule: 10, more: 30, plus: 30, kernel: 120, tools };
const at = (available: number, input: Partial<FitInput> = {}): Forms =>
  fit({ ...base, available, ...input });
const full = widthOf(at(10_000), { ...base, available: 10_000 });

describe("the notebook toolbar's fit", () => {
  it("keeps every word while they all fit, to the pixel", () => {
    expect(Object.values(at(full)).every((form) => form === "label")).toBe(true);
    expect(at(full - 1).lastRun).toBe("icon");
  });

  it("drops words before it moves anything, lowest priority first", () => {
    const narrower = at(full - 60);
    expect([narrower.lastRun, narrower.interrupt, narrower.clear]).toEqual([
      "icon",
      "icon",
      "label",
    ]);
    const narrowest = at(full - 250);
    expect([narrowest.runStale, narrowest.clear, narrowest.restart]).toEqual([
      "icon",
      "icon",
      "icon",
    ]);
    expect([narrowest.lastRun, narrowest.runAll, narrowest.addServer]).toEqual([
      "icon",
      "label",
      "label",
    ]);
  });

  it("sends the cell run last and Run Stale to the menu before the add buttons lose their words", () => {
    const forms = at(full - 350);
    expect([forms.lastRun, forms.runStale]).toEqual(["menu", "menu"]);
    expect([forms.addServer, forms.runAll]).toEqual(["label", "label"]);
    expect(at(full - 400).addServer).toBe("icon");
  });

  it("merges the add buttons into one + only once Restart and Clear All are in the menu", () => {
    const forms = at(340);
    expect([forms.clear, forms.restart, forms.addServer, forms.addMarkdown]).toEqual([
      "menu",
      "menu",
      "merged",
      "merged",
    ]);
    expect([forms.runAll, forms.interrupt]).toEqual(["icon", "icon"]);
    expect(widthOf(forms, { ...base, available: 340 })).toBeLessThanOrEqual(340);
  });

  it("keeps the kernel and the menu when nothing else fits", () => {
    const forms = at(100);
    expect(Object.values(forms).every((form) => form === "menu")).toBe(true);
    expect(widthOf(forms, { ...base, available: 100 })).toBe(30 + 0 + 120 + 2 * 2);
  });

  it("reserves width and gap for the inspector button beside the kernel when active", () => {
    const withInspector = { ...base, inspector: 95 };
    const wide = widthOf(at(10_000, { inspector: 95 }), { ...withInspector, available: 10_000 });
    expect(wide).toBe(full + 95 + base.gap);
    expect(Object.values(at(wide, { inspector: 95 })).every((form) => form === "label")).toBe(true);
    expect(at(wide - 1, { inspector: 95 }).lastRun).toBe("icon");
    const narrow = at(100, { inspector: 95 });
    expect(widthOf(narrow, { ...withInspector, available: 100 })).toBe(30 + 0 + 95 + 120 + 2 * 3);
  });

  it("fits at every width from wide to narrow, never wider than the bar while something can still give way", () => {
    for (let available = full + 20; available >= 200; available -= 3) {
      const forms = at(available);
      expect(widthOf(forms, { ...base, available })).toBeLessThanOrEqual(available);
    }
  });

  it("skips what is not shown: no Run Stale, no cell run yet", () => {
    const shown = { ...tools };
    delete shown.runStale;
    delete shown.lastRun;
    const input = { ...base, tools: shown, available: 0 };
    const width = widthOf(at(10_000, { tools: shown }), input);
    expect(Object.values(at(width, { tools: shown })).every((form) => form === "label")).toBe(true);
    expect(at(width - 1, { tools: shown }).interrupt).toBe("icon");
  });

  it("puts in the menu exactly the items the bar does not show, at every width", () => {
    const present = new Set(toolKeys);
    for (let available = full + 20; available >= 100; available -= 3) {
      const forms = at(available);
      const menu = new Set(moreOf(forms, present).flat());
      for (const key of toolKeys) expect(menu.has(key)).toBe(forms[key] === "menu");
    }
  });

  it("leaves out an empty group of the menu", () => {
    const present = new Set(toolKeys);
    const wide = moreOf(at(10_000), present);
    expect(wide.every((group) => group.length > 0)).toBe(true);
    expect(wide.flat()).not.toContain("clear");
    expect(wide.flat()).toContain("clearCell");
    expect(wide).toHaveLength(4);
    expect(moreOf(at(100), present)).toHaveLength(6);
  });

  it("keeps Run Stale in the menu while nothing is stale and it has no button", () => {
    const shown = new Set(toolKeys.filter((key) => key !== "runStale"));
    expect(moreOf(at(10_000), shown).flat()).toContain("runStale");
  });

  it("shows a separator only between two groups that are in the bar", () => {
    const present = new Set(toolKeys);
    expect(rulesOf(at(100), present)).toEqual({
      afterAdd: false,
      beforeMore: false,
      beforeKernel: false,
    });
    expect(rulesOf(at(10_000), present)).toEqual({
      afterAdd: true,
      beforeMore: true,
      beforeKernel: true,
    });
  });
});
