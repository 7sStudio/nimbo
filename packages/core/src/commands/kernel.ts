// The kernel commands (the server realm).
import { z } from "zod";

import { Binding, Route } from "../model/binding.js";
import { CellId, NotebookRef } from "../model/ids.js";
import { kernelStatusShape } from "../model/notebook.js";
import { defineCommand } from "./define.js";

export const kernelStatus = defineCommand({
  name: "kernel.status",
  description: "Show the kernel's state, pid, start time and running cell. Also its inspector URL.",
  input: z.object({ notebook: NotebookRef }),
  output: z.object(kernelStatusShape),
});

export const kernelInterrupt = defineCommand({
  name: "kernel.interrupt",
  description:
    "Stop whatever the kernel is running and clear its queue. Through the inspector, a synchronous loop included.",
  input: z.object({ notebook: NotebookRef }),
  output: z.object({ interrupted: CellId.nullable() }),
  tags: { mutating: true },
});

export const kernelRestart = defineCommand({
  name: "kernel.restart",
  description:
    "Kill and restart the kernel. Server cells become idle and the bridge layer is cleared. With all, also restart the realm.",
  input: z.object({ notebook: NotebookRef, all: z.boolean().default(false) }),
  output: z.object({}),
  tags: { destructive: true },
});

export const kernelLog = defineCommand({
  name: "kernel.log",
  description:
    "Read the end of the kernel's log file. Its path (.nimbo/logs/kernel-<notebook>.log) and its last lines.",
  input: z.object({ notebook: NotebookRef, lines: z.number().int().min(1).max(2000).default(200) }),
  output: z.object({ path: z.string(), lines: z.array(z.string()), truncated: z.boolean() }),
});

export const kernelScope = defineCommand({
  name: "kernel.scope",
  description:
    "List what the kernel or the page defines, with previews. What is defined now, with a short preview per binding: the server realm unless realm says client.",
  input: z.object({ notebook: NotebookRef, realm: z.enum(["server", "client"]).default("server") }),
  output: z.object({ bindings: z.array(Binding) }),
});

export const kernelRoutes = defineCommand({
  name: "kernel.routes",
  description:
    "List the routes the kernel serves, with their hit counts. Each with the cell that registered it, its URL and a hit count.",
  input: z.object({ notebook: NotebookRef }),
  output: z.object({ routes: z.array(Route) }),
});
