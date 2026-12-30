// The highlighter's grammars: which are loaded, who is waiting for the late ones, and the
// catalog the language menu lists.
//
// `common` (~35 grammars) ships with the code-block chunk; the few ops-y ones missing from it
// load lazily, so a page without a code block never pays for them. Until they land, a block in
// one of those languages is highlighted by detection. See
// docs/details/editor-code-blocks.md §Grammar loading.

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
 * Editors with an extra-grammar load in flight, stamped with the {@link
 * grammarEpoch} they were pinned at.
 *
 * **A `WeakMap` of epochs rather than a `WeakSet` of presence.** A `WeakSet`
 * cannot be cleared, so a reset could not release an editor left behind by a
 * FAILED load. Stamping each entry with the epoch makes "pinned" a comparison
 * the reset invalidates precisely, and it self-heals: the next attempt stamps
 * the new epoch and the stale entry is unreachable.
 */
const warmingEditors = new WeakMap<Editor, number>();

/** Bumped only by {@link resetGrammarMemo}. See `warmingEditors`. */
let grammarEpoch = 0;
/**
 * Editors that asked for the extra grammars and are owed a repaint.
 *
 * **A set, where `warmingEditors` right above is a `WeakMap`:** this one answers
 * "is this editor's DOCUMENT currently under-highlighted", which is true of
 * every editor that asked until the grammars actually land, so it has to
 * outlive the request.
 *
 * **The repaint belongs to REGISTRATION, not to a caller's `.then`** — a
 * per-caller continuation is unreachable exactly when a retry happens, so a
 * failed load would leave the document on `highlightAuto` for the editor's
 * lifetime. A `WeakSet` is not iterable, so it cannot be drained at
 * registration. See docs/details/editor-code-blocks.md §Grammar loading.
 */
const repaintOwed = new Set<Editor>();
/** Bumped ONLY when the registered-grammar set actually changes. The memo key
 * for `languageCatalog`: the set has exactly one mutation point, so a
 * counter is a cheaper and more reliable change key than re-deriving a
 * fingerprint of the whole language list on every read. */
let languageSetVersion = 0;

/**
 * Drop the grammar-load memo so the next `ensureExtraGrammars()` retries.
 *
 * **A TEST seam** — same treatment as `resetPlatformMemo`. The three module-level singletons have exactly one
 * mutation point each, which is what makes the version a reliable memo key in
 * production and precisely what makes them untestable in isolation: once any
 * test registers the grammars, every later assertion about loading, retrying,
 * or a late registration reads `extrasRegistered === true` and short-circuits.
 *
 * It resets ALL FIVE module singletons: a partial reset is worse than none,
 * because it looks like it worked.
 */
export function resetGrammarMemo(): void {
  extrasRegistered = false;
  extrasPromise = null;
  // No iteration and no clearing: bumping the epoch invalidates every existing
  // stamp at once, which is the one thing a per-editor collection cannot do for
  // itself and is strictly less error-prone than a side-channel flag.
  grammarEpoch++;
  repaintOwed.clear();
  languageSetVersion++;
}

/**
 * Lazily load the three ops-y grammars missing from `common`.
 * Fire-and-forget when a document first contains a code block (never awaited
 * there — awaiting a best-effort chunk blocked first paint on slow/offline
 * networks), so a saved powershell/dockerfile/nginx block renders via the
 * `highlightAuto` fallback until the grammars land. Also called from the language
 * menu open path (a no-op fast path once registered). The menu's rows are
 * memoized on the grammar-set key, so late registration recomputes them exactly
 * once (and a first open made before the chunks land shows the `common` set,
 * then gains the rest once they arrive). A failed load (offline chunk) resolves
 * silently and retries on the next call instead of rejecting into the caller and
 * pinning the failure. */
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
        // Repaint HERE rather than in a caller's `.then`, because this is the
        // one moment every waiting editor's document is stale and the one moment
        // all of them are stale for the same reason. See `repaintOwed`.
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

/** ProseMirror's `Node`, reached through the editor rather than imported:
 * `@tiptap/core`'s `Node` is the extension builder, and `prosemirror-model` is
 * not a direct dependency of this package. */
