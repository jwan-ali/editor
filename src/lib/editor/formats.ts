import type { Component } from "svelte";
import type { Editor } from "@tiptap/core";
import {
  Bold,
  Code,
  Italic,
  List,
  ListChecks,
  ListOrdered,
  Quote,
  SquareCode,
  Strikethrough,
} from "@lucide/svelte";

type Chain = ReturnType<Editor["chain"]>;
type Format = { label: string; icon: Component; toggle: (chain: Chain) => Chain };

/**
 * The formats a reader can switch on and off, for the toolbar, the text bubble and the slash
 * menu. Each key is tiptap's own mark or node name, so `editor.isActive(key)` answers for it.
 */
export const FORMATS = {
  bold: { label: "Bold", icon: Bold, toggle: (c) => c.toggleBold() },
  italic: { label: "Italic", icon: Italic, toggle: (c) => c.toggleItalic() },
  strike: { label: "Strikethrough", icon: Strikethrough, toggle: (c) => c.toggleStrike() },
  code: { label: "Inline code", icon: Code, toggle: (c) => c.toggleCode() },
  blockquote: { label: "Blockquote", icon: Quote, toggle: (c) => c.toggleBlockquote() },
  codeBlock: { label: "Code block", icon: SquareCode, toggle: (c) => c.toggleCodeBlock() },
  bulletList: { label: "Bullet list", icon: List, toggle: (c) => c.toggleBulletList() },
  orderedList: {
    label: "Numbered list",
    icon: ListOrdered,
    toggle: (c) => c.toggleOrderedList(),
  },
  taskList: { label: "Task list", icon: ListChecks, toggle: (c) => c.toggleTaskList() },
} satisfies Record<string, Format>;

export type FormatId = keyof typeof FORMATS;
