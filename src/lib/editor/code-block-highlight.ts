import type { CodeBlockOptions } from "@tiptap/extension-code-block";
import type { LabelsContext } from "./labels-context.js";
import type { EditorLabels } from "./types.js";
import type { Editor, NodeViewRenderer, NodeViewRendererProps } from "@tiptap/core";
// `Fragment` and `Slice` are model types; `Transaction` is a STATE type, and
// `@tiptap/pm/model` does not re-export it (same split `slash-command.svelte.ts`
// already follows for `PluginKey`).
import type { Attrs, Fragment, Mark, NodeType, Slice } from "@tiptap/pm/model";
// `ViewMutationRecord` is ProseMirror's own input to `ignoreMutation`: a DOM
// `MutationRecord` plus the synthetic `{ type: 'selection' }` the view also
// feeds node views. Imported as a TYPE (erased at build), so it names the real
// shape instead of the former `any` without adding a runtime package.
import type { ViewMutationRecord } from "@tiptap/pm/view";
import type { Transaction } from "@tiptap/pm/state";
import { createLowlight, common } from "lowlight";
import { CodeBlock } from "@tiptap/extension-code-block";
import { codeBlockHighlightPlugin } from "./code-block-decorations.js";
// `mergeAttributes` as a VALUE, and INJECTED into `withGatedCodeLanguage` below.
//
// This file already carries `@tiptap/core` in its static graph — the code-block
// extension depends on it — so reading the merge from the same package adds no
// package to the graph, only a named binding. The file is not on the EAGER
// host barrel: `extensions.ts` reaches it through a dynamic
// `import('./code-block-highlight')`.
//
// The INJECTION is the point: a static value import of the merge is what put
// `code-block-language.ts` in the eager barrel. See
// docs/details/editor-code-blocks.md §The language render-gate.
import { mergeAttributes } from "@tiptap/core";
// The shared render-side gate for `codeBlock.language` — its own module because
// a server render needs it too and must not pull `lowlight` in to get it.
import { codeLanguageClass, withGatedCodeLanguage } from "./code-block-language.js";
import {
  buildLanguageOptions,
  compareLanguageLabels,
  GROUP_ORDER,
  type GroupedLanguageRow,
} from "./code-languages.js";
import {
  asNode,
  composedActiveElement,
  composedElementFromEvent,
  lastResortMount,
  listenOnVisualViewport,
  mountFromElement,
  setAriaControls,
  syncPortalTheme,
} from "./menu-dom.js";
import { liveEditor } from "./panel-focus.js";
import { handleMenuKeys } from "./roving.js";
import { createRafCoalescer } from "./state/raf-coalesce.js";
import { fireAndForget } from "./state/defer.js";
import { CODE_LANG_MENU_CLASS, EDITOR_OWNER_ATTR } from "./constants.js";
// The menu's id comes from the module that owns the id sequence, so the
// hydration-safety rule behind it is stated once (see `form-ids.svelte.ts`).
// A local module counter assigned here is the same init-time shape that rule
// exists to end — safe only because a tiptap extension hook builds this element
// imperatively, so it never exists during SSR.
import { nextFormUid } from "./state/form-ids.svelte.js";
import {
  attachBelowOrFlipAbove,
  clampLeft,
  CODE_LANG_MENU_GAP_PX,
  getViewport,
  scrollItemIntoContainer,
} from "./placement.js";
import { MAX_CONTENT_WALK_DEPTH } from "./safe-content.js";

// highlight.js grammars — `common` (~35 grammars) ships synchronously with
// the code-block chunk; the few ops-y grammars missing from it are loaded
// lazily so a page without a code block never pays for them. The extra
// grammars register asynchronously; `buildLanguageMenu` reads whichever are
// available at open time, unknown languages still fall back to auto/ plaintext.
//
// Portable note: `lowlight` is a module-singleton. A host that wants to add a
// grammar calls {@link registerLanguageGrammar} — NOT `lowlight.register()`
// directly, which never reaches `languageSetVersion`, the memo key for the
// language menu. See docs/details/editor-code-blocks.md §Grammar loading.
//
// The check icon carries the `code-lang-ic` class, the chevron is decorative.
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
 * for `getGroupedLanguageRows`: the set has exactly one mutation point, so a
 * counter is a cheaper and more reliable change key than re-deriving a
 * fingerprint of the whole language list on every read. */
let languageSetVersion = 0;

