// The Tiptap extension sets of the editor, the importers and the exporters: one base in
// `baseExtensions()`, and what each adds.
//
// **Never import a RUNTIME value from `@tiptap/*` statically here.** `index.ts` exports these
// factories, so it would load all of Tiptap with every page, before the skeleton shows. Use
// `loadCore()` or an `import()`. `surface.dom.test.ts` checks it.

import type { Extensions } from "@tiptap/core";
import type { EditorState, Plugin } from "@tiptap/pm/state";
import { withGatedCodeLanguage } from "./code-block-language.js";
import type { LabelsContext } from "./labels-context.js";
import { withSafeMarkdown } from "./markdown-code.js";
import {
  keepExtraCells,
  keepImageLinks,
  markdownReaders,
  readListIndents,
} from "./markdown-text.js";
import {
  inertRefusedLinks,
  safeImage,
  safeTable,
  safeTableCell,
  type CoreMergeAttributes,
} from "./safe-nodes.js";
import type { PickImage } from "./slash-command.svelte.js";
import { withTableRepair } from "./table-repair.js";
import { stylingExtensions } from "./text-styling.js";
import type { EditorProps } from "./types.js";

type AnyExtension = Extensions[number];

function loadCore() {
  return import("@tiptap/core");
}

type CoreExtension = Awaited<ReturnType<typeof loadCore>>["Extension"];

/**
 * What every surface shares. StarterKit's Link and CodeBlock are off, because ours replace them. So
 * is TrailingNode: it adds a paragraph on the first click, and the host would see an unsaved
 * change.
 */
function baseExtensions(
  parts: {
    StarterKit: {
      configure: (opts: { link?: false; codeBlock?: false; trailingNode?: false }) => AnyExtension;
    };
    SafeLink: AnyExtension;
    Image: AnyExtension;
    Table: AnyExtension;
    TableCell: AnyExtension;
    TableHeader: AnyExtension;
    TableRow: AnyExtension;
    /** ProseMirror's, for the table repair. */
    pmState: { EditorState: typeof EditorState; Plugin: typeof Plugin };
    TaskList: AnyExtension;
    TaskItem: { configure: (opts: { nested: boolean }) => AnyExtension };
  },
  /** Stands in for StarterKit's own, which is off: the highlighting one, or the server's plain one. */
  codeBlock: AnyExtension,
  mergeAttributes: CoreMergeAttributes,
): Extensions {
  return [
    parts.StarterKit.configure({
      link: false,
      // Never `undefined`, which would KEEP StarterKit's own: it writes the stored language into a
      // class without a check.
      codeBlock: false,
      trailingNode: false,
    }),
    parts.SafeLink,
    safeImage(parts.Image, mergeAttributes),
    codeBlock,
    withTableRepair(safeTable(keepExtraCells(parts.Table)), parts.pmState),
    safeTableCell(parts.TableCell, "td", mergeAttributes),
    safeTableCell(parts.TableHeader, "th", mergeAttributes),
    parts.TableRow,
    parts.TaskList,
    parts.TaskItem.configure({ nested: true }),
  ];
}

/** What both sets load. */
async function loadSharedParts() {
  const [
    { StarterKit },
    { SafeLink },
    { Image },
    { Table, TableCell, TableHeader, TableRow },
    { TaskList },
    { TaskItem },
    { TextAlign },
    { TextStyle },
    { Color },
    { Highlight },
    pmState,
    core,
  ] = await Promise.all([
    import("@tiptap/starter-kit"),
    import("./safe-link.js"),
    import("@tiptap/extension-image"),
    import("@tiptap/extension-table"),
    import("@tiptap/extension-task-list"),
    import("@tiptap/extension-task-item"),
    import("@tiptap/extension-text-align"),
    import("@tiptap/extension-text-style"),
    import("@tiptap/extension-color"),
    import("@tiptap/extension-highlight"),
    import("@tiptap/pm/state"),
    loadCore(),
  ]);
  return {
    core,
    /** JSON-only text styling: Markdown has no form for it. */
    styling: stylingExtensions({ TextStyle, Color, Highlight, TextAlign }, core.getStyleProperty),
    pmState,
    StarterKit,
    SafeLink,
    Image,
    Table,
    TableCell,
    TableHeader,
    TableRow,
    TaskList,
    TaskItem,
  };
}

/**
 * The toolbar's two shortcuts that tiptap does not bind. Without them its buttons would promise a key
 * that does nothing.
 */
