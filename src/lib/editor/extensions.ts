// The Tiptap extension sets of the editor, the importers and the exporters: one base in
// `baseExtensions()`, and what each adds.
//
// **Never import a RUNTIME value from `@tiptap/*` statically here.** `index.ts` exports these
// factories, so it would load all of Tiptap with every page, before the skeleton shows. Use
// `loadCore()` or an `import()`. `surface.dom.test.ts` checks it.

import type { LabelsContext } from "./labels-context.js";
import { DEV } from "esm-env";
import type { Extensions, InputRule, MarkdownParseHelpers, MarkdownToken } from "@tiptap/core";
import type { DOMOutputSpec } from "@tiptap/pm/model";
import type { EditorState, Plugin } from "@tiptap/pm/state";
import type { EditorProps } from "./types.js";
import type { PickImage } from "./slash-command.svelte.js";
import { isSafeCssColor } from "./constants.js";
import {
  markdownAlt,
  markdownDestination,
  markdownTitle,
  readMarkdownAlt,
  readMarkdownTitle,
  safeHrefOrNull,
} from "./link-url.js";
import { withGatedCodeLanguage } from "./code-block-language.js";
import { withSafeMarkdown } from "./markdown-code.js";
import {
  keepExtraCells,
  keepImageLinks,
  markdownReaders,
  readListIndents,
} from "./markdown-text.js";
import { withTableRepair } from "./table-repair.js";
import {
  isSafeColwidth,
  isSafeImageSource,
  isSafeTableSpan,
  isStorableImageSource,
  TABLE_ALIGNMENTS,
  TEXT_ALIGNMENTS,
} from "./safe-content.js";
// Not `warnOnce` from the menus, which would bring in every icon and a cycle.
import { reportDegradation } from "./state/defer.js";

type AnyExtension = Extensions[number];

function loadCore() {
  return import("@tiptap/core");
}

/** `Extension.create` as an injected value, so the two keymap factories stay
 * synchronous helpers instead of reading a module-level mutable binding. */
type CoreExtension = Awaited<ReturnType<typeof loadCore>>["Extension"];

/** Handed to the helpers below, which are not async. */
type CoreMergeAttributes = Awaited<ReturnType<typeof loadCore>>["mergeAttributes"];

/** `getStyleProperty` as an injected value — the one read in `stylingExtensions`,
 * inside `parseHTML`, i.e. long after the factory resolved. */
type CoreGetStyleProperty = Awaited<ReturnType<typeof loadCore>>["getStyleProperty"];

function safeImage(image: AnyExtension, mergeAttributes: CoreMergeAttributes): AnyExtension {
  // What tiptap binds as `this` on a config method; its types leave it out.
  type Ctx = { options: { HTMLAttributes?: Record<string, unknown> } };
  return image.extend({
    parseHTML() {
      return [
        {
          tag: "img[src]",
          // The STORE gate: content that ARRIVES may not bring a `data:` image.
          getAttrs: (element: HTMLElement) =>
            isStorableImageSource(element.getAttribute("src")) ? null : false,
        },
      ];
    },
    renderHTML(
      this: Ctx,
      {
        node,
        HTMLAttributes,
      }: {
        node: { attrs?: Record<string, unknown> };
        HTMLAttributes: Record<string, unknown>;
      },
    ) {
      const src = typeof node.attrs?.src === "string" ? node.attrs.src : "";
      if (isSafeImageSource(src))
        return ["img", mergeAttributes(this.options.HTMLAttributes ?? {}, HTMLAttributes)];
      // Without `src` rather than with an empty one, which requests the current page.
      // `mergeAttributes` on both branches, because this replaces upstream's.
      const { src: _dropped, ...safeAttrs } = HTMLAttributes;
      return ["img", mergeAttributes(this.options.HTMLAttributes ?? {}, safeAttrs)];
    },
    // Typing `![alt](src)` bypasses `parseHTML`, so it gets the same gate.
    addInputRules(this: { parent?: (() => InputRule[]) | null }) {
      return (this.parent?.() ?? []).map((rule) => {
        const apply = rule.handler;
        rule.handler = (props) => (isStorableImageSource(props.match[3]) ? apply(props) : null);
        return rule;
      });
    },
    parseMarkdown: (token: MarkdownToken, helpers: MarkdownParseHelpers) => {
      // Reject unsafe schemes, then normalize — one gate so the image and
      // link parse paths cannot drift. `safeHrefOrNull` folds both steps.
      const src = safeHrefOrNull(token.href);
      // The image gate, as in `parseHTML`: `safeHrefOrNull` lets `//host/x` through, and an image
      // fetches it without a click.
      const text = readMarkdownAlt(String(token.text ?? ""));
      if (!src || !isStorableImageSource(src)) {
        return text ? helpers.createTextNode(text) : [];
      }
      return helpers.createNode("image", {
        src,
        title: token.title ? readMarkdownTitle(token.title) : null,
        alt: text || null,
      });
    },
    renderMarkdown: (node: { attrs?: Record<string, unknown> }) => {
      // The image gate first, as on import. Without a usable source the alt is written as text,
      // still escaped.
      const raw = node.attrs?.src;
      const src =
        typeof raw === "string" && isStorableImageSource(raw) ? safeHrefOrNull(raw) : null;
      const alt = markdownAlt(String(node.attrs?.alt ?? ""));
      if (!src) return alt;
      const title = String(node.attrs?.title ?? "");
      const destination = markdownDestination(src);
      return title
        ? `![${alt}](${destination} "${markdownTitle(title)}")`
        : `![${alt}](${destination})`;
    },
  });
}

