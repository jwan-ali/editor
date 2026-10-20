// ---------------------------------------------------------------------------
// Slash ("/") command extension for the KB Tiptap editor.
//
// A custom Tiptap extension built on the `@tiptap/suggestion` utility: typing
// "/" at the start of a block opens a filtered command palette (arrow keys +
// Enter to pick, Esc to dismiss, click to run). The popup itself is a Svelte
// component mounted imperatively via `mount()` from 'svelte'; the suggestion
// plugin manages its floating position through `SuggestionProps.mount`.
//
// The reactive popup state is a `$state` object (this is a `.svelte.ts` module
// on purpose — plain `.ts` files do not get the runes transform), and the
// `SlashCommandList.svelte` component reads it as a prop, so every keystroke
// filters the list without re-mounting the popup.
//
// The extension is imported dynamically (with the rest of the editor) so the
// TipTap graph never enters the initial or SSR bundle.
// ---------------------------------------------------------------------------

import { Extension, type Editor, type Range } from '@tiptap/core';
import { PluginKey } from '@tiptap/pm/state';
import Suggestion, { exitSuggestion, type SuggestionProps } from '@tiptap/suggestion';
import { mount, unmount, type Component } from 'svelte';
import {
	Heading1,
	Heading2,
	Heading3,
	Heading4,
	Image as ImageIcon,
	List,
	ListChecks,
	ListOrdered,
	Minus,
	Quote,
	SquareCode,
	Table2,
	Text
} from '@lucide/svelte';
import SlashCommandList from './SlashCommandList.svelte';
import { pickImageFile, uploadAndInsertImage } from './upload';
import { IMAGE_COMMAND_TITLE, UPLOAD_NOT_CONFIGURED_MESSAGE } from './constants';
import { editorMount, lastResortMount, syncPortalTheme } from './menu-dom';
import { liveEditor } from './panel-focus';
import { isRovingNavKey, wrapIndex } from './roving';
import { SLASH_POPUP_Z_INDEX } from './placement';
import { getSlashErrorHandler, getSlashUploadHandler } from './slash-handlers';

import { focusedChain } from './menu-dom';
import {
	acquireUploadLock,
	isUploadInFlight,
	releaseUploadLock,
	setUploadLockPhase,
	uploadLockRefusedMessage
} from './upload-lock';

// NOTE: `setSlashErrorHandler` / `setSlashUploadHandler` are deliberately
// NOT re-exported here. Their canonical home is `./slash-handlers`, which both
// production callers already import — re-exporting them from this module (which
// statically pulls @tiptap/core, @tiptap/suggestion and SlashCommandList.svelte)
// would hand any consumer a path that silently undoes the deferred-import
// contract in mount-editor.ts.

// Thin wrapper over the shared uploadAndInsertImage: failures route to this
// editor's registered handler (see setSlashErrorHandler), upload goes via
// per-editor handler (Editor.svelte's doUpload). Without one the portable
// default is "not configured" — same path as Editor.svelte's doUpload when
// no uploadUrl/uploadImage is supplied, instead of posting to a WebLARS path.
async function uploadViaHost(editor: Editor, file: File, signal?: AbortSignal): Promise<void> {
	const upload =
		getSlashUploadHandler(editor) ?? (async () => ({ error: UPLOAD_NOT_CONFIGURED_MESSAGE }));
	await uploadAndInsertImage(
		editor,
		file,
		upload,
		(message) => {
			if (!liveEditor(editor)) return;
			const onError = getSlashErrorHandler(editor);
			if (onError) onError(message);
			else console.error(message);
		},
		signal
	);
}

export type SlashCommandItem = {
	title: string;
	description: string;
	keywords?: string[];
	icon?: Component;
	/**
	 * Stable identity for this row, used by {@link isImageUploadingRow}.
	 *
	 * A STRING, and that is the whole point — see that function's docstring.
	 * Object identity cannot survive Svelte 5's `$state`: the popup state is a deep
	 * proxy, so `state.items[i]` is a Proxy wrapping the catalog entry and never
	 * `===` a raw object. A string survives the proxy untouched.
	 *
	 * Hosts should give their commands an `id` too, so the two can be told apart
	 * by construction rather than by title. Optional rather than required: it is
	 * only consulted for the one sentinel, and every host command so far works
	 * without one.
	 */
	id?: string;
	command: (props: { editor: Editor; range: Range }) => void;
};

const slashCommandKey = new PluginKey('slashCommand');

/** Shadow-root-safe mount for transient nodes (picker input): single home in
 * `menu-dom.ts:editorMount` (shared with `editor-menus.ts`) so the rule
 * cannot drift. Falls back to body when the mount is null (SSR). */
function slashMountRoot(editor: Editor): HTMLElement | DocumentFragment | null {
	return lastResortMount(editorMount(editor));
}

/** Delete the slash query, tolerating a stale range (popup outlived an edit).
 * Returns false when the range cannot be applied — callers must not run
 * their block command on the wrong text. */
