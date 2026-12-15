// The headless pages the daemon's notebooks share: its one headless browser, each page loaded from
// the daemon's own origin with the page cookie a tab gets on its first load, then started with the token over the
// browser's pipe; the token is never in a URL, a log or the browser's command line. The headed browser of the debug
// windows is the same service: a notebook's realm page, and beside it, in a window of its own, the notebook's page
// loaded read-only (`?watch`), the two windows sharing the screen.
import { notebookPageName } from "@jsnb/core";
import type { CookieData } from "puppeteer-core";
import { z } from "zod";

import type { Log } from "../../events/log.js";
import type { HeadlessBrowser } from "../../kernel/headless/browser.js";
import { createHeadlessBrowser } from "../../kernel/headless/browser.js";
import type { GuardedPage } from "../../kernel/headless/page.js";

export type HeadlessService = {
  /** Its browser draws windows on a screen. */
  readonly headed: boolean;
  /** A new page holding `notebook`'s realm, attached once it resolves; `key` is the one-time key its attach carries. */
  readonly open: (notebook: string, key: string) => Promise<GuardedPage>;
  /** `notebook`'s read-only page in a window of its own, placed beside `realm`'s window (a headed service's). */
  readonly view: (notebook: string, realm: GuardedPage) => Promise<GuardedPage>;
  readonly stop: () => Promise<void>;
};

export type HeadlessCredentials = {
  /** The daemon's port, known once it listens. */
  readonly port: () => number;
  readonly token: string;
  /** The page cookie's value (http/auth.ts): what a tab holds after its first load. */
  readonly pageKey: string;
};

const pagePath = "/ui/headless.html";

/** The page cookies for all browser-facing daemon paths, as set on a tab's first load. */
const cookiesOf = (port: number, key: string): CookieData[] =>
  ["/ui/", "/npm/", "/rpc", "/outputs/"].map((path) => ({
    name: `nimbo-${String(port)}`,
    value: key,
    domain: "127.0.0.1",
    path,
    httpOnly: true,
    secure: false,
    sameSite: "Strict",
  }));

/** The share of the screen the notebook's view takes, the realm page's window the rest. */
const viewShare = 0.6;

const Bounds = z.object({
  left: z.number(),
  top: z.number(),
  width: z.number(),
  height: z.number(),
});
type Bounds = z.infer<typeof Bounds>;

/** Runs in the page: the screen's room, without the dock or the taskbar. */
const screenSource = `({ left: screen.availLeft ?? 0, top: screen.availTop ?? 0, width: screen.availWidth, height: screen.availHeight })`;

async function moveWindow(page: GuardedPage, bounds: Bounds): Promise<void> {
  const { windowId } = await page.cdp.send("Browser.getWindowForTarget");
  // a maximised or full-screen window takes no bounds
  await page.cdp.send("Browser.setWindowBounds", { windowId, bounds: { windowState: "normal" } });
  await page.cdp.send("Browser.setWindowBounds", { windowId, bounds });
}

/** The view's window on the screen's left, the realm page's on its right; a browser that refuses keeps its own. */
async function placeBeside(view: GuardedPage, realm: GuardedPage, log: Log): Promise<void> {
  try {
    const screen = Bounds.parse(await view.page.evaluate(screenSource));
    const wide = Math.round(screen.width * viewShare);
    await moveWindow(view, { ...screen, width: wide });
    await moveWindow(realm, { ...screen, left: screen.left + wide, width: screen.width - wide });
  } catch (error) {
    log.debug({ err: error }, "the debug windows were left where the browser put them");
  }
}

export function createHeadlessService(options: {
  readonly dir: string;
  readonly headed: boolean;
  readonly log: Log;
  readonly credentials: HeadlessCredentials;
  readonly settings: () => { readonly browser: string | null; readonly sandbox: boolean };
}): HeadlessService {
  const { credentials, log } = options;
  const browser: HeadlessBrowser = createHeadlessBrowser({
    dir: options.dir,
    headed: options.headed,
    log,
    settings: options.settings,
  });
  const target = (path: string) => {
    const port = credentials.port();
    const origin = `http://127.0.0.1:${String(port)}`;
    return { origin, path, cookies: cookiesOf(port, credentials.pageKey) };
  };
  /** `page` started by `start`; closed when that fails. */
  const started = async (page: GuardedPage, start: () => Promise<void>) => {
    try {
      await start();
    } catch (error) {
      await page.close();
      throw error;
    }
    return page;
  };
  return {
    headed: options.headed,
    open: async (notebook, key) => {
      const page = await browser.open(target(pagePath));
      const realm = { token: credentials.token, notebook, key };
      return started(page, () => page.startRealm(realm));
    },
    view: async (notebook, realm) => {
      const path = `/ui/${notebookPageName(notebook)}?watch`;
      const page = await browser.open(target(path), { isolated: true });
      await started(page, () => page.startView(credentials.token));
      await placeBeside(page, realm, log);
      return page;
    },
    stop: () => browser.stop(),
  };
}
