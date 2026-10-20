import type { Editor } from '@tiptap/core';
// `Fragment` and `Slice` are model types; `Transaction` is a STATE type, and
// `@tiptap/pm/model` does not re-export it (same split `slash-command.svelte.ts`
// already follows for `PluginKey`).
import type { Fragment, Slice } from '@tiptap/pm/model';
import type { Transaction } from '@tiptap/pm/state';
import { createLowlight, common } from 'lowlight';
import { CodeBlockLowlight } from '@tiptap/extension-code-block-lowlight';
// `mergeAttributes` as a VALUE, and INJECTED into `withGatedCodeLanguage` below.
//
// This file already carries `@tiptap/core` in its static graph —
// `@tiptap/extension-code-block-lowlight` depends on it — so reading
// `mergeAttributes` from the same package adds no package to the graph, only a
// named binding. It is not on the EAGER host barrel: `extensions.ts` reaches
// this file through a dynamic `import('./code-block-highlight')`, and the only
// static edge to it is `internals.ts`'s, whose eager cost is documented.
//
// The INJECTION is the point. `code-block-language.ts` used to import
// `mergeAttributes` itself, which put a static `@tiptap/core` value import
// into a file that `extensions.ts` — and therefore the public barrel — imports
// statically. See that file's header for the whole argument.
import { mergeAttributes } from '@tiptap/core';
// The shared render-side gate for `codeBlock.language` — its own module because
// the DOCX export needs it too and must not pull `lowlight` in to get it.
import { codeLanguageClass, withGatedCodeLanguage } from './code-block-language';
import {
	buildLanguageOptions,
	compareLanguageLabels,
	GROUP_ORDER,
	type GroupedLanguageRow
} from './code-languages';
import {
	asNode,
	composedActiveElement,
	composedElementFromEvent,
	lastResortMount,
	listenOnVisualViewport,
	mountFromElement,
	setAriaControls,
	syncPortalTheme
} from './menu-dom';
import { liveEditor } from './panel-focus';
import { handleMenuKeys } from './roving';
import { createRafCoalescer } from './state/raf-coalesce';
import { fireAndForget } from './state/defer';
// The menu's id comes from the module that owns the id sequence, so the
// hydration-safety rule behind it is stated once (see `form-ids.svelte.ts`).
// A local module counter assigned here is the same
// init-time shape that rule exists to end — safe only because a tiptap extension
// hook builds this element imperatively, so it never exists during SSR.
import { nextFormUid } from './state/form-ids.svelte';
import {
	attachBelowOrFlipAbove,
	clampLeft,
	CODE_LANG_MENU_GAP_PX,
	getViewport,
	scrollItemIntoContainer
} from './placement';
import { MAX_CONTENT_WALK_DEPTH } from './safe-content';

// highlight.js grammars — `common` (~35 grammars) ships synchronously with
// the code-block chunk; the few ops-y grammars missing from it are loaded
// lazily so a page without a code block never pays for them. The extra
// grammars register asynchronously; `buildLanguageMenu` reads whichever are
// available at open time, unknown languages still fall back to auto/ plaintext.
//
// Portable note: `lowlight` is a module-singleton. A host that wants to add a
// grammar calls {@link registerLanguageGrammar} — NOT `lowlight.register()`
// directly. `lowlight` is not on any rewire surface, so a direct call is
// invisible here and never reaches `languageSetVersion`, which is the memo key
// for the language menu: the grammar would register and then never appear in
// `getGroupedLanguageRows` or resolve in `labelForId`, permanently. That gap is
// why the module had two contradictory policies — `code-languages.ts` documents
// grammar registration as a SUPPORTED extension point and builds its
// `Object.hasOwn` defence around a host doing it, while this header forbade it.
// Both are now true: registration is supported, through one function. The check
// icon carries the `code-lang-ic` class, the chevron is decorative.
export const lowlight = createLowlight(common);

let extrasRegistered = false;
let extrasPromise: Promise<void> | null = null;
/**
 * Editors with an extra-grammar load in flight, stamped with the {@link
 * grammarEpoch} they were pinned at.
 *
 * **A `WeakMap` of epochs rather than a `WeakSet` of presence**, and the reason is
 * `resetGrammarMemo`. A `WeakSet` cannot be cleared, so a reset could not release
 * an editor left behind by a FAILED load — and because the entry guard's first
 * term (`extrasRegistered`) becomes false after a reset, it fell through to the
 * second and stayed pinned for the editor's lifetime. Stamping each entry with
 * the epoch makes "pinned" a comparison the reset invalidates precisely, and it
 * self-heals: the next attempt stamps the new epoch and the stale entry is
 * unreachable.
 *
 * A side-channel boolean ("a reset happened") was the first shape and it was
 * wrong in the other direction — it can only be set, never cleared, so it
 * disabled the guard for good rather than for one reset.
 */
const warmingEditors = new WeakMap<Editor, number>();

