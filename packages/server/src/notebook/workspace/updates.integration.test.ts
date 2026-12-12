// Integration tests for app.updateCheck and app.about over real daemon RPC with a local HTTP release stub.
import { createServer } from "node:http";

import { productVersion } from "@jsnb/core";
import { describe, expect, it } from "vitest";

import { withDaemon } from "../../fixtures/daemon.js";

type StubState = {
  status: number;
  body: unknown;
  hits: number;
};

async function withStubReleaseServer(
  run: (url: string, stub: StubState) => Promise<void>,
): Promise<void> {
  const stub: StubState = {
    status: 200,
    body: {
      tag_name: "v99.0.0",
      html_url: "https://github.com/7sStudio/nimbo/releases/tag/v99.0.0",
    },
    hits: 0,
  };
  const server = createServer((_req, res) => {
    stub.hits += 1;
    res.writeHead(stub.status, { "content-type": "application/json" });
    res.end(JSON.stringify(stub.body));
  });
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      resolve();
    });
  });
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  const previous = process.env.NIMBO_UPDATE_URL;
  const url = `http://127.0.0.1:${String(port)}/releases/latest`;
  process.env.NIMBO_UPDATE_URL = url;
  try {
    await run(url, stub);
  } finally {
    if (previous === undefined) delete process.env.NIMBO_UPDATE_URL;
    else process.env.NIMBO_UPDATE_URL = previous;
    await new Promise<void>((resolve) => {
      server.close(() => {
        resolve();
      });
    });
  }
}

describe("app.updateCheck over daemon RPC", () => {
  it("reports available, disabled, upToDate, error, and installMethod in app.about", async () => {
    await withStubReleaseServer(async (_url, stub) => {
      await withDaemon(async (daemon) => {
        const about = await daemon.client.app.about();
        expect(about.installMethod).toBe("source");

        // 1. Default updates.mode = "auto": detects newer release and caches it.
        const available = await daemon.client.app.updateCheck();
        expect(available).toMatchObject({
          current: productVersion,
          latest: "99.0.0",
          status: "available",
          releaseUrl: "https://github.com/7sStudio/nimbo/releases/tag/v99.0.0",
          installMethod: "source",
          upgradeCommand: "git pull && pnpm install && pnpm build",
        });
        expect(available.checkedAt).not.toBeNull();
        expect(stub.hits).toBe(1);

        // Cached within TTL: no second HTTP hit.
        const cached = await daemon.client.app.updateCheck();
        expect(cached).toEqual(available);
        expect(stub.hits).toBe(1);

        // 2. Setting updates.mode = "manual" (user-only) disables background checks without hitting stub.
        await expect(
          daemon.client.settings.set({
            key: "updates.mode",
            value: "manual",
            scope: "workspace",
          }),
        ).rejects.toThrow(/user settings/u);

        await daemon.client.settings.set({
          key: "updates.mode",
          value: "manual",
          scope: "user",
        });
        const disabled = await daemon.client.app.updateCheck();
        expect(disabled.status).toBe("disabled");
        expect(disabled.latest).toBeNull();
        expect(disabled.checkedAt).toBeNull();
        expect(stub.hits).toBe(1);

        // 3. force: true bypasses manual mode and reports upToDate when stub returns current version.
        stub.body = {
          tag_name: `v${productVersion}`,
          html_url: `https://github.com/7sStudio/nimbo/releases/tag/v${productVersion}`,
        };
        const upToDate = await daemon.client.app.updateCheck({ force: true });
        expect(upToDate.status).toBe("upToDate");
        expect(upToDate.latest).toBe(productVersion);
        expect(stub.hits).toBe(2);

        // 4. Server 500 returns status: "error" cleanly without throwing RPC error.
        stub.status = 500;
        stub.body = { message: "boom" };
        const errored = await daemon.client.app.updateCheck({ force: true });
        expect(errored.status).toBe("error");
        expect(errored.error).toContain("HTTP 500");
        expect(stub.hits).toBe(3);
      });
    });
  });
});
