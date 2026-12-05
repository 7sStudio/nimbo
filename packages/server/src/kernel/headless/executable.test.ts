// Whether a debug window has a screen to open on: refused at once without one, never left to hang at launch.
import { describe, expect, it } from "vitest";

import { noDisplay } from "./executable.js";

describe("noDisplay", () => {
  it("needs DISPLAY or WAYLAND_DISPLAY on Linux, and nothing on macOS or Windows", () => {
    expect(noDisplay({}, "linux")).toMatch(/no display/u);
    expect(noDisplay({ DISPLAY: "" }, "linux")).toMatch(/no display/u);
    expect(noDisplay({ DISPLAY: ":0" }, "linux")).toBeUndefined();
    expect(noDisplay({ WAYLAND_DISPLAY: "wayland-0" }, "freebsd")).toBeUndefined();
    expect(noDisplay({}, "darwin")).toBeUndefined();
    expect(noDisplay({}, "win32")).toBeUndefined();
  });
});
