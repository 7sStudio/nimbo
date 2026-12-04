// The cell editor's commands, as VS Code names and binds them: Toggle Line Comment (Cmd /), Add and Remove Line Comment
// (Cmd K Cmd C, Cmd K Cmd U), Toggle Block Comment (Shift Alt A) and Trigger Suggest (Ctrl Space, Cmd I, Alt Esc). They
// are page commands so their keys live in the binding table with the rest; each acts on the edited cell's editor.
import { hasEditor, runInEditor } from "../store/typed.js";
import { useUiStore } from "../store/ui.js";
import type { Command, EditorAction } from "./command.js";
import { uiCommand } from "./command.js";

export function editorCommands(): readonly Command[] {
  const ui = useUiStore();
  const edited = (): string | undefined =>
    ui.mode === "edit" && ui.selected !== null && hasEditor(ui.selected) ? ui.selected : undefined;
  const acting = (id: string, title: string, action: EditorAction) =>
    uiCommand(
      id,
      title,
      () => {
        const cell = edited();
        return cell === undefined ? undefined : runInEditor(cell, action);
      },
      () => edited() !== undefined,
    );
  return [
    acting("ui.editor.toggleLineComment", "Toggle Line Comment", "toggleLineComment"),
    acting("ui.editor.addLineComment", "Add Line Comment", "addLineComment"),
    acting("ui.editor.removeLineComment", "Remove Line Comment", "removeLineComment"),
    acting("ui.editor.toggleBlockComment", "Toggle Block Comment", "toggleBlockComment"),
    acting("ui.editor.triggerSuggest", "Trigger Suggest", "triggerSuggest"),
  ];
}
