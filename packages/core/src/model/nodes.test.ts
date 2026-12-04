// Tests the version node.install takes: numbers only, never something a shell or a manager reads as more.
import { describe, expect, it } from "vitest";

import { nodeInstall, nodeUse } from "../commands/node.js";
import { isNodeInstallVersion } from "./nodes.js";

describe("isNodeInstallVersion", () => {
  it("takes one to three numbers, a v in front allowed", () => {
    expect(["22", "22.3", "22.3.0", "v22.3.0", " 26 "].map(isNodeInstallVersion)).toEqual([
      true,
      true,
      true,
      true,
      true,
    ]);
  });

  it("refuses aliases, ranges, options and anything a shell would read", () => {
    const refused = [
      "",
      "lts/*",
      "node",
      "22.x",
      ">=22",
      "--reinstall-packages-from=node",
      "22;rm -rf ~",
      "$(id)",
      "22.3.0.1",
      "1234",
      "22 23",
    ];
    expect(refused.filter(isNodeInstallVersion)).toEqual([]);
    expect(nodeInstall.input.safeParse({ version: "22 && id" }).success).toBe(false);
    expect(nodeInstall.input.parse({ version: " v26.1.0 " })).toEqual({ version: "v26.1.0" });
  });

  it("node.use takes a path, a version or a reset", () => {
    expect(nodeUse.input.parse({ version: " lts/* " })).toEqual({ version: "lts/*" });
    expect(nodeUse.input.safeParse({ path: "" }).success).toBe(false);
  });
});