/** Bumped only by {@link resetGrammarMemo}. See `warmingEditors`. */
let grammarEpoch = 0;
/**
 * Editors that asked for the extra grammars and are owed a repaint.
 *
 * **Why a set, when `warmingEditors` right above is a `WeakMap`.** `warmingEditors`
 * answers "is an import in flight for this editor" — a question about the FUTURE,
 * and a `WeakSet` is right because the answer stops mattering the moment the
 * editor dies. This one answers "is this editor's DOCUMENT currently
 * under-highlighted", which is true of every editor that asked until the grammars
 * actually land, so it has to outlive the request.
 *
 * That is the whole defect it exists to fix. The repaint used to hang off one
 * particular caller's `.then` — `warmExtraGrammars`'s — and that caller is
 * unreachable once its own guards fire: `.finally` releases the editor only on
 * success, and `extrasRegistered` short-circuits the entry. So after a failed
 * chunk load the editor was pinned twice over and the only successful retry is
 * the language menu's direct `ensureExtraGrammars()` call, which is a DIFFERENT
 * caller that repainted only the menu. A saved powershell/nginx block sat on
 * `highlightAuto` for the editor's lifetime. Making registration itself discharge
 * the debt means every retry path gets it — including a rewiring host calling
 * `ensureExtraGrammars` through `internals`, which has no node view at all.
 *
 * **Strong refs, pruned on every add.** The set is only non-empty while the
 * grammars are unregistered, and `awaitGrammarRegistration` drops destroyed
 * editors before adding, so what it holds is bounded by the live editors that
 * have a code block plus any destroyed since the last transaction — which is
 * what a `WeakSet` would have pruned for free. The cost of that bound is one
 * dead editor held until the next transaction on a surface that is already
 * failing to load its chunks; the alternative, a `WeakSet`, is not iterable, so
 * it cannot be drained at registration.
 */
const repaintOwed = new Set<Editor>();
/** Bumped ONLY when the registered-grammar set actually changes — i.e. in
 * `ensureExtraGrammars`'s `register()` success. This is the memo key for
 * `getGroupedLanguageRows`: the set has exactly one mutation point in the whole
 * module, so a counter is a cheaper and far more reliable change key than
 * re-deriving a `sort().join('|')` fingerprint of the whole language list on
 * every read. */
let languageSetVersion = 0;

/**
 * Drop the grammar-load memo so the next `ensureExtraGrammars()` retries.
 *
 * **A TEST seam, on the rewiring surface only** — same treatment as
 * `resetPlatformMemo`, and the reason this file has no testable failure path
 * without it. `extrasRegistered` / `extrasPromise` / `languageSetVersion` are
 * module-level singletons with exactly one mutation point, which is what makes
 * `languageSetVersion` a reliable memo key in production and precisely what
 * makes them untestable in isolation: once any test registers the grammars,
 * every later assertion about loading, retrying, or a late registration reads
 * `extrasRegistered === true` and short-circuits. A failure-path test would
 * otherwise have to `vi.resetModules()` plus a rejecting mock of three static
 * grammar specifiers, poisoning every other test in the file.
 *
 * Deliberately NOT re-exported from `index.ts`: a host calling it would
 * un-register the module's grammars and re-issue three dynamic imports on the
 * next code block, with no production reason to want that.
 *
 * **It resets ALL FIVE module singletons, not the three it started with.**
 * `warmingEditors` and `repaintOwed` are the same kind of thing: module-level
 * state with one writer each, whose value is only ever "the load has not
 * succeeded yet". Leaving them out meant a reset left an editor from a FAILED
 * load permanently pinned at `warmingEditors.has(editor)` — the entry guard's
 * first term is false after a reset, so it falls to the second, which is still
 * true — and an editor still in `repaintOwed` whose repaint nobody would drain.
 * The three that were reset were the three that had been observed; a partial
 * reset is worse than none, because it looks like it worked.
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
 * Safe to call before or after a menu has been built, and safe to call twice:
 * `lowlight.register` replaces, and the version bump is a counter.
 *
 * On the `internals` seam only. This is an extension point, but a small one:
 * a host that wants a different LABELLING or GROUPING for its grammar wants the
 * catalog (`code-languages.ts`), not this.
 */