/**
 * Drop the grammar-load memo so the next `ensureExtraGrammars()` retries.
 *
 * **A TEST seam, on the rewiring surface only** — same treatment as
 * `resetPlatformMemo`. The three module-level singletons have exactly one
 * mutation point each, which is what makes the version a reliable memo key in
 * production and precisely what makes them untestable in isolation: once any
 * test registers the grammars, every later assertion about loading, retrying,
 * or a late registration reads `extrasRegistered === true` and short-circuits.
 *
 * Deliberately NOT re-exported from `index.ts`: a host calling it would
 * un-register the module's grammars and re-issue three dynamic imports on the
 * next code block, with no production reason to want that.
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
 * Register a grammar a host ships, as the SUPPORTED alternative to reaching for
 * `lowlight` directly.
 *
 * `lowlight` is a module singleton and is deliberately not on any rewire
 * surface, so a host has exactly one supported way to add a language — and the
 * point of this function is the two lines a direct `register()` would skip:
 *
 *  - **the invalidation.** `languageSetVersion` is the memo key for
 *    `getGroupedLanguageRows` (the language menu) and the gate `labelForId`
 *    reads. Without the bump, a host grammar highlights correctly in a document
 *    but never appears in the menu and never resolves a label — the worst kind
 *    of half-working, because the feature looks present.
 *  - **the named argument.** `lowlight.register` takes a record keyed by name;
 *    this takes the name and the grammar separately, which is the shape a host
 *    has them in, and it makes the version bump impossible to omit.
 *
 * `name` is a highlight.js language name — the id the document stores and the
 * menu selects. `labelForId` in `code-languages.ts` falls back to the id when
 * the catalog has no entry, so an uncatalogued grammar lands in the trailing
 * "Other" group with its own name as the label rather than disappearing.
 *
 * Safe to call before or after a menu has been built, and safe to call twice.
 * On the `internals` seam only. A host that wants a different LABELLING or
 * GROUPING for its grammar wants the catalog (`code-languages.ts`), not this.
 */
