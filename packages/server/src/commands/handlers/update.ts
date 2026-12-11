// The app's own command: app.about.
import { appAbout } from "@jsnb/core";

import type { Bound } from "../bind.js";
import { bind } from "../bind.js";
import type { Services } from "../services.js";

export function updateHandlers({ about }: Services): readonly Bound[] {
  return [bind(appAbout, () => about())];
}