export function registerLanguageGrammar(name: string, grammar: unknown): void {
	if (!name || typeof name !== 'string') {
		throw new Error('Editor: registerLanguageGrammar needs a grammar name.');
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
			import('highlight.js/lib/languages/powershell').then((m) => m.default),
			import('highlight.js/lib/languages/dockerfile').then((m) => m.default),
			import('highlight.js/lib/languages/nginx').then((m) => m.default)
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
type DocNode = Editor['state']['doc'];

/** Every `codeBlock` position in the document, in document order. Used both
 * to decide whether the editor needs the extra grammars at all and to repaint
 * every block when they land. ALL of them, not the first: a document whose
 * `nginx` block is second never left `highlightAuto` after the grammars
 * registered.
 *
 * Walks an explicit stack instead of `doc.descendants` so it can carry a
 * DEPTH. The `descendants` callback receives `(node, pos, parent, index)` and
 * no depth, so it cannot enforce a cap — and neither `Node.fromJSON` nor the
 * content validator does: a stored document nested past
 * `MAX_CONTENT_WALK_DEPTH` is accepted and loaded, then overflowed the stack
 * here. Every other tree walker in the module is capped; the seven
 * (`hasSafeContentAttributes`, `isContentNode`, `sanitizeExportImages`,
 * `inlineLocalExportImages`, `fragmentHasCodeBlock`, `hasCodeBlock` and
 * `mount-editor.ts`'s clipboard `text/html` walk) all cap. Past the cap the
 * subtree is skipped, so a code block nested too deep is simply left
 * unhighlighted.
 *
 * `fragmentHasCodeBlock` and `hasCodeBlock` cap at `CODE_BLOCK_SEARCH_DEPTH`
 * rather than the module depth, on purpose — see their own comments; they are
 * on the keystroke path and ask a different question.
 *
 * Child positions use ProseMirror's own arithmetic (see `Fragment#nodesBetween`:
 * a child at offset `o` within a node at `p` sits at `p + 1 + o`). */
function codeBlockPositions(editor: Editor): number[] {
	if (!liveEditor(editor)) return [];
	const out: number[] = [];
	const visit = (node: DocNode, pos: number, depth: number) => {
		if (depth > MAX_CONTENT_WALK_DEPTH) return;
		if (node.type.name === 'codeBlock') out.push(pos);
		node.forEach((child: DocNode, offset: number) => visit(child, pos + 1 + offset, depth + 1));
	};
	visit(editor.state.doc, 0, 0);
	return out;
}

/** How deep `hasCodeBlock` and `fragmentHasCodeBlock` below have to look.
 *
 * **The generic content cap, because the hand-count of "legal parents" was
 * wrong.** It read `codeBlock` as a BLOCK node and enumerated its parents —
 * `doc`, `blockquote`, `listItem`, `taskItem`, `tableCell` — counted the
 * deepest, and called the answer. That count ignores REPETITION, and every one
 * of those containers is its own legal parent: `blockquote` declares
 * `content: "block+"` and `listItem` declares `paragraph block*`, so both nest
 * inside themselves. `doc > bulletList > listItem > bulletList > listItem >
 * codeBlock` is doc-depth 5 — a code block in a sub-bullet, which is an
 * ordinary document, not an edge case.
 *
 * The cap was 4, one short. Measured against the real schema with a nested
 * `Editor`: a code block inside one list level reads at depth 3 and is found;
 * TWO levels, at depth 5, is accepted by the schema and NOT found. That is not
 * a rendering nicety. `hasCodeBlock` gates both `warmExtraGrammars`' create-time
 * probe and `dischargeRepaints`, so a sub-bullet code block never warmed its
 * grammar AND — once the grammars did register from the language menu — was
 * skipped by the repaint that would have fixed it. The block rendered through
 * `highlightAuto` for the editor's lifetime.
 *
 * **And the "runs on EVERY transaction, so keep it shallow" rationale is stale.**
 * It was true when this was a full `codeBlockPositions` walk with an early
 * exit; the step gate replaced that (`mayIntroduceCodeBlock`, O(steps)) and the
 * full walk now runs only from `onCreate` and from `dischargeRepaints`, which
 * fires once per successful grammar load per waiting editor. Neither is a
 * per-keystroke path, so the cap is free to be correct.
 *
 * The early exit stays — it is what makes the POSITIVE case O(depth) instead of
 * O(document), and that is the case that runs when a document is full of code.
 * `MAX_CONTENT_WALK_DEPTH` is imported rather than re-declared because this
 * walk reads the same untrusted shape as the module's other six and a second
 * number here would be a second answer to one question. */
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
		if (node.type.name === 'codeBlock') {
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
 * same question asked two ways, and a step that inserts one into a SUBD-LIST
 * (doc-depth 5, legal, and what the hand-count missed) is recognised the same
 * way a top-level one is.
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
		if (node.type.name === 'codeBlock') {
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
			// than by re-entry here. That split is the fix — this `.finally` is
			// about not re-walking, and it is deliberately allowed to be the reason
			// the repaint could never come back through this path.
			.finally(() => {
				if (extrasRegistered) warmingEditors.delete(editor);
			})
	);
}

/**
 * Repaint every editor in `repaintOwed`, then empty the set.
 *
 * The `extrasRegistered` test is what keeps a FAILED load from spending a
 * dispatch over the document: `ensureExtraGrammars` resolves on failure (it
 * cannot reject), so the `.catch` arm never reaches here — but the guard states
 * the invariant rather than leaving it to the call graph, and the set is drained
 * only from `register()`'s success, which is already past it.
 *
 * `liveEditor` is the guard and also the prune: a destroyed instance is dropped
 * rather than repainted, which is why the set needs no teardown hook to stay
 * bounded. `hasCodeBlock` is the cost gate — `refreshCodeBlockDecorations`
 * walks the document twice on its own.
 *
 * Swap-then-clear, so a repaint that synchronously adds a new obligation (it
 * cannot today, but the order that costs nothing should be the safe one) lands
 * in the NEXT drain rather than being dropped.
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
	for (const owed of repaintOwed) {
		if (!liveEditor(owed)) repaintOwed.delete(owed);
	}
	repaintOwed.add(editor);
}

export function refreshCodeBlockDecorations(editor: Editor): void {
	const positions = codeBlockPositions(editor);
	if (positions.length === 0) return;
	try {
		const tr = editor.state.tr;
		tr.setMeta('addToHistory', false);
		// Suppresses the `update` EVENT only, not the ProseMirror re-render —
		// which is exactly what lets the repaint below happen without firing
		// the host's `onUpdate` (and so without marking the form dirty).
		tr.setMeta('preventUpdate', true);
		for (const pos of positions) {
			const node = editor.state.doc.nodeAt(pos);
			// Re-writing the same attrs makes the node view rebuild, which is
			// what re-runs the highlighter against the now-registered grammar.
			if (node) tr.setNodeMarkup(pos, undefined, { ...node.attrs });
		}
		editor.view.dispatch(tr);
	} catch {
		// A detached/destroyed view mid-rebuild. Nothing to do — `return` for
		// readability (an empty block would read as an oversight). Note this is
		// NOT a swallow of a real failure: a partially applied `tr` is never
		// dispatched, so the document is untouched and the next transaction
		// retries naturally.
	}
}

// The only class these DOM-built icons carry. Named because
// `components/a11y.test.ts`'s class-existence fence reads class names off the
// code that builds DOM, and the name reaches the page as a literal
// argument to `buildIcon` — a value two functions from the `setAttribute` that
// consumed it, so no pattern reading the assignment could see it. Renaming it
// left the check glyph in every code-block language menu unstyled with the
// suite green. Setting it here, next to the `setAttribute` that writes it,
// keeps the name where the fence looks.
const ICON_CLASS = 'code-lang-ic';

// DOM-built icons (a strict Trusted-Types CSP blocks `innerHTML` sinks,
// including `template.innerHTML`): both share one builder so the check and
// the chevron cannot drift. It takes no class — the one icon that wants one
// applies it, which is what keeps the name adjacent to the `setAttribute`
// above rather than a parameter threaded through a signature.
function buildIcon(pathD: string): SVGSVGElement {
	const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
	svg.setAttribute('viewBox', '0 0 24 24');
	svg.setAttribute('fill', 'none');
	svg.setAttribute('stroke', 'currentColor');
	svg.setAttribute('stroke-width', '2');
	svg.setAttribute('stroke-linecap', 'round');
	svg.setAttribute('stroke-linejoin', 'round');
	svg.setAttribute('aria-hidden', 'true');
	const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
	path.setAttribute('d', pathD);
	svg.append(path);
	return svg;
}

function buildChevron(): SVGSVGElement {
	return buildIcon('m6 9 6 6 6-6');
}

function buildCheck(): SVGSVGElement {
	const svg = buildIcon('M20 6 9 17l-5-5');
	svg.setAttribute('class', ICON_CLASS);
	return svg;
}

// ── Language menu factory ──────────────────────────────────────────────
// Extracted from the addNodeView closure so the menu construction is
// testable in jsdom (the node view itself needs a live editor). The node
// view supplies the current language and the pick/close callbacks; the
// factory owns the DOM: .ed-panel chrome, ed-item-style rows, and the
// shared floating-menu keydown contract.

export type LanguageMenuRow = { value: string; label: string; row: HTMLButtonElement };

export type LanguageMenu = {
	el: HTMLDivElement;
	/** Scroll container (`.code-lang-list`) — the outer `el` never scrolls. */
	listEl: HTMLDivElement;
	rows: LanguageMenuRow[];
	/** Re-mark the row matching `language` (aria-selected + .is-on). */
	syncSelection: (language: string) => void;
};

/** Used by the menu factory and by the node view's open-menu re-sync (which
 * holds the same rows). */
function markSelectedRow(rows: LanguageMenuRow[], language: string): void {
	for (const { value, row } of rows) {
		const on = value === language;
		row.classList.toggle('is-on', on);
		row.setAttribute('aria-selected', on ? 'true' : 'false');
	}
}

// ── Grouped language rows (memoized) ────────────────────────────────
// Build + alphabetize happens once per grammar-set SHAPE, not once per read
// and not once per menu open. Keyed on `languageSetVersion`, which moves only
// when `ensureExtraGrammars` registers — the single mutation point for the
// grammar set. Deriving a fingerprint instead —
// `listLanguages().slice().sort().join('|')` — puts the cost on the wrong path:
// this is reached from `labelForId` → `labelFor` → the node
// view's `update`, i.e. on EVERY code-block re-render, so before the menu had
// ever been opened each one paid an array allocation, a second from `slice()`,
// an O(n log n) sort and a ~400-char join — all to conclude the key was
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
		rows.push({ kind: 'header', group });
		for (const { value, label } of bucket) {
			rows.push({ kind: 'item', value, label, group });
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
	onPick: (language: string) => void;
	/** Escape path — refocuses the trigger (shared floating-menu contract). */
	onClose: () => void;
	/**
	 * Tab path — dismisses WITHOUT refocusing, because the browser is about to
	 * move focus on by its own and the trigger is the wrong place to start from.
	 *
	 * This has to be a separate callback rather than a flag, and the reason is
	 * specific to this surface: the trigger is a button INSIDE the
	 * ProseMirror document. Refocusing it put focus back inside the
	 * `contenteditable`, so the browser's next Tab stop was a control in the
	 * document — the user was teleported backwards out of wherever they were
	 * tabbing to and into the code block they were editing. The panel consumers
	 * of `handleMenuKeys` already pass a non-refocusing close, so the two
	 * surfaces sharing that handler were disagreeing; this is the code-block
	 * side catching up with the contract `handleMenuKeys` documents.
	 *
	 * Defaults to `onClose`, so a host that does not care passes nothing.
	 */
	onTabOut?: () => void;
}): LanguageMenu {
	const el = document.createElement('div');
	el.className = 'ed-panel ed-panel--menu code-lang-menu';
	if (opts.ownerId) el.setAttribute('data-ed-editor-owner', opts.ownerId);
	// No role on the outer panel: the listbox role lives on `listEl`, the
	// scroll container, so the panel stays a plain container.
	// Per-instance dark theme: the menu mounts on body (or shadow root),
	// outside the wrap's [data-ed-theme] subtree.
	syncPortalTheme(opts.trigger, el);
	const rows: LanguageMenuRow[] = [];

	const listEl = document.createElement('div');
	listEl.className = 'code-lang-list';
	listEl.id = nextFormUid('code-lang-list');
	listEl.setAttribute('role', 'listbox');
	listEl.setAttribute('aria-label', 'Code language');
	el.append(listEl);

	// Trigger wiring: the picker button owns the open listbox while mounted.
	// Removed again on close (see the wrapped onClose below and the node
	// view's own close paths, which remove the menu element directly).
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

	// Build the check icon once per menu (not once per row): ~40 rows share
	// the same static SVG, so clone it into each row instead of constructing
	// per row.
	const checkTpl = buildCheck();

	const addRow = (value: string, label: string, group?: string) => {
		const row = document.createElement('button');
		row.type = 'button';
		row.className = 'code-lang-opt';
		row.setAttribute('role', 'option');
		row.setAttribute('tabindex', '-1');
		if (group) row.dataset.group = group;
		row.append(checkTpl.cloneNode(true));
		const lbl = document.createElement('span');
		lbl.className = 'code-lang-opt-lbl';
		lbl.textContent = label;
		row.append(lbl);
		row.addEventListener('click', () => opts.onPick(value));
		listEl.append(row);
		rows.push({ value, label, row });
	};

	addRow('', 'auto');
	for (const item of getGroupedLanguageRows()) {
		if (item.kind === 'header') {
			const header = document.createElement('div');
			header.className = 'code-lang-group';
			header.setAttribute('role', 'presentation');
			header.dataset.group = item.group;
			header.textContent = item.group;
			listEl.append(header);
		} else {
			addRow(item.value, item.label, item.group);
		}
	}
	// Keep the current language pickable even if no grammar matches
	// (e.g. a language removed from the bundle after it was saved).
	const current = opts.currentLanguage ?? '';
	if (current && !rows.some((r) => r.value === current)) {
		addRow(current, current);
	}

	// Shared floating-menu contract: Escape refocuses the trigger, Tab
	// dismisses without it (browser focus moves on), arrows rove the rows.
	el.addEventListener('keydown', (e) => {
		handleMenuKeys(e, {
			container: listEl,
			itemSelector: '.code-lang-opt:not([hidden])',
			close: e.key === 'Tab' ? wrappedOnTabOut : wrappedOnClose,
			trigger: opts.trigger
		});
	});

	function syncSelection(language: string) {
		markSelectedRow(rows, language);
	}

	return { el, listEl, rows, syncSelection };
}

