// Toolbar state — active-button styling that tracks the caret.
// Kept in a runes module so it can be tested independently of Editor.svelte.

import type { Editor } from '@tiptap/core';
import type { Component } from 'svelte';
import { createRafCoalescer } from './raf-coalesce';
import {
	AlignCenter,
	AlignJustify,
	AlignLeft,
	AlignRight,
	Heading1,
	Heading2,
	Heading3,
	Heading4,
	Type
} from '@lucide/svelte';
import { liveEditor } from '../panel-focus';

import { focusedChain } from '../menu-dom';
// Platform sniff, evaluated lazily and memoized per module lifetime (not
// once at module load): shortcut labels render on every rAF-coalesced
// toolbar refresh (a dozen `K.*` getters per Toolbar render), and a
// module-load sniff bakes the SSR host's platform into the labels for Mac
// clients (hydration mismatch). The memoized value avoids re-running the
// regex on every label read; the platform cannot change without a page
// reload, so no invalidation path is needed (tests accept either branch).
// `userAgentData.platform` is preferred (`navigator.platform` is deprecated
// but still the fallback — jsdom and older browsers lack the newer API).
let isMacMemo: boolean | null = null;
let platformReady = $state(false);
export function isPlatformReady(): boolean {
	return platformReady;
}
export function markPlatformReady(): void {
	isMacMemo = null;
	platformReady = true;
}
/** Test seam: drop the memoized platform so a test can re-sniff after
 * mocking `navigator`. Production never calls this (the platform cannot
 * change without a reload). */
export function resetPlatformMemo(): void {
	isMacMemo = null;
	platformReady = false;
}
function isMac(): boolean {
	if (isMacMemo !== null) return isMacMemo;
	if (typeof navigator === 'undefined') {
		isMacMemo = false;
		return false;
	}
	const userAgentData = (navigator as Navigator & { userAgentData?: { platform?: string } })
		.userAgentData;
	isMacMemo = /Mac|iPhone|iPad/.test(userAgentData?.platform ?? navigator.platform ?? '');
	return isMacMemo;
}

// Default platform-aware formatter (synchronous, reads the lazy sniff).
function defaultShortcutFormatter(keys: readonly string[]): string {
	if (!platformReady) return 'Ctrl+' + keys.join('+');
	return isMac()
		? '⌘' + keys.map((k) => (k === 'Shift' ? '⇧' : k === 'Alt' ? '⌥' : k)).join('')
		: 'Ctrl+' + keys.join('+');
}

type ShortcutFormatter = (keys: readonly string[]) => string;

/** Format a shortcut list as a platform-aware label (tooltips, menus).
 * The `formatter` parameter is the override/test seam — the default reads
 * the lazy platform sniff, so repeated calls stay cheap. */
export function kbShortcut(
	keys: readonly string[],
	formatter: ShortcutFormatter = defaultShortcutFormatter
): string {
	return formatter(keys);
}

/**
 * Machine-readable twin of `kbShortcut` for `aria-keyshortcuts`
 * (e.g. `Meta+b`, `Control+Shift+z`): display labels (`⌘B`, `Ctrl+B`) are
 * not valid `aria-keyshortcuts` values. The first entry is the implied
 * modifier (Meta on Apple platforms, Control elsewhere); `Shift`/`Alt`
 * entries pass through, anything else lowercases to the key name.
 */
export function ariaShortcut(keys: readonly string[]): string {
	const mod = !platformReady || !isMac() ? 'Control' : 'Meta';
	const parts = keys.map((k) => (k === 'Shift' || k === 'Alt' ? k : k.toLowerCase()));
	return [mod, ...parts].join('+');
}

