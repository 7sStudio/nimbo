// Tests AppView (?app): RunError rendering (canFix=false), interactive @command/@meta wiring on CellResult,
// outputsHidden & collapsed markdown section filtering, and screen-reader announcer mount.
import type { Execution } from "@jsnb/core";
import { flushPromises } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { beforeEach, describe, expect, it, vi } from "vitest";

import CellResult from "../cells/CellResult.vue";
import { cellOf, mountPanel, showNotebook } from "../fixtures/panels.js";
import AppView from "./AppView.vue";

beforeEach(() => {
  localStorage.clear();
  setActivePinia(createPinia());
});

describe("AppView (?app)", () => {
  it("renders RunError without Fix with Agent, respects outputsHidden and collapsed sections, and mounts announcer", async () => {
    const failingExec: Execution = {
      id: "x_err00001",
      cell: "c_fail01",
      status: "error",
      startedAt: "2026-01-01T00:00:00.000Z",
      endedAt: "2026-01-01T00:00:01.000Z",
      outputs: [],
      error: {
        name: "TypeError",
        message: "cannot read properties of undefined",
        frames: [],
        raw: "TypeError: cannot read properties of undefined",
      },
    };
    const hiddenExec: Execution = {
      id: "x_hid00001",
      cell: "c_hide01",
      status: "ok",
      startedAt: "2026-01-01T00:00:00.000Z",
      endedAt: "2026-01-01T00:00:01.000Z",
      outputs: [{ kind: "value", json: 42, repr: "42", truncated: false }],
    };
    const collapsedChildExec: Execution = {
      id: "x_col00001",
      cell: "c_sub001",
      status: "ok",
      startedAt: "2026-01-01T00:00:00.000Z",
      endedAt: "2026-01-01T00:00:01.000Z",
      outputs: [
        {
          kind: "value",
          json: "hidden under heading",
          repr: '"hidden under heading"',
          truncated: false,
        },
      ],
    };

    showNotebook(
      [
        cellOf("c_fail01", "const x = undefined; x.foo;", { status: "error", index: 0 }),
        cellOf("c_hide01", "42", { status: "ok", index: 1, meta: { outputsHidden: true } }),
        cellOf("c_md0001", "# Collapsed Section", {
          type: "markdown",
          index: 2,
          meta: { headingCollapsed: true },
        }),
        cellOf("c_sub001", '"hidden under heading"', { status: "ok", index: 3 }),
      ],
      [failingExec, hiddenExec, collapsedChildExec],
      true,
    );

    const { wrapper } = mountPanel(AppView);
    await flushPromises();

    // Failing cell renders RunError with canFix=false (no Fix with Agent button).
    const errorSection = wrapper.find('[data-app-cell="c_fail01"]');
    expect(errorSection.exists()).toBe(true);
    await vi.waitFor(() => {
      expect(errorSection.find('[data-part="run-error"]').exists()).toBe(true);
    });
    expect(errorSection.text()).toContain("TypeError");
    expect(errorSection.find('[data-part="fix-with-agent"]').exists()).toBe(false);

    // Cell with meta.outputsHidden is omitted in App Mode.
    expect(wrapper.find('[data-app-cell="c_hide01"]').exists()).toBe(false);

    // Cell inside collapsed markdown section is omitted, and markdown header reports 1 cell hidden.
    expect(wrapper.find('[data-app-cell="c_sub001"]').exists()).toBe(false);
    expect(wrapper.find('[data-part="section-hidden"]').text()).toContain("1 cell hidden");

    // Screen reader announcer is mounted.
    expect(wrapper.find('[data-testid="announcer"]').exists()).toBe(true);

    wrapper.unmount();
  });

  it("wires @command and @meta on CellResult so Unpin and meta updates dispatch commands", async () => {
    const okExec: Execution = {
      id: "x_ok000001",
      cell: "c_val001",
      status: "ok",
      startedAt: "2026-01-01T00:00:00.000Z",
      endedAt: "2026-01-01T00:00:01.000Z",
      outputs: [
        {
          kind: "value",
          json: [{ a: 1 }, { a: 2 }],
          repr: "[{ a: 1 }, { a: 2 }]",
          truncated: false,
        },
      ],
    };
    showNotebook(
      [cellOf("c_val001", "[{ a: 1 }, { a: 2 }]", { status: "ok", index: 0 })],
      [okExec],
    );

    const { wrapper, calls } = mountPanel(AppView);
    await flushPromises();

    const result = wrapper.findComponent(CellResult);
    expect(result.exists()).toBe(true);
    result.vm.$emit("meta", { outputView: "raw" });
    result.vm.$emit("command", "ui.cell.pin");
    await flushPromises();

    expect(calls).toContainEqual([
      "cell.update",
      { cell: "c_val001", meta: { outputView: "raw" } },
    ]);
    expect(calls).toContainEqual(["ui.cell.pin"]);
    wrapper.unmount();
  });

  it("has its actions as icons that say what they do, and spins while the cells run", async () => {
    showNotebook([cellOf("c_run001", "1", { status: "running" })], [], true);
    const { wrapper } = mountPanel(AppView);
    await flushPromises();
    const actions = wrapper.get('[role="toolbar"]').findAll("button, a");
    expect(actions.map((each) => [each.attributes("aria-label"), each.text()])).toEqual([
      ["Running", ""],
      ["Export as HTML", ""],
      ["Edit Notebook", ""],
    ]);
    expect(actions[0]?.attributes("disabled")).toBeDefined();
    showNotebook([cellOf("c_run001", "1", { status: "ok" })], [], true);
    await flushPromises();
    expect(wrapper.get('[data-testid="app-rerun"]').attributes("aria-label")).toBe("Run All");
    wrapper.unmount();
  });
});
