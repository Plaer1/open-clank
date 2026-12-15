# The Orb workspace

Files, Text, Journal, Images, Graph and Wiki share one workbench. A person moving from a note to a graph should only need to learn the controls for the graph.

| Region | Rule |
| --- | --- |
| Window menu | Keep workspace commands in the same place. Resolve document commands against the focused pane. Disable a command when the current selection cannot perform it. |
| Shortcut rail | Keep Explorer first and retain the existing shortcut names. Activating Explorer focuses the most recent Files tab, opens one if needed and reveals the tree. Text opens the file landing page. |
| Navigation | Keep one resizable side slot. Files and Text share the same tree, expansion, selection and scroll position. Journal, Wiki and Graph supply their own navigation in that slot. Align the sidebar header with the tab strip. |
| Tabs and splits | Each pane owns its tabs and active document. Give the focused pane a visible edge as well as a selected-tab state. A split must preserve unsaved buffers. Closing a pane must preserve access to its documents or use the normal unsaved-document prompt. |
| Tools and inspectors | Put short, frequent actions near the document they affect. Files exposes path and view controls. Images gives the canvas space beside its tools and layers. Graph keeps filters and selection details next to the viewport. Use the shared menu for less frequent actions. |
| Status | Show useful state for the active document, such as its location or save state. Keep errors legible in light and dark themes. |
| Narrow windows | Let navigation become a drawer. Keep tab selection, pane focus and essential actions reachable. Confine scrolling to the region that owns the content. |

## Input and rendering

Text editing uses Comic Clank Mono. Prose and controls use the selected interface font. Derive rail, divider, selection and focus colors from the active theme. Use labels and focus outlines alongside color. An icon-only command needs an accessible name and a visible hint.

Use the text engine’s selection model for multiple carets so one edit, undo or redo applies to the complete selection. Keep native text input, composition, scrolling and clipboard behavior. Suspend hidden renderers while preserving document buffers. Both visible sides of a split remain interactive.

Use measured first frame and edit latency when changing renderers. Exercise a large file, two visible panes and switching away from an unsaved document. Graph can select its experimental renderer independently of Text.

## Working in two panes

Open **Split** beside the tabs. Choose **Split right** for side-by-side work or **Split below** for a vertical comparison. Each pane can show a different document or view. **Focus pane** switches the command target. Use **Close tab group** to remove a pane. Graph and Wiki keep their existing view and open a Text landing beside it.

## Editing several places

Alt-click to place another caret. Ctrl-click on Linux or Windows and Cmd-click on macOS also select multiple positions. Use Ctrl+D or Cmd+D to select the current word and add its next occurrence. Typing replaces all selected ranges in one edit. Undo restores them together.