export function registerLanguageGrammar(name: string, grammar: unknown): void {
  if (!name || typeof name !== "string") {
    throw new Error("Editor: registerLanguageGrammar needs a grammar name.");
  }
  if (!grammar) throw new Error(`Editor: registerLanguageGrammar needs a grammar for "${name}".`);
  lowlight.register({ [name]: grammar as never });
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
 * once (and a first open made before the chunks land simply shows the `common`
 * set, then rebuilds once they arrive). A failed load (offline chunk) resolves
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
 * MODULE-LOCAL in intent, exported for its tests: both call sites are in this
 * file (`onCreate` and `onTransaction` below), and its sibling
 * `ensureExtraGrammars` is the one on the `internals` seam because a host
 * writing its own code-block extension needs the promise-returning form, not
 * this void probe. The two tests that exercise the step gate import it from
 * here, which is the same trade `server/word/convert.ts` documents for its
 * budget constants — an `export` that exists so a test can reach a real internal
 * is a seam; one that exists because nobody checked is not.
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

// The only class these DOM-built icons carry. Named because
// `components/a11y.dom.test.ts`'s class-existence fence reads class names off the
// code that builds DOM, and the name reaches the page as a literal argument to
// `buildIcon` — a value two functions from the `setAttribute` that consumed it,
// so no pattern reading the assignment could see it. Setting it here, next to
// the `setAttribute` that writes it, keeps the name where the fence looks.
const ICON_CLASS = "code-lang-ic";

// DOM-built icons (a strict Trusted-Types CSP blocks `innerHTML` sinks,
// including `template.innerHTML`): both share one builder so the check and the
// chevron cannot drift. It takes no class — the one icon that wants one applies
// it, which is what keeps the name adjacent to the `setAttribute` above rather
// than a parameter threaded through a signature.
function buildIcon(pathD: string): SVGSVGElement {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", pathD);
  svg.append(path);
  return svg;
}

function buildChevron(): SVGSVGElement {
  return buildIcon("m6 9 6 6 6-6");
}

function buildCheck(): SVGSVGElement {
  const svg = buildIcon("M20 6 9 17l-5-5");
  svg.setAttribute("class", ICON_CLASS);
  return svg;
}

// The language menu factory, extracted from the `addNodeView` closure so the
// menu construction is testable in jsdom (the node view itself needs a live
// editor). The node view supplies the current language and the pick/close
// callbacks; the factory owns the DOM: `.ed-panel` chrome, `ed-item`-style
// rows, and the shared floating-menu keydown contract.

export type LanguageMenuRow = { value: string; label: string; row: HTMLButtonElement };

export type LanguageMenu = {
  el: HTMLDivElement;
  /** Scroll container (`.code-lang-list`) — the outer `el` never scrolls. */
  listEl: HTMLDivElement;
  rows: LanguageMenuRow[];
  /** Re-mark the row matching `language` (aria-selected + .is-on). */
  syncSelection: (language: string) => void;
  /**
   * Release the `aria-controls` token this menu wrote onto its trigger.
   *
   * Returned rather than re-derived by the caller, because
   * `setAriaControls` is set-then-release: a re-derived release WRITES the
   * token and then removes it, so its ownership check — "is the trigger
   * still pointing at MY id?" — compares the value it just wrote and cannot
   * fail. The real handle is the only one whose check means anything.
   */
  releaseAriaControls: () => void;
};

/** Used by the menu factory and by the node view's open-menu re-sync (which
 * holds the same rows). */
function markSelectedRow(rows: LanguageMenuRow[], language: string): void {
  for (const { value, row } of rows) {
    const on = value === language;
    row.classList.toggle("is-on", on);
    row.setAttribute("aria-selected", on ? "true" : "false");
  }
}

// The grouped language rows, memoized on the grammar-set SHAPE: build and
// alphabetize happen once per `languageSetVersion`, not once per read and not
// once per menu open. A derived fingerprint
// (`listLanguages().slice().sort().join('|')`) would put the cost on the wrong
// path — this is reached from `labelForId` → `labelFor` → the node view's
// `update`, i.e. on EVERY code-block re-render, so each one paid an array
// allocation, a copy, a sort and a join — all to conclude the key was
// unchanged. Extra grammars still invalidate exactly once.
let groupedRowsMemo: {
  version: number;
  rows: GroupedLanguageRow[];
  /** value -> label, the same walk the rows are built from. A `Map` lookup
   * rather than a scan: `labelForId` runs on the node view's `update`, i.e. on
   * every code-block re-render (every keystroke while the caret is inside a
   * block), and the row walk is ~40 items plus up to 5 headers. The map is
   * built in the same pass that builds the rows, so it cannot fall out of step
   * with them. */
  labels: Map<string, string>;
} | null = null;

function getGroupedLanguageRows(): GroupedLanguageRow[] {
  return groupedLanguageCatalog().rows;
}

/** The grouped rows plus the value→label map, memoized against the grammar
 * set. One function so the two can never disagree about what the catalog is. */
function groupedLanguageCatalog(): NonNullable<typeof groupedRowsMemo> {
  if (groupedRowsMemo && groupedRowsMemo.version === languageSetVersion) return groupedRowsMemo;
  const options = buildLanguageOptions(lowlight.listLanguages());
  const byGroup = new Map<string, typeof options>();
  for (const opt of options) {
    const g = opt.group;
    const arr = byGroup.get(g);
    if (arr) arr.push(opt);
    else byGroup.set(g, [opt]);
  }
  for (const arr of byGroup.values()) arr.sort((a, b) => compareLanguageLabels(a.label, b.label));
  const rows: GroupedLanguageRow[] = [];
  const labels = new Map<string, string>();
  for (const group of GROUP_ORDER) {
    const bucket = byGroup.get(group);
    if (!bucket?.length) continue;
    rows.push({ kind: "header", group });
    for (const { value, label } of bucket) {
      rows.push({ kind: "item", value, label, group });
      // First writer wins, so the ORDER the grouped rows present cannot
      // change which label a duplicated value resolves to.
      if (!labels.has(value)) labels.set(value, label);
    }
  }
  groupedRowsMemo = { version: languageSetVersion, rows, labels };
  return groupedRowsMemo;
}

export function buildLanguageMenu(opts: {
  currentLanguage: string | null;
  trigger: HTMLButtonElement | null;
  ownerId?: string | null;
  names?: CodeBlockNames;
  onPick: (language: string) => void;
  /** Escape path — refocuses the trigger (shared floating-menu contract). */
  onClose: () => void;
  /**
   * Tab path — dismisses WITHOUT refocusing, because the browser is about to
   * move focus on by its own and the trigger is the wrong place to start from.
   *
   * This has to be a separate callback rather than a flag, and the reason is
   * specific to this surface: the trigger is a button INSIDE the ProseMirror
   * document. Refocusing it put focus back inside the `contenteditable`, so
   * the browser's next Tab stop was a control in the document — the user was
   * teleported backwards out of wherever they were tabbing to and into the
   * code block they were editing. The panel consumers of `handleMenuKeys`
   * already pass a non-refocusing close. See
   * docs/details/editor-code-blocks.md §The node view.
   *
   * Defaults to `onClose`, so a host that does not care passes nothing.
   */
  onTabOut?: () => void;
}): LanguageMenu {
  const el = document.createElement("div");
  el.className = `ed-panel ed-panel--menu ${CODE_LANG_MENU_CLASS}`;
  if (opts.ownerId) el.setAttribute(EDITOR_OWNER_ATTR, opts.ownerId);
  // No role on the outer panel: the listbox role lives on `listEl`, the
  // scroll container, so the panel stays a plain container.
  // Per-instance dark theme: the menu mounts on body (or shadow root),
  // outside the wrap's [data-theme] subtree.
  syncPortalTheme(opts.trigger, el);
  const rows: LanguageMenuRow[] = [];

  const listEl = document.createElement("div");
  listEl.className = "code-lang-list";
  listEl.id = nextFormUid("code-lang-list");
  listEl.setAttribute("role", "listbox");
  listEl.setAttribute("aria-label", opts.names?.language ?? "Code language");
  el.append(listEl);

  // Trigger wiring: the picker button owns the open listbox while mounted.
  // Removed again on close (see the wrapped onClose below and the node view's
  // own close paths, which remove the menu element directly).
  const releaseAriaControls = setAriaControls(opts.trigger, listEl.id);
  const wrappedOnClose = () => {
    releaseAriaControls();
    opts.onClose();
  };
  // Both halves of the teardown, and only the `aria-controls` half runs for
  // Tab — the same unwire, a different focus policy (see `onTabOut`).
  const wrappedOnTabOut = () => {
    releaseAriaControls();
    (opts.onTabOut ?? opts.onClose)();
  };

  // Build the check icon once per menu (not once per row): ~40 rows share the
  // same static SVG, so clone it into each row instead of constructing per row.
  const checkTpl = buildCheck();

  const addRow = (value: string, label: string, group?: string) => {
    const row = document.createElement("button");
    row.type = "button";
    row.className = "code-lang-opt";
    row.setAttribute("role", "option");
    row.setAttribute("tabindex", "-1");
    if (group) row.dataset.group = group;
    row.append(checkTpl.cloneNode(true));
    const lbl = document.createElement("span");
    lbl.className = "code-lang-opt-label";
    lbl.textContent = languageName(value, label, opts.names);
    row.append(lbl);
    row.addEventListener("click", () => opts.onPick(value));
    listEl.append(row);
    rows.push({ value, label, row });
  };

  addRow("", "auto");
  for (const item of getGroupedLanguageRows()) {
    if (item.kind === "header") {
      const header = document.createElement("div");
      header.className = "code-lang-group";
      header.setAttribute("role", "presentation");
      header.dataset.group = item.group;
      header.textContent =
        opts.names?.[item.group.toLowerCase() as Lowercase<typeof item.group>] ?? item.group;
      listEl.append(header);
    } else {
      addRow(item.value, item.label, item.group);
    }
  }
  // Keep the current language pickable even if no grammar matches it (e.g. a
  // language removed from the bundle after it was saved).
  const current = opts.currentLanguage ?? "";
  if (current && !rows.some((r) => r.value === current)) {
    addRow(current, current);
  }

  // Shared floating-menu contract: Escape refocuses the trigger, Tab
  // dismisses without it (browser focus moves on), arrows rove the rows.
  el.addEventListener("keydown", (e) => {
    handleMenuKeys(e, {
      container: listEl,
      itemSelector: ".code-lang-opt:not([hidden])",
      close: e.key === "Tab" ? wrappedOnTabOut : wrappedOnClose,
      trigger: opts.trigger,
    });
  });

  function syncSelection(language: string) {
    markSelectedRow(rows, language);
  }

  return { el, listEl, rows, syncSelection, releaseAriaControls };
}

// The ProseMirror NodeView, as a factory rather than a closure inside
// `addNodeView`, so `update`/`stopEvent`/`destroy` are testable in jsdom with
// stub editors (the node view itself needs a live editor).

export type CodeBlockViewProps = {
  /** The host's wording, read at each draw. */
  names?: () => CodeBlockNames | undefined;
  node: { type: { name: string }; attrs: Record<string, unknown> };
  /**
   * The node view's own handle on the instance.
   *
   * A structural subset rather than a full `Editor`, because a node view only
   * needs these three. `isDestroyed` is on it deliberately: it is the field
   * `liveEditor` reads, so the node view's captures go through the module's
   * liveness seam instead of acting on a destroyed instance.
   */
  editor: {
    isDestroyed: boolean;
    isEditable: boolean;
    // The real signatures, not `unknown`: these members are CONTRAVARIANT, so a
    // parameter type wider than ProseMirror's makes the whole props type reject
    // tiptap's own `NodeViewRendererProps` — which is what forced the erased
    // hand-off `addNodeView` used to need. Types only, so no new dependency.
    view: { dispatch: (tr: Transaction) => void; focus: () => void };
    state: {
      tr: {
        setNodeMarkup: (
          pos: number,
          type?: NodeType | null,
          attrs?: Attrs | null,
          marks?: readonly Mark[],
        ) => Transaction;
      };
    };
  };
  getPos: () => number | undefined | null;
};

export type CodeBlockNodeView = {
  dom: HTMLDivElement;
  contentDOM: HTMLElement;
  update: (updatedNode: { type: { name: string }; attrs: Record<string, unknown> }) => boolean;
  destroy: () => void;
  // `ViewMutationRecord` is the exact type tiptap's `NodeViewRenderer` passes
  // and the synthetic `{ type: 'selection' }` it also produces, so the node
  // view stays assignable without widening to `any`.
  ignoreMutation: (mutation: ViewMutationRecord) => boolean;
  stopEvent: (event: Event) => boolean;
};

/**
 * The code-block node view: the `pre > code` surface, the edit-mode language
 * picker, and the language menu it owns.
 *
 * The node view does NOT own the `language` gate — `codeLanguageClass` in
 * `code-block-language.ts` does, so the markdown fence and a server render are
 * covered by the same predicate — and it does not own the catalog either. See
 * docs/details/editor-code-blocks.md §The node view.
 */
type CodeBlockNames = NonNullable<EditorLabels["codeBlock"]>;

/** A language keeps its own name; only the two entries that are words are the host's. */
function languageName(value: string, label: string, names: CodeBlockNames | undefined): string {
  if (!value) return names?.auto ?? label;
  return (value === "plaintext" ? names?.plainText : undefined) ?? label;
}

export function createCodeBlockNodeView(props: CodeBlockViewProps): CodeBlockNodeView {
  let node = props.node;
  const editor = props.editor;
  const getPos = props.getPos;

  const container = document.createElement("div");
  container.className = "code-block-node";

  const pre = document.createElement("pre");
  pre.tabIndex = 0;
  pre.setAttribute("role", "region");
  pre.setAttribute("aria-label", props.names?.()?.codeBlock ?? "Code block");
  const code = document.createElement("code");
  pre.append(code);
  container.append(pre);

  // Edit-mode language picker. A custom dropdown instead of a native
  // <select>: native popups are OS-drawn and ignore page CSS, so the options
  // could not be styled. It reuses the editor's floating-panel idiom
  // (`.ed-panel` chrome, `ed-item`-style rows, group labels).
  //
  // It mounts through `menuMountTarget` — the editor's `.tiptap-wrap` when one
  // exists, else the shadow root, else `document.body`. It is FIXED
  // positioned, so an `overflow: hidden` ancestor cannot clip it either way;
  // the wrap is preferred over the body because a portalled node outside the
  // wrap's subtree would not inherit its `data-theme` — which is why
  // `.code-lang-menu` is ALSO a token scope in tokens.css. `document.body` is
  // the last resort, for a host that renders no wrap — and also the only case
  // where the portal Ctrl+F bridge in `mount-editor.ts` can actually fire.
  let trigger: HTMLButtonElement | null = null;
  let labelEl: HTMLSpanElement | null = null;
  let menu: HTMLDivElement | null = null;
  let menuListEl: HTMLDivElement | null = null;
  // The menu's OWN `aria-controls` release — the handle the factory created
  // when it wrote the token onto the trigger.
  //
  // It was NOT returned by the factory, so the node view had to re-derive one
  // with `setAriaControls(trigger, id)()`. That helper is
  // set-then-release: it WRITES the token and then removes it, so the
  // release's ownership check — "is the trigger still pointing at MY id?" —
  // compares the value it just wrote and is therefore a tautology. The
  // attribute was always stripped, whoever owned it, which is exactly the
  // hazard the check exists for ("a surface tearing down asynchronously
  // strips the value its replacement just wrote").
  let releaseMenuAria: (() => void) | null = null;
  let open = false;
  let rows: LanguageMenuRow[] = [];
  let rebuildPending = false;
  // The current menu's own selection-marking function, captured by
  // `buildMenu` so `syncSelection` has one implementation.
  let syncMenuSelection: (language: string) => void = () => {};

  if (editor.isEditable) {
    trigger = document.createElement("button");
    trigger.type = "button";
    trigger.className = "code-lang-btn";
    trigger.setAttribute("aria-haspopup", "listbox");
    trigger.setAttribute("aria-expanded", "false");
    labelEl = document.createElement("span");
    labelEl.className = "code-lang-label";
    trigger.append(buildChevron());
    trigger.prepend(labelEl);
    const initialLanguage = (node.attrs.language as string) ?? "";
    const initialLang = labelForId(initialLanguage) ?? initialLanguage;
    code.className = codeLanguageClass(initialLanguage);
    showLanguage(initialLanguage, initialLang);

    trigger.addEventListener("click", () => (open ? close(true) : openMenu()));
    trigger.addEventListener("keydown", (e) => {
      // stopEvent keeps these away from ProseMirror; without
      // preventDefault, Enter/Space would also fire a native click and
      // immediately toggle the menu back closed. ArrowUp opens like
      // ArrowDown (APG listbox pattern).
      if (e.key === "ArrowDown" || e.key === "ArrowUp" || e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        openMenu();
      }
    });
    container.append(trigger);
  }

  /** The picker button's text and its name. */
  function showLanguage(language: string, label: string) {
    const names = props.names?.();
    const shown = language ? languageName(language, label, names) : "";
    if (labelEl) labelEl.textContent = shown;
    trigger?.setAttribute(
      "aria-label",
      `${names?.language ?? "Code language"}: ${shown || (names?.auto ?? "auto")}`,
    );
  }

  function labelFor(language: string): string {
    if (!language) return "auto";
    // The memoized catalog's label, then the raw grammar id for a language
    // lowlight does not know (a stale persisted `language` attr, or one whose
    // grammar has not loaded yet).
    //
    // ONE source, not two. A snapshot of the open menu's rows would
    // duplicate the memoized catalog's own value→label map for the same
    // question, and the two can only ever disagree in the direction that is
    // WORSE: `buildLanguageMenu` labels a stale persisted id with the raw
    // id, and a snapshot would keep returning that even after a late
    // grammar registration gave the memo a real label. The memo is keyed on
    // `languageSetVersion` and self-invalidates; the `?? language` tail
    // covers the stale-id case on its own.
    return labelForId(language) ?? language;
  }

  function labelForId(language: string): string | undefined {
    // The memoized rows already cover every id `buildLanguageOptions` would
    // produce, so there is nothing to rebuild from `listLanguages()` here: a
    // fresh build could only ever resolve to the same labels, or to the
    // `undefined` that leaves the raw id as the label.
    //
    // A `Map` lookup, built in the same pass as the rows (so it cannot drift
    // from them) rather than a scan of them. This is on the node view's
    // `update`, i.e. every code-block re-render — every keystroke with the
    // caret in a block — and the row walk is ~40 items plus up to 5 headers.
    return groupedLanguageCatalog().labels.get(language);
  }

  function setLanguage(language: string | null) {
    // LIVENESS, like every other read of the instance in this file. The
    // documented exemption covers the extension hooks, which tiptap hands
    // the instance to directly; the node view is a FOURTH entry point and not
    // one of them, and it is the one that can act on a STALE POSITION.
    // `getPos()` is valid as of the last reconciliation, so an undo, a
    // remote edit, or a `deleteTable` on the parent row while the language
    // menu is open still returns a number — and `setNodeMarkup` then writes
    // `language` onto whatever node now occupies that slot. A number is not
    // a liveness check.
    const ed = liveEditor(editor as unknown as Editor);
    if (!ed) return;
    const pos = getPos();
    if (typeof pos !== "number") return;
    ed.view.dispatch(
      ed.state.tr.setNodeMarkup(pos, undefined, {
        ...node.attrs,
        language: language || null,
      }),
    );
    ed.view.focus();
  }
  function buildMenu() {
    const owner = trigger?.closest(".tiptap")?.getAttribute(EDITOR_OWNER_ATTR) ?? "";
    const m = buildLanguageMenu({
      currentLanguage: (node.attrs.language as string | null) ?? null,
      trigger,
      ownerId: owner,
      names: props.names?.(),
      onPick: (value) => {
        setLanguage(value || null);
        close(false);
      },
      onClose: () => close(true),
      // No refocus: see `onTabOut`. `close(false)` is this node view's
      // own spelling of "dismiss without reclaiming the trigger".
      onTabOut: () => close(false),
    });
    rows = m.rows;
    // Values, not DOM: `labelFor` reads the module-level memo, which
    // re-validates itself, so there is nothing to keep here at all. Holding
    // the row ELEMENTS to answer it pinned ~40 detached buttons (each with a
    // cloned icon) per code block for the editor's lifetime.
    //
    // Delegate to the factory's own implementation rather than keeping a
    // second copy in the node view: `markSelectedRow` is shared.
    syncMenuSelection = m.syncSelection;
    menuListEl = m.listEl;
    // The factory's own release handle, kept so the close path unwires the
    // token it actually wrote — rather than re-deriving one, whose
    // ownership check cannot fail.
    releaseMenuAria = m.releaseAriaControls;
    return m.el;
  }

  function syncSelection() {
    if (!menu) return;
    syncMenuSelection((node.attrs.language as string) ?? "");
  }
  function positionMenu() {
    if (!menu || !trigger) return;
    // **ONE layout read, and it is a rect.** `menu.offsetWidth` and
    // `menu.offsetHeight` are two SEPARATE property reads, and each one
    // flushes the pending layout — so the pair costs two forced layouts back
    // to back, on every reposition frame the language menu is open.
    //
    // `getBoundingClientRect()` gives the width and the height from ONE
    // read, and `position: fixed` makes the box position-independent — so
    // the two numbers are the same ones, at the cost of one layout.
    const rect = trigger.getBoundingClientRect();
    const menuRect = menu.getBoundingClientRect();
    const vp = getViewport();
    const top = attachBelowOrFlipAbove(rect, menuRect.height, vp.height, CODE_LANG_MENU_GAP_PX);
    const left = clampLeft(rect.right - menuRect.width, menuRect.width, vp.width);
    menu.style.left = `${left}px`;
    menu.style.top = `${top}px`;
  }

  /**
   * Where the language menu mounts. `lastResortMount` can still answer `null`,
   * on the server and in the window where `document.body` does not exist yet —
   * so the `.append(menu)` below is visibly the thing that would throw rather
   * than being protected by a lie.
   */
  function menuMountTarget(): HTMLElement | DocumentFragment | null {
    return lastResortMount(mountFromElement(trigger));
  }

  function onDocPointerDown(e: PointerEvent) {
    const target = composedElementFromEvent(e);
    if (
      menu &&
      !(target && menu.contains(target)) &&
      !(trigger && target && trigger.contains(target))
    ) {
      close(false);
    }
  }
  // Repositioning is rAF-coalesced. `onWindowChange` is registered as a
  // CAPTURE-phase scroll listener, so it fires for the editor's own
  // 10,000px content scroller too, and `positionMenu` costs three forced
  // layouts plus two style writes. Un-coalesced, a single scroll flick paid
  // that per event. Uses the shared `createRafCoalescer`, like every other
  // floating surface in the module.
  const positionCoalescer = createRafCoalescer();
  // The release for this menu's visual-viewport listeners, so teardown removes
  // from the same object even if the browser swapped it meanwhile. A handle
  // rather than the object, because that is what `listenOnVisualViewport`
  // closes over: the object is not reachable from here, so it cannot be the
  // thing that is re-read.
  //
  // SIBLING closure, not a nested one, so a controller declared where the
  // listeners are added is out of its scope at the `abort()`. Both are per-open
  // cycle state, so they belong together.
  let menuListeners: AbortController | null = null;
  let releaseViewport: (() => void) | null = null;
  function schedulePosition() {
    positionCoalescer.schedule(positionMenu);
  }
  function onWindowChange(e: Event) {
    // The menu's own internal scroll (its overflow-y list, e.g. from
    // focusing/arrowing to an out-of-view row) must not move it — only
    // scrolls of the page or other ancestors reposition. Reposition
    // instead of closing (panels/bubbles do the same), so scrolling the doc
    // with the picker open does not dismiss it.
    if (e.target === menu) return;
    // `asNode`, not `instanceof Node` — see `menu-dom.ts`'s note on realms.
    // In a cross-document editor this returned false for a press INSIDE the
    // menu, so `onWindowChange` repositioned the menu out from under the user
    // while they were scrolling its list.
    const target = asNode(e.target);
    if (target && menu?.contains(target)) return;
    schedulePosition();
  }

  function openMenu() {
    if (open || !trigger) return;
    open = true;
    // Late grammars (powershell/dockerfile/nginx) arrive async: rebuild the
    // open menu once so a first open made before the chunks land still
    // lists them, preserving scroll + focus. `ensureExtraGrammars` never
    // rejects (offline resolves silently), so a failed load simply rebuilds
    // nothing.
    //
    // One rebuild in flight per node view. Without it, a close→reopen before
    // the chunks land leaves two live `.then`s, both of which see
    // `open === true` and a non-null `menu` and so tear down and rebuild
    // the same menu twice. `knownAtOpen` is read INSIDE this guard for the
    // same reason: a reopen while a rebuild is in flight does not start
    // another one, so snapshotting the language count there built a ~40-entry
    // array for a comparison that was never made.
    if (!rebuildPending) {
      const knownAtOpen = lowlight.listLanguages().length;
      rebuildPending = true;
      fireAndForget(
        ensureExtraGrammars()
          .then(() => {
            if (!open || !menu) return;
            if (lowlight.listLanguages().length === knownAtOpen) return;
            // The scroll container is the inner `.code-lang-list`, not the
            // outer panel — preserving the outer's scrollTop was a no-op.
            const scrollTop = menuListEl?.scrollTop ?? 0;
            // Composed, not `document.activeElement`: inside a shadow root
            // the ambient read is the shadow HOST, so the rebuild could
            // never find the focused row and lost it on every open.
            const active = composedActiveElement();
            const focused = active && menu.contains(active) ? active : null;
            const focusedValue = rows.find((r) => r.row === focused)?.value;
            menu.remove();
            menu = buildMenu();
            syncSelection();
            menuMountTarget()?.append(menu);
            positionMenu();
            if (menuListEl) menuListEl.scrollTop = scrollTop;
            const refocus =
              (focusedValue ? rows.find((r) => r.value === focusedValue)?.row : null) ??
              rows.find((r) => r.value === ((node.attrs.language as string | null) ?? ""))?.row;
            refocus?.focus({ preventScroll: true });
          })
          .finally(() => {
            rebuildPending = false;
          }),
        // Same reason as the transaction-path site above: the `.then`
        // body tears down and rebuilds a menu, mounts it and restores
        // focus, all of which can throw against a node view that went
        // away while the chunks were loading. `finally` passes a
        // rejection through, and `ensureExtraGrammars` has already
        // logged the cause — so `fireAndForget`'s handler is the only
        // thing between a torn-down node view and a console error on
        // every open.
      );
    }
    menu = buildMenu();
    syncSelection();
    // The mount can be null (no document body yet): an open with nowhere to
    // mount leaves `menu` unappended rather than throwing out of a
    // `pointerdown` handler. The `trigger` below is still marked open either
    // way, so the menu is closable.
    menuMountTarget()?.append(menu);
    positionMenu();
    trigger.classList.add("is-open");
    trigger.setAttribute("aria-expanded", "true");
    // ONE controller per open, aborted by `close()`. A hand-written
    // add/remove pair leaks listeners per open→close cycle: three pairs
    // whose removal options have to be repeated verbatim, `true` for the
    // capture-phase two and nothing for the third. A per-open controller is
    // right rather than a per-NODEVIEW one: this menu belongs to one open
    // cycle.
    menuListeners = new AbortController();
    document.addEventListener("pointerdown", onDocPointerDown, {
      capture: true,
      signal: menuListeners.signal,
    });
    window.addEventListener("scroll", onWindowChange, {
      capture: true,
      signal: menuListeners.signal,
    });
    window.addEventListener("resize", onWindowChange, { signal: menuListeners.signal });
    // Captured once, and `close()` releases that same capture: the helper
    // owns both halves, so a mobile engine replacing the object mid-open
    // cannot leave two live listeners per open→close cycle.
    releaseViewport = listenOnVisualViewport(onWindowChange, undefined, menuListeners.signal);
    // Focus the current row so arrowing starts from the active language.
    const current = rows.find((r) => r.value === ((node.attrs.language as string | null) ?? ""));
    current?.row.focus({ preventScroll: true });
    if (current && menu && menuListEl) scrollItemIntoContainer(menuListEl, current.row);
  }

  function close(refocusTrigger: boolean) {
    if (!open) return;
    open = false;
    positionCoalescer.cancel();
    menu?.remove();
    menu = null;
    menuListEl = null;
    // The factory sets aria-controls on open; direct-close paths (pick,
    // click-away, destroy) bypass its wrapped onClose, so unwire here.
    // The Escape/Tab path runs through wrappedOnClose first, which is
    // harmless because the release is ownership-checked — it only removes
    // the token when the id still matches.
    //
    // The factory's OWN handle, not a re-derived one: `setAriaControls` is
    // set-then-release, so a re-derived release writes the token and then
    // removes it — the ownership check compares the value it just wrote and
    // cannot fail.
    releaseMenuAria?.();
    releaseMenuAria = null;
    // Release the row BUTTONS (each with a cloned icon) the removed menu
    // held. Two references to them, not one: `rows` is the node view's
    // alias, and `syncMenuSelection` is the menu FACTORY's `syncSelection`
    // — a closure over the factory's own `rows`. Dropping only the alias
    // left ~40 detached buttons per open→close cycle pinned for the
    // editor's lifetime. `labelFor` needs nothing from either — it reads the
    // module-level memo — so dropping both is complete.
    rows = [];
    syncMenuSelection = () => {};
    // Idempotent in both halves: `abort()` on an already-aborted controller is a
    // no-op, and nulling it means a second `close()` cannot reach a dead one.
    menuListeners?.abort();
    menuListeners = null;
    releaseViewport?.();
    releaseViewport = null;
    trigger?.classList.remove("is-open");
    trigger?.setAttribute("aria-expanded", "false");
    if (refocusTrigger) trigger?.focus();
  }

  return {
    dom: container,
    contentDOM: code,
    update: (updatedNode) => {
      if (updatedNode.type.name !== "codeBlock") return false;
      node = updatedNode;
      const language = (node.attrs.language as string) ?? "";
      code.className = codeLanguageClass(language);
      showLanguage(language, labelFor(language));
      if (open) syncSelection();
      return true;
    },
    // `destroy()` on the coalescer, not `cancel()`: this is the node view's
    // real teardown, and `cancel()` only drops the pending frame without
    // latching — so a queued position pass would still run against a
    // destroyed view if a listener ever outlived `close`. `close()` keeps
    // the `cancel()` because the menu can be reopened.
    destroy: () => {
      positionCoalescer.destroy();
      close(false);
    },
    ignoreMutation: (mutation) => mutation.type === "attributes",
    // `asNode`, not `instanceof Node` — see `menu-dom.ts`'s note on realms. In
    // a cross-document editor this returned false for a press on the language
    // trigger, so ProseMirror processed it as editor input instead.
    stopEvent: (event) => {
      const target = asNode(event.target);
      return (
        target !== null &&
        ((trigger !== null && trigger.contains(target)) || (menu !== null && menu.contains(target)))
      );
    },
  };
}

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
    // The factory's prop type is a STRUCTURAL SUBSET of what ProseMirror
    // passes, so the hand-off is checked member by member instead of erased
    // twice: `props` is tiptap's own type and the CALL below is what proves it
    // still satisfies `CodeBlockViewProps` (the factory stays testable against
    // stubs). Only the return is cast: `NodeViewRenderer` is tiptap's alias for
    // a function returning ProseMirror's `NodeView`, and the factory is
    // deliberately typed without either package's view type.
    const context = this.options.getLabelsContext;
    const renderer = (props: NodeViewRendererProps) =>
      createCodeBlockNodeView({ ...props, names: () => context?.().labels()?.codeBlock });
    return renderer as unknown as NodeViewRenderer;
  },
});
