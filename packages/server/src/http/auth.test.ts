// The credentials and the page cookie: constant-time checks, the bearer header, the page
// cookie named after the daemon's port and set for /ui/ and /npm/ only, another port's cookie ignored.
import type { IncomingMessage } from "node:http";

import { describe, expect, it } from "vitest";

import {
  bearerOf,
  cookieOf,
  hasBearer,
  hasBrowserPageCookie,
  hasPageCredentials,
  hasUpgradePageCookie,
  isPageCookieName,
  isToken,
  pageCookieName,
  pageCookies,
} from "./auth.js";
import { declarationOf } from "./declaration.js";
import { hasOwnOrigin, isAllowed } from "./guard.js";
import { parseAllowedRequest } from "./server.js";

const request = (headers: Record<string, string>) => ({ headers }) as unknown as IncomingMessage;
const cookie = { name: () => pageCookieName(4100), key: "k3y" };

describe("isToken", () => {
  it("is true for the token only", () => {
    expect(isToken("abc", "abc")).toBe(true);
    expect(isToken("abd", "abc")).toBe(false);
    expect(isToken("ab", "abc")).toBe(false);
    expect(isToken(undefined, "abc")).toBe(false);
  });
});

describe("bearerOf and cookieOf", () => {
  it("read the bearer header and a cookie by its name", () => {
    expect(bearerOf(request({ authorization: "Bearer t0k" }))).toBe("t0k");
    expect(bearerOf(request({ authorization: "Basic t0k" }))).toBeUndefined();
    expect(cookieOf(request({ cookie: "a=1; nimbo-4100=k3y; b=2" }), "nimbo-4100")).toBe("k3y");
    expect(cookieOf(request({ cookie: "a=1" }), "nimbo-4100")).toBeUndefined();
    expect(cookieOf(request({}), "nimbo-4100")).toBeUndefined();
  });
});

describe("the page cookie", () => {
  it("is named after the port, holds the page key, and is set for browser daemon paths only", () => {
    expect(pageCookies(cookie)).toEqual([
      "nimbo-4100=k3y; HttpOnly; SameSite=Strict; Path=/ui/",
      "nimbo-4100=k3y; HttpOnly; SameSite=Strict; Path=/npm/",
      "nimbo-4100=k3y; HttpOnly; SameSite=Strict; Path=/rpc",
      "nimbo-4100=k3y; HttpOnly; SameSite=Strict; Path=/outputs/",
    ]);
    expect([isPageCookieName("nimbo-4100"), isPageCookieName("jsnb_token")]).toEqual([true, false]);
  });

  it("lets a page GET in with the bearer header or this daemon's key, never another port's", () => {
    const own = { "sec-fetch-site": "same-origin" };
    expect(hasPageCredentials(request({ cookie: "nimbo-4100=k3y", ...own }), "t", cookie)).toBe(
      true,
    );
    expect(hasPageCredentials(request({ authorization: "Bearer t" }), "t", cookie)).toBe(true);
    expect(hasPageCredentials(request({ cookie: "nimbo-4100=t", ...own }), "t", cookie)).toBe(
      false,
    );
    expect(hasPageCredentials(request({ cookie: "nimbo-4100=k3y" }), "t", cookie)).toBe(false);
    expect(hasPageCredentials(request({ cookie: "nimbo-4200=k3y", ...own }), "t", cookie)).toBe(
      false,
    );
  });

  it("takes the cookie from a browser on the daemon's own page only (Sec-Fetch-Site)", () => {
    const sent = (site: string) => request({ cookie: "nimbo-4100=k3y", "sec-fetch-site": site });
    expect(
      ["same-origin", "none", "same-site", "cross-site"].map((site) =>
        hasPageCredentials(sent(site), "t", cookie),
      ),
    ).toEqual([true, true, false, false]);
  });

  it("is no credential where only the bearer header is", () => {
    expect(hasBearer(request({ cookie: "nimbo-4100=k3y" }), "t")).toBe(false);
    expect(hasBearer(request({ authorization: "Bearer t" }), "t")).toBe(true);
  });
});

