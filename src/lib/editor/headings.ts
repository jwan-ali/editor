// The heading levels the editor offers. The toolbar's block menu, its caret probe
// and the slash palette all read this table, so a level cannot reach only one of them.
// The schema still parses H5/H6 from imports; the toolbar shows those as Paragraph.

import { Heading1, Heading2, Heading3, Heading4 } from "@lucide/svelte";

/** `attrs` is the `isActive` argument, built once because the toolbar probes per keystroke. */
export const HEADINGS = [
  { key: "heading1", label: "Heading 1", icon: Heading1, attrs: { level: 1 } },
  { key: "heading2", label: "Heading 2", icon: Heading2, attrs: { level: 2 } },
  { key: "heading3", label: "Heading 3", icon: Heading3, attrs: { level: 3 } },
  { key: "heading4", label: "Heading 4", icon: Heading4, attrs: { level: 4 } },
] as const;

/** What the block-type menu sets, and its keys in `labels.blockTypes`. */
export type BlockTypeKey = "paragraph" | (typeof HEADINGS)[number]["key"];
