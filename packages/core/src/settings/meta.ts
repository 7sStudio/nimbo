// Each settings key's title and description: for the Settings page, the CLI and the JSON Schema, beside
// the schema of schema.ts.
import type { SettingMeta, SettingsKey } from "./keys.js";

const stable = (title: string, description: string): SettingMeta => ({ title, description });
const userOnly = (title: string, description: string): SettingMeta => ({
  title,
  description,
  scope: "user",
});

/** Title and description per key, for the settings panel, the CLI and the JSON Schema. */
export const settingsMeta: Readonly<Record<SettingsKey, SettingMeta>> = {
  "bridge.rpcTimeoutMs": stable(
    "Bridge call timeout",
    "How long a client cell waits for a server function, in milliseconds.",
  ),
  "bridge.maxBytesPerValue": stable(
    "Bridge byte limit",
    "The largest binary value (Uint8Array, Buffer, any typed array, ArrayBuffer, DataView) that crosses the bridge whole, in either direction.",
  ),
  "execution.autoRunDependents": stable(
    "Auto-run dependents",
    "After a cell runs well, run its stale dependents in order; cells marked manual and their dependents wait.",
  ),
  "files.autoSave": stable(
    "Auto save",
    "afterDelay saves once typing pauses, onFocusChange when the page loses focus, interval every few minutes, off only on Save.",
  ),
  "files.autoSaveDelay": stable(
    "Auto save delay",
    "afterDelay: the pause after the last change before a save, in milliseconds.",
  ),
  "files.autoSaveMaxWait": stable(
    "Auto save max wait",
    "afterDelay: the longest changes wait while editing goes on, in milliseconds.",
  ),
  "files.autoSaveInterval": stable(
    "Auto save interval",
    "interval: the time between saves, in milliseconds.",
  ),
  "files.mergeExternalChanges": stable(
    "Merge external changes",
    "Merge edits made to an open notebook's file outside nimbo (an editor, git) into the page; off shows Changed on disk at the next save.",
  ),
  "history.enabled": userOnly(
    "Local history",
    "Keep earlier versions of each notebook on this machine, to look back at and bring back; off keeps no new ones.",
  ),
  "history.keepDays": userOnly("Days to keep", "How long a version stays in local history."),
  "history.maxMegabytes": userOnly(
    "Size limit (MB)",
    "How large a workspace's history may grow; the oldest versions go first.",
  ),
  "kernel.nodePath": stable(
    "Node path",
    "The Node binary that runs kernels; null means the Node that runs the daemon.",
  ),
  "kernel.restartOnDeath": stable(
    "Restart kernel on death",
    "When the kernel dies on its own, start a new one and run again the server cells that had run well, in order; the cell whose run it cut and the cells that depend on it are left. At most 3 times a minute.",
  ),
  "packages.manager": stable(
    "Package manager",
    "auto detects from the lockfile, else pnpm, npm, yarn or bun.",
  ),
  "packages.searchRegistry": stable(
    "Search registry",
    "The npm registry the package search asks, such as https://registry.npmjs.org; null asks the one installs use (npm_config_registry, .npmrc). Credentials go only where .npmrc holds them.",
  ),
  "realm.headless": stable(
    "Headless client realm",
    "With no tab holding a notebook, run its client cells in a headless Chrome, Chromium or Edge of this machine, started when a client run or a snapshot needs it; a tab that opens takes over.",
  ),
  "realm.headlessBrowser": stable(
    "Headless browser",
    "The Chrome, Chromium or Edge executable the headless realm runs; null finds one (CHROME_PATH, then the usual install places).",
  ),
  "realm.headlessIdleMs": stable(
    "Headless idle time",
    "The headless page closes after this long with no run, snapshot, bridge call or event, in milliseconds.",
  ),
  "realm.headlessSandbox": stable(
    "Headless sandbox",
    "Run the headless browser in its sandbox. Off only where Chrome cannot start sandboxed (some containers): client cells then run without the browser's sandbox.",
  ),
  "realm.rerunOnReload": stable(
    "Re-run client cells on reload",
    "A tab that loads afresh (a reload, a takeover) runs again, in their first order, the client cells the notebook's page had run, so their DOM and listeners come back; cells edited since, failed, or depending on one are left.",
  ),
  "outputs.maxValueBytes": stable(
    "Value output limit",
    "Bytes of a value output that reach the page or an API caller before truncation.",
  ),
  "outputs.maxStreamBytes": stable(
    "Stream output limit",
    "Bytes of stdout and stderr kept per execution before truncation.",
  ),
  "outputs.maxHeightPx": stable(
    "Output height",
    "Height cap of an output in the page, in pixels; inner scroll beyond it.",
  ),
  "outputs.defaultView": stable(
    "Default output view",
    "auto, tree, grid or raw; auto follows the detection rules of the viewer.",
  ),
  "outputs.expandDepth": stable("Expanded tree depth", "Tree levels expanded by default."),
  "outputs.retainFullValue": stable(
    "Retain full values",
    "Keep each cell's last full value in the daemon for paging, queries and downloads.",
  ),
  "outputs.retainMaxBytes": stable(
    "Retained bytes per notebook",
    "Bytes of full values retained per notebook; the oldest are dropped first.",
  ),
  "outputs.save": stable(
    "Save outputs",
    "Keep each cell's last run for the next time the notebook opens. A .nimbo.ts keeps them beside it in .nimbo/state (never in the file) unless this is never; a .jsnb keeps them in the file: auto when it has them, always, or never.",
  ),
  "query.timeoutMs": stable(
    "Query timeout",
    "Wall-clock limit for one query (Filter, JSONPath), in milliseconds.",
  ),
  "cells.titleFromFirstLine": stable(
    "Title from first line",
    "A cell with no title of its own is named by its first line, comment marks removed.",
  ),
  "outline.showAllCells": stable(
    "Show all cells",
    "The Explorer's outline lists every cell; off, the headings and the cells with a title, a run going, an error or an agent edit.",
  ),
  "editor.fontSize": stable("Editor font size", "Font size of the cell editors, in pixels."),
  "editor.tabSize": stable("Editor tab size", "Spaces per indentation level."),
  "editor.wordWrap": stable(
    "Word wrap",
    "Long lines wrap in the editor instead of scrolling sideways.",
  ),
  "editor.intellisense": stable(
    "IntelliSense",
    "Completions, hover, signature help, go to definition and rename from the TypeScript service.",
  ),
  "editor.quickSuggestions": stable(
    "Quick suggestions",
    "The completion list opens while typing a name.",
  ),
  "editor.suggestOnTriggerCharacters": stable(
    "Suggest on trigger characters",
    "The completion list opens after a dot, a quote or a slash.",
  ),
  "editor.diagnostics": stable(
    "Diagnostics",
    "Type errors and unknown names underlined as you type and listed in Problems.",
  ),
  "editor.lineValues": stable(
    "Line values",
    "After a cell runs, each line that declares or assigns names shows their values at its end, in the cell that last set them.",
  ),
  "editor.formatOnRun": stable(
    "Auto-prettify on run",
    "Format code cells automatically before running them, using editor.tabSize.",
  ),
  "editor.syntaxTheme": stable(
    "Syntax theme",
    "Code colours, in light and dark: vscode (VS Code's Light+ and Dark+), github, cursor, jetbrains, one, catppuccin, tokyo-night or nimbo.",
  ),
  "ui.theme": stable("Theme", "system, light or dark."),
  "tutorial.showOnHome": stable(
    "Show on Home",
    "The tutorial on Home: its lessons in an empty workspace, the Tutorial view in the activity bar and the row that continues it above the notebooks. Help > Tutorial shows it again.",
  ),
  "diffEditor.renderSideBySide": stable(
    "Side by side diff",
    "Diffs show the old and the new side by side; off shows them inline.",
  ),
  "notebookDiff.showEntireNotebook": stable(
    "Show entire notebook",
    "A notebook diff draws every cell, not only the changed ones and the cells around them.",
  ),
  "notebookDiff.rawMarkdown": stable(
    "Raw Markdown",
    "Markdown cells diff as source instead of rendered.",
  ),
  "notebookDiff.contextCells": stable(
    "Cells around changes",
    "Unchanged cells shown above and below each changed cell; 0 shows the changed cells alone.",
  ),
  "notebookDiff.showMetadata": stable(
    "Metadata changes",
    "A notebook diff lists changes to cell metadata (collapsed, last edit) and to the file's header.",
  ),
  "notebookDiff.hideOutputs": stable(
    "Hide outputs",
    "A notebook diff leaves out the changes to the cells' saved runs (the file's outputs).",
  ),
  "secrets.showInOutputs": userOnly(
    "Show in outputs",
    "Cell outputs, values, errors, the Inspector and bridge results show .env secrets as they are; off shows ***.",
  ),
  "secrets.redactFiles": userOnly(
    "Redact files",
    "Saved outputs, HTML exports, snapshots and value downloads hold *** in place of a secret, whatever outputs show.",
  ),
  "secrets.redactForAgents": userOnly(
    "Redact for agents",
    "What the CLI and MCP return holds *** in place of a secret, whatever the page shows.",
  ),
  "secrets.redactLogs": userOnly(
    "Redact logs",
    "The kernel and daemon logs, package-manager output and debugger values hold *** in place of a secret.",
  ),
  "secrets.allowLiveKeys": userOnly(
    "Allow live keys",
    "Pass values starting sk_live_ or rk_live_ to the kernel and client cells; off holds them back and names them once per kernel start.",
  ),
  "secrets.matchKeyPrefixes": userOnly(
    "Match key prefixes",
    "Redact sk_live_, sk_test_, rk_ and whsec_ tokens wherever they appear, and keep values holding one from client cells.",
  ),
  "secrets.minLength": userOnly(
    "Minimum length",
    "The shortest .env value treated as a secret; shorter ones (ports, flags) stay visible.",
  ),
  "secrets.publicNames": userOnly(
    "Public names",
    ".env names client cells may read and redaction leaves alone; * matches any run of characters.",
  ),
  "secrets.patterns": userOnly(
    "Extra patterns",
    "Regular expressions whose matches are redacted too.",
  ),
  "agent.provider": stable(
    "Agent provider",
    "Default local agent CLI or HTTP endpoint for this workspace or globally ('auto' picks the first available).",
  ),
  "agent.model": stable(
    "Agent default model",
    "Optional model identifier passed to the selected agent provider (e.g. claude-sonnet-4-6, gemini-2.5-pro); null uses the provider's default.",
  ),
  "agent.onProviderSwitch": stable(
    "On agent provider switch",
    "What happens when switching to another provider mid-notebook: 'carryContext' starts a fresh session with prior conversation summary; 'new' starts a blank conversation.",
  ),
  "agent.access": userOnly(
    "Agent access",
    "How far the in-UI agent may go: 'notebook' uses the notebook's tools; 'workspace' also reads and edits the workspace's files; 'full' does anything without asking, in Ask and Plan too.",
  ),
  "agent.http.baseUrl": userOnly(
    "Agent HTTP base URL",
    "Base URL of an OpenAI-compatible (LiteLLM, Ollama, corporate gateway) or Anthropic HTTP endpoint for the in-UI agent.",
  ),
  "agent.http.model": userOnly(
    "Agent HTTP model",
    "Model identifier sent to the configured HTTP agent endpoint.",
  ),
  "agent.http.format": userOnly(
    "Agent HTTP format",
    "API wire format of the configured HTTP endpoint: 'openai' (/chat/completions) or 'anthropic' (/v1/messages).",
  ),
  "agent.http.apiKeyEnv": userOnly(
    "Agent HTTP API key env var",
    "Environment variable name holding the bearer/API key for the HTTP endpoint (never stored in settings).",
  ),
  "updates.mode": userOnly(
    "Update checks",
    "Check GitHub Releases for newer versions of nimbo: 'auto' checks in the background at most once every 6 hours and shows a subtle notice when an update is available, 'manual' checks only when you click Check for Updates, and 'off' disables checks.",
  ),
};