/** Static HTML only: the editor needs `href=""` to keep a refused link focusable. */
function inertRefusedLinks(link: AnyExtension): AnyExtension {
  return link.extend({
    renderHTML(this: { parent?: ((props: object) => DOMOutputSpec) | null }, props: object) {
      const spec = this.parent!(props) as [string, Record<string, unknown>, 0];
      const [tag, { href, ...attrs }, hole] = spec;
      return href ? spec : [tag, attrs, hole];
    },
  });
}

/** The parts of a ProseMirror node {@link gateColumns} touches. */
type TableNode = {
  attrs: Record<string, unknown>;
  firstChild: TableNode | null;
  content: { replaceChild: (index: number, node: TableNode) => unknown };
  marks: unknown;
  type: { create: (attrs: unknown, content: unknown, marks: unknown) => TableNode };
  forEach: (fn: (child: TableNode) => void) => void;
  copy: (content: unknown) => TableNode;
};

/** `table` with the first row's `colspan` / `colwidth` made safe to render. */
function gateColumns(table: TableNode): TableNode {
  const row = table.firstChild;
  if (!row) return table;
  let changed = false;
  const cells: TableNode[] = [];
  row.forEach((cell) => {
    const { colspan, colwidth } = cell.attrs;
    const spanOk = isSafeTableSpan(colspan);
    const widthOk = colwidth == null || isSafeColwidth(colwidth);
    if (spanOk && widthOk) {
      cells.push(cell);
      return;
    }
    changed = true;
    const attrs = {
      ...cell.attrs,
      colspan: spanOk ? colspan : 1,
      colwidth: widthOk ? colwidth : null,
    };
    cells.push(cell.type.create(attrs, cell.content, cell.marks));
  });
  if (!changed) return table;
  return table.copy(table.content.replaceChild(0, row.type.create(row.attrs, cells, row.marks)));
}

/** Gates the node before upstream's `renderHTML` builds `<colgroup>` from it:
 * that path reads `colspan` and `colwidth` directly, past any per-attribute gate. */
function safeTable(table: AnyExtension): AnyExtension {
  return table.extend({
    renderHTML(
      this: { parent?: ((props: object) => DOMOutputSpec) | null },
      props: { node: TableNode; HTMLAttributes: Record<string, unknown> },
    ) {
      return this.parent!({ ...props, node: gateColumns(props.node) });
    },
  });
}

/**
 * A table cell writes only a known alignment. Upstream puts the stored value into `style`
 * unchecked, and it is already in there when a node's `renderHTML` runs: so it is read back out of
 * `style` and written only when it is in the allowed set.
 */
