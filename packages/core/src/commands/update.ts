// The app's own commands: what runs (app.about) and whether a newer release is available (app.updateCheck).
import { z } from "zod";

import { About, UpdateCheck } from "../model/update.js";
import { defineCommand } from "./define.js";

export const appAbout = defineCommand({
  name: "app.about",
  description:
    "Show which nimbo runs and on what. Reports version, commit, API version, Node versions of the daemon and kernels, platform and OS. Read-only.",
  input: z.object({}),
  output: About,
});

export const appUpdateCheck = defineCommand({
  name: "app.updateCheck",
  description:
    "Check whether a newer release of nimbo is available. Queries GitHub Releases with a 6-hour cache unless force is true, and respects updates.mode for background checks. Read-only.",
  input: z.object({
    force: z.boolean().optional(),
  }),
  output: UpdateCheck,
});
