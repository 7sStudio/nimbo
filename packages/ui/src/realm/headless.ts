// The headless realm's page: runtime-web's Realm with no editor around it, loaded by the daemon's headless browser
// when no tab holds a notebook. The daemon calls __nimboHeadless over the browser's pipe with the token, notebook,
// and one-time key so none is ever in a URL.
import { commandByName, dependentsOf, JsnbError, notebookGraph } from "@jsnb/core";
import { connectSocket } from "@jsnb/client";
import { Realm, realmRequestMethods } from "@jsnb/runtime-web";

import { createControlScheduler } from "./controlScheduler.js";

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
  const controls = createControlScheduler(async (changedCells) => {
    const graph = await client.call(notebookGraph, { notebook });
    const graphCells = graph.cells.map((each) => ({
      id: each.id,
      type: "client" as const,
      defines: each.defines,
      uses: each.uses,
      exports: each.exports,
      dependsOn: each.dependsOn,
    }));
    const targets = new Set<string>();
    for (const cell of changedCells) {
      for (const id of dependentsOf({ cells: graphCells }, cell)) {
        if (!changedCells.has(id)) targets.add(id);
      }
    }
    const dependents = graph.cells.filter((c) => targets.has(c.id)).map((c) => c.id);
    if (dependents.length === 0) return;
    await transport.call("notebook.run", { notebook, select: { cells: dependents }, wait: false });
  });
  const realm = new Realm({
    notebook,
    transport,
    kind: "headless",
    attachKey: key,
    onControlChange: controls.schedule,
  });
  for (const method of realmRequestMethods) {
    client.handle(method, (params) => {
      if (method === "realm.reset") controls.clearAll();
      if (method === "realm.dispose" && "cell" in params && typeof params.cell === "string") {
        controls.clearCell(params.cell);
      }
      return realm.handle(method, params);
    });
  }
  client.onStatus((status) => {
    if (status === "reconnecting") {
      controls.dispose();
      client.close();
    }
  });
  return realm.attach();
}

Object.defineProperty(globalThis, "__nimboHeadless", { value: start, configurable: true });
