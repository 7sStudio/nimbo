import { describe, expect, it } from "vitest";

import { isVulnerableNode26 } from "./io/nodeVersion.js";
import { nodeTooOld } from "./nodeCheck.js";

describe("nodeCheck", () => {
  it("refuses Node older than 24 and accepts 24+", () => {
    expect(nodeTooOld("22.12.0", "/usr/bin/node")).toContain("Node 24 or later");
    expect(nodeTooOld("24.0.0", "/usr/bin/node")).toBeUndefined();
    expect(nodeTooOld("26.15.1", "/usr/bin/node")).toBeUndefined();
  });

  it("flags Node 26.0.0–26.15.0 as vulnerable to CVE-2026-143945 and clears 26.15.1+ and 24.x", () => {
    expect(isVulnerableNode26("26.0.0")).toBe(true);
    expect(isVulnerableNode26("26.7.0")).toBe(true);
    expect(isVulnerableNode26("26.15.0")).toBe(true);
    expect(isVulnerableNode26("v26.15.0")).toBe(true);
    expect(isVulnerableNode26("26.15.1")).toBe(false);
    expect(isVulnerableNode26("26.16.0")).toBe(false);
    expect(isVulnerableNode26("24.24.0")).toBe(false);
    expect(isVulnerableNode26("27.0.0")).toBe(false);
  });
});