// ── Testable node-view factory ───────────────────────────────────────
// The ProseMirror NodeView kept all its DOM + behaviour inside the
// `addNodeView` closure, which made `update`/`stopEvent`/`destroy`
// untestable without a live tiptap editor. This factory holds the same
// logic but is exported so jsdom tests can drive it with stub editors.

export type CodeBlockViewProps = {
	node: { type: { name: string }; attrs: Record<string, unknown> };
	/**
	 * The node view's own handle on the instance.
	 *
	 * A structural subset rather than a full `Editor`, because a node view only
	 * needs these three. `isDestroyed` is on it deliberately: it is the field
	 * `liveEditor` reads, so the node view's captures go through the module's
	 * liveness seam instead of acting on a destroyed instance. It is also the
	 * field whose ABSENCE made this file's other liveness reads look complete —
	 * with no `isDestroyed` in the type, the node view could not ask, which is
	 * why `setLanguage` shipped reading the instance raw.
	 */
	editor: {
		isDestroyed: boolean;
		isEditable: boolean;
		view: { dispatch: (tr: unknown) => void; focus: () => void };
		state: { tr: { setNodeMarkup: (...args: unknown[]) => unknown } };
	};
	getPos: () => number | undefined | null;
};

export type CodeBlockNodeView = {
	dom: HTMLDivElement;
	contentDOM: HTMLElement;
	update: (updatedNode: { type: { name: string }; attrs: Record<string, unknown> }) => boolean;
	destroy: () => void;
	// ViewMutationRecord extends MutationRecord with { type: "selection" };
	// widen to `any` so the view is assignable to tiptap's NodeViewRenderer
	// without leaking ProseMirror types into the editor's public surface.
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	ignoreMutation: (mutation: any) => boolean;
	stopEvent: (event: Event) => boolean;
};

