// The JS expression worker's entry in a Web Worker: messages in, the hardened JS server, replies out. Loaded only by URL.
import { createJsWebServer, hardenWebWorker } from "../js/serve-web.ts";
import { listenWeb } from "./listen-web.ts";

const post = self.postMessage.bind(self);
const listen = self.addEventListener.bind(self);
const server = createJsWebServer();
listenWeb({ addEventListener: listen, postMessage: post }, server);
hardenWebWorker(self);