describe("browser and upgrade page cookie verification", () => {
  it("accepts hasBrowserPageCookie only with matching cookie and allowed Sec-Fetch-Site", () => {
    expect(
      hasBrowserPageCookie(
        request({
          cookie: "nimbo-4100=k3y",
          "sec-fetch-site": "same-origin",
          origin: "http://127.0.0.1:4100",
        }),
        cookie,
      ),
    ).toBe(true);
    expect(
      hasBrowserPageCookie(request({ cookie: "nimbo-4100=k3y", "sec-fetch-site": "none" }), cookie),
    ).toBe(true);
    expect(
      hasBrowserPageCookie(
        request({ cookie: "nimbo-4100=wrong", "sec-fetch-site": "same-origin" }),
        cookie,
      ),
    ).toBe(false);
    expect(
      hasBrowserPageCookie(
        request({ cookie: "nimbo-4200=k3y", "sec-fetch-site": "same-origin" }),
        cookie,
      ),
    ).toBe(false);
    expect(
      hasBrowserPageCookie(
        request({ cookie: "nimbo-4100=k3y", "sec-fetch-site": "cross-site" }),
        cookie,
      ),
    ).toBe(false);
    expect(
      hasBrowserPageCookie(
        request({ cookie: "nimbo-4100=k3y", "sec-fetch-site": "same-site" }),
        cookie,
      ),
    ).toBe(false);
    expect(hasBrowserPageCookie(request({ cookie: "nimbo-4100=k3y" }), cookie)).toBe(false);
  });

  it("accepts hasUpgradePageCookie only with matching cookie, own Origin, and non-cross-site Sec-Fetch-Site", () => {
    expect(
      hasUpgradePageCookie(
        request({
          cookie: "nimbo-4100=k3y",
          origin: "http://127.0.0.1:4100",
          "sec-fetch-site": "same-origin",
        }),
        4100,
        "k3y",
      ),
    ).toBe(true);
    expect(
      hasUpgradePageCookie(
        request({ cookie: "nimbo-4100=k3y", origin: "http://localhost:4100" }),
        4100,
        "k3y",
      ),
    ).toBe(true);
    expect(hasUpgradePageCookie(request({ cookie: "nimbo-4100=k3y" }), 4100, "k3y")).toBe(false);
    expect(
      hasUpgradePageCookie(request({ cookie: "nimbo-4100=k3y", origin: "null" }), 4100, "k3y"),
    ).toBe(false);
    expect(
      hasUpgradePageCookie(
        request({ cookie: "nimbo-4100=k3y", origin: "http://127.0.0.1:4101" }),
        4100,
        "k3y",
      ),
    ).toBe(false);
    expect(
      hasUpgradePageCookie(
        request({
          cookie: "nimbo-4100=k3y",
          origin: "http://127.0.0.1:4100",
          "sec-fetch-site": "cross-site",
        }),
        4100,
        "k3y",
      ),
    ).toBe(false);
    expect(
      hasUpgradePageCookie(
        request({ cookie: "nimbo-4100=wrong", origin: "http://127.0.0.1:4100" }),
        4100,
        "k3y",
      ),
    ).toBe(false);
  });
});

describe("declarationOf", () => {
  it("downgrades spoofed ui claims to cli unless allowUi is explicitly true", () => {
    expect(declarationOf("ui", undefined)).toEqual({ client: "cli" });
    expect(declarationOf("ui", undefined, { allowUi: false })).toEqual({ client: "cli" });
    expect(declarationOf("ui", undefined, { allowUi: true })).toEqual({ client: "ui" });
    expect(declarationOf("mcp", "claude-code")).toEqual({ client: "mcp", agent: "claude-code" });
    expect(declarationOf("cli", undefined)).toEqual({ client: "cli" });
  });
});

describe("guard and parseAllowedRequest", () => {
  it("checks hasOwnOrigin and restricts Origin: null to allowNullOrigin: true only", () => {
    expect(hasOwnOrigin({ origin: "http://127.0.0.1:4100" }, 4100)).toBe(true);
    expect(hasOwnOrigin({ origin: "http://localhost:4100" }, 4100)).toBe(true);
    expect(hasOwnOrigin({ origin: "http://127.0.0.1:4101" }, 4100)).toBe(false);
    expect(hasOwnOrigin({ origin: "null" }, 4100)).toBe(false);

    const headers = { host: "127.0.0.1:4100", origin: "null" };
    expect(isAllowed(headers, 4100)).toBe(false);
    expect(isAllowed(headers, 4100, { allowNullOrigin: false })).toBe(false);
    expect(isAllowed(headers, 4100, { allowNullOrigin: true })).toBe(true);
  });

  it("rejects dot-segment path traversal like /n/../rpc with Origin: null while allowing genuine /n/ routes", () => {
    const nullOrigin = { host: "127.0.0.1:4100", origin: "null" };
    for (const target of [
      "/rpc",
      "/ui/",
      "/n/../rpc",
      "/n/../ui/",
      "/n/../outputs/ex_1/0",
      "/n/../npm/foo",
      "/n/a/../../rpc",
    ]) {
      expect(parseAllowedRequest(target, nullOrigin, 4100)).toEqual({ ok: false, status: 403 });
    }

    const allowed = parseAllowedRequest("/n/api/submit", nullOrigin, 4100);
    expect(allowed.ok).toBe(true);
    if (allowed.ok) expect(allowed.url.pathname).toBe("/n/api/submit");

    expect(parseAllowedRequest("http://[::1", { host: "127.0.0.1:4100" }, 4100)).toEqual({
      ok: false,
      status: 400,
    });
  });
});
