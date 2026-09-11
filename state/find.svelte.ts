// Find & replace state — wraps the FindAndReplace extension storage.
// The editor instance is injected so this module stays testable without a DOM.

import type { Editor } from '@tiptap/core';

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
	currentIndex?: number;
	results: unknown[];
	caseSensitive: boolean;
	wholeWord: boolean;
	useRegex: boolean;
};

export function createFindState(
	getEditor: () => Editor | null,
	getContainerEl: () => HTMLElement | null | undefined,
	getReadonly: () => boolean
) {
	let findTerm = $state('');
	let findReplaceTerm = $state('');
	let findReplaceOpen = $state(false);
	let findBarOpened = $state(false);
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

	function scrollToCurrentMatch() {
		const containerEl = getContainerEl();
		if (!containerEl) return;
		requestAnimationFrame(() => {
			const el = containerEl.querySelector('.find-and-replace-result-current');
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
		get findBarOpened() {
			return findBarOpened;
		},
		set findBarOpened(v: boolean) {
			findBarOpened = v;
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
		scrollToCurrentMatch
	};
}

export type FindState = ReturnType<typeof createFindState>;
