// Mounts the page the address names: the notebook page at /ui/<name>, the output tab at
// /ui/<name>/out/<execution>/<index>, or the Home page at /ui/, a chunk loaded only there. The stores start in their order (store/start.ts), the dispatcher is provided to
// the views, and the client realm is mounted once the notebook is hydrated; the output tab mounts no realm and loads
// the settings alone (its theme). The remembered theme is applied before anything mounts, so a dark page never paints
// light first.
// output-view's stylesheets are linked as sheets of their own, gated by its own package, never merged into ours: its
// views, and its theme, whose base gives a .jsnb-ov root its font and background where nothing of ours is around it
// (the full-screen dialog, which Reka teleports to <body>).
import outputViewSheet from "@jsnb/output-view/style.css?url";
import outputViewTheme from "@jsnb/output-view/theme.css?url";
import { createPinia, setActivePinia } from "pinia";
import { createApp, defineAsyncComponent, h } from "vue";

import App from "./App.vue";

const AppView = defineAsyncComponent(() => import("./app/AppView.vue"));
import { createPageEngines } from "./cells/engines";
import { outputHostKey } from "./cells/outputHost";
import { createDispatcher, dispatcherKey } from "./commands/dispatch";
import OutputTab from "./overlays/OutputTab.vue";
import { mountRealm } from "./realm/mount";
import type { PageAddress } from "./store/address";
import { absorbUrlToken, pageAddress } from "./store/address";
import { fullValueFetcher, fullValuePath } from "./store/fullValue";
import { useNotebookStore } from "./store/notebook";
import { useSettingsStore } from "./store/settings";
import { startPage, startSession } from "./store/start";
import { moveLegacyStorageKeys } from "./store/storageKeys";
import { useUiStore } from "./store/ui";
import { applySyntaxTheme, rememberedSyntaxTheme } from "./theme/syntaxTheme";
import { applyTheme, rememberedTheme } from "./theme/theme";
import "./main.css";

for (const href of [outputViewTheme, outputViewSheet])
  document.head.append(Object.assign(document.createElement("link"), { rel: "stylesheet", href }));

moveLegacyStorageKeys(globalThis.localStorage);

// the first paint in the theme this browser last showed; the setting confirms or changes it once it loads
applyTheme(document.documentElement, rememberedTheme(globalThis.localStorage));
applySyntaxTheme(document.documentElement, rememberedSyntaxTheme(globalThis.localStorage));

const address = pageAddress(location, globalThis.sessionStorage);
if (address !== undefined) {
  absorbUrlToken(location, globalThis.sessionStorage, (clean) => {
    history.replaceState(history.state, "", clean);
  });
}
const pinia = createPinia();
setActivePinia(pinia);

if (address === undefined) {
  document.body.textContent = "This is not a notebook page: open one with nimbo open <notebook>.";
} else if (address.home === true) {
  import("./home/mountHome").then(
    ({ mountHome }) => {
      mountHome(address, pinia);
    },
    (error: unknown) => {
      // a build the daemon no longer serves (upgraded under the page): nothing to mount, so say what to do
      document.body.textContent = `The Home page could not load (${String(error)}). Reload the page.`;
    },
  );
} else if (address.output !== undefined) {
  const { execution, index } = address.output;
  createApp(() =>
    h(OutputTab, {
      execution,
      index,
      fullValueUrl: fullValuePath(execution, index),
      fetchFullValue: fullValueFetcher(address),
    }),
  )
    .use(pinia)
    .mount("#app");
  void startSession(address).then(async (started) => {
    if (started) await useSettingsStore().start();
  });
} else if (address.watch === true) {
  void watchToken().then((token) => {
    mountNotebook({ ...address, token });
  });
} else {
  mountNotebook(address);
}

/** The notebook page; a debug window's view (`watch`) mounts no realm: the window beside it holds the notebook's, and
 * this one follows it read-only, its debugger controls live, from Run and Debug. */
function mountNotebook(page: PageAddress): void {
  const host = {
    engines: createPageEngines(),
    fetchFullValue: fullValueFetcher(page),
    // the output's own tab carries the token for its first load (which strips it on boot)
    tabUrl: (execution: string, index: number) => {
      const base = `${location.pathname.replace(/\/$/u, "")}/out/${encodeURIComponent(execution)}/${String(index)}`;
      return page.token === "" ? base : `${base}?token=${encodeURIComponent(page.token)}`;
    },
  };
  const dispatcher = createDispatcher();
  createApp(page.app === true ? AppView : App)
    .use(pinia)
    .provide(dispatcherKey, dispatcher)
    .provide(outputHostKey, host)
    .mount("#app");
  void startPage(page).then((started) => {
    if (!started) return;
    const mounted = page.watch === true ? null : mountRealm(document);
    if (page.watch === true) useNotebookStore().setAttach({ state: "watching" });
    if (page.app === true) {
      void (async () => {
        if (mounted !== null) {
          const attached = await mounted.attached();
          if (!attached.ok) return;
        }
        const store = useNotebookStore();
        const toRun = store.cellsInOrder
          .filter(
            (cell) =>
              cell.type === "client" || (cell.type === "server" && cell.lastExecution === null),
          )
          .map((cell) => cell.id);
        if (toRun.length > 0)
          void dispatcher.dispatch("notebook.run", { select: { cells: toRun } });
      })();
    } else {
      selectLinkedCell();
    }
  });
}

/** The token a debug window's view is given by the daemon over the browser's pipe, never in its address. */
function watchToken(): Promise<string> {
  return new Promise((resolve) => {
    Object.defineProperty(globalThis, "__nimboWatch", {
      configurable: true,
      value: (token: string) => {
        Reflect.deleteProperty(globalThis, "__nimboWatch");
        resolve(token);
      },
    });
  });
}

/** `#cell=<id>` (a diff's Open File at a cell from another page): that cell is selected once the
 * notebook has loaded, and the hash is dropped so a reload keeps the user's own selection. */
function selectLinkedCell(): void {
  const linked = /^#cell=(.+)$/u.exec(location.hash)?.[1];
  if (linked === undefined) return;
  history.replaceState(history.state, "", `${location.pathname}${location.search}`);
  useUiStore().select(decodeURIComponent(linked));
}