/**
 * The `language-*` class for `code`, or `''` when there is no language — the ONE
 * place this file builds it.
 *
 * **The audit is not this gate's backstop, and this is not the audit's backstop
 * either.** `hasSafeContentAttributes` (`safe-content.ts`) is what rejects a
 * hostile `language` at the two STORED-content gates. This is the RENDER-side
 * re-gate, which every other audited attribute in that walk also has — image src
 * through `isSafeImageSource`, colours through `safeColor`, cell align through a
 * re-derivation from `TABLE_ALIGNMENTS` — and which matters for the inputs the
 * audit does not see: a paste, a drag-in, an `internals` host handing this editor
 * hand-built JSON, or a document that predates the audit arm.
 *
 * A rejected value renders as `''`, not as a sanitised guess: the code block is
 * still a code block, `highlightAuto` still colours it, and the language menu
 * still opens on "auto". Dropping the attribute loses the label on the trigger,
 * which is the right price for not letting a stored string choose a class.
 *
 * **The gate itself lives in `safeCodeLanguage` (`safe-content.ts`) beside
 * {@link SAFE_CODE_LANGUAGE_RE}**, because this class is only ONE of the three
 * sinks that attribute reaches and the other two cannot call into this file: the
 * markdown fence and the DOCX export's HTML both render without a node view. A
 * predicate written here and consulted here is a predicate one sink uses and two
 * do not, which is exactly how the two inherited `renderHTML` /
 * `renderMarkdown` fields stayed ungated.
 */