// Paragraph + H1–H4 only (not H5/H6): the schema still parses deeper
// headings from imports, but the toolbar treats them as paragraph-active
// (HEADING_PROBES below) rather than growing a six-deep picker. The slash
// palette mirrors this (H1–H4 + paragraph).
//
// NO `keys` here, unlike the toolbar's own `SHORTCUTS` rows. These two lists
// used to declare `['Alt','0'|'1'|'2'|'3'|'4']`, and `MenuPanel` renders a
// row's `keys` as BOTH a visible `<kbd>` chip and `aria-keyshortcuts` — so all
// five rows announced a binding the keymap never registered (and `Alt+1..9` is
// the browser's own tab switch on Windows/Linux). Advertising is the whole
// contract: a row may carry `keys` only once `mount-editor.ts` / `extensions.ts`
// actually binds it. `ALIGN_OPTIONS` below has never had any, which is why it
// never drifted.
export const BLOCK_TYPES = [
	{
		key: 'paragraph' as const,
		label: 'Paragraph',
		icon: Type as Component,
		action: (e: Editor) => focusedChain(e).setParagraph().run()
	},
	{
		key: 'heading1' as const,
		label: 'Heading 1',
		icon: Heading1 as Component,
		action: (e: Editor) => focusedChain(e).toggleHeading({ level: 1 }).run()
	},
	{
		key: 'heading2' as const,
		label: 'Heading 2',
		icon: Heading2 as Component,
		action: (e: Editor) => focusedChain(e).toggleHeading({ level: 2 }).run()
	},
	{
		key: 'heading3' as const,
		label: 'Heading 3',
		icon: Heading3 as Component,
		action: (e: Editor) => focusedChain(e).toggleHeading({ level: 3 }).run()
	},
	{
		key: 'heading4' as const,
		label: 'Heading 4',
		icon: Heading4 as Component,
		action: (e: Editor) => focusedChain(e).toggleHeading({ level: 4 }).run()
	}
] as const;

export const ALIGN_OPTIONS = [
	{
		key: 'left' as const,
		label: 'Align left',
		icon: AlignLeft as Component,
		action: (e: Editor) => focusedChain(e).setTextAlign('left').run()
	},
	{
		key: 'center' as const,
		label: 'Align center',
		icon: AlignCenter as Component,
		action: (e: Editor) => focusedChain(e).setTextAlign('center').run()
	},
	{
		key: 'right' as const,
		label: 'Align right',
		icon: AlignRight as Component,
		action: (e: Editor) => focusedChain(e).setTextAlign('right').run()
	},
	{
		key: 'justify' as const,
		label: 'Align justify',
		icon: AlignJustify as Component,
		action: (e: Editor) => focusedChain(e).setTextAlign('justify').run()
	}
] as const;

type BlockTypeKey = (typeof BLOCK_TYPES)[number]['key'];
type AlignKey = (typeof ALIGN_OPTIONS)[number]['key'];

// Heading level probes for readToolbar — invariant, hoisted out of the
// rAF-coalesced refresh path.
const HEADING_PROBES = [
	['heading1', 1],
	['heading2', 2],
	['heading3', 3],
	['heading4', 4]
] as const;

// Align probe order (justify → left): hoisted so the per-frame refresh does
// not allocate. Only consulted for MEMBERSHIP in the set `activeAligns`
// collects, so the order is a priority, not a search.
const ALIGN_PROBE_ORDER: AlignKey[] = ['justify', 'right', 'center', 'left'];

/**
 * The `textAlign` values that are *in effect* for the current selection, or
 * null when none is — which the caller reads as the `left` default.
 *
 * **This replaces four `editor.isActive({ textAlign })` calls, and it is
 * deliberately the same question.* * `isActive(state, { textAlign: a })` with a
 * truthy-but-unknown name falls through to `isNodeActive(state, null, { textAlign:
 * a }) || isMarkActive(state, null, { textAlign: a })`, so each of the four
 * candidates cost two full `nodesBetween` walks over the selection — eight for
 * one question, and 1.06 ms of a 3.14 ms `readToolbar` on a whole-document
 * selection (measured, same editor both sides). The mark half is provably dead
 * weight: `type` is null there, so it keeps every mark range and then requires
 * `objectIncludes(mark.attrs, { textAlign })` — and `TextAlign` is configured for
 * `['heading', 'paragraph']`, two NODE types, so no mark in the schema declares
 * the attribute. `toolbar.align.test.ts` pins that schema invariant alongside the
 * behavioural equivalence against `editor.isActive`, so if a future extension
 * ever adds a `textAlign` mark the test says so instead of this quietly
 * changing an answer.
 *
 * The node half is reproduced verbatim: the same `range >= to - from` coverage
 * rule, the same `empty`-selection short-circuit, the same
 * `Math.max(from, pos)` / `Math.min(to, pos + node.nodeSize)` arithmetic, and
 * tiptap's own non-block guard (see the body).
 */