const editorKeymap = (Extension: CoreExtension): AnyExtension =>
  Extension.create({
    name: "edEditorKeymap",
    addKeyboardShortcuts() {
      return {
        "Mod-Alt--": () => this.editor.commands.setHorizontalRule(),
        "Mod-Shift-9": () => this.editor.commands.toggleTaskList(),
      };
    },
  });

/** Options for the client extension factory. */
type ClientExtensionOpts = {
  /** Include the / slash palette. It opens on an editable document only. */
  withSlash?: boolean;
  /** The host's wording for the two empty-document hints, read at render. */
  getHints?: () => { placeholder?: string; emptyDocument?: string };
  /** The host's own slash commands, read on every keystroke of the query. */
  getSlashCommands?: () => EditorProps["slashCommands"];
  /** The host's `labels` for the slash menu and the code block, drawn outside Svelte's tree. */
  getLabelsContext?: () => LabelsContext;
  /** One of them failed. */
  onSlashCommandFailed?: () => void;
  /** Whether the palette offers Image, read with the commands. */
  canUploadImage?: () => boolean;
  /** The upload store's picker, for that row, and whether an attempt is under way. */
  pickImage?: PickImage;
  isUploading?: () => boolean;
};

export async function createClientExtensions(opts: ClientExtensionOpts = {}): Promise<Extensions> {
  const { withSlash = false } = opts;
  const [
    { core, styling, ...shared },
    { Markdown },
    { Placeholder },
    { FindAndReplace },
    codeBlockMod,
    slashMod,
  ] = await Promise.all([
    loadSharedParts(),
    import("@tiptap/markdown"),
    import("@tiptap/extension-placeholder"),
    import("@tiptap/extension-find-and-replace"),
    // Always: a block can be typed into any document, and Tab indentation and the language
    // menu come with this.
    import("./code-block-highlight.js"),
    withSlash ? import("./slash-command.svelte.js") : Promise.resolve(null),
  ]);

  // The less common grammars load in the background, so a slow network does not hold the editor
  // back. See code-grammars.ts.
  const extensions: Extensions = [
    ...baseExtensions(
      shared,
      codeBlockMod.CodeBlockHighlight.configure({ getLabelsContext: opts.getLabelsContext }),
      core.mergeAttributes,
    ),
    // Markdown stays registered for `getMarkdown()` only — the form's
    // markdown tab is a read-only source view, see frontend-conventions.
    withSafeMarkdown(Markdown, core.Mark),
    editorKeymap(core.Extension),
    // Slash hint only where the palette works: a locked empty doc must not
    // advertise a command that does nothing.
    Placeholder.configure({
      placeholder: ({ editor }) => {
        const hints = opts.getHints?.();
        if (!editor.isEditable) return hints?.emptyDocument || "Empty document";
        return hints?.placeholder ?? (withSlash ? "Type '/' for commands…" : "Empty document");
      },
      showOnlyWhenEditable: false,
    }),
    // TextStyle must be registered or Color's setColor throws.
    ...styling,
    FindAndReplace.configure({ searchDebounceMs: 0, injectCSS: false }),
  ];

  if (slashMod) {
    extensions.push(
      slashMod.SlashCommand.configure({
        getHostCommands: opts.getSlashCommands,
        getLabelsContext: opts.getLabelsContext,
        onHostCommandFailed: opts.onSlashCommandFailed,
        canUploadImage: opts.canUploadImage,
        pickImage: opts.pickImage,
        isUploading: opts.isUploading,
      }),
    );
  }

  return extensions;
}

/**
 * The extensions that read and write stored content without an editor: Markdown and Word import,
 * static HTML and the load check. The client's schema, with a plain `CodeBlock` for the highlighted
 * one.
 */
export async function createContentExtensions(): Promise<Extensions> {
  const [{ core, styling, ...shared }, { CodeBlock }] = await Promise.all([
    loadSharedParts(),
    import("@tiptap/extension-code-block"),
  ]);

  // With the styling: an import must not lose a colour or an alignment the editor can show.
  return [
    // Gated like the client's: `generateHTML` writes the stored language into a class, and nothing
    // else on that path checks it.
    ...baseExtensions(
      {
        ...shared,
        StarterKit: readListIndents(shared.StarterKit),
        SafeLink: inertRefusedLinks(keepImageLinks(shared.SafeLink)),
      },
      withGatedCodeLanguage(CodeBlock, core.mergeAttributes),
      core.mergeAttributes,
    ),
    ...styling,
    ...markdownReaders(core.Extension),
  ];
}