function safeTableCell(
  cell: AnyExtension,
  tag: "td" | "th",
  mergeAttributes: CoreMergeAttributes,
): AnyExtension {
  return cell.extend({
    // Upstream's `validate` refuses a `null` width, which stored documents may hold.
    addAttributes(this: { parent?: (() => Record<string, object>) | null }) {
      const parent = this.parent?.() ?? {};
      return { ...parent, colwidth: { ...parent.colwidth, validate: undefined } };
    },
    renderHTML(
      this: { options: { HTMLAttributes?: Record<string, unknown> } },
      {
        node,
        HTMLAttributes,
      }: {
        node: { attrs: Record<string, unknown> };
        HTMLAttributes: Record<string, unknown>;
      },
    ) {
      const attrs = { ...HTMLAttributes };
      if (node.attrs.colwidth != null && !isSafeColwidth(node.attrs.colwidth))
        delete attrs.colwidth;
      const align = readAlignFromStyle(attrs.style);
      delete attrs.align;
      delete attrs.style;
      if (align && TABLE_ALIGNMENTS.has(align)) attrs.style = `text-align: ${align}`;
      // The last of three limits on a span, for what arrived past the other two. Dropped, not
      // clamped: the browser and the DOCX exporter loop over it.
      for (const span of ["colspan", "rowspan"] as const) {
        const value = attrs[span];
        if (value != null && !isSafeTableSpan(value)) delete attrs[span];
      }
      // The host's cell attributes still count, and cannot bring back what was removed above.
      return [tag, mergeAttributes(this.options.HTMLAttributes ?? {}, attrs), 0];
    },
  });
}

/**
 * The `text-align` of a `style`, only when it is EXACTLY an allowed value. The input is untrusted,
 * and a prefix match would let `center; position: fixed` through.
 */
function readAlignFromStyle(style: unknown): string | null {
  if (typeof style !== "string") return null;
  for (const declaration of style.split(";")) {
    const colon = declaration.indexOf(":");
    if (colon === -1) continue;
    if (declaration.slice(0, colon).trim().toLowerCase() !== "text-align") continue;
    const value = declaration
      .slice(colon + 1)
      .trim()
      .toLowerCase();
    return value === "" ? null : value;
  }
  return null;
}

/**
 * `textAlign` writes only a known alignment: upstream puts the stored value into `style` unchecked.
 * It repeats upstream's `addGlobalAttributes`, which cannot be extended from outside; only
 * `renderHTML` differs. `extensions.dom.test.ts` pins it.
 */
export function safeTextAlign(align: AnyExtension): AnyExtension {
  return align.extend({
    addGlobalAttributes() {
      const options = this.options as {
        types: string[];
        alignments: string[];
        defaultAlignment: string | null;
      };
      // One list for reading and writing. A value the host configures and the safety set lacks
      // would otherwise be read and then lost at render.
      const allowed = options.alignments.filter((value) => TEXT_ALIGNMENTS.has(value));
      for (const dropped of options.alignments) {
        if (TEXT_ALIGNMENTS.has(dropped)) continue;
        if (reportedDropped.has(dropped)) continue;
        reportedDropped.add(dropped);
        reportDegradation(droppedTextAlignWarning(dropped));
      }
      return [
        {
          types: options.types,
          attributes: {
            textAlign: {
              default: options.defaultAlignment,
              parseHTML: (element: { style?: { textAlign?: string } }) => {
                const alignment = element.style?.textAlign;
                return alignment && allowed.includes(alignment)
                  ? alignment
                  : options.defaultAlignment;
              },
              renderHTML: (attrs: Record<string, unknown>) => {
                const value = attrs.textAlign;
                if (typeof value !== "string" || !TEXT_ALIGNMENTS.has(value)) return {};
                return { style: `text-align: ${value}` };
              },
            },
          },
        },
      ];
    },
  });
}

/** This runs on every schema build. */
const reportedDropped = new Set<string>();

/** Named, DEV-only, once per value. */
function droppedTextAlignWarning(value: string): string {
  return (
    `Editor: TextAlign alignments includes "${value}", which this module cannot render. ` +
    `It is dropped at parse time and never reaches the document. ` +
    `The renderable set is TEXT_ALIGNMENTS — see docs/details/editor-urls-and-content.md.`
  );
}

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

