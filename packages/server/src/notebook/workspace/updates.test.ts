// Unit tests for app.updateCheck: semver comparison, install method detection, caching, modes and error resilience.
import { describe, expect, it } from "vitest";

import {
  createUpdateChecker,
  detectInstallMethod,
  isNewerVersion,
  normalizeVersion,
  upgradeCommandOf,
} from "./updates.js";

describe("isNewerVersion", () => {
  it("compares major, minor and patch numerically and strips leading v", () => {
    expect(normalizeVersion(" v0.5.3 ")).toBe("0.5.3");
    expect(isNewerVersion("0.5.2", "0.5.3")).toBe(true);
    expect(isNewerVersion("0.5.2", "v0.5.3")).toBe(true);
    expect(isNewerVersion("v0.5.2", "V0.6.0")).toBe(true);
    expect(isNewerVersion("0.9.9", "0.10.0")).toBe(true);
    expect(isNewerVersion("0.9.9", "1.0.0")).toBe(true);
    expect(isNewerVersion("0.5.2", "0.5.2")).toBe(false);
    expect(isNewerVersion("0.5.2", "v0.5.2")).toBe(false);
    expect(isNewerVersion("0.5.2", "0.5.1")).toBe(false);
    expect(isNewerVersion("1.0.0", "0.99.99")).toBe(false);
  });

  it("handles prerelease tags and rejects invalid version strings", () => {
    expect(isNewerVersion("0.5.2-alpha.1", "0.5.2")).toBe(true);
    expect(isNewerVersion("0.5.2", "0.5.2-alpha.1")).toBe(false);
    expect(isNewerVersion("0.5.2-alpha.1", "0.5.2-alpha.2")).toBe(true);
    expect(isNewerVersion("0.5.2-alpha.2", "0.5.2-beta.1")).toBe(true);
    expect(isNewerVersion("0.5.2-beta.1", "0.5.2-alpha.9")).toBe(false);
    expect(isNewerVersion("0.5.2", "")).toBe(false);
    expect(isNewerVersion("0.5.2", "nightly")).toBe(false);
    expect(isNewerVersion("dev", "0.5.3")).toBe(false);
  });
});