function deleteSlashQuery(editor: Editor, range: Range): boolean {
	try {
		return focusedChain(editor).deleteRange(range).run();
	} catch {
		return false;
	}
}

/**
 * The one shape every non-toggling block command shares: delete the `/query`
 * text, and only run the block command if that actually happened.
 *
 * The guard is load-bearing — a stale range means the document moved under the
 * popup, and running the block command anyway edits whatever text now occupies
 * those coordinates. Paragraph, Table and Divider each spelled the same four
 * lines inline while `ensureHeading`/`ensureToggle` encapsulated them, so a
 * change to the rule would have reached three of the five block commands and
 * missed the other two with no compile error and no test. Three of six is the
 * exact asymmetry the two helpers above exist to prevent.
 *
 * The `try`/`catch` is part of the same unit: "the command threw because the doc
 * is stale" and "the query delete failed because the doc is stale" are one
 * recoverable condition, and the popup is already closing by then, so there is
 * nowhere to report either.
 */
function runBlockCommand(editor: Editor, range: Range, run: () => void): void {
	if (!deleteSlashQuery(editor, range)) return;
	try {
		run();
	} catch {
		// Stale doc — nothing to do.
	}
}

/** Explicit block insert (not a toggle): re-invoking the same slash item
 * must ensure the block, never remove it. Headings use `setHeading`;
 * list/quote/code have toggle-only APIs, so an already-active node keeps
 * its type (query deleted only). */
function ensureHeading(editor: Editor, range: Range, level: 1 | 2 | 3 | 4): void {
	if (!deleteSlashQuery(editor, range)) return;
	try {
		const ok = focusedChain(editor).setHeading({ level }).run();
		if (!ok) focusedChain(editor).toggleHeading({ level }).run();
	} catch {
		// Stale doc — nothing to do.
	}
}

function ensureToggle(
	editor: Editor,
	range: Range,
	activeName: string,
	toggle: (chain: ReturnType<Editor['chain']>) => ReturnType<Editor['chain']>
): void {
	let isActive = false;
	try {
		isActive = editor.isActive(activeName);
	} catch {
		// Dead editor — treat as inactive (query delete still guarded below).
	}
	if (isActive) {
		deleteSlashQuery(editor, range);
		return;
	}
	if (!deleteSlashQuery(editor, range)) return;
	try {
		toggle(focusedChain(editor)).run();
	} catch {
		// Stale doc — nothing to do.
	}
}

/** Rows × columns for the slash palette's Table row. A constant because the
 * row's visible description and the command it runs must agree; they were the
 * same number written twice. */
const SLASH_TABLE_SIZE = 3;

/** The shipped Image entry's `id` — the one sentinel `isImageUploadingRow`
 * matches on. Named here rather than derived, so renaming the row's title or
 * reordering the catalog cannot silently unhook the sentinel.
 *
 * Declared ABOVE `slashCommands` because the catalog entry reads it at module
 * init; deriving it from the catalog instead is the same dependency spelled
 * backwards, and a `.find()` cast can hold `undefined` while its type says
 * otherwise. */
const IMAGE_COMMAND_ID = 'ed.image';

