// The workspace store's package events: the banner shows the run whose progress came last, and only that run's
// packages.done takes it down; another run's end (a queued run cancelled) leaves it up.
import { EventEnvelope } from "@jsnb/core";
import { createPinia, setActivePinia } from "pinia";
import { describe, expect, it } from "vitest";

import { useUiStore } from "./ui.js";
import { useWorkspaceStore } from "./workspace.js";

const event = (type: string, data: unknown) =>
  EventEnvelope.parse({ notebook: "", seq: 1, ts: "2026-11-11T10:00:00.000Z", type, data });

describe("the workspace store's package events", () => {
  it("keeps the run shown when another run ends, and takes it down when it ends", () => {
    setActivePinia(createPinia());
    const workspace = useWorkspaceStore();
    workspace.onEvent(
      event("packages.progress", { names: ["a"], line: "fetching", action: "add" }),
    );
    expect(workspace.installing).toEqual({ names: ["a"], lines: ["fetching"], action: "add" });
    workspace.onEvent(
      event("packages.done", { names: ["b"], ok: false, error: "x", action: "remove" }),
    );
    expect(workspace.installing?.names).toEqual(["a"]);
    workspace.onEvent(event("packages.done", { names: ["a"], ok: true, action: "remove" }));
    expect(workspace.installing?.names).toEqual(["a"]); // the same names, another action: not the run shown
    workspace.onEvent(event("packages.done", { names: ["a"], ok: true, action: "add" }));
    expect(workspace.installing).toBeNull();
  });

  it("shows a Node's install in the same banner until its node.done", () => {
    setActivePinia(createPinia());
    const workspace = useWorkspaceStore();
    const progress = (line: string) =>
      event("node.progress", { version: "26.1.0", manager: "nvm", line });
    workspace.onEvent(progress("Downloading"));
    workspace.onEvent(progress("Checksums matched!"));
    expect(workspace.installing).toEqual({
      names: ["Node 26.1.0"],
      lines: ["Downloading", "Checksums matched!"],
      action: "node",
    });
    workspace.onEvent(event("packages.done", { names: ["Node 26.1.0"], ok: true, action: "add" }));
    expect(workspace.installing?.action).toBe("node");
    workspace.onEvent(event("node.done", { version: "26.1.0", manager: "nvm", ok: true }));
    expect(workspace.installing).toBeNull();
  });

  it("toasts a failure but not a cancel someone asked for, a package's or a Node's", () => {
    setActivePinia(createPinia());
    const workspace = useWorkspaceStore();
    const ui = useUiStore();
    const failed = (errorName: string) => ({ ok: false, error: "x", errorName });
    // the package list read again after a packages.done has no session here: its own toast is left aside
    const installs = () =>
      ui.toasts
        .filter((toast) => toast.title !== "Session not started")
        .map((toast) => [toast.kind, toast.title]);
    workspace.onEvent(
      event("packages.done", { names: ["a"], action: "add", ...failed("PackagesCancelled") }),
    );
    workspace.onEvent(
      event("node.done", { version: "26", manager: "nvm", ...failed("NodeInstallCancelled") }),
    );
    expect(installs()).toEqual([]);
    workspace.onEvent(
      event("node.done", { version: "99", manager: "nvm", ...failed("NodeNotInstalled") }),
    );
    expect(installs()).toEqual([["error", "Could not install Node 99"]]);
  });
});
