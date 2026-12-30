// The highlighter's grammars: which are loaded, who waits for the late ones, and what the language
// menu lists. The common ones come with the code block; a few more load when a document has one,
// and until then a block is highlighted by detection. See docs/details/editor-code-blocks.md
// §Grammar loading.

import type { Editor } from "@tiptap/core";
import type { Fragment, Slice } from "@tiptap/pm/model";
import type { Transaction } from "@tiptap/pm/state";
import { createLowlight, common } from "lowlight";
import {
  buildLanguageOptions,
  compareLanguageLabels,
  GROUP_ORDER,
  type GroupedLanguageRow,
} from "./code-languages.js";
import { liveEditor } from "./panel-focus.js";
import { MAX_CONTENT_WALK_DEPTH } from "./safe-content.js";
import { fireAndForget } from "./state/defer.js";

export const lowlight = createLowlight(common);

let extrasRegistered = false;
let extrasPromise: Promise<void> | null = null;
/**
 * Editors that are loading the extra grammars, with the {@link grammarEpoch} they started in, so
 * that a reset releases them all.
 */
const warmingEditors = new WeakMap<Editor, number>();

/** Bumped only by {@link resetGrammarMemo}. See `warmingEditors`. */
let grammarEpoch = 0;
/**
 * Editors to repaint once the grammars are there. Repaid at REGISTRATION and not by whoever asked,
 * so that it also happens after a failed first try. See docs/details/editor-code-blocks.md §Grammar
 * loading.
 */
const repaintOwed = new Set<Editor>();
/** Counts the changes of the set of grammars: the key `languageCatalog` is cached by. */
let languageSetVersion = 0;

/** Forget the grammars, all of the state above. For tests: production registers them once. */
export function resetGrammarMemo(): void {
  extrasRegistered = false;
  extrasPromise = null;
  grammarEpoch++;
  repaintOwed.clear();
  languageSetVersion++;
}

/**
 * Load the extra grammars. Never awaited where it would hold the editor back. A failed load
 * resolves too, and the next call tries again.
 */
export function ensureExtraGrammars(): Promise<void> {
  if (extrasRegistered) return Promise.resolve();
  if (!extrasPromise) {
    extrasPromise = Promise.all([
      import("highlight.js/lib/languages/powershell").then((m) => m.default),
      import("highlight.js/lib/languages/dockerfile").then((m) => m.default),
      import("highlight.js/lib/languages/nginx").then((m) => m.default),
    ])
      .then(([powershell, dockerfile, nginx]) => {
        lowlight.register({ powershell, dockerfile, nginx });
        extrasRegistered = true;
        languageSetVersion++;
        dischargeRepaints();
      })
      .catch(() => {
        // Offline/stale chunk: drop the cached promise so the next
        // menu open retries; resolve so callers never see a rejection.
        extrasPromise = null;
      });
  }
  return extrasPromise;
}

/** ProseMirror's `Node`; tiptap's own `Node` builds extensions. */
type DocNode = Editor["state"]["doc"];

/** Every code block. With a limit on the depth, which `doc.descendants` has not. */
function codeBlockPositions(editor: Editor): number[] {
  if (!liveEditor(editor)) return [];
  const out: number[] = [];
  const visit = (node: DocNode, pos: number, depth: number) => {
    if (depth > MAX_CONTENT_WALK_DEPTH) return;
    if (node.type.name === "codeBlock") out.push(pos);
    node.forEach((child: DocNode, offset: number) => visit(child, pos + 1 + offset, depth + 1));
  };
  // The root has no opening token, so its first child sits at 0.
  visit(editor.state.doc, -1, 0);
  return out;
}

/**
 * As deep as any walk of content: lists and quotes nest in themselves. See
 * docs/details/editor-audit-lessons.md §30.
 */
const CODE_BLOCK_SEARCH_DEPTH = MAX_CONTENT_WALK_DEPTH;

/** Is there a code block? Stops at the first. */
function hasCodeBlock(editor: Editor): boolean {
  if (!liveEditor(editor)) return false;
  let found = false;
  const visit = (node: DocNode, depth: number) => {
    if (found || depth > CODE_BLOCK_SEARCH_DEPTH) return;
    if (node.type.name === "codeBlock") {
      found = true;
      return;
    }
    node.forEach((child: DocNode) => visit(child, depth + 1));
  };
  visit(editor.state.doc, 0);
  return found;
}

/**
 * Can this transaction have brought a code block in? A removal can pass too, and costs one walk.
 */