export const slashCommands: SlashCommandItem[] = [
	{
		title: 'Paragraph',
		description: 'Plain text block',
		keywords: ['text', 'normal', 'body'],
		icon: Text,
		command: ({ editor, range }) => {
			runBlockCommand(editor, range, () => focusedChain(editor).setParagraph().run());
		}
	},
	{
		title: 'Heading 1',
		description: 'Large section heading',
		keywords: ['h1', 'title'],
		icon: Heading1,
		command: ({ editor, range }) => ensureHeading(editor, range, 1)
	},
	{
		title: 'Heading 2',
		description: 'Section heading',
		keywords: ['h2', 'subtitle'],
		icon: Heading2,
		command: ({ editor, range }) => ensureHeading(editor, range, 2)
	},
	{
		title: 'Heading 3',
		description: 'Subsection heading',
		keywords: ['h3'],
		icon: Heading3,
		command: ({ editor, range }) => ensureHeading(editor, range, 3)
	},
	{
		title: 'Heading 4',
		description: 'Minor heading',
		keywords: ['h4'],
		icon: Heading4,
		command: ({ editor, range }) => ensureHeading(editor, range, 4)
	},
	{
		title: 'Bullet list',
		description: 'Unordered list',
		keywords: ['ul', 'list', 'unordered'],
		icon: List,
		command: ({ editor, range }) =>
			ensureToggle(editor, range, 'bulletList', (c) => c.toggleBulletList())
	},
	{
		title: 'Numbered list',
		description: 'Ordered list',
		keywords: ['ol', 'list', 'ordered'],
		icon: ListOrdered,
		command: ({ editor, range }) =>
			ensureToggle(editor, range, 'orderedList', (c) => c.toggleOrderedList())
	},
	{
		title: 'Task list',
		description: 'Checklist with checkboxes',
		keywords: ['todo', 'checklist'],
		icon: ListChecks,
		command: ({ editor, range }) =>
			ensureToggle(editor, range, 'taskList', (c) => c.toggleTaskList())
	},
	{
		title: 'Blockquote',
		description: 'Quote or callout',
		keywords: ['quote'],
		icon: Quote,
		command: ({ editor, range }) =>
			ensureToggle(editor, range, 'blockquote', (c) => c.toggleBlockquote())
	},
	{
		title: 'Code block',
		description: 'Monospace code block',
		keywords: ['pre', 'fenced', 'snippet'],
		icon: SquareCode,
		command: ({ editor, range }) =>
			ensureToggle(editor, range, 'codeBlock', (c) => c.toggleCodeBlock())
	},
	{
		title: 'Table',
		// The size is named once and used for BOTH the label and the command.
		// They were the same number written twice, so changing what the command
		// inserts left the row promising a different table.
		description: `Insert a ${SLASH_TABLE_SIZE}×${SLASH_TABLE_SIZE} table`,
		keywords: ['grid', 'cells'],
		icon: Table2,
		command: ({ editor, range }) => {
			runBlockCommand(editor, range, () =>
				focusedChain(editor)
					.insertTable({ rows: SLASH_TABLE_SIZE, cols: SLASH_TABLE_SIZE, withHeaderRow: true })
					.run()
			);
		}
	},
	{
		title: IMAGE_COMMAND_TITLE,
		description: 'Insert an image from your device',
		keywords: ['picture', 'photo', 'upload', 'img'],
		icon: ImageIcon,
		// The sentinel `isImageUploadingRow` matches on. Declared HERE, on the
		// row, rather than looked up from the catalog afterwards — which is what
		// lets a `.find()` cast hold `undefined` while its type says
		// otherwise.
		id: IMAGE_COMMAND_ID,
		command: ({ editor, range }) => {
			if (!liveEditor(editor)) return;
			if (isUploadInFlight(editor)) {
				const message = uploadLockRefusedMessage(editor);
				const onError = getSlashErrorHandler(editor);
				if (onError) onError(message);
				else console.error(message);
				return;
			}
			const controller = acquireUploadLock(editor, 'pick');
			if (!controller) return;
			const popupState = popupStates.get(editor) ?? null;
			const container = slashMountRoot(editor);
			const abortOnDestroy = () => controller.abort();
			try {
				editor.on('destroy', abortOnDestroy);
			} catch {
				releaseUploadLock(editor, controller);
				return;
			}
			setPopupUploading(editor, true, popupState);
			let pickPromise: Promise<File | null>;
			try {
				pickPromise = pickImageFile('image/*', container, controller.signal);
			} catch {
				releaseUploadLock(editor, controller);
				setPopupUploading(editor, false, popupState);
				return;
			}
			pickPromise
				.then((file) => {
					if (!file || !liveEditor(editor) || controller.signal.aborted) return;
					if (!deleteSlashQuery(editor, range)) return;
					setUploadLockPhase(editor, controller, 'upload');
					return uploadViaHost(editor, file, controller.signal);
				})
				.catch(() => undefined)
				.finally(() => {
					releaseUploadLock(editor, controller);
					setPopupUploading(editor, false, popupState);
					try {
						editor.off('destroy', abortOnDestroy);
					} catch {
						return;
					}
				});
		}
	},
	{
		title: 'Divider',
		description: 'Horizontal rule',
		keywords: ['hr', 'line', 'separator'],
		icon: Minus,
		command: ({ editor, range }) => {
			runBlockCommand(editor, range, () => focusedChain(editor).setHorizontalRule().run());
		}
	}
];

/** Matched against title, description and keywords; exported for tests.
 * Ranked best-first so keyboard selection lands on the closest match:
 * title-prefix beats title-substring beats description/keyword hits.
 * Stable within a rank (catalog order), blank query keeps catalog order.
 * Queries normalize (case, diacritics, whitespace runs) so `cafe` matches
 * `Café` and pasted multi-space queries still filter. No result cap: the
 * catalog is ~13 rows and the popup scrolls — truncating would hide
 * commands with no scroll affordance. */