export function createCodeBlockNodeView(props: CodeBlockViewProps): CodeBlockNodeView {
	let node = props.node;
	const editor = props.editor;
	const getPos = props.getPos;

	const container = document.createElement('div');
	container.className = 'code-block-node';

	const pre = document.createElement('pre');
	pre.tabIndex = 0;
	pre.setAttribute('role', 'region');
	pre.setAttribute('aria-label', 'Code block');
	const code = document.createElement('code');
	pre.append(code);
	container.append(pre);

	// Edit-mode language picker. A custom dropdown instead of a native
	// <select>: native popups are OS-drawn and ignore page CSS, so the
	// options could not be styled. Reuses the editor's floating-panel
	// idiom (.ed-panel chrome, ed-item-style rows, group labels).
	//
	// It mounts through `menuMountTarget` — the editor's `.tiptap-wrap` when
	// one exists, else the shadow root, else `document.body`. It is FIXED
	// positioned, so an `overflow: hidden` ancestor cannot clip it either
	// way; the wrap is preferred over the body because a portalled node
	// outside the wrap's subtree would not inherit its `data-ed-theme`, which
	// is why `.code-lang-menu` is ALSO a token scope in tokens.css (like
	// `.sc-pop` for the slash popup). `document.body` is the last resort, for
	// a host that renders no wrap — which is also the only case where the
	// portal Ctrl+F bridge in `mount-editor.ts` can actually fire.
	let trigger: HTMLButtonElement | null = null;
	let labelEl: HTMLSpanElement | null = null;
	let menu: HTMLDivElement | null = null;
	let menuListEl: HTMLDivElement | null = null;
	let menuListId: string | null = null;
	let open = false;
	let rows: LanguageMenuRow[] = [];
	let rebuildPending = false;
	// The current menu's own selection-marking function, captured by
	// `buildMenu` so `syncSelection` has one implementation.
	let syncMenuSelection: (language: string) => void = () => {};

	if (editor.isEditable) {
		trigger = document.createElement('button');
		trigger.type = 'button';
		trigger.className = 'code-lang-btn';
		trigger.setAttribute('aria-haspopup', 'listbox');
		trigger.setAttribute('aria-expanded', 'false');
		labelEl = document.createElement('span');
		labelEl.className = 'code-lang-lbl';
		trigger.append(buildChevron());
		trigger.prepend(labelEl);
		const initialLanguage = (node.attrs.language as string) ?? '';
		const initialLang = labelForId(initialLanguage) ?? initialLanguage;
		code.className = codeLanguageClass(initialLanguage);
		labelEl.textContent = initialLang;
		trigger.setAttribute('aria-label', `Code language: ${initialLang || 'auto'}`);

		trigger.addEventListener('click', () => (open ? close(true) : openMenu()));
		trigger.addEventListener('keydown', (e) => {
			// stopEvent keeps these away from ProseMirror; without
			// preventDefault, Enter/Space would also fire a native click
			// and immediately toggle the menu back closed. ArrowUp opens
			// like ArrowDown (APG listbox pattern).
			if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Enter' || e.key === ' ') {
				e.preventDefault();
				openMenu();
			}
		});
		container.append(trigger);
	}

	function labelFor(language: string): string {
		if (!language) return 'auto';
		// The open menu's own labels first (a selection made in this session is
		// the freshest catalog), then the memoized group rows, then the raw
		// grammar id for a language lowlight does not know (a stale persisted
		// `language` attr, or one whose grammar has not loaded yet).
		//
		// ONE source, not two. A `rowLabels` snapshot taken at the last
		// `buildMenu()` would duplicate the memoized
		// catalog's own value→label map for the same question. The two are built
		// from the same data, so they can only ever disagree in the direction that
		// is WORSE: `buildLanguageMenu` adds a row for a stale persisted language
		// id that the catalog does not know, labelling it with the raw id — and
		// `rowLabels`, which is consulted first, would keep returning that raw id
		// even after a late grammar registration gave the memo a real label. The
		// memo is keyed on `languageSetVersion` and self-invalidates, so
		// falling through to it is both simpler and more correct; the
		// `?? language` tail covers the stale-id case on its own.
		return labelForId(language) ?? language;
	}

	function labelForId(language: string): string | undefined {
		// The memoized rows already cover every id `buildLanguageOptions` would
		// produce, so there is nothing to rebuild from `listLanguages()` here:
		// a fresh build could only ever resolve to the same labels, or to the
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
		// the instance to directly; the node view is a FOURTH entry point and
		// not one of them, and it is the one that can act on a STALE POSITION.
		// `getPos()` is valid as of the last reconciliation, so an undo, a
		// remote edit, or a `deleteTable` on the parent row while the language
		// menu is open still returns a number — and `setNodeMarkup` then writes
		// `language` onto whatever node now occupies that slot. A number is not
		// a liveness check. `panel-focus.test.ts`'s fence cannot see this either:
		// it matches `getEditor()`/`activeEditor()` call shapes, not a captured
		// `props.editor`.
		const ed = liveEditor(editor as unknown as Editor);
		if (!ed) return;
		const pos = getPos();
		if (typeof pos !== 'number') return;
		ed.view.dispatch(
			ed.state.tr.setNodeMarkup(pos, undefined, {
				...node.attrs,
				language: language || null
			})
		);
		ed.view.focus();
	}
	function buildMenu() {
		const owner = trigger?.closest('.tiptap')?.getAttribute('data-ed-editor-owner') ?? '';
		const m = buildLanguageMenu({
			currentLanguage: (node.attrs.language as string | null) ?? null,
			trigger,
			ownerId: owner,
			onPick: (value) => {
				setLanguage(value || null);
				close(false);
			},
			onClose: () => close(true),
			// No refocus: see `onTabOut`. `close(false)` is this node view's
			// own spelling of "dismiss without reclaiming the trigger".
			onTabOut: () => close(false)
		});
		rows = m.rows;
		// Values, not DOM: `labelFor` reads the memoized catalog, which is
		// module-level and re-validates itself, so there is nothing to keep here
		// at all. Holding the row ELEMENTS to answer it pinned ~40 detached
		// buttons (each with a cloned icon) per code block for the editor's
		// lifetime.
		// Delegate to the factory's own implementation rather than keeping a
		// second copy in the node view: `markSelectedRow` is shared, and two
		// callers were the reason the returned `syncSelection` member was
		// dead outside the test.
		syncMenuSelection = m.syncSelection;
		menuListEl = m.listEl;
		menuListId = m.listEl.id || null;
		return m.el;
	}

	function syncSelection() {
		if (!menu) return;
		syncMenuSelection((node.attrs.language as string) ?? '');
	}
	function positionMenu() {
		if (!menu || !trigger) return;
		// **ONE layout read, and it is a rect.** `menu.offsetWidth` and
		// `menu.offsetHeight` are two SEPARATE property reads, and each one
		// flushes the pending layout — so the pair costs two forced layouts
		// back to back, on every reposition frame the language menu is open.
		//
		// The module's own rule is stated twice, in the two places that follow
		// it: `state/panel.svelte.ts` ("ONE layout read per pass, in ONE clean
		// batch, and always BEFORE any style write") and `ContextBubble.svelte`
		// ("One rect read (not offsetWidth + offsetHeight): two property reads
		// force two layouts back-to-back"). This was the one site that spelled
		// it the other way.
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
	 * and the old `?? document.body` returned null there too while the signature
	 * claimed otherwise. The type now says it, so the `.append(menu)` below is
	 * visibly the thing that would throw rather than being protected by a lie.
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
	// layouts (`getBoundingClientRect` + `offsetWidth` + `offsetHeight`) plus
	// two style writes. Un-coalesced, a single scroll flick paid that per
	// event. Uses the shared `createRafCoalescer`, like every other floating
	// surface in the module.
	const positionCoalescer = createRafCoalescer();
	// The release for this menu's visual-viewport listeners, so teardown removes
	// from the same object even if the browser swapped it meanwhile. A handle
	// rather than the object, because that is what `listenOnVisualViewport`
	// closes over: the object is not reachable from here, so it cannot be the
	// thing that is re-read.
	// Beside `releaseViewport` rather than declared at the add site: `close` is a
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
		// rejects (offline resolves silently), so no catch is needed — a
		// failed load simply rebuilds nothing.
		//
		// One rebuild in flight per node view. Without it, a close→reopen before
		// the chunks land leaves two live `.then`s, both of which see
		// `open === true` and a non-null `menu` and so tear down and rebuild
		// the same menu twice — two extra `listEl` ids and six forced layouts
		// for one registration. `knownAtOpen` is read INSIDE this guard for the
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
							rows.find((r) => r.value === ((node.attrs.language as string | null) ?? ''))?.row;
						refocus?.focus({ preventScroll: true });
					})
					.finally(() => {
						rebuildPending = false;
					})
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
		// The mount can be null (no document body yet), and the nullable return is
		// what makes that visible: an open with nowhere to mount leaves `menu`
		// unappended rather than throwing out of a `pointerdown` handler. The
		// `trigger` below is still marked open either way, so the menu is closable.
		menuMountTarget()?.append(menu);
		positionMenu();
		trigger.classList.add('is-open');
		trigger.setAttribute('aria-expanded', 'true');
		// ONE controller per open, aborted by `close()`. This surface leaked two
		// listeners per open→close cycle on a mobile engine, and the leak was never
		// the capture (the helper owns that) — it was three hand-mirrored pairs
		// whose removal options had to be repeated verbatim, `true` for the
		// capture-phase two and nothing for the third. A per-open controller is
		// right rather than a per-NODEVIEW one: this menu belongs to one open cycle.
		menuListeners = new AbortController();
		document.addEventListener('pointerdown', onDocPointerDown, {
			capture: true,
			signal: menuListeners.signal
		});
		window.addEventListener('scroll', onWindowChange, {
			capture: true,
			signal: menuListeners.signal
		});
		window.addEventListener('resize', onWindowChange, { signal: menuListeners.signal });
		// Captured once, and `close()` releases that same capture: the helper
		// owns both halves, so a mobile engine replacing the object mid-open
		// cannot leave two live listeners per open→close cycle.
		releaseViewport = listenOnVisualViewport(onWindowChange, undefined, menuListeners.signal);
		// Focus the current row so arrowing starts from the active language.
		const current = rows.find((r) => r.value === ((node.attrs.language as string | null) ?? ''));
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
		// harmless precisely because `setAriaControls`'s release is
		// ownership-checked — it only removes the token when the id still
		// matches, so the second call is a no-op.
		setAriaControls(trigger, menuListId)();
		menuListId = null;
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
		trigger?.classList.remove('is-open');
		trigger?.setAttribute('aria-expanded', 'false');
		if (refocusTrigger) trigger?.focus();
	}

	return {
		dom: container,
		contentDOM: code,
		update: (updatedNode) => {
			if (updatedNode.type.name !== 'codeBlock') return false;
			node = updatedNode;
			const language = (node.attrs.language as string) ?? '';
			code.className = codeLanguageClass(language);
			const label = labelFor(language);
			if (labelEl) labelEl.textContent = label;
			trigger?.setAttribute('aria-label', `Code language: ${label || 'auto'}`);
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
		ignoreMutation: (mutation) => mutation.type === 'attributes',
		// `asNode`, not `instanceof Node` — see `menu-dom.ts`'s note on realms. In
		// a cross-document editor this returned false for a press on the language
		// trigger, so ProseMirror processed it as editor input instead.
		stopEvent: (event) => {
			const target = asNode(event.target);
			return (
				target !== null &&
				((trigger !== null && trigger.contains(target)) || (menu !== null && menu.contains(target)))
			);
		}
	};
}

export const CodeBlockHighlight = withGatedCodeLanguage(
	CodeBlockLowlight.configure({
		lowlight,
		enableTabIndentation: true,
		tabSize: 4
	}),
	mergeAttributes
).extend({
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
		// Factory's view type is intentionally minimal (testable without a
		// live editor) — cast through unknown to satisfy tiptap's
		// NodeViewRenderer which carries ProseMirror's ViewMutationRecord.
		const renderer = (props: unknown) =>
			createCodeBlockNodeView(props as unknown as CodeBlockViewProps) as unknown as Record<
				string,
				unknown
			>;
		return renderer as unknown as import('@tiptap/core').NodeViewRenderer;
	}
});
