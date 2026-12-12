// What the command handlers act on (validate, act on the session, emit): the workspace and its
// notebooks, the event stream, and the daemon's own stop.
import type { About, UpdateCheck } from "@jsnb/core";

import type { AgentService } from "../agent/service.js";
import type { EventBus } from "../events/bus.js";
import type { AgentView } from "../notebook/secrets/agentView.js";
import type { TutorialProgress } from "../notebook/workspace/examples.js";
import type { FolderService } from "../notebook/workspace/folders.js";
import type { Workspace } from "../notebook/workspace/workspace.js";

export type Services = {
  readonly workspace: Workspace;
  readonly bus: EventBus;
  /** Open folder: the listing, the recent folders and workspace.open. */
  readonly folders: FolderService;
  /** How far the workspace went in the tutorial's lessons (examples.list). */
  readonly tutorial: TutorialProgress;
  /** Stops the daemon after the current answer (workspace.stop). */
  readonly requestStop: () => void;
  /** app.about. */
  readonly about: () => Promise<About>;
  /** app.updateCheck. */
  readonly updateCheck: (input?: { readonly force?: boolean | undefined }) => Promise<UpdateCheck>;
  /** Live in-UI agent runner (local CLI + HTTP drivers). */
  readonly agent: AgentService;
  /** What a connection that is not the page reads of the events (the answers pass it in the dispatcher). */
  readonly agentView?: AgentView;
};
