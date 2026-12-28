// An app's view of the built package, checked at the end of `pnpm package`. It imports by
// package name, so it sees `dist/` and `package.json#exports` and nothing of `src/`.
import type { ContextMenuAction, EditorProps, SlashCommandAction } from "@ja/editor";

export const slashCommand: SlashCommandAction = {
  id: "bold",
  label: "Bold",
  run: ({ editor }) =>
    editor
      .chain()
      .focus()
      .toggleBold()
      .toggleHeading({ level: 2 })
      .toggleBulletList()
      .toggleTaskList()
      .setTextAlign("center")
      .setColor("#000000")
      .toggleHighlight()
      .insertTable()
      .setImage({ src: "/uploads/a.png" })
      .run(),
};

export const action: ContextMenuAction = {
  id: "export",
  label: "Export",
  menu: "text",
  run: ({ editor }) => {
    editor.getMarkdown();
  },
};

export const props: EditorProps = {
  "data-testid": "body",
  onfocus: (editor) => editor.focus(),
  onblur: (editor) => editor.getValue(),
  autofocus: true,
  labels: { commands: { table: { label: "Tabelle" } }, messages: { uploadFailed: "Fehler." } },
};
