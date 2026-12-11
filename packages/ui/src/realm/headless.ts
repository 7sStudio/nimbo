// The headless realm's page: runtime-web's Realm with no editor around it, loaded by the daemon's headless browser
// when no tab holds a notebook. The daemon calls __nimboHeadless over the browser's pipe with the token, notebook,
// and one-time key so none is ever in a URL.
import { commandByName, JsnbError } from "@jsnb/core";
import { connectSocket } from "@jsnb/client";
import { Realm, realmRequestMethods } from "@jsnb/runtime-web";

class NotACommand extends JsnbError {
  constructor(method: string) {
    super({ name: "NotACommand", message: `${method} is not a nimbo command` });
  }
}

async function start(token: string, notebook: string, key: string): Promise<string> {
  Reflect.deleteProperty(globalThis, "__nimboHeadless");
  document.title = `${notebook} · client cells`;
  const client = connectSocket({ url: location.origin, token, client: "ui" });
  const transport = {
    call: (method: string, params: unknown) => {
      const command = commandByName(method);
      if (command === undefined) throw new NotACommand(method);
      return client.call(command, command.input.parse(params));
    },
  };
  const realm = new Realm({ notebook, transport, kind: "headless", attachKey: key });
  for (const method of realmRequestMethods)
    client.handle(method, (params) => realm.handle(method, params));
  client.onStatus((status) => {
    if (status === "reconnecting") client.close();
  });
  return realm.attach();
}

Object.defineProperty(globalThis, "__nimboHeadless", { value: start, configurable: true });
