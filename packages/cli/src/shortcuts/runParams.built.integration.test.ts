// Built CLI integration test for `nimbo run --all --param ...` and `nimbo run report.nimbo.ts -p ...`
// against a real daemon and real Node kernel.
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { withDaemon } from "@jsnb/test-daemon";
import { describe, expect, it } from "vitest";

const execFileAsync = promisify(execFile);
const bin = fileURLToPath(new URL("../../dist/main.js", import.meta.url));

describe("nimbo run --param (built CLI)", () => {
  it("passes coerced typed params into server cells via --all --param and positional notebook syntax", async () => {
    await withDaemon(async (daemon, ws) => {
      await daemon.client.notebook.create({ path: "report.nimbo.ts" });
      await daemon.client.cell.add({
        notebook: "report.nimbo.ts",
        type: "server",
        source:
          "({ region: params.region, limit: params.limit, active: params.active, code: params.code, frozen: Object.isFrozen(params) })",
      });
      await daemon.client.notebook.save({ notebook: "report.nimbo.ts" });

      const env = {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        XDG_CONFIG_HOME: ws.path(".user-config"),
        XDG_DATA_HOME: ws.path(".user-data"),
      };

      const first = await execFileAsync(
        process.execPath,
        [
          bin,
          "run",
          "--all",
          "--param",
          "region=EU",
          "--param",
          "limit=5",
          "-p",
          "active=true",
          "-p",
          'code="007"',
          "--json",
        ],
        { cwd: ws.dir, env },
      );
      const parsedFirst: unknown = JSON.parse(first.stdout);
      expect(parsedFirst).toMatchObject({
        executions: [
          {
            status: "ok",
            outputs: [
              {
                kind: "value",
                json: { region: "EU", limit: 5, active: true, code: "007", frozen: true },
              },
            ],
          },
        ],
      });

      const second = await execFileAsync(
        process.execPath,
        [
          bin,
          "run",
          "report.nimbo.ts",
          "-p",
          "region=US",
          "-p",
          "limit=10",
          "-p",
          "active=false",
          "-p",
          "code=abc",
          "--json",
        ],
        { cwd: ws.dir, env },
      );
      const parsedSecond: unknown = JSON.parse(second.stdout);
      expect(parsedSecond).toMatchObject({
        executions: [
          {
            status: "ok",
            outputs: [
              {
                kind: "value",
                json: { region: "US", limit: 10, active: false, code: "abc", frozen: true },
              },
            ],
          },
        ],
      });
    });
  });
});
