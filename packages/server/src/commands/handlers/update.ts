// The app's own commands: app.about and app.updateCheck.
import { appAbout, appUpdateCheck } from "@jsnb/core";

import type { Bound } from "../bind.js";
import { bind } from "../bind.js";
import type { Services } from "../services.js";

export function updateHandlers({ about, updateCheck }: Services): readonly Bound[] {
  return [bind(appAbout, () => about()), bind(appUpdateCheck, (input) => updateCheck(input))];
}
