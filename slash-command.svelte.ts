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
import { pickImageFile, uploadAndInsertImage, type UploadResult } from './upload';
import { UPLOAD_IN_FLIGHT_MESSAGE, UPLOAD_NOT_CONFIGURED_MESSAGE } from './constants';
import { editorMount, syncPortalTheme } from './menu-dom';
import { wrapIndex } from './roving';
import { SLASH_POPUP_Z_INDEX } from './placement';

/** Called when an upload fails, with a user-visible message. */
type SlashErrorHandler = (message: string) => void;
type SlashUploadHandler = (file: File, signal?: AbortSignal) => Promise<UploadResult>;
// Per-editor handlers, not a module global — two editors on one page each
// route failures to their own host UI. Falls back to console.error.
const slashErrorHandlers = new WeakMap<Editor, SlashErrorHandler>();
const slashUploadHandlers = new WeakMap<Editor, SlashUploadHandler>();

export function setSlashErrorHandler(editor: Editor, handler: SlashErrorHandler | null): void {
	if (handler) slashErrorHandlers.set(editor, handler);
	else slashErrorHandlers.delete(editor);
}

export function setSlashUploadHandler(editor: Editor, handler: SlashUploadHandler | null): void {
	if (handler) slashUploadHandlers.set(editor, handler);
	else slashUploadHandlers.delete(editor);
}

