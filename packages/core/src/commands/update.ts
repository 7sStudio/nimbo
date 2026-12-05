// The app's own commands: what runs (app.about) and its updates (update.*), as VS Code's Help > About and Check for
// Updates, Download Update and Restart to Update.
import { z } from "zod";

import { About, UpdateStatus } from "../model/update.js";
import { defineCommand } from "./define.js";

export const appAbout = defineCommand({
  name: "app.about",
  description:
    "Show which nimbo runs, on what, and where it was installed. Its version, commit and release date, the API version, the Node versions of the daemon and of the kernels, the platform, how and where it was installed, and the licence files it ships. Read-only.",
  input: z.object({}),
  output: About,
});

export const updateStatus = defineCommand({
  name: "update.status",
  description:
    "Show where the app's update stands. The running version, the update.mode setting, the state (idle, checking, available, downloading with bytes, installing, ready to restart, restarting, failed with its reason, or not applicable with the command that updates this install), when the releases were last read, and the other workspaces still on an older version. Read-only.",
  input: z.object({}),
  output: UpdateStatus,
});

export const updateCheck = defineCommand({
  name: "update.check",
  description:
    "Check for a newer nimbo release now. Reads the releases' manifest (nothing about you, the workspace or a notebook is sent) and answers the update status; a check that fails says why. With update.mode at auto, a newer release is then downloaded and installed in the background.",
  input: z.object({}),
  output: UpdateStatus,
  tags: { idempotent: true },
});

export const updateInstall = defineCommand({
  name: "update.install",
  description:
    "Download and install the newer nimbo release beside the running version. Checks first when none is known; the download is checked against the manifest's SHA-256 before anything is unpacked, progress arrives as update.state events, and the answer is the status once it is ready to restart. The command on PATH points at the new version; daemons keep theirs until they restart.",
  input: z.object({}),
  output: UpdateStatus,
  tags: { mutating: true, streaming: true, idempotent: true },
});

export const updateRestart = defineCommand({
  name: "update.restart",
  description:
    "Restart this workspace's daemon on the installed update. Notebooks are saved, kernels and browsers stop, and the daemon starts again from the new version on the same port with the same token, so open pages reconnect and load the new UI; if the new version does not start, the old one starts again and the status says why. Refused with RunsInProgress while cells run, unless force.",
  input: z.object({ force: z.boolean().default(false) }),
  output: z.object({ version: z.string() }),
  tags: { destructive: true },
});