function activeAligns(editor: Editor): Set<string> {
	const { from, to, empty } = editor.state.selection;
	// A PLAIN `Set`/`Map`, deliberately not Svelte's reactive collections (hence
	// the disable) — the same reasoning as `panel.svelte.ts`'s `triggerEls`. These
	// are function-local scratch state, built and discarded inside one call: they
	// are read by no template, no `$derived` and no effect, so a `SvelteMap`
	// would build sources and fire version notifications into a void. `readToolbar`
	// writes `tb.align` explicitly, which is what the template reacts to.
	// eslint-disable-next-line svelte/prefer-svelte-reactivity
	const present = new Set<string>();
	// eslint-disable-next-line svelte/prefer-svelte-reactivity
	const covered = new Map<string, number>();
	editor.state.doc.nodesBetween(from, to, (node, pos) => {
		// `!node.isText` AND `node.isBlock`. The node half of the equivalence is
		// "reproduced verbatim" above, and verbatim includes tiptap's own
		// `if (!type && !node.isBlock) return` — the mark branch is keyed on a
		// null type, so it never took that guard, but the NODE branch reads
		// straight off `node.attrs` for any non-text node. Skipping only text
		// nodes therefore admits a non-BLOCK node carrying `textAlign`, which
		// `isNodeActive` would not, and the two would disagree.
		//
		// The second clause is currently unreachable: `TextAlign` is configured
		// for `['heading', 'paragraph']` and both are blocks, and
		// `toolbar.align.test.ts` pins the mark half of that premise. It is
		// cheap, and it makes the reproduction claim true rather than
		// approximately true.
		if (node.isText || !node.isBlock) return;
		const value = node.attrs.textAlign;
		if (typeof value !== 'string' || !value) return;
		present.add(value);
		if (empty) return;
		const length = Math.min(to, pos + node.nodeSize) - Math.max(from, pos);
		covered.set(value, (covered.get(value) ?? 0) + length);
	});
	// A collapsed caret: any node carrying the attribute is "active" (tiptap's
	// `!!matchedNodeRanges.length`). A range: only a value covering ALL of it.
	if (empty) return present;
	const total = to - from;
	// eslint-disable-next-line svelte/prefer-svelte-reactivity
	const active = new Set<string>();
	for (const [value, length] of covered) if (length >= total) active.add(value);
	return active;
}