type DocNode = Editor["state"]["doc"];

/** Every `codeBlock` position, in document order: all of them, since any may need
 * a late grammar. It carries a DEPTH, which `doc.descendants` cannot: nothing
 * upstream caps how deep a stored document nests. */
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

/** How deep `hasCodeBlock` and `fragmentHasCodeBlock` below have to look.
 *
 * **The generic content cap, not a count of "legal parents".** A hand-count
 * ignores REPETITION, and every one of the legal containers is its own legal
 * parent: `blockquote` declares `content: "block+"` and `listItem` declares
 * `paragraph block*`, so both nest inside themselves. `doc > bulletList >
 * listItem > bulletList > listItem > codeBlock` is doc-depth 5 — an ordinary
 * document. See docs/details/editor-audit-lessons.md §30.
 *
 * The early exit stays — it is what makes the POSITIVE case O(depth) instead
 * of O(document). `MAX_CONTENT_WALK_DEPTH` is imported rather than re-declared
 * because this walk reads the same untrusted shape as the module's other six.
 */
const CODE_BLOCK_SEARCH_DEPTH = MAX_CONTENT_WALK_DEPTH;

/** Whether the document holds a `codeBlock` at all. A dedicated early-exit
 * walk rather than `codeBlockPositions(editor).length > 0`: the array version
 * walked the whole (depth-capped) document and allocated a `number[]` just to
 * discard it. The early exit is the whole point — the positive case, which is
 * the one that runs for a document full of code, stops at the first hit instead
 * of at the end of the tree. Capped at `CODE_BLOCK_SEARCH_DEPTH` for the reason
 * that constant records. */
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

/** Whether the transaction carries a `codeBlock` in any step's slice, and so
 * could have introduced one. O(steps × slice depth), bounded by the SAME
 * `CODE_BLOCK_SEARCH_DEPTH` as the document probe and using the same node-type
 * test — so a step that inserts one and a document that already had one are the
 * same question asked two ways.
 *
 * Sound in both directions on purpose. A step that DOES carry a code block but
 * is a removal (undo) passes this gate and then fails `hasCodeBlock`, costing
 * one walk — the cheap failure. A step that could NOT have introduced one skips
 * the walk entirely, which is the case that matters. */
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
 * Load the extra grammars if `editor`'s document needs them: on creation (no
 * `tr`), and for a transaction that may have brought a code block in.
 */
export function warmExtraGrammars(editor: Editor, tr?: Transaction): void {
  // The prune, BEFORE the early return. `extrasRegistered` short-circuits
  // every call after a successful load, and a FAILED load leaves the debt
  // pending with no new editor to trigger the registration path — so a prune
  // that only ran there would never run again, and the strong references to
  // dead editors would accumulate. The set holds one entry per editor
  // awaiting registration, so the walk is short; the `size` check keeps it
  // off the keystroke path entirely in the common case.
  if (repaintOwed.size > 0) pruneRepaintOwed();
  // The epoch comparison, not a membership test: a reset must be able to
  // release an editor left behind by a FAILED load, and a `WeakSet` of presence
  // cannot express "pinned before the last reset". See `warmingEditors`.
  if (extrasRegistered || warmingEditors.get(editor) === grammarEpoch) return;
  // WHY THE STEP GATE. Without a `tr` this is the one-shot `onCreate` probe,
  // and the full walk is right. From `onTransaction` it runs on EVERY
  // keystroke, and the walk's early exit only fires for a document that HAS a
  // code block — so every document without one (i.e. nearly all of them) paid
  // a depth-3 `node.forEach` over the whole tree, forever, synchronously, on
  // the transaction path. `appendTransaction` + a step inspection is O(steps)
  // and exact: a `codeBlock` can only appear by a step that carries one.
  if (tr ? !mayIntroduceCodeBlock(tr) : !hasCodeBlock(editor)) return;
  warmingEditors.set(editor, grammarEpoch);
  // The debt is recorded BEFORE the import, so a load that resolves in the same
  // tick still has someone to discharge. Registration repaints, not this
  // caller — see `repaintOwed` for why a per-caller `.then` is the wrong shape.
  awaitGrammarRegistration(editor);
  // No repaint here: `ensureExtraGrammars`'s success arm discharges every
  // waiting editor, and this caller's continuation runs AFTER that. Keeping a
  // second repaint would dispatch the same transaction twice — a full
  // `setNodeMarkup` walk over every code block, per document, per grammar load.
  //
  // `fireAndForget` is still the right wrapper even though
  // `ensureExtraGrammars` cannot reject (it ends in `.catch(() => { extrasPromise
  // = null })`, so `extrasPromise` FULFILS on failure): the handler is what
  // reports a genuinely unexpected throw to the host in DEV, rather than letting
  // it vanish as an unhandled rejection.
  fireAndForget(
    ensureExtraGrammars()
      // Release the per-editor guard only once the grammars actually
      // REGISTERED: dropping it unconditionally put the editor straight back
      // on the transaction path after a failed chunk load, re-walking the
      // document and re-issuing three dynamic imports on every keystroke.
      // The retry the header promises still happens — the language menu's open
      // path calls `ensureExtraGrammars()` directly, which is not behind this
      // guard, and that resets `extrasPromise` on failure.
      //
      // Holding the guard on failure does NOT hold the repaint: `repaintOwed` is
      // what survives a failed load, and it is discharged by registration rather
      // than by re-entry here.
      .finally(() => {
        if (extrasRegistered) warmingEditors.delete(editor);
      }),
  );
}

