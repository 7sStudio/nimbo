// The JS expression worker's entry in Node: worker_threads messages in, the node:vm JS server, replies out. Loaded only by URL.
import { parentPort } from "node:worker_threads";

import { createJsNodeServer } from "../js/serve-node.ts";
import { listenNode } from "./listen-node.ts";

listenNode(parentPort, createJsNodeServer());
