// git's text driver for notebooks against the real git: status, install (config and the .gitattributes line, a
// user's lines kept), and uninstall taking back exactly what install wrote.
import { readFile, writeFile } from "node:fs/promises";

import { withWorkspace } from "@jsnb/test-tools/workspace";
import { expect, it } from "vitest";

import { startDaemon } from "../../fixtures/daemon.js";
import { isolateGit, makeRepo, sh } from "../../fixtures/git.js";

isolateGit();

const config = (dir: string) => sh(dir, "config", "--local", "--get-regexp", "^diff\\.").trim();

it("installs, reports and uninstalls the driver, keeping the user's own attributes", async () => {
  await withWorkspace(async (ws) => {
    await makeRepo(ws.dir);
    const { client } = await startDaemon(ws);
    const none = { installed: false, command: null, attributes: false, attributesFile: null };
    expect(await client.git.textconvStatus({})).toEqual(none);
    const installed = await client.git.textconvInstall({ command: "my-nimbo textconv" });
    expect(installed).toEqual({
      installed: true,
      command: "my-nimbo textconv",
      attributes: true,
      attributesFile: ".gitattributes",
    });
    expect(config(ws.dir)).toBe(
      "diff.nimbo.textconv my-nimbo textconv\ndiff.nimbo.xfuncname ^# %% .*$",
    );
    expect(await readFile(ws.path(".gitattributes"), "utf8")).toBe("*.jsnb diff=nimbo\n");
    expect(await client.git.textconvInstall({ command: "my-nimbo textconv" })).toEqual(installed);
    expect(await readFile(ws.path(".gitattributes"), "utf8")).toBe("*.jsnb diff=nimbo\n");
    expect(await client.git.textconvUninstall({})).toEqual(none);
    expect(sh(ws.dir, "config", "--local", "--list")).not.toContain("diff.nimbo");
    await expect(readFile(ws.path(".gitattributes"))).rejects.toMatchObject({ code: "ENOENT" });

    await writeFile(ws.path(".gitattributes"), "*.png binary");
    await client.git.textconvInstall({});
    expect(await readFile(ws.path(".gitattributes"), "utf8")).toBe(
      "*.png binary\n*.jsnb diff=nimbo\n",
    );
    expect((await client.git.textconvStatus({})).command).toMatch(/nimbo textconv$/u);
    await client.git.textconvUninstall({});
    expect(await readFile(ws.path(".gitattributes"), "utf8")).toBe("*.png binary\n");
  });
});