export function filterCommands(items: SlashCommandItem[], query: string): SlashCommandItem[] {
	const q = normalizeFilterQuery(query);
	// The de-duplication runs BEFORE the blank-query shortcut, so the blank path
	// cannot hand the template a list the keyed `{#each}` would refuse.
	//
	// **Why here and not in the template.** `SlashCommandList.svelte` keys rows
	// `(item)` — by object identity, because filtering returns the same catalog
	// objects every keystroke and identity reuses rows as well as a title does.
	// Its comment claimed that "cannot throw", and the claim covers duplicate
	// TITLES but not the case that actually reaches it: a host that pushes the
	// same object twice (`slashCommands` is re-exported from `internals.ts`, and
	// `addOptions` takes any list, so neither input is type-checked) produces two
	// rows with the same key, and Svelte throws `each_key_duplicate` in PRODUCTION
	// as well as in dev — unmounting the whole popup.
	//
	// This is audit-lessons §23, and the module has already paid for it three
	// times at three resolvers (`resolveMenuActions`' `seen` set,
	// `resolveBandActions` via `sectionActionIds`, `ContextBubble`'s merge). The
	// slash palette was the one resolver left, and the lesson is that the fix
	// belongs at the resolver rather than next to the assertion that broke.
	//
	// Two DISTINCT objects with the same title are NOT collapsed: they are two
	// commands a host chose to offer and both keep their row. Only an exact
	// repeat of one object is, because rendering it twice is indistinguishable
	// from rendering it once and it is the shape that throws.
	//
	// ONE cache entry answers both halves — the index AND the de-duplicated rows —
	// and `rows` is the caller's own array whenever nothing repeats, which is the
	// form the cache key and the template both want.
	const { index, unique } = catalogEntry(items);
	const rows = unique ?? items;
	if (!q) return rows;
	return scoreCommands(rows, q, index);
}

function scoreCommands(
	items: SlashCommandItem[],
	q: string,
	index: Map<SlashCommandItem, NormalizedItem>
): SlashCommandItem[] {
	const scored: { item: SlashCommandItem; score: number }[] = [];
	for (const item of items) {
		// ONE lookup, and ONE place that knows how to normalize. A per-field
		// fallback splits the answer: an item the cache has not seen matches on its
		// RAW title (breaking the `cafe` → `Café` normalization this function's
		// docstring promises) and not at all on description or keywords, because
		// `?.description.includes(q)` short-circuits to `undefined`.
		//
		// That is reachable rather than theoretical: the cache is a `WeakMap` keyed
		// on the ARRAY, so a host that pushes onto the `slashCommands` it re-exported
		// (`internals.ts`) after the first keystroke leaves the new entry uncached for
		// the rest of the popup's life. All three fields now take the same path.
		const normalized = normalizedItem(index, item);
		if (normalized.title.startsWith(q)) {
			scored.push({ item, score: 3 });
			continue;
		}
		if (normalized.title.includes(q)) {
			scored.push({ item, score: 2 });
			continue;
		}
		if (normalized.description.includes(q) || normalized.keywords?.some((k) => k.includes(q))) {
			scored.push({ item, score: 1 });
		}
	}
	// Stable: equal scores keep catalog order (spec-guaranteed since ES2019).
	return scored.sort((a, b) => b.score - a.score).map((s) => s.item);
}

/**
 * One item's normalized fields, from the cache when it has them and computed
 * when it does not.
 *
 * The single fallback for all three fields, which is what makes the cached and
 * uncached paths answer the same question. It is deliberately NOT a cache write:
 * `catalogEntry` is keyed on the array, and a host that mutates an array in place
 * would then hold a half-populated index whose entries no longer match its
 * contents. Missing an optimization is fine; being wrong is not.
 */
function normalizedItem(
	index: Map<SlashCommandItem, NormalizedItem>,
	item: SlashCommandItem
): NormalizedItem {
	const cached = index.get(item);
	if (cached) return cached;
	return {
		title: normalizeFilterQuery(item.title),
		description: normalizeFilterQuery(item.description),
		keywords: item.keywords?.map(normalizeFilterQuery)
	};
}

/** One item's normalised fields, so the filter does not re-normalise the whole
 * catalog per keystroke. */
type NormalizedItem = {
	title: string;
	description: string;
	keywords?: string[];
};

/** One catalog's cache entry: its normalised index, plus the de-duplicated row
 * list when it repeats an object.
 *
 * `unique` is `null` for the common case (nothing repeats), and `filterCommands`
 * reads that as "hand back the caller's own array" rather than as a second
 * answer to the same question. BOTH halves belong in ONE entry because both are
 * functions of the original array alone — see `catalogCache`. */
type CatalogEntry = {
	index: Map<SlashCommandItem, NormalizedItem>;
	unique: SlashCommandItem[] | null;
};

/** Normalised fields for a catalog, keyed by ITEM IDENTITY and cached against
 * the ORIGINAL ARRAY identity.
 *
 * `filterCommands` runs on every keystroke of the slash query, and
 * `normalizeFilterQuery` is two regex executions plus a `String.normalize` plus
 * ~5 intermediate strings per field. At the built-in catalog's 13 rows × 3
 * fields that is ~130 regex runs and ~325 allocations per keystroke, over
 * values that are module constants and never change.
 *
 * **The ORIGINAL array is the key, and that is load-bearing twice over.**
 * Keying on the de-duplicated copy looked equivalent and was not: the copy is
 * allocated per call, so the `WeakMap` could never hit and every keystroke of a
 * catalog containing a repeated object redid the whole normalisation — forever,
 * on the one path that already allocates the most. The invariant the key exists
 * to hold is untouched by this: `items` is host-overridable through `addOptions`,
 * so a host that swaps the catalog gets its own entry, and two editors on a page
 * with different catalogs cannot read each other's. A `WeakMap` so a discarded
 * catalog is collectable. An item the cache has not seen falls back to computing
 * its fields — which is what `normalizedItem` does for ALL THREE, not just the
 * title, which is what kept an uncached entry from matching on its description or
 * keywords at all.
 *
 * A PLAIN `Map` inside, deliberately not a `SvelteMap` (hence the disable), and
 * the reasoning `state/panel.svelte.ts`'s `triggerEls` and `state/toolbar.svelte.ts`'s
 * `activeAligns` already give for scratch built and discarded inside one call: a
 * reactive collection builds a source per key and routes writes through Svelte's
 * rune-aware `set()`, which buys nothing here AND throws `state_unsafe_mutation`
 * inside an active reaction — the site that learned that is
 * `table-handle-actions.svelte.ts`. Nothing reads this from a template, a
 * `$derived` or an effect; it is reached from `items()`, inside the suggestion
 * plugin's own update, on the palette's per-keystroke path.
 */
