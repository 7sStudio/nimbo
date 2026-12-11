// The app's own command: what runs (app.about).
import { z } from "zod";

import { About } from "../model/update.js";
import { defineCommand } from "./define.js";

export const appAbout = defineCommand({
  name: "app.about",
  description:
    "Show which nimbo runs and on what. Reports version, commit, API version, Node versions of the daemon and kernels, platform and OS. Read-only.",
  input: z.object({}),
  output: About,
});
