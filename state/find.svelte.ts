// Find & replace state — wraps the FindAndReplace extension storage.
// Owns the find bar's full lifecycle: opening it (panel slot + selection
// seeding + input focus), closing it (clear + refocus), and the search
// surface. The editor instance and the panel state are injected so this
// module stays testable without a DOM or Svelte scheduler.

import { tick } from 'svelte';
import type { Editor } from '@tiptap/core';
import { getViewport } from '../placement';
import type { MenuId, PanelState } from './panel.svelte';

/** Commands added by @tiptap/extension-find-and-replace (declared in its d.ts). */
type FindCommands = {
	setSearchTerm: (term: string) => void;
	setReplaceTerm: (term: string) => void;
	setCaseSensitive: (v: boolean) => void;
	setWholeWord: (v: boolean) => void;
	setUseRegex: (v: boolean) => void;
	goToNextResult: () => void;
	goToPreviousResult: () => void;
	replace: () => void;
	replaceAll: () => void;
	clearSearch: () => void;
};

/** Storage shape of the same extension (`editor.storage.findAndReplace`). */
type FindStorage = {
	currentIndex?: number | null;
	results: Array<{ from: number; to: number }>;
	caseSensitive: boolean;
	wholeWord: boolean;
	useRegex: boolean;
};