export function createToolbarState(getEditor: () => Editor | null) {
	const tb = $state({
		undo: false,
		redo: false,
		bold: false,
		italic: false,
		strike: false,
		code: false,
		link: false,
		quote: false,
		codeBlock: false,
		bulletList: false,
		orderedList: false,
		taskList: false,
		image: false,
		color: null as string | null,
		highlight: null as string | null,
		blockType: 'paragraph' as BlockTypeKey,
		align: 'left' as AlignKey
	});

	let destroyed = false;
	const coalescer = createRafCoalescer();

	function readToolbar() {
		// A trailing transaction/rAF between editor destroy and shell destroy
		// must not probe a dead view (same guard as refreshContextMenu).
		const editor = liveEditor(getEditor());
		if (!editor) return;
		// Direct probes (no focus chain): the full can().chain().focus() machinery
		// ran on every keystroke's refresh for the same answer.
		//
		// ONE `can()` for both, not one each. `CommandManager.createCan()`
		// rebuilds the whole chainable command table per call — a fresh
		// transaction, a `createChainableState` (an object plus five bound
		// functions), then `Object.entries(rawCommands).map(...)` +
		// `Object.fromEntries(...)` + a spread over every registered command
		// (125 in the client set). Two calls per keystroke measured 53.5 us
		// against 20.7 us for one reused instance. The chain is stateless with
		// respect to the undo/redo probes, so reuse is the same answer;
		// `toolbar.align.test.ts` pins that there is exactly one call.
		const can = editor.can();
		tb.undo = can.undo();
		tb.redo = can.redo();
		tb.bold = editor.isActive('bold');
		tb.italic = editor.isActive('italic');
		tb.strike = editor.isActive('strike');
		tb.code = editor.isActive('code');
		tb.link = editor.isActive('link');
		tb.blockType =
			HEADING_PROBES.find(([, level]) => editor.isActive('heading', { level }))?.[0] ?? 'paragraph';
		tb.quote = editor.isActive('blockquote');
		tb.codeBlock = editor.isActive('codeBlock');
		tb.bulletList = editor.isActive('bulletList');
		tb.orderedList = editor.isActive('orderedList');
		tb.taskList = editor.isActive('taskList');
		tb.image = editor.isActive('image');
		const textStyle = editor.getAttributes('textStyle');
		tb.color = typeof textStyle.color === 'string' && textStyle.color ? textStyle.color : null;
		const hl = editor.getAttributes('highlight');
		tb.highlight = typeof hl.color === 'string' && hl.color ? hl.color : null;
		// The two `getAttributes` reads above stay as they are: they resolve a
		// MARK across the range, and measured 0.2 us for the pair even on a
		// whole-document selection. The mark probes stay too — they carry
		// tiptap's `range >= selectionRange` coverage semantics, and cost ~0.6 us
		// each on the collapsed-caret case that every keystroke actually is.
		// Measured, same editor both sides: collapsed caret 99 → 60 us,
		// whole-document selection 3.14 ms → 1.55 ms.
		const aligns = activeAligns(editor);
		tb.align = ALIGN_PROBE_ORDER.find((a) => aligns.has(a)) ?? 'left';
	}

	/** Immediate — for blur/selectionUpdate and tests. */
	function refreshToolbar() {
		if (destroyed) return;
		readToolbar();
	}

	/** Coalesced to next frame — the rewiring seam for a host that wires the
	 * per-keystroke read itself. NO production caller: `mount-editor.ts`
	 * coalesces `transaction`/`selectionUpdate` through its own shared
	 * `scheduleUiRefresh`, which calls the IMMEDIATE `refreshToolbar` so the
	 * toolbar read and the bubble read land in the same frame. This exists for
	 * the host that replaces the shell, and it is pinned as a name by
	 * `surface.test.ts`.
	 * No `destroyed` check inside: `coalescer.destroy()` both cancels the
	 * pending frame and latches, so the body cannot run after teardown. The
	 * module-level `destroyed` flag still guards the immediate `refreshToolbar`
	 * above. */
	function refreshToolbarDeferred() {
		coalescer.schedule(readToolbar);
	}

	function destroy() {
		destroyed = true;
		coalescer.destroy();
	}

	return {
		get tb() {
			return tb;
		},
		refreshToolbar,
		refreshToolbarDeferred,
		destroy,
		get currentBlock() {
			return BLOCK_TYPES.find((b) => b.key === tb.blockType) ?? BLOCK_TYPES[0];
		},
		get currentAlign() {
			return ALIGN_OPTIONS.find((a) => a.key === tb.align) ?? ALIGN_OPTIONS[0];
		},
		get blockTypeItems() {
			return BLOCK_TYPES;
		},
		get alignItems() {
			return ALIGN_OPTIONS;
		}
	};
}

export type ToolbarState = ReturnType<typeof createToolbarState>;
