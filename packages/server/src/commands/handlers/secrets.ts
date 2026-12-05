// The secrets commands: names and flags, never a value; one secret written, flagged, accepted or removed.
import { secretsAccept, secretsFlag, secretsList, secretsRemove, secretsSet } from "@jsnb/core";

import type { Bound } from "../bind.js";
import { bind } from "../bind.js";
import type { Services } from "../services.js";

export function secretsHandlers({ workspace }: Services): readonly Bound[] {
  const { secrets } = workspace;
  return [
    bind(secretsList, async () => {
      const { secrets: listed, warnings } = await secrets.list();
      return { secrets: [...listed], warnings: [...warnings] };
    }),
    bind(secretsSet, async ({ name, value, ...flags }) => ({
      secret: await secrets.set(name, value, flags),
    })),
    bind(secretsFlag, async ({ name, ...flags }) => ({ secret: await secrets.flag(name, flags) })),
    bind(secretsAccept, async ({ name }) => {
      const { accepted, secret } = await secrets.accept(name);
      return { accepted: [...accepted], secret };
    }),
    bind(secretsRemove, async ({ name }) => {
      await secrets.remove(name);
      return {};
    }),
  ];
}