export function createFindState(
	getEditor: () => Editor | null,
	getContainerEl: () => HTMLElement | null | undefined,
	getReadonly: () => boolean,
	getPanel: () => PanelState | null = () => null
) {
	let findTerm = $state('');
	let findReplaceTerm = $state('');
	let findReplaceOpen = $state(false);
	let findIndex = $state(0);
	let findTotal = $state(0);
	let findCaseSensitive = $state(false);
	let findWholeWord = $state(false);
	let findRegex = $state(false);
	let findInput = $state<HTMLInputElement | null>(null);

	/** The extension's commands, typed. Returns null when no editor yet. */
	function findCommands(): FindCommands | null {
		const editor = getEditor();
		return editor ? (editor.commands as unknown as FindCommands) : null;
	}

	/** The extension's storage, typed. Returns null when no editor yet. */
	function findStorage(): FindStorage | null {
		const editor = getEditor();
		if (!editor) return null;
		return (
			((editor.storage as unknown as Record<string, unknown>).findAndReplace as
				FindStorage | undefined) ?? null
		);
	}

	function syncFindState() {
		const s = findStorage();
		if (!s) return;
		findIndex = s.currentIndex ?? -1;
		findTotal = s.results.length;
		findCaseSensitive = s.caseSensitive;
		findWholeWord = s.wholeWord;
		findRegex = s.useRegex;
	}

	function applyFindTerm() {
		const cmds = findCommands();
		if (!cmds) return;
		cmds.setSearchTerm(findTerm);
		syncFindState();
		scrollToCurrentMatch();
	}

	function setReplaceTerm(term: string) {
		findCommands()?.setReplaceTerm(term);
	}

	function toggleFindOption(option: 'case' | 'word' | 'regex') {
		const cmds = findCommands();
		if (!cmds) return;
		if (option === 'case') {
			findCaseSensitive = !findCaseSensitive;
			cmds.setCaseSensitive(findCaseSensitive);
		} else if (option === 'word') {
			findWholeWord = !findWholeWord;
			cmds.setWholeWord(findWholeWord);
		} else {
			findRegex = !findRegex;
			cmds.setUseRegex(findRegex);
		}
		syncFindState();
		scrollToCurrentMatch();
	}

	function stepFind(dir: 1 | -1) {
		const cmds = findCommands();
		if (!cmds) return;
		if (dir === 1) cmds.goToNextResult();
		else cmds.goToPreviousResult();
		syncFindState();
		scrollToCurrentMatch();
	}

	function replaceCurrent() {
		if (!findCommands() || findTotal === 0) return;
		findCommands()!.replace();
		syncFindState();
		scrollToCurrentMatch();
	}

	function replaceAll() {
		if (!findCommands() || findTotal === 0) return;
		findCommands()!.replaceAll();
		syncFindState();
	}

	let scrollRaf: ReturnType<typeof requestAnimationFrame> | undefined;

	function cancelScrollRaf() {
		if (scrollRaf !== undefined) {
			cancelAnimationFrame(scrollRaf);
			scrollRaf = undefined;
		}
	}

	function scrollToCurrentMatch() {
		const containerEl = getContainerEl();
		const editor = getEditor();
		if (!containerEl || !editor) return;
		const s = findStorage();
		if (!s || s.currentIndex == null || s.results.length === 0) return;
		const current = s.results[s.currentIndex as number];
		if (!current) return;

		// Decoration-class-free path: source from storage/coords rather than
		// querying `.find-and-replace-result-current` in the DOM (which couples
		// us to the extension's decoration class names and to a layout flush).
		// coordsAtPos is also stable even while decorations are still flushing.
		const hasCoords = typeof editor.view?.coordsAtPos === 'function';

		cancelScrollRaf();
		scrollRaf = requestAnimationFrame(() => {
			scrollRaf = undefined;
			if (hasCoords) {
				const { top, bottom } = editor.view.coordsAtPos(current.from) as {
					top: number;
					bottom: number;
					left: number;
					right: number;
				};
				// Single-point highlight is one line; using this thin anchor's
				// midpoint is the same centering the old DOM query achieved via
				// el.getBoundingClientRect() without touching the DOM.
				const mid = top + (bottom - top) / 2;
				if (getReadonly()) {
					window.scrollTo({
						top: window.scrollY + mid - getViewport().height / 2,
						behavior: 'smooth'
					});
					return;
				}
				const scrollerRect = containerEl.getBoundingClientRect();
				const scrollerMid = scrollerRect.top + containerEl.clientHeight / 2;
				containerEl.scrollTo({
					top: containerEl.scrollTop + mid - scrollerMid,
					behavior: 'smooth'
				});
				return;
			}
			// Legacy fallback (class renamed since): keep for mocked-editor/jsdom
			// tests that never provide coordsAtPos. Not used by the live editor.
			const el = containerEl.querySelector('.find-and-replace-result-current, .ed-find-current');
			if (!el) return;
			if (getReadonly()) {
				el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
				return;
			}
			const scrollerRect = containerEl.getBoundingClientRect();
			const elRect = el.getBoundingClientRect();
			containerEl.scrollTo({
				top:
					containerEl.scrollTop +
					elRect.top -
					scrollerRect.top -
					containerEl.clientHeight / 2 +
					elRect.height / 2,
				behavior: 'smooth'
			});
		});
	}

	function clearSearch() {
		findCommands()?.clearSearch();
	}

	function destroy() {
		cancelScrollRaf();
	}

	// -------------------------------------------------------------------------
	// Bar lifecycle. `panel.openMenu === 'find'` stays the single source of
	// truth for open-ness (the one-slot rule lives in the panel state); the
	// hooks below carry the choreography so every open path — Ctrl/Cmd+F, the
	// toolbar trigger, a host button — behaves identically. Editor.svelte
	// wires them once via panel.setPanelHooks(find.panelHooks).
	// -------------------------------------------------------------------------

	/** Whether the find bar is the panel slot's open menu. */
	function isOpen(): boolean {
		return getPanel()?.openMenu === 'find';
	}

	/** Copy the current selection into the find input (≤100 chars, whitespace-trimmed). */
	function seedFromSelection() {
		const editor = getEditor();
		if (!editor) return;
		const { from, to, empty } = editor.state.selection;
		if (empty) return;
		const text = editor.state.doc.textBetween(from, to, ' ').trim();
		if (text && text.length <= 100) findTerm = text;
	}

	// After ANY open: seed the input from the selection, run the search on
	// it, and focus the input (next tick — the panel only renders after the
	// slot change).
	async function afterOpened() {
		seedFromSelection();
		applyFindTerm();
		await tick();
		findInput?.focus();
	}

	// After ANY close (Escape, ✕, another panel taking the slot): clear the
	// extension's search — otherwise its decorations outlive the bar — and
	// hand focus back to the document.
	function afterClosed() {
		cancelScrollRaf();
		clearSearch();
		getEditor()?.chain().focus().run();
	}

	// Programmatic open (Ctrl/Cmd+F). Force-open: re-seeds and re-focuses even
	// when already open, unlike the toolbar trigger's toggle. `triggerEl`
	// anchors the panel (the toolbar trigger in edit mode; the wrapper in
	// readonly, which has no trigger).
	function open(triggerEl?: HTMLElement | null) {
		getPanel()?.openMenuForced('find', triggerEl ?? null);
	}

	// Programmatic close (✕ button, Escape inside the inputs). No-op unless
	// find owns the slot; panel.closeMenu fires the hook that cleans up.
	function close() {
		const panel = getPanel();
		if (!panel) {
			afterClosed();
			return;
		}
		if (panel.openMenu === 'find') panel.closeMenu();
	}

	const panelHooks = {
		onOpen: (id: MenuId) => {
			if (id === 'find') void afterOpened();
		},
		onClose: (id: MenuId) => {
			if (id === 'find') afterClosed();
		}
	};

	return {
		get findTerm() {
			return findTerm;
		},
		set findTerm(v: string) {
			findTerm = v;
		},
		get findReplaceTerm() {
			return findReplaceTerm;
		},
		set findReplaceTerm(v: string) {
			findReplaceTerm = v;
		},
		get findReplaceOpen() {
			return findReplaceOpen;
		},
		set findReplaceOpen(v: boolean) {
			findReplaceOpen = v;
		},
		get findIndex() {
			return findIndex;
		},
		get findTotal() {
			return findTotal;
		},
		get findCaseSensitive() {
			return findCaseSensitive;
		},
		get findWholeWord() {
			return findWholeWord;
		},
		get findRegex() {
			return findRegex;
		},
		get findInput() {
			return findInput;
		},
		set findInput(v: HTMLInputElement | null) {
			findInput = v;
		},
		syncFindState,
		applyFindTerm,
		setReplaceTerm,
		toggleFindOption,
		stepFind,
		replaceCurrent,
		replaceAll,
		clearSearch,
		scrollToCurrentMatch,
		destroy,
		isOpen,
		open,
		close,
		panelHooks
	};
}

export type FindState = ReturnType<typeof createFindState>;