const catalogCache = new WeakMap<SlashCommandItem[], CatalogEntry>();

function catalogEntry(items: SlashCommandItem[]): CatalogEntry {
	const cached = catalogCache.get(items);
	if (cached) return cached;
	// The `Set` and the row list are LOCAL to this one build, and deliberately
	// plain: nothing renders from them and no reactive collection builds a source
	// per key and routes writes through Svelte's rune-aware `set()`.
	// eslint-disable-next-line svelte/prefer-svelte-reactivity
	const index = new Map<SlashCommandItem, NormalizedItem>();
	// eslint-disable-next-line svelte/prefer-svelte-reactivity
	const seen = new Set<SlashCommandItem>();
	const unique: SlashCommandItem[] = [];
	for (const item of items) {
		// `seen` first, so a repeat costs one `Set` probe rather than a second
		// normalisation of an item the index already holds.
		if (seen.has(item)) continue;
		seen.add(item);
		index.set(item, {
			title: normalizeFilterQuery(item.title),
			description: normalizeFilterQuery(item.description),
			keywords: item.keywords?.map(normalizeFilterQuery)
		});
		unique.push(item);
	}
	const built: CatalogEntry = { index, unique: unique.length === items.length ? null : unique };
	catalogCache.set(items, built);
	return built;
}

/** Lowercase + strip diacritics + collapse whitespace runs. `normalize('NFD')`
 * may throw on exotic lone surrogates in older webviews — fall back to the
 * raw lowercased query rather than breaking the palette. */
function normalizeFilterQuery(s: string): string {
	const lowered = s.trim().toLowerCase().replace(/\s+/g, ' ');
	try {
		return lowered.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
	} catch {
		return lowered;
	}
}

/** Live popup state shared by the suggestion renderer and the list component.
 * `uploading` flips while the Image pick+upload is in flight (see
 * `isImageUploadingRow`); `announcedIndex` tracks the keyboard selection for
 * the live region while `selectedIndex` also follows hover. */
export type SlashCommandPopupState = {
	items: SlashCommandItem[];
	selectedIndex: number;
	onSelect: (index: number) => void;
	/** True while the Image pick+upload is in flight — the list disables the
	 * Image row so a second press cannot spam the picker. Optional so
	 * test-constructed states without it keep working. */
	uploading?: boolean;
	/** Keyboard-driven selection announced via the live region. Hover updates
	 * `selectedIndex` (visual highlight) only — otherwise mouse browsing
	 * would spam screen-reader announcements on every row. Optional so
	 * test-constructed states keep working; readers fall back to
	 * `selectedIndex` when absent. */
	announcedIndex?: number;
};

/** True when the row is the Image command mid-upload — keyboard and
 * pointer selection must skip it (a second pick would hit the
 * single-flight guard). Self-contained so the list component and the
 * keydown handler share one predicate.
 *
 * **A STRING `id`, not object identity — and object identity cannot work
 * here.** The popup state is a `$state`
 * object, so `state.items` and every element read out of it go through Svelte's
 * deep-proxy `get` trap and come back wrapped. `state.items[i] === IMAGE_COMMAND_ITEM`
 * is therefore `false` for every row, always: not in a test, not in jsdom, and
 * not in a browser. Verified against the repo's own client runtime — the same
 * call on a plain object literal finds row 11, and on the `$state` proxy
 * returns "not found" for all 13.
 *
 * Every consumer was dead with it: the row rendered live with no spinner and no
 * `aria-disabled` mid-upload, arrow/Home/End never skipped it, and `onSelect` /
 * Tab / Enter never refused — so pressing Enter on Image surfaced a lock-refused
 * *error* where the design says the row should have been visibly unavailable.
 *
 * A string is immune to all of it: the proxy wraps the ITEM, never a primitive
 * property read off it. Title matching has to be rejected too, because the
 * catalog is a host extension point (`addOptions`, and `internals`
 * re-exports `slashCommands`), so a host command titled `Image` matched too and
 * both rows went dead during an unrelated upload. An `id` the host must opt into
 * fixes that without reintroducing the collision. */