function mayIntroduceCodeBlock(tr: Transaction): boolean {
  if (!tr.docChanged) return false;
  for (const step of tr.steps) {
    // `ReplaceStep` / `ReplaceAroundStep` carry a `slice`; `AddNodeStep` and
    // friends derive from it. A step with no slice changed nothing structural.
    const slice = (step as { slice?: Slice }).slice;
    if (!slice) continue;
    if (fragmentHasCodeBlock(slice.content, 0)) return true;
  }
  return false;
}

function fragmentHasCodeBlock(content: Fragment, depth: number): boolean {
  if (depth > CODE_BLOCK_SEARCH_DEPTH) return false;
  let found = false;
  content.forEach((node) => {
    if (found) return;
    if (node.type.name === "codeBlock") {
      found = true;
      return;
    }
    if (fragmentHasCodeBlock(node.content, depth + 1)) found = true;
  });
  return found;
}

/**
 * Load the extra grammars if the document needs them: when the editor is created (no `tr`), and
 * after a transaction that may have brought a code block in.
 */
export function warmExtraGrammars(editor: Editor, tr?: Transaction): void {
  // Before the return below, or destroyed editors would stay in the set after a load that failed.
  if (repaintOwed.size > 0) pruneRepaintOwed();
  if (extrasRegistered || warmingEditors.get(editor) === grammarEpoch) return;
  // Only the steps are read here: this runs on EVERY keystroke, and most documents have no code
  // block.
  if (tr ? !mayIntroduceCodeBlock(tr) : !hasCodeBlock(editor)) return;
  warmingEditors.set(editor, grammarEpoch);
  // Before the import, which may finish at once.
  awaitGrammarRegistration(editor);
  // No repaint here: the registration does it.
  fireAndForget(
    ensureExtraGrammars()
      // Kept after a failure, or every keystroke would try again. The language menu still does.
      .finally(() => {
        if (extrasRegistered) warmingEditors.delete(editor);
      }),
  );
}

/** Repaint the editors that waited. The set is emptied first, so that a repaint can ask again. */
function dischargeRepaints(): void {
  if (!extrasRegistered || repaintOwed.size === 0) return;
  const due = [...repaintOwed];
  repaintOwed.clear();
  for (const editor of due) {
    if (liveEditor(editor) && hasCodeBlock(editor)) refreshCodeBlockDecorations(editor);
  }
}

/** Forget destroyed editors, which the set would keep alive. */
function pruneRepaintOwed(): void {
  for (const owed of repaintOwed) {
    if (!liveEditor(owed)) repaintOwed.delete(owed);
  }
}

function awaitGrammarRegistration(editor: Editor): void {
  pruneRepaintOwed();
  repaintOwed.add(editor);
}

export function refreshCodeBlockDecorations(editor: Editor): void {
  const positions = codeBlockPositions(editor);
  if (positions.length === 0) return;
  try {
    const tr = editor.state.tr;
    tr.setMeta("addToHistory", false);
    // Repaints without an `onchange`: nothing was edited.
    tr.setMeta("preventUpdate", true);
    for (const pos of positions) {
      const node = editor.state.doc.nodeAt(pos);
      // A rewritten node is highlighted afresh, against the new grammar.
      if (node) tr.setNodeMarkup(pos, undefined, { ...node.attrs });
    }
    editor.view.dispatch(tr);
  } catch {
    // Torn down in between. Nothing was dispatched.
  }
}

/** What the language menu lists, and the label each stored id shows on a block's button. */
type LanguageCatalog = {
  rows: readonly GroupedLanguageRow[];
  /** Built in the same pass as the rows, so the two cannot disagree. A `Map`, because a
   * code block reads it on every keystroke. */
  labels: ReadonlyMap<string, string>;
};

let catalogMemo: (LanguageCatalog & { version: number }) | null = null;

/** The grouped catalog of the registered grammars: the same object until that set changes. */
export function languageCatalog(): LanguageCatalog {
  if (catalogMemo?.version === languageSetVersion) return catalogMemo;
  const options = buildLanguageOptions(lowlight.listLanguages());
  const rows: GroupedLanguageRow[] = [];
  const labels = new Map<string, string>();
  for (const group of GROUP_ORDER) {
    const bucket = options
      .filter((option) => option.group === group)
      .sort((a, b) => compareLanguageLabels(a.label, b.label));
    if (bucket.length === 0) continue;
    rows.push({ kind: "header", group });
    for (const { value, label } of bucket) {
      rows.push({ kind: "item", value, label, group });
      // First writer wins, so row order cannot change which label a repeated value gets.
      if (!labels.has(value)) labels.set(value, label);
    }
  }
  catalogMemo = { version: languageSetVersion, rows, labels };
  return catalogMemo;
}
