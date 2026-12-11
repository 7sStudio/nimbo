// %% [markdown] id=c_t80001
/*
# Working with agents

Drive this notebook from a terminal with the `nimbo` command, review the edits an agent makes, and let client cells run without a tab.

Everything the page does is also a `nimbo` command and a tool of nimbo's MCP server, so a coding agent works in the same notebook as you, through the same commands. You will read and run cells from a terminal, add and change a cell as an agent would, review those edits, and run a client cell headless. About 10 minutes.

Click **Run All**, then open a terminal in your workspace folder, the folder where you ran `nimbo open`. Keep this page beside it.
*/

// %% [server] id=c_t80002
export const visits = [
  { page: "/", seconds: 12, country: "FR" },
  { page: "/pricing", seconds: 95, country: "DE" },
  { page: "/docs", seconds: 240, country: "FR" },
  { page: "/", seconds: 8, country: "JP" },
  { page: "/docs", seconds: 61, country: "BR" },
];
visits;

// %% [client] id=c_t80003
const box = display.div();
box.innerHTML = `<h3 style="margin: 0; font-family: sans-serif">${visits.length} visits</h3>`;
box.textContent;

// %% [markdown] id=c_t80004
/*
## 1. Read and run from the terminal

Tell the CLI which notebook you mean once, for this terminal:

```sh
export NIMBO_NOTEBOOK=tutorial/08-agents.nimbo.ts
```

(Each command also takes `-n <notebook>`.) Then:

```sh
nimbo ls
nimbo cat <id>
nimbo run <id>
nimbo outputs <id> --query '$[*].page'
```

`nimbo ls` lists the cells: id, type, status, whether stale, who edited it last, and its first line. Use the id of the `visits` cell for the other three: `cat` prints its code, `run` runs it and prints its result, and `outputs` reads its last result, here through a JSONPath query. `--json` on any command prints JSON for scripts and agents.

Watch the page while you run: the run shows here as it happens, as if you had pressed Shift+Enter.
*/

// %% [markdown] id=c_t80005
/*
## 2. Edit as an agent would

Add a cell from the terminal:

```sh
nimbo cell add --agent demo-agent --type server --source 'visits.filter((visit) => visit.seconds > 60).length' --run
```

It appears at the end of the notebook and runs. Its line has a purple bar on the left: `--agent demo-agent` says an agent made the edit, so it counts as an **agent's edit** and waits for your review. Edits over MCP always do; over the CLI, only when an agent is named, with `--agent`, `NIMBO_AGENT`, or by the agent's own shell (Claude Code, Codex and others are recognised). Without one, the CLI is you at a terminal, and your edits need no review.

Now change an existing cell. Use the id of the `visits` cell:

```sh
nimbo cell update --agent demo-agent --cell <id> --source 'export const visits = [{ page: "/", seconds: 30, country: "NL" }];
visits'
```
*/

// %% [markdown] id=c_t80006
/*
## 3. Review the edits

The cell you changed has a purple bar beside the changed line. Its result is still the old one: the agent changed the code but did not run it.

Click the purple bar: a card shows the edit, line by line, who made it and when, with three buttons:

- **Revert** puts back the code the agent replaced.
- **Mark reviewed** keeps the change and removes the mark.
- **Open full diff** shows the whole cell before and after.

The **Agent** view (the robot icon on the left, with a count) lists every edit waiting for review, in every cell; hover one for the same buttons. Revert the change to `visits` from its card, then mark the new cell reviewed from the Agent view.
*/

// %% [markdown] id=c_t80007
/*
## 4. Connect your coding agent

An agent that can run shell commands can use `nimbo` directly. For agents that speak MCP (Claude Code, Claude Desktop, Cursor, VS Code and others), register nimbo's MCP server once:

```sh
nimbo mcp install
```

It adds nimbo to Claude Code and VS Code when it finds them, and prints the entry to paste into the others. The MCP server works on the workspace of the folder the agent runs in. Then ask your agent, in this folder, something like: *"In tutorial/08-agents.nimbo.ts, add a server cell that counts the visits per country, run it and tell me the result."* Its cells appear here as it works, marked for your review.

This step changes your agents' settings, so it is yours to decide; the rest of the lesson does not need it.
*/

// %% [markdown] id=c_t80008
/*
## 5. Client cells without a tab

Client cells run in a browser page. When an agent works alone and no tab holds the notebook, nimbo can run them in a headless Chrome, Chromium or Edge of your own, started on demand with a fresh profile. That is the setting `realm.headless`:

```sh
nimbo config set realm.headless true
```

This writes the setting to the workspace's `.nimbo/settings.json`. Close this tab, then:

```sh
nimbo ls
nimbo run <id of the client cell>
nimbo cell snapshot --cell <id of the client cell>
```

The client cell runs in the headless page, and `cell snapshot` answers the text it drew, between two lines that mark it as the page's content (`--image` gives a PNG of it). Open the notebook again: your tab takes the client cells back from the headless page.

To turn it off again: `nimbo config unset realm.headless`. Without a Chrome, Chromium or Edge on the machine, the run says so.
*/

// %% [markdown] id=c_t80009
/*
## Try it

1. Ask for the cells that failed in a notebook: `nimbo errors`. Make one fail first.
2. With `--json`, pipe `nimbo outputs <id> --json` into `jq` or a script of your own.
3. `nimbo --help` lists every command; `nimbo <command> --help` gives its flags.

You finished the tutorial! Try creating a plain-text `.nimbo.ts` notebook from Home or exploring the example notebooks.
*/