export function isImageUploadingRow(
	state: Pick<SlashCommandPopupState, 'items' | 'uploading'>,
	index: number
): boolean {
	if (!state.uploading) return false;
	const id = state.items[index]?.id;
	return id !== undefined && id === IMAGE_COMMAND_ID;
}

/** Keep keyboard + live-region indices together — one setter so a future
 * update cannot move `selectedIndex` without `announcedIndex`. */
export function setSelectedIndex(state: SlashCommandPopupState, index: number): void {
	state.selectedIndex = index;
	state.announcedIndex = index;
}

/** Advance the keyboard selection, skipping the uploading row.
 *
 *  **The final `setSelectedIndex` is inside the loop, not after it.** A loop that
 *  sets unconditionally parks the highlight on whatever index the last iteration
 *  landed on — which, when EVERY row is unavailable, is an uploading row that
 *  `Enter`/`Tab` then refuse. Reachable from a host that narrows the catalog to
 *  the image command alone (`slashCommands` is an `internals` re-export and
 *  `addOptions` takes any list), with the popup open across the upload: the palette
 *  would be keyboard-dead with the highlight visibly resting on the one row it
 *  could not run.
 *
 *  `selectedIndex` starts on a selectable row (`onStart`/`onUpdate` both clamp to
 *  `firstSelectable`), so leaving it untouched is a real answer — "nowhere to go"
 *  — rather than a silent reset to something unusable. */
function stepSelectable(state: SlashCommandPopupState, dir: 1 | -1): void {
	if (!state.items.length) return;
	let next = state.selectedIndex;
	for (let i = 0; i < state.items.length; i++) {
		next = wrapIndex(next, state.items.length, dir);
		if (next < 0) return;
		if (!isImageUploadingRow(state, next)) {
			setSelectedIndex(state, next);
			return;
		}
	}
}

function firstSelectable(state: SlashCommandPopupState): number {
	for (let i = 0; i < state.items.length; i++) {
		if (!isImageUploadingRow(state, i)) return i;
	}
	return 0;
}

function lastSelectable(state: SlashCommandPopupState): number {
	for (let i = state.items.length - 1; i >= 0; i--) {
		if (!isImageUploadingRow(state, i)) return i;
	}
	return Math.max(0, state.items.length - 1);
}

// Latest live popup per editor so the module-level Image command can flip
// the list's uploading flag without threading popup state through the
// suggestion plugin's command args. Set in onStart, cleared in onExit;
// WeakMap so a leaked popup never pins a dead editor.
//
// Two structures coexist on purpose, and their lifetimes differ. `upload-lock`
// (`isUploadInFlight`) is the source of truth and spans popup open/close,
// because the upload outlives the popup: pick → select → popup closes → upload
// lands. `state.uploading` is only this popup's while-open mirror, seeded from
// the lock in onStart so a reopen mid-upload shows the spinner rather than a
// live Image row that would hit the single-flight guard.
const popupStates = new WeakMap<Editor, SlashCommandPopupState>();

function setPopupUploading(
	editor: Editor,
	uploading: boolean,
	expected: SlashCommandPopupState | null
): void {
	const s = popupStates.get(editor);
	if (s !== expected) return;
	if (s) s.uploading = uploading;
}

