// The app's own commands: app.about, and update.status, check, install and restart, whose restart answers first and
// then stops the daemon to start it again on the new version.
import { appAbout, updateCheck, updateInstall, updateRestart, updateStatus } from "@jsnb/core";

import type { Bound } from "../bind.js";
import { bind } from "../bind.js";
import type { Services } from "../services.js";

export function updateHandlers({ updates, about, requestRestart }: Services): readonly Bound[] {
  return [
    bind(appAbout, () => about()),
    bind(updateStatus, () => Promise.resolve(updates.status())),
    bind(updateCheck, () => updates.check()),
    bind(updateInstall, () => updates.install()),
    bind(updateRestart, async ({ force }, context) => {
      const plan = await updates.planRestart(force);
      context.afterAnswer(() => {
        requestRestart(plan);
      });
      return { version: plan.version };
    }),
  ];
}