/** The six shared dynamic imports (Tiptap nodes/marks, no surface-specifics). */
async function loadSharedParts() {
  const [
    { StarterKit },
    { SafeLink },
    { Image },
    { Table, TableCell, TableHeader, TableRow },
    { TaskList },
    { TaskItem },
    pmState,
  ] = await Promise.all([
    import("@tiptap/starter-kit"),
    import("./safe-link.js"),
    import("@tiptap/extension-image"),
    import("@tiptap/extension-table"),
    import("@tiptap/extension-task-list"),
    import("@tiptap/extension-task-item"),
    import("@tiptap/pm/state"),
  ]);
  return {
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

function safeColor(value: unknown): string | null {
  return isSafeCssColor(value) ? value.trim() : null;
}

/** The `color` attribute of a text-colour or highlight mark: checked on the way in and out, and
 * written as `dataName` beside its inline style. `readOther` is the fallback for foreign HTML. */
function colorAttribute(
  dataName: string,
  readOther: (element: HTMLElement) => string | null | undefined,
  style: (color: string) => string,
) {
  return {
    default: null,
    parseHTML: (element: HTMLElement) =>
      safeColor(element.getAttribute(dataName) || readOther(element)),
    renderHTML: (attributes: { color?: string | null }) => {
      const color = safeColor(attributes.color);
      return color ? { [dataName]: color, style: style(color) } : {};
    },
  };
}

/** JSON-only text styling (color / highlight / align) as an ordered delta. */
function stylingExtensions(
  parts: {
    TextStyle: AnyExtension;
    Color: AnyExtension;
    Highlight: AnyExtension;
    TextAlign: { configure: (opts: { types: string[] }) => AnyExtension };
  },
  readStyleProperty: CoreGetStyleProperty,
): Extensions {
  const color = parts.Color.extend({
    addGlobalAttributes() {
      return [
        {
          types: this.options.types,
          attributes: {
            color: colorAttribute(
              "data-ed-color",
              (element) =>
                element.style.getPropertyValue("--ed-authored-color") || element.style.color,
              (color) => `--ed-authored-color: ${color}`,
            ),
          },
        },
      ];
    },
  });
  const highlight = parts.Highlight.configure({ multicolor: true }).extend({
    addAttributes() {
      return {
        // A token, so that the host's theme applies, with a fallback for output that has no
        // stylesheet, such as the DOCX export.
        color: colorAttribute(
          "data-ed-highlight",
          (element) =>
            element.getAttribute("data-color") || readStyleProperty(element, "background-color"),
          (color) => `background-color: ${color}; color: var(--ed-on-tint, #171717)`,
        ),
      };
    },
  });
  return [
    parts.TextStyle,
    color,
    highlight,
    safeTextAlign(parts.TextAlign.configure({ types: ["heading", "paragraph"] })),
  ];
}

/** Horizontal-rule shortcut (Mod+Alt+--), the toolbar's Divider binding.
 * Client-only (edit affordance): the import/export sets stay keymap-free. */
function editorKeymap(Extension: CoreExtension): AnyExtension {
  return Extension.create({
    name: "edEditorKeymap",
    addKeyboardShortcuts() {
      return {
        "Mod-Alt--": () => this.editor.commands.setHorizontalRule(),
      };
    },
  });
}

/** Mod+Shift+9, next to the 7 and 8 of the other lists: tiptap binds nothing to it. */
function taskListKeymap(Extension: CoreExtension): AnyExtension {
  return Extension.create({
    name: "edTaskListKeymap",
    addKeyboardShortcuts() {
      return {
        "Mod-Shift-9": () => {
          try {
            return this.editor.commands.toggleTaskList();
          } catch (error) {
            // Most likely the editor was destroyed in between, and `false` declines the key. A real
            // fault looks the same from here, hence the line in DEV.
            if (DEV) console.warn("Editor: task-list shortcut threw.", error);
            return false;
          }
        },
      };
    },
  });
}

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
    core,
    shared,
    { Markdown },
    { Placeholder },
    { TextAlign },
    { TextStyle },
    { Color },
    { Highlight },
    { FindAndReplace },
    codeBlockMod,
    slashMod,
  ] = await Promise.all([
    loadCore(),
    loadSharedParts(),
    import("@tiptap/markdown"),
    import("@tiptap/extension-placeholder"),
    import("@tiptap/extension-text-align"),
    import("@tiptap/extension-text-style"),
    import("@tiptap/extension-color"),
    import("@tiptap/extension-highlight"),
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
    taskListKeymap(core.Extension),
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
    // JSON-only formatting — stored inline, dropped from markdown export.
    // TextStyle must be registered or Color's setColor throws.
    ...stylingExtensions({ TextStyle, Color, Highlight, TextAlign }, core.getStyleProperty),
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
  const [core, shared, { CodeBlock }, { TextAlign }, { TextStyle }, { Color }, { Highlight }] =
    await Promise.all([
      loadCore(),
      loadSharedParts(),
      import("@tiptap/extension-code-block"),
      import("@tiptap/extension-text-align"),
      import("@tiptap/extension-text-style"),
      import("@tiptap/extension-color"),
      import("@tiptap/extension-highlight"),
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
    ...stylingExtensions({ TextStyle, Color, Highlight, TextAlign }, core.getStyleProperty),
    ...markdownReaders(core.Extension),
  ];
}
