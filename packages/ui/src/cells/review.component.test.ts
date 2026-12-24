// What a cell shows of an agent's edit beside its code, and of a folded text in App Mode.
import { createPinia, setActivePinia } from "pinia";
import { mount } from "@vue/test-utils";
import { beforeEach, describe, expect, it } from "vitest";
import { h } from "vue";

import { cellOf } from "../fixtures/panels.js";
import TooltipProvider from "../primitives/tooltip/TooltipProvider.vue";
import AgentMarks from "./AgentMarks.vue";
import MarkdownBlock from "./MarkdownBlock.vue";
import type { CardPage } from "./card.js";
import type { CellModel } from "./models.js";

beforeEach(() => {
  setActivePinia(createPinia());
});

const modelOf = (cell: ReturnType<typeof cellOf>, folded = false): CellModel => ({
  ...cell,
  number: 1,
  count: null,
  selected: false,
  current: false,
  editing: false,
  runOff: false,
  name: "",
  about: "",
  staleWhy: null,
  editedSince: false,
  routes: { count: 0, hits: 0 },
  run: { kind: "none" },
  folded,
  inside: "",
  pinned: false,
  renaming: false,
  autoRun: null,
  runBy: null,
});

describe("the row under an agent's edit", () => {
  const row = (source: string, type: "server" | "client") => {
    const review = { previousSource: "a\nb", previousType: "server" as const, lines: [] };
    const cell = cellOf("c_1", source, {
      type,
      meta: { lastEdit: { by: "agent", client: "mcp", at: "2026-01-01T00:00:00.000Z", review } },
    });
    const wrapper = mount({
      render: () =>
        h(TooltipProvider, {}, () =>
          h(AgentMarks, { cell: modelOf(cell), draft: false, off: false, mac: true }),
        ),
    });
    const found = wrapper.get('[data-part="agent-review"]');
    const hidden = found.classes().some((name) => name.includes("visually-hidden"));
    return { text: found.text(), hidden, keep: wrapper.get('[data-part="agent-keep"]') };
  };

  it("hides for one change of the code alone, never when the type changed", () => {
    expect(row("a\nB", "server")).toMatchObject({ text: "1 change", hidden: true });
    const both = row("a\nB", "client");
    expect(both).toMatchObject({ text: "server \u2192 client, 1 change", hidden: false });
    expect(both.keep.attributes("aria-label")).toBe("Keep All");
    expect(row("a\nb", "client")).toMatchObject({ text: "server \u2192 client", hidden: false });
  });
});

describe("an agent's edit of a rendered markdown cell", () => {
  it("shows its row, even for one change, and not in App Mode", () => {
    const review = { previousSource: "# a", previousType: "markdown" as const, lines: [] };
    const cell = cellOf("c_1", "# b", {
      type: "markdown",
      meta: { lastEdit: { by: "agent", client: "mcp", at: "2026-01-01T00:00:00.000Z", review } },
    });
    const block = (app: boolean, source = "# b") =>
      mount({
        render: () =>
          h(TooltipProvider, {}, () =>
            h(MarkdownBlock, { cell: modelOf(cell), source, page: pageOf(app), menu: null }),
          ),
      });
    const row = block(false).get('[data-part="agent-review"]');
    expect(row.text()).toBe("1 change");
    expect(row.classes().some((name) => name.includes("visually-hidden"))).toBe(false);
    expect(block(true).find('[data-part="agent-review"]').exists()).toBe(false);
    expect(block(false, "# typed").find('[data-part="agent-review"]').exists()).toBe(false);
  });
});

/** What a markdown cell reads of its page. */
const pageOf = (app: boolean): CardPage => {
  const page: Pick<CardPage, "app" | "mac" | "off"> = { app, mac: true, off: false };
  return page as CardPage;
};

describe("a folded markdown cell", () => {
  const prose = (app: boolean) => {
    const cell = cellOf("c_1", "# Intro", { type: "markdown", meta: { collapsed: true } });
    const wrapper = mount({
      render: () =>
        h(TooltipProvider, {}, () =>
          h(MarkdownBlock, {
            cell: modelOf(cell, true),
            source: "# Intro",
            page: pageOf(app),
            menu: null,
          }),
        ),
    });
    return wrapper.find(".ui\\:prose").exists();
  };

  it("shows its text in App Mode, which has nothing to unfold it with", () => {
    expect(prose(false)).toBe(false);
    expect(prose(true)).toBe(true);
  });
});
