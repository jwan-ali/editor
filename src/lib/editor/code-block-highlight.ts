// The code block extension: tiptap's, with the gated `language`, the highlighter and the
// node view that carries the language picker. Reached only through `extensions.ts`'s dynamic
// import, so its tiptap and grammar graph stays out of the eager barrel.

import { mergeAttributes } from "@tiptap/core";
import type { NodeViewRenderer, NodeViewRendererProps } from "@tiptap/core";
import { CodeBlock, type CodeBlockOptions } from "@tiptap/extension-code-block";
import { codeBlockHighlightPlugin } from "./code-block-decorations.js";
import { withGatedCodeLanguage } from "./code-block-language.js";
import { createCodeBlockNodeView } from "./code-block-view.svelte.js";
import { lowlight, warmExtraGrammars } from "./code-grammars.js";
import type { LabelsContext } from "./labels-context.js";

export const CodeBlockHighlight = withGatedCodeLanguage(
  CodeBlock.configure({
    enableTabIndentation: true,
    tabSize: 4,
  }),
  mergeAttributes,
).extend<CodeBlockOptions & { getLabelsContext?: () => LabelsContext }>({
  addOptions() {
    // There is a parent: `CodeBlock` declares these.
    return { ...this.parent!(), getLabelsContext: undefined };
  },
  addProseMirrorPlugins() {
    return [...(this.parent?.() ?? []), codeBlockHighlightPlugin(this.name, lowlight)];
  },
  onCreate() {
    warmExtraGrammars(this.editor);
  },
  onTransaction({ transaction }) {
    // The step gate makes this O(steps) on the keystroke path rather than a
    // walk of the whole document — see `mayIntroduceCodeBlock`.
    warmExtraGrammars(this.editor, transaction);
  },
  // Node view wraps the block in a container so an edit-mode language
  // selector can sit on top of it. The `pre > code` structure is rebuilt
  // here, so the `language-*` class from renderHTML is reapplied manually.
  addNodeView() {
    // The factory takes a structural subset of tiptap's props, so the call checks them; only
    // the return is cast, because the factory names neither package's view type.
    const context = this.options.getLabelsContext;
    const renderer = (props: NodeViewRendererProps) =>
      createCodeBlockNodeView({ ...props, names: () => context?.().labels()?.codeBlock });
    return renderer as unknown as NodeViewRenderer;
  },
});
