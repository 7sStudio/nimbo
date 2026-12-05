// The realm commands (the client realm, the notebook page).
import { z } from "zod";

import { realmReportShape } from "../model/bridge.js";
import { NotebookRef } from "../model/ids.js";
import { realmStatusShape } from "../model/notebook.js";
import { defineCommand } from "./define.js";

export const realmStatus = defineCommand({
  name: "realm.status",
  description:
    "Show whether a page is attached, of which kind, and since when. The kind is tab, headless (the daemon's headless page) or window (a debug window, debug.watch).",
  input: z.object({ notebook: NotebookRef }),
  output: z.object(realmStatusShape),
});

export const realmRestart = defineCommand({
  name: "realm.restart",
  description: "Reset the client scope and clear every client cell's output. The page stays.",
  input: z.object({ notebook: NotebookRef }),
  output: z.object({}),
  tags: { destructive: true },
});

export const realmAttach = defineCommand({
  name: "realm.attach",
  description:
    "Attach a page as the notebook's client realm. Called by the page over its WebSocket. The first attach wins; later tabs are view-only until one takes over (takeover), which detaches the first and tells it with realm.reset { takenOver }; a tab takes the realm from the headless page at once, never from a debug window (debug.watch) without takeover. kind headless needs key, the one-time key the daemon gave its own page (the headless page, or a debug window's realm page, which takes the realm from whichever page holds it). fresh says the page holds no client run (it loaded afresh): with realm.rerunOnReload on, a fresh attach of a tab or a debug window runs again the client cells the notebook's page had run.",
  input: z.object({
    notebook: NotebookRef,
    kind: z.enum(["tab", "headless"]),
    takeover: z.boolean().default(false),
    fresh: z.boolean().default(false),
    key: z.string().max(200).optional(),
  }),
  output: z.object({ realmId: z.string() }),
  tags: { internal: true },
});

export const realmDetach = defineCommand({
  name: "realm.detach",
  description: "Detach a realm. Also implied by its socket closing.",
  input: z.object({ realmId: z.string() }),
  output: z.object({}),
  tags: { internal: true },
});

export const realmReport = defineCommand({
  name: "realm.report",
  description:
    "Report a client cell's outputs, final status and defined names. The page streams them as they come.",
  input: z.object(realmReportShape),
  output: z.object({}),
  tags: { internal: true },
});
