import { RefreshCw, Save, Undo2 } from "@lucide/vue";
import { expect, it } from "vitest";

import { noticeIcon } from "./noticeIcons";

it("shows Undo with one icon whichever command takes it back", () => {
  expect(noticeIcon({ label: "Undo", command: "undo.restore" })).toBe(Undo2);
  expect(noticeIcon({ label: "Undo", command: "ui.home.tutorial.show" })).toBe(Undo2);
});

it("tells a save tried again from one written over the file", () => {
  expect(noticeIcon({ label: "Retry", command: "notebook.save" })).toBe(RefreshCw);
  expect(
    noticeIcon({ label: "Overwrite with mine", command: "notebook.save", args: { force: true } }),
  ).toBe(Save);
});