describe("detectInstallMethod and upgradeCommandOf", () => {
  it("detects package managers and source checkouts across POSIX and Windows paths", () => {
    expect(detectInstallMethod("/opt/homebrew/Cellar/nimbo/0.5.2/libexec/dist/main.js")).toBe(
      "homebrew",
    );
    expect(
      detectInstallMethod(
        "/Users/dev/Library/pnpm/global/5/node_modules/@7sstudio/nimbo/dist/main.js",
      ),
    ).toBe("pnpm");
    expect(
      detectInstallMethod("/home/dev/.config/yarn/global/node_modules/@7sstudio/nimbo/index.js"),
    ).toBe("yarn");
    expect(
      detectInstallMethod("/home/dev/.bun/install/global/node_modules/@7sstudio/nimbo/index.js"),
    ).toBe("bun");
    expect(detectInstallMethod("/usr/local/lib/node_modules/@7sstudio/nimbo/dist/main.js")).toBe(
      "npm",
    );
    expect(
      detectInstallMethod(
        String.raw`C:\Users\dev\AppData\Roaming\npm\node_modules\@7sstudio\nimbo\main.js`,
      ),
    ).toBe("npm");
    expect(
      detectInstallMethod("/Users/dev/.npm/_npx/abcdef/node_modules/@7sstudio/nimbo/dist/main.js"),
    ).toBe("source");
    expect(
      detectInstallMethod("/Users/dev/my-project/node_modules/@7sstudio/nimbo/dist/main.js"),
    ).toBe("source");
    expect(detectInstallMethod("/Users/dev/jsnotebook/packages/server/dist/main.js")).toBe(
      "source",
    );

    expect(upgradeCommandOf("homebrew")).toBe("nimbo upgrade");
    expect(upgradeCommandOf("npm")).toBe("nimbo upgrade");
    expect(upgradeCommandOf("pnpm")).toBe("nimbo upgrade");
    expect(upgradeCommandOf("yarn")).toBe("nimbo upgrade");
    expect(upgradeCommandOf("bun")).toBe("nimbo upgrade");
    expect(upgradeCommandOf("source")).toBe("git pull && pnpm install && pnpm build");
  });
});

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("createUpdateChecker", () => {
  it("skips network calls when updates.mode is manual or off unless force is true", async () => {
    let mode: "auto" | "manual" | "off" = "manual";
    let calls = 0;
    const checker = createUpdateChecker({
      readSettings: () => ({ "updates.mode": mode }),
      currentVersion: "0.5.2",
      modulePath: "/opt/homebrew/Cellar/nimbo/0.5.2/libexec/main.js",
      releaseApiUrl: "https://example.test/releases/latest",
      now: () => new Date("2026-12-12T00:00:00.000Z"),
      fetchImpl: () => {
        calls += 1;
        return Promise.resolve(
          jsonResponse({
            tag_name: "v0.5.3",
            html_url: "https://github.com/7sStudio/nimbo/releases/tag/v0.5.3",
          }),
        );
      },
    });

    const manual = await checker.check();
    expect(manual).toEqual({
      current: "0.5.2",
      latest: null,
      status: "disabled",
      releaseUrl: null,
      installMethod: "homebrew",
      upgradeCommand: "nimbo upgrade",
      checkedAt: null,
    });
    expect(calls).toBe(0);

    mode = "off";
    const off = await checker.check({ force: false });
    expect(off.status).toBe("disabled");
    expect(calls).toBe(0);

    const forced = await checker.check({ force: true });
    expect(calls).toBe(1);
    expect(forced).toEqual({
      current: "0.5.2",
      latest: "0.5.3",
      status: "available",
      releaseUrl: "https://github.com/7sStudio/nimbo/releases/tag/v0.5.3",
      installMethod: "homebrew",
      upgradeCommand: "nimbo upgrade",
      checkedAt: "2026-12-12T00:00:00.000Z",
    });
  });

  it("caches successful checks for 6 hours, bypasses cache on force, and deduplicates in-flight requests", async () => {
    let clockMs = Date.parse("2026-12-12T00:00:00.000Z");
    let calls = 0;
    let releaseTag = "v0.5.2";
    const gate = Promise.withResolvers<undefined>();
    const seenHeaders: { accept: string | null; userAgent: string | null }[] = [];

    const checker = createUpdateChecker({
      readSettings: () => ({ "updates.mode": "auto" }),
      currentVersion: "0.5.2",
      modulePath: "/Users/dev/jsnotebook/packages/server/src/main.ts",
      releaseApiUrl: "https://example.test/releases/latest",
      now: () => new Date(clockMs),
      fetchImpl: async (_input, init) => {
        calls += 1;
        const headers = new Headers(init?.headers);
        seenHeaders.push({
          accept: headers.get("accept"),
          userAgent: headers.get("user-agent"),
        });
        if (calls === 1) {
          await gate.promise;
        }
        return jsonResponse({
          tag_name: releaseTag,
          html_url: `https://github.com/7sStudio/nimbo/releases/tag/${releaseTag}`,
        });
      },
    });

    // Three concurrent background checks share one in-flight request.
    const p1 = checker.check();
    const p2 = checker.check();
    const p3 = checker.check();
    expect(calls).toBe(1);
    gate.resolve(undefined);
    const [r1, r2, r3] = await Promise.all([p1, p2, p3]);
    expect(r1.status).toBe("upToDate");
    expect(r2).toEqual(r1);
    expect(r3).toEqual(r1);
    expect(seenHeaders[0]).toEqual({
      accept: "application/vnd.github+json",
      userAgent: "nimbo/0.5.2",
    });

    // Within 6 hours, cached result is returned without fetching.
    clockMs += 5 * 60 * 60 * 1000;
    releaseTag = "v0.6.0";
    const cached = await checker.check();
    expect(calls).toBe(1);
    expect(cached.status).toBe("upToDate");

    // force: true bypasses the 6-hour cache.
    const forced = await checker.check({ force: true });
    expect(calls).toBe(2);
    expect(forced.status).toBe("available");
    expect(forced.latest).toBe("0.6.0");
    expect(forced.upgradeCommand).toBe("git pull && pnpm install && pnpm build");

    // After 6 hours elapse, background check fetches again.
    clockMs += 6 * 60 * 60 * 1000 + 1;
    releaseTag = "v0.6.1";
    const refreshed = await checker.check();
    expect(calls).toBe(3);
    expect(refreshed.latest).toBe("0.6.1");
    // Concurrent forced checks also share one in-flight request.
    const forceGate = Promise.withResolvers<undefined>();
    let forcedCalls = 0;
    const dedupeChecker = createUpdateChecker({
      readSettings: () => ({ "updates.mode": "auto" }),
      currentVersion: "0.5.2",
      modulePath: "/Users/dev/jsnotebook/packages/server/src/main.ts",
      releaseApiUrl: "https://example.test/releases/latest",
      now: () => new Date(clockMs),
      fetchImpl: async () => {
        forcedCalls += 1;
        await forceGate.promise;
        return jsonResponse({ tag_name: "v0.6.2" });
      },
    });
    const f1 = dedupeChecker.check({ force: true });
    const f2 = dedupeChecker.check({ force: true });
    expect(forcedCalls).toBe(1);
    forceGate.resolve(undefined);
    const [fr1, fr2] = await Promise.all([f1, f2]);
    expect(fr1.latest).toBe("0.6.2");
    expect(fr2).toEqual(fr1);
  });

  it("caches errors briefly, bypasses on force, and recovers after TTL", async () => {
    let clockMs = Date.parse("2026-12-12T00:00:00.000Z");
    let step = 0;
    const checker = createUpdateChecker({
      readSettings: () => ({ "updates.mode": "auto" }),
      currentVersion: "0.5.2",
      modulePath: "/usr/local/lib/node_modules/@7sstudio/nimbo/dist/main.js",
      releaseApiUrl: "https://example.test/releases/latest",
      now: () => new Date(clockMs),
      fetchImpl: () => {
        step += 1;
        if (step === 1) return Promise.resolve(new Response("rate limited", { status: 403 }));
        if (step === 2) return Promise.resolve(jsonResponse({ unexpected: true }));
        if (step === 3) return Promise.resolve(jsonResponse({ tag_name: "nightly" }));
        if (step === 4) {
          const timeout = new Error("The operation timed out");
          timeout.name = "TimeoutError";
          return Promise.reject(timeout);
        }
        if (step === 5) return Promise.reject(new TypeError("fetch failed"));
        return Promise.resolve(jsonResponse({ tag_name: "v0.5.3" }));
      },
    });

    const httpErr = await checker.check();
    expect(httpErr.status).toBe("error");
    expect(httpErr.error).toContain("HTTP 403");

    // Within 60s, the error is cached to avoid hammering a rate-limited endpoint.
    clockMs += 30_000;
    const cachedErr = await checker.check();
    expect(cachedErr).toEqual(httpErr);
    expect(step).toBe(1);

    // force: true bypasses the error cache.
    const badPayload = await checker.check({ force: true });
    expect(badPayload.status).toBe("error");
    expect(badPayload.error).toContain("unexpected release payload");

    // Advancing past the 60s error TTL retries automatically.
    clockMs += 60_001;
    const badTag = await checker.check();
    expect(badTag.status).toBe("error");
    expect(badTag.error).toContain("invalid version tag");

    clockMs += 60_001;
    const timedOut = await checker.check();
    expect(timedOut.status).toBe("error");
    expect(timedOut.error).toContain("timed out");

    clockMs += 60_001;
    const offline = await checker.check();
    expect(offline.status).toBe("error");
    expect(offline.error).toContain("fetch failed");

    // Once the short error TTL expires, recovery succeeds.
    clockMs += 60_001;
    const recovered = await checker.check();
    expect(recovered.status).toBe("available");
    expect(recovered.latest).toBe("0.5.3");
    expect(recovered.releaseUrl).toBe("https://github.com/7sStudio/nimbo/releases/tag/v0.5.3");
    expect(recovered.installMethod).toBe("npm");
  });
});
