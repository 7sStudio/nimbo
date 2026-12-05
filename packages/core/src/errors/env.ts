// The env errors: a name with no value, a non-public name read in a client cell, a live key held back.
import { JsnbError } from "./jsnbError.js";

type Name = { readonly name: string };
type Cause = { readonly cause?: unknown };

const envNotSetMessage = ({ name }: Name): string =>
  `env.${name} is not set. Add it to .env or run: nimbo secrets set ${name}`;

/** `env.X` read in either realm when the workspace `.env` has no `X`. */
export class EnvNotSet extends JsnbError {
  declare readonly data: Name;
  constructor(data: Name, options: Cause = {}) {
    super({ name: "EnvNotSet", message: envNotSetMessage(data), data, ...options });
  }
}

type NotPublic = Name & { readonly publicNames?: readonly string[] };

const envNotPublicMessage = ({ name, publicNames }: NotPublic): string =>
  `env.${name} is not visible in client cells: only ${(publicNames ?? ["PUBLIC_*", "*_PUBLISHABLE_KEY"]).join(" and ")} ` +
  "names reach the browser (secrets.publicNames). Read it in a server cell and export a function that uses it.";

/** `env.X` read in a client cell when `X` matches none of the public names. */
export class EnvNotPublic extends JsnbError {
  declare readonly data: NotPublic;
  constructor(data: NotPublic, options: Cause = {}) {
    super({ name: "EnvNotPublic", message: envNotPublicMessage(data), data, ...options });
  }
}

const liveKeyHeldBackMessage = ({ name }: Name): string =>
  `env.${name} is a live key, which nimbo holds back. ` +
  "Turn on secrets.allowLiveKeys in your user settings to pass live keys.";

/** `env.X` read when `X` is live (a live key prefix, or its live flag) and secrets.allowLiveKeys is off. */
export class LiveKeyHeldBack extends JsnbError {
  declare readonly data: Name;
  constructor(data: Name, options: Cause = {}) {
    super({ name: "LiveKeyHeldBack", message: liveKeyHeldBackMessage(data), data, ...options });
  }
}