/**
 * Repaint every editor in `repaintOwed`, then empty the set.
 *
 * The `extrasRegistered` test is what keeps a FAILED load from spending a
 * dispatch over the document: `ensureExtraGrammars` resolves on failure (it
 * cannot reject), so the `.catch` arm never reaches here — but the guard states
 * the invariant rather than leaving it to the call graph.
 *
 * `liveEditor` also prunes: a destroyed instance is dropped. Swap-then-clear, so
 * a repaint that adds a new obligation lands in the NEXT drain.
 */
function dischargeRepaints(): void {
  if (!extrasRegistered || repaintOwed.size === 0) return;
  const due = [...repaintOwed];
  repaintOwed.clear();
  for (const editor of due) {
    if (liveEditor(editor) && hasCodeBlock(editor)) refreshCodeBlockDecorations(editor);
  }
}

/**
 * Drop the destroyed editors from the repaint debt.
 *
 * **The prune has to run on a path that always runs.** It used to live only
 * inside `awaitGrammarRegistration`, i.e. only when a NEW editor asked for
 * the grammars — so after a successful registration (`extrasRegistered` is
 * true, and `warmExtraGrammars` short-circuits every later call) or after a
 * FAILED one (no new editor mounts), the debt kept its dead editors. The set
 * holds STRONG references, so that is a leak that grows with every editor the
 * page ever mounts.
 */
function pruneRepaintOwed(): void {
  for (const owed of repaintOwed) {
    if (!liveEditor(owed)) repaintOwed.delete(owed);
  }
}

/**
 * Record that `editor`'s document is waiting on the extra grammars, pruning
 * destroyed editors on the way in.
 *
 * **The cap that `warmExtraGrammars` applies on every transaction is what keeps
 * this set from growing per keystroke** — the entry is added once, and the
 * `.finally` that releases `warmingEditors` on success is what lets the next
 * call add it again. On failure neither happens, which is the point: the debt
 * persists until registration discharges it.
 */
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
    // Suppresses the `update` EVENT only, not the ProseMirror re-render —
    // which is exactly what lets the repaint below happen without firing
    // the host's `onchange` (and so without marking the form dirty).
    tr.setMeta("preventUpdate", true);
    for (const pos of positions) {
      const node = editor.state.doc.nodeAt(pos);
      // A rewritten node is highlighted afresh, against the new grammar.
      if (node) tr.setNodeMarkup(pos, undefined, { ...node.attrs });
    }
    editor.view.dispatch(tr);
  } catch {
    // A detached/destroyed view mid-rebuild. A partially applied `tr` is
    // never dispatched, so the document is untouched and the next transaction
    // retries naturally.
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