export const SlashCommand = Extension.create<{ commands: SlashCommandItem[] }>({
	name: 'slashCommand',

	addOptions() {
		return { commands: slashCommands };
	},

	addProseMirrorPlugins() {
		return [
			Suggestion<SlashCommandItem>({
				editor: this.editor,
				pluginKey: slashCommandKey,
				char: '/',
				startOfLine: true,
				allowSpaces: true,
				command: ({ editor, range, props }) => {
					props.command({ editor, range });
				},
				items: ({ query }) => filterCommands(this.options.commands, query),
				render: () => {
					// Rendered once per editor; the object below runs per popup
					// open/close, so the mounted component and props must reset in
					// onStart/onExit while the `$state` survives across opens. The popup ELEMENT
					// is not retained: `mountPopup` creates it, hands it to the plugin's own
					// `mount` (which appends it) and to `mount()`, and `removeFloating` plus
					// `component` are what `onExit` needs to put it back.
					let props: SuggestionProps<SlashCommandItem> | undefined;
					let component: ReturnType<typeof mount> | undefined;
					let removeFloating: (() => void) | undefined;
					let lastQuery = '';

					const state = $state<SlashCommandPopupState>({
						items: [],
						selectedIndex: 0,
						uploading: false,
						announcedIndex: 0,
						onSelect: (index) => {
							const items = props?.items ?? [];
							if (index < 0 || index >= items.length) return;
							if (isImageUploadingRow(state, index)) return;
							props?.command(items[index]);
						}
					});

					/**
					 * Create the floating element and mount the list — ONCE, and only once there
					 * is something to show.
					 *
					 * `@tiptap/suggestion` builds every props object with
					 * `items: initialItems ?? []`, and `minQueryLength` defaults to 0, so
					 * `willFetch` is true and the lifecycle for a single keystroke is FOUR calls:
					 * `onStart(items: [], loading: true)`, then `onUpdate(items: [],
					 * loading: true)`, then — after the plugin's `await items(...)`, which defers
					 * even a SYNCHRONOUS items function by a microtask — `onUpdate(items: real,
					 * loading: false)`.
					 *
					 * Mounting on the first call painted `.sc-empty` ("No matching commands — press
					 * Esc to dismiss") for a palette that has thirteen matches, and fed that same
					 * false sentence to the always-mounted `aria-atomic` region, which then
					 * announced the real count a moment later: two announcements per keystroke, the
					 * first one wrong — the exact failure `docs/details/editor-accessibility.md`'s
					 * "keep selection state out of an `aria-atomic` region" rule exists to prevent,
					 * arriving through the one channel that rule cannot fence.
					 *
					 * The empty frame reaches the DOM rather than being coalesced away: Svelte
					 * flushes on a real `queueMicrotask` and the suggestion continuation's
					 * microtask is queued after that flush. Verified against the installed
					 * `@tiptap/suggestion@3.30.1`, whose `abortController` starts `null` — so the
					 * first `fetch` is NOT short-circuited as `aborted`, which is the door a
					 * "the await resolves synchronously" reading would have gone through.
					 *
					 * Gating on `loading` is the EXACT question rather than a heuristic: `!loading`
					 * is true exactly when the item list is settled, including the genuinely-empty
					 * result (a query matching nothing, or an `items` function that threw) — where
					 * `.sc-empty` is the CORRECT thing to paint. A delay or a microtask hop would
					 * be a second answer to a question the plugin already answers.
					 *
					 * `props` is read at call time, so the deferred mount floats against the
					 * settled props: `createMount` closes over `getReferenceRect`, and every props
					 * object carries a fresh one.
					 */
					function mountPopup(): void {
						if (component || !props) return;
						// The plugin appends the element to document.body and floats it at
						// the caret — mount the Svelte component after so its effects run
						// against a connected element.
						const el = document.createElement('div');
						// The class is what puts the popup INSIDE the
						// `tokens.css` custom-property scope: the z-index
						// below is a `var(--ed-z-slash)`, and the token is
						// declared on `.tiptap-wrap, .sc-pop, …` —
						// the unclassed wrapper was the popup's PARENT of
						// `.sc-pop`, so the var() never resolved and every
						// host's own `--ed-z-slash` was silently ignored
						// (the fallback 50 always won). A class beats an
						// inline fallback here because the z-index stays
						// inline: the wrapper is created before the Svelte
						// component's scoped CSS is attached to the document.
						el.className = 'sc-portal';
						el.style.zIndex = SLASH_POPUP_Z_INDEX;
						// Per-instance dark theme: the popup sits on body,
						// outside the wrap's [data-ed-theme] subtree.
						try {
							syncPortalTheme(props.editor.view.dom as Element | null, el);
						} catch {
							// Detached view — light fallback.
						}
						removeFloating = props.mount(el);
						component = mount(SlashCommandList, { target: el, props: { state } });
					}

					return {
						onStart: (suggestionProps) => {
							props = suggestionProps;
							state.items = suggestionProps.items;
							state.uploading = isUploadInFlight(suggestionProps.editor);
							setSelectedIndex(state, firstSelectable(state));
							// Sync (not reset): a pick+upload outlives the popup —
							// reopening mid-upload must show the spinner instead
							// of a live Image row that hits the single-flight
							// guard. The lock (`isUploadInFlight`) stays the
							// source of truth; this flag is only its UI mirror,
							// which is why the two structures coexist.
							popupStates.set(suggestionProps.editor, state);
							lastQuery = suggestionProps.query;
							// Deferred while the item list is still resolving — see
							// `mountPopup`. Nothing is rendered in the meantime, so
							// there is no frame in which the popup exists empty.
							if (!suggestionProps.loading) mountPopup();
						},
						onUpdate: (suggestionProps) => {
							props = suggestionProps;
							state.items = suggestionProps.items;
							// Reset on query change: a narrowed list must not
							// keep a stale mid-list index. Clamp otherwise.
							// Both indices move together here (the query change
							// is keyboard-driven); hover never touches
							// announcedIndex.
							if (suggestionProps.query !== lastQuery) {
								lastQuery = suggestionProps.query;
								setSelectedIndex(state, firstSelectable(state));
							} else if (
								state.selectedIndex >= state.items.length ||
								isImageUploadingRow(state, state.selectedIndex)
							) {
								setSelectedIndex(state, firstSelectable(state));
							}
							// The settling edge: `onStart` deferred the mount, and
							// this is where the list becomes paintable. `items` is
							// written ABOVE, so the first painted frame already
							// holds the settled list rather than an empty one
							// repainted a tick later.
							if (!suggestionProps.loading) mountPopup();
						},
						onExit: () => {
							if (props?.editor) popupStates.delete(props.editor);
							// Reset the flag so a reopen never inherits a stale
							// spinner from a torn-down pick+upload.
							state.uploading = false;
							state.items = [];
							setSelectedIndex(state, 0);
							removeFloating?.();
							removeFloating = undefined;
							if (component) {
								unmount(component);
								component = undefined;
							}
							props = undefined;
						},
						onKeyDown: ({ event, view }) => {
							// Explicit dismiss: the suggestion plugin leaves Escape to
							// the renderer — without this the palette stays open while
							// the editor's own Escape handler closes bubbles/panels.
							if (event.key === 'Escape') {
								event.preventDefault();
								exitSuggestion(view, slashCommandKey);
								return true;
							}
							if (!state.items.length) return false;
							// Modified Tab/Enter belong to the browser/host:
							// Cmd+Tab (background tab / app switcher) and
							// Shift+Enter (soft line break) must not be swallowed.
							// Same rule the arrow/Home/End branches below apply —
							// `shiftKey` is EXCLUDED here on purpose (it selects the
							// Tab branch's Shift+Tab dismissal and nothing else), so
							// the Enter branch tests it separately.
							const modified = event.ctrlKey || event.metaKey || event.altKey;
							// Plain Tab selects the active item (like Enter):
							// without this the key falls through to the editor
							// (focus jump) with the palette still open. Shift+Tab
							// is left to the browser (reverse tab-out) — hijacking
							// it would trap keyboard users in the palette.
							if (event.key === 'Tab' && !event.shiftKey && !modified) {
								// Dismiss rather than consume when there is nothing to select.
								// `firstSelectable`/`lastSelectable` answer `0`/`length - 1`
								// when EVERY row is uploading, so `selectedIndex` rests on a row
								// this arm refuses to run. Consuming the key there is worse than
								// the arrow case `stepSelectable` fixed above — Tab is what
								// MOVES FOCUS, so `preventDefault` with no selection trapped
								// the keyboard in the palette, which is the one thing this
								// branch's own comment says it exists to prevent. Enter has
								// the same shape (`@tiptap/suggestion` forwards it and does
								// nothing with a `false`, so returning true without selecting
								// is a silent no-op).
								if (isImageUploadingRow(state, state.selectedIndex)) {
									exitSuggestion(view, slashCommandKey);
									return true;
								}
								event.preventDefault();
								state.onSelect(state.selectedIndex);
								return true;
							}
							if (event.key === 'Tab' && (event.shiftKey || modified)) {
								exitSuggestion(view, slashCommandKey);
								return true;
							}
							// Enter selects, and it is handled BEFORE the roving gate
							// below rather than after it. `isRovingNavKey` is `Home` /
							// `End` / `Arrow*` with no modifier (`roving.ts`), so an
							// Enter that reached that guard returned false and this
							// arm was unreachable: the palette closed and
							// ProseMirror's `baseKeymap` split the block instead.
							// `@tiptap/suggestion` has no Enter fallback (it forwards
							// every non-Escape key here and does nothing with a
							// `false`), so nothing else ran the command — which is
							// why the defect was invisible: `roving.test.ts` asserts
							// the guard's answer for Enter, so the fence confirmed
							// the bug. Order is the whole fix; the key set below is
							// unchanged.
							//
							// Shift+Enter stays out: a soft line break is not a
							// selection, so it falls through to the editor as a plain
							// newline.
							if (event.key === 'Enter' && !modified && !event.shiftKey) {
								// Same "dismiss rather than consume" rule as the Tab arm
								// above, and for the same reason: every row unavailable means
								// there is nothing to run, and returning `true` without
								// selecting is a silent no-op because `@tiptap/suggestion`
								// forwards Enter and ignores a `false`.
								if (isImageUploadingRow(state, state.selectedIndex)) {
									exitSuggestion(view, slashCommandKey);
									return true;
								}
								event.preventDefault();
								state.onSelect(state.selectedIndex);
								return true;
							}
							// `isRovingNavKey`, the SHARED modifier exemption, not a local
							// three-way test. The module-wide rule is that a modified
							// navigation key belongs to the browser or the OS —
							// Shift+Arrow extends a text selection, Ctrl+Arrow moves by
							// word, Alt+Arrow by line. Both halves are shared so this
							// module's one answer to "is this a navigation key we own?"
							// cannot drift from the toolbar's, the table grid's, or a
							// future panel's.
							if (!isRovingNavKey(event)) return false;
							if (event.key === 'ArrowDown') {
								event.preventDefault();
								stepSelectable(state, 1);
								return true;
							}
							if (event.key === 'ArrowUp') {
								event.preventDefault();
								stepSelectable(state, -1);
								return true;
							}
							if (event.key === 'Home') {
								event.preventDefault();
								setSelectedIndex(state, firstSelectable(state));
								return true;
							}
							if (event.key === 'End') {
								event.preventDefault();
								setSelectedIndex(state, lastSelectable(state));
								return true;
							}
							return false;
						}
					};
				}
			})
		];
	}
});