// One slash upload at a time per editor (same single-upload policy as
// paste/drop in mount-editor.ts: concurrent inserts race the caret). The
// flag covers pick + upload so two rapid Image picks cannot overlap; a
// second pick while one is in flight reports through the error handler
// instead of silently dropping. Entries are always cleared on settle (or
// editor teardown via the pick abort); a WeakSet (not a Set) means even a
// never-settling pick cannot pin a dead editor past GC.
const slashUploading = new WeakSet<Editor>();
/** Test seam: whether a slash-palette upload is currently in flight. */
export function isSlashUploadInFlight(editor: Editor): boolean {
	return slashUploading.has(editor);
}
// Thin wrapper over the shared uploadAndInsertImage: failures route to this
// editor's registered handler (see setSlashErrorHandler), upload goes via
// per-editor handler (Editor.svelte's doUpload). Without one the portable
// default is "not configured" — same path as Editor.svelte's doUpload when
// no uploadUrl/uploadImage is supplied, instead of posting to a WebLARS path.
async function uploadViaHost(editor: Editor, file: File, signal?: AbortSignal): Promise<void> {
	const upload: SlashUploadHandler =
		slashUploadHandlers.get(editor) ?? (async () => ({ error: UPLOAD_NOT_CONFIGURED_MESSAGE }));
	await uploadAndInsertImage(
		editor,
		file,
		upload,
		(message) => {
			if (editor.isDestroyed) return;
			const onError = slashErrorHandlers.get(editor);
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
	command: (props: { editor: Editor; range: Range }) => void;
};

const slashCommandKey = new PluginKey('slashCommand');

/** Shadow-root-safe mount for transient nodes (picker input): single home in
 * `menu-dom.ts:editorMount` (shared with `editor-menus.ts`) so the rule
 * cannot drift. Falls back to body when the mount is null (SSR). */
function slashMountRoot(editor: Editor): HTMLElement | DocumentFragment {
	return editorMount(editor) ?? document.body;
}

/** Delete the slash query, tolerating a stale range (popup outlived an edit).
 * Returns false when the range cannot be applied — callers must not run
 * their block command on the wrong text. */
function deleteSlashQuery(editor: Editor, range: Range): boolean {
	try {
		return editor.chain().focus().deleteRange(range).run();
	} catch {
		return false;
	}
}

/** Explicit block insert (not a toggle): re-invoking the same slash item
 * must ensure the block, never remove it. Headings use `setHeading`;
 * list/quote/code have toggle-only APIs, so an already-active node keeps
 * its type (query deleted only). */
function ensureHeading(editor: Editor, range: Range, level: 1 | 2 | 3 | 4): void {
	if (!deleteSlashQuery(editor, range)) return;
	try {
		const ok = editor.chain().focus().setHeading({ level }).run();
		if (!ok) editor.chain().focus().toggleHeading({ level }).run();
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
		toggle(editor.chain().focus()).run();
	} catch {
		// Stale doc — nothing to do.
	}
}

export const slashCommands: SlashCommandItem[] = [
	{
		title: 'Paragraph',
		description: 'Plain text block',
		keywords: ['text', 'normal', 'body'],
		icon: Text,
		command: ({ editor, range }) => {
			try {
				editor.chain().focus().deleteRange(range).setParagraph().run();
			} catch {
				// Stale range — no-op.
			}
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
		description: 'Insert a 3×3 table',
		keywords: ['grid', 'cells'],
		icon: Table2,
		command: ({ editor, range }) => {
			try {
				editor
					.chain()
					.focus()
					.deleteRange(range)
					.insertTable({ rows: 3, cols: 3, withHeaderRow: true })
					.run();
			} catch {
				// Stale range — no-op.
			}
		}
	},
	{
		title: 'Image',
		description: 'Insert an image from your device',
		keywords: ['picture', 'photo', 'upload', 'img'],
		icon: ImageIcon,
		command: ({ editor, range }) => {
			// Destroy race first: never read `view.dom` on a dead instance.
			if (editor.isDestroyed) return;
			// Single-upload policy: a second Image pick while one is in
			// flight reports instead of racing the caret with it.
			if (slashUploading.has(editor)) {
				const onError = slashErrorHandlers.get(editor);
				if (onError) onError(UPLOAD_IN_FLIGHT_MESSAGE);
				else console.error(UPLOAD_IN_FLIGHT_MESSAGE);
				return;
			}
			const container = slashMountRoot(editor);
			// Abortable pick: unmounting with the native dialog open releases
			// its input + listeners instead of waiting out the ceiling timer
			// (same contract as the toolbar picker's destroy abort).
			const controller = new AbortController();
			const abortOnDestroy = () => controller.abort();
			try {
				editor.on('destroy', abortOnDestroy);
			} catch {
				return;
			}
			slashUploading.add(editor);
			setPopupUploading(editor, true);
			pickImageFile('image/*', container, controller.signal)
				.then((file) => {
					// Cancel leaves the slash query intact — deleting upfront
					// destroyed typed text even when the user backed out.
					// The picker can also outlive the editor (unmount while
					// the native dialog is open): never touch a dead instance.
					if (!file || editor.isDestroyed || controller.signal.aborted) return;
					try {
						editor.chain().focus().deleteRange(range).run();
					} catch {
						return;
					}
					return uploadViaHost(editor, file, controller.signal);
				})
				.catch(() => {
					// uploadViaHost never rejects (folded to onError), but a
					// host picker abort must not surface as unhandled.
				})
				.finally(() => {
					slashUploading.delete(editor);
					setPopupUploading(editor, false);
					try {
						editor.off('destroy', abortOnDestroy);
					} catch {
						// Destroyed editor — handler already gone.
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
			try {
				editor.chain().focus().deleteRange(range).setHorizontalRule().run();
			} catch {
				// Stale range — no-op.
			}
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
	if (!q) return items;
	const scored: { item: SlashCommandItem; score: number }[] = [];
	for (const item of items) {
		const title = normalizeFilterQuery(item.title);
		if (title.startsWith(q)) {
			scored.push({ item, score: 3 });
			continue;
		}
		if (title.includes(q)) {
			scored.push({ item, score: 2 });
			continue;
		}
		if (
			normalizeFilterQuery(item.description).includes(q) ||
			item.keywords?.some((k) => normalizeFilterQuery(k).includes(q))
		) {
			scored.push({ item, score: 1 });
		}
	}
	// Stable: equal scores keep catalog order (spec-guaranteed since ES2019).
	return scored.sort((a, b) => b.score - a.score).map((s) => s.item);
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
 * keydown handler share one predicate. */
export function isImageUploadingRow(
	state: Pick<SlashCommandPopupState, 'items' | 'uploading'>,
	index: number
): boolean {
	return Boolean(state.uploading) && state.items[index]?.title === 'Image';
}

/** Keep keyboard + live-region indices together — one setter so a future
 * update cannot move `selectedIndex` without `announcedIndex`. */
export function setSelectedIndex(state: SlashCommandPopupState, index: number): void {
	state.selectedIndex = index;
	state.announcedIndex = index;
}

/** Advance the selection skipping the uploading Image row (wraps). */
function stepSelectable(state: SlashCommandPopupState, dir: 1 | -1): void {
	if (!state.items.length) return;
	let next = state.selectedIndex;
	for (let i = 0; i < state.items.length; i++) {
		next = wrapIndex(next, state.items.length, dir);
		if (next < 0) return;
		if (!isImageUploadingRow(state, next)) break;
	}
	setSelectedIndex(state, next);
}

/** First selectable row (skips a leading uploading Image). */
function firstSelectable(state: SlashCommandPopupState): number {
	for (let i = 0; i < state.items.length; i++) {
		if (!isImageUploadingRow(state, i)) return i;
	}
	return 0;
}

/** Last selectable row (skips a trailing uploading Image). */
function lastSelectable(state: SlashCommandPopupState): number {
	for (let i = state.items.length - 1; i >= 0; i--) {
		if (!isImageUploadingRow(state, i)) return i;
	}
	return Math.max(0, state.items.length - 1);
}

// Latest live popup per editor so the module-level Image command can flip
// the list's uploading flag without threading popup state through the
// suggestion plugin's command args. Set in onStart, cleared in onExit;
// WeakMap so a leaked popup never pins a dead editor. Lifetimes differ from
// `slashUploading` above on purpose: the upload outlives the popup (pick →
// select → popup closes → upload lands), so the WeakSet is the truth and
// this flag is only its while-open mirror (synced in onStart).
const popupStates = new WeakMap<Editor, SlashCommandPopupState>();

function setPopupUploading(editor: Editor, uploading: boolean): void {
	const s = popupStates.get(editor);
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
					// open/close, so the popup element and props must reset in
					// onStart/onExit while the `$state` survives across opens.
					let props: SuggestionProps<SlashCommandItem> | undefined;
					let popup: HTMLElement | undefined;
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

					return {
						onStart: (suggestionProps) => {
							props = suggestionProps;
							state.items = suggestionProps.items;
							setSelectedIndex(state, firstSelectable({ ...state, items: suggestionProps.items }));
							// Sync (not reset): a pick+upload outlives the popup —
							// reopening mid-upload must show the spinner instead
							// of a live Image row that hits the single-flight
							// guard. The WeakSet stays the source of truth (it
							// spans popup open/close); this flag is only its UI
							// mirror, which is why the two structures coexist.
							state.uploading = slashUploading.has(suggestionProps.editor);
							popupStates.set(suggestionProps.editor, state);
							lastQuery = suggestionProps.query;
							// The plugin appends `popup` to document.body and floats
							// it at the caret — mount the Svelte component after so
							// its effects run against a connected element.
							popup = document.createElement('div');
							// Styled inline (not a Tailwind class) so the popup keeps its
							// stacking order in hosts that don't ship the editor's CSS.
							popup.style.zIndex = SLASH_POPUP_Z_INDEX;
							// Per-instance dark theme: the popup sits on body,
							// outside the wrap's [data-ed-theme] subtree.
							try {
								syncPortalTheme(suggestionProps.editor.view.dom as Element | null, popup);
							} catch {
								// Detached view — light fallback.
							}
							removeFloating = suggestionProps.mount(popup);
							component = mount(SlashCommandList, { target: popup, props: { state } });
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
							popup = undefined;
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
							// Plain Tab selects the active item (like Enter):
							// without this the key falls through to the editor
							// (focus jump) with the palette still open. Shift+Tab
							// is left to the browser (reverse tab-out) — hijacking
							// it would trap keyboard users in the palette.
							if (event.key === 'Tab' && !event.shiftKey) {
								event.preventDefault();
								if (!isImageUploadingRow(state, state.selectedIndex)) {
									state.onSelect(state.selectedIndex);
								}
								return true;
							}
							if (event.key === 'Tab' && event.shiftKey) return false;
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
							if (event.key === 'Enter') {
								event.preventDefault();
								if (!isImageUploadingRow(state, state.selectedIndex)) {
									state.onSelect(state.selectedIndex);
								}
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
