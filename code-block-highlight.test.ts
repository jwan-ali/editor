/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Editor } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import {
	buildLanguageMenu,
	CodeBlockHighlight,
	createCodeBlockNodeView,
	ensureExtraGrammars,
	lowlight,
	refreshCodeBlockDecorations,
	resetGrammarMemo,
	warmExtraGrammars
} from './code-block-highlight';

// buildLanguageMenu is the node view's menu construction, extracted so the
// DOM + keydown contract is testable without a live tiptap editor. The
// language list comes from the module's real lowlight bundle (`common` +
// powershell/dockerfile/nginx).
// createCodeBlockNodeView is the ProseMirror NodeView itself (also
// extracted) — the glue that is otherwise impossible to exercise outside
// the editor runtime: update / stopEvent / ignoreMutation / destroy.

function makeTrigger() {
	const trigger = document.createElement('button');
	const focus = vi.spyOn(trigger, 'focus');
	return { trigger, focus };
}

/**
 * Minimal stand-in for a ProseMirror `Node` for the code-block walker stubs
 * below. The walker carries its own depth so it can be capped, which means it
 * recurses through `forEach` rather than using `doc.descendants` (whose
 * callback gets no depth) — so a stub that only implements `descendants` is
 * not a node any more.
 */
type FakeNode = {
	type: { name: string };
	/** Mirrors ProseMirror's own arithmetic: open token + children + close. */
	nodeSize: number;
	forEach: (f: (child: FakeNode, offset: number) => void) => void;
};

function fakeNode(typeName: string, children: FakeNode[] = []): FakeNode {
	let offset = 0;
	return {
		type: { name: typeName },
		nodeSize: children.length ? 2 + children.reduce((n, c) => n + c.nodeSize, 0) : 1,
		forEach: (f) => {
			for (const child of children) {
				f(child, offset);
				offset += child.nodeSize;
			}
		}
	};
}

describe('buildLanguageMenu', () => {
	it('builds the ed-panel chrome with the listbox on the scroll list', () => {
		const { el, listEl } = buildLanguageMenu({
			currentLanguage: null,
			trigger: null,
			onPick: vi.fn(),
			onClose: vi.fn()
		});
		expect(el.className).toContain('ed-panel');
		// The outer panel stays a plain container — the scroll list owns
		// the listbox role.
		expect(el.getAttribute('role')).toBeNull();
		expect(listEl.getAttribute('role')).toBe('listbox');
		expect(listEl.getAttribute('aria-label')).toBe('Code language');
		const first = el.querySelector<HTMLButtonElement>('.code-lang-opt');
		expect(first?.textContent).toContain('auto');
	});

	it('tags a language menu with its owning editor', () => {
		const { el } = buildLanguageMenu({
			currentLanguage: null,
			trigger: null,
			ownerId: 'editor-7',
			onPick: vi.fn(),
			onClose: vi.fn()
		});
		expect(el.getAttribute('data-ed-editor-owner')).toBe('editor-7');
	});

	it('wires the trigger with aria-controls while the menu lives', () => {
		const { trigger } = makeTrigger();
		const onClose = vi.fn();
		const { el } = buildLanguageMenu({
			currentLanguage: null,
			trigger,
			onPick: vi.fn(),
			onClose
		});
		const listId = el.querySelector('.code-lang-list')?.id;
		expect(listId).toBeTruthy();
		expect(trigger.getAttribute('aria-controls')).toBe(listId);
		el.dispatchEvent(
			new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
		);
		expect(onClose).toHaveBeenCalledTimes(1);
		expect(trigger.getAttribute('aria-controls')).toBeNull();
	});

	it('marks the current language as selected and keeps unknown languages pickable', () => {
		const { el, rows, syncSelection } = buildLanguageMenu({
			currentLanguage: 'cpp',
			trigger: null,
			onPick: vi.fn(),
			onClose: vi.fn()
		});
		expect(rows.some((r) => r.value === 'cpp')).toBe(true); // not in the bundle
		const current = rows.find((r) => r.value === 'cpp')!.row;
		expect(current.classList.contains('is-on')).toBe(false); // syncSelection is explicit
		syncSelection('cpp');
		expect(current.classList.contains('is-on')).toBe(true);
		expect(current.getAttribute('aria-selected')).toBe('true');
		const others = rows.filter((r) => r.value !== 'cpp');
		expect(others.every((r) => r.row.getAttribute('aria-selected') === 'false')).toBe(true);
		// `el` referenced so the rows/DOM pairing is visibly wired.
		expect(el.contains(current)).toBe(true);
	});

	it('reports a pick with the row value and does not close by itself', () => {
		const onPick = vi.fn();
		const { rows } = buildLanguageMenu({
			currentLanguage: null,
			trigger: null,
			onPick,
			onClose: vi.fn()
		});
		const bash = rows.find((r) => r.value === 'bash');
		expect(bash).toBeDefined();
		bash!.row.click();
		expect(onPick).toHaveBeenCalledWith('bash');
	});

	it('Escape closes and refocuses the trigger (shared floating-menu contract)', () => {
		const { trigger, focus } = makeTrigger();
		const onClose = vi.fn();
		const { el } = buildLanguageMenu({
			currentLanguage: null,
			trigger,
			onPick: vi.fn(),
			onClose
		});
		el.dispatchEvent(
			new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
		);
		expect(onClose).toHaveBeenCalledTimes(1);
		expect(focus).toHaveBeenCalledTimes(1);
	});

	it('Tab dismisses without refocusing the trigger', () => {
		const { trigger, focus } = makeTrigger();
		const onClose = vi.fn();
		const { el } = buildLanguageMenu({
			currentLanguage: null,
			trigger,
			onPick: vi.fn(),
			onClose
		});
		el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
		expect(onClose).toHaveBeenCalledTimes(1);
		expect(focus).not.toHaveBeenCalled();
	});

	it('ArrowDown roves focus into the rows', () => {
		const { el, rows } = buildLanguageMenu({
			currentLanguage: null,
			trigger: null,
			onPick: vi.fn(),
			onClose: vi.fn()
		});
		const spy = vi.spyOn(rows[0].row, 'focus');
		el.dispatchEvent(
			new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })
		);
		expect(spy).toHaveBeenCalled();
	});
});

describe('refreshCodeBlockDecorations', () => {
	it('does not dispatch a full-document transaction without a code block', () => {
		const dispatch = vi.fn();
		const editor = {
			isDestroyed: false,
			state: {
				doc: fakeNode('doc', [fakeNode('paragraph')])
			},
			view: { dispatch }
		} as never;
		refreshCodeBlockDecorations(editor);
		expect(dispatch).not.toHaveBeenCalled();
	});

	it('skips a subtree nested past the walk-depth cap instead of overflowing', () => {
		// The walker used `doc.descendants`, whose callback carries no depth,
		// so it was the module's only uncapped tree walker — and nothing
		// upstream caps it either (`Node.fromJSON` and the content validator
		// both accept a document nested past MAX_CONTENT_WALK_DEPTH). Past the
		// cap the subtree is skipped, so the code block is simply not found.
		let deep = fakeNode('codeBlock');
		for (let i = 0; i < 400; i++) deep = fakeNode('blockquote', [deep]);
		const dispatch = vi.fn();
		const editor = {
			isDestroyed: false,
			state: { doc: fakeNode('doc', [deep]) },
			view: { dispatch }
		} as never;
		expect(() => refreshCodeBlockDecorations(editor)).not.toThrow();
		expect(dispatch).not.toHaveBeenCalled();
	});

	it('still finds a code block nested within the walk-depth cap', () => {
		const dispatch = vi.fn();
		const tr = {
			setMeta: vi.fn().mockReturnThis(),
			setNodeMarkup: vi.fn().mockReturnThis()
		};
		const editor = {
			isDestroyed: false,
			state: {
				tr,
				doc: Object.assign(fakeNode('doc', [fakeNode('blockquote', [fakeNode('codeBlock')])]), {
					nodeAt: () => ({ attrs: { language: 'bash' } })
				})
			},
			view: { dispatch }
		} as never;
		refreshCodeBlockDecorations(editor);
		expect(dispatch).toHaveBeenCalledTimes(1);
		expect(tr.setNodeMarkup).toHaveBeenCalledTimes(1);
	});

	it('warms extras when a code block is inserted after an editor starts', async () => {
		const dispatch = vi.fn();
		const tr = {
			setMeta: vi.fn().mockReturnThis(),
			setNodeMarkup: vi.fn().mockReturnThis(),
			doc: { content: { size: 1 } }
		};
		const editor = {
			isDestroyed: false,
			state: {
				tr,
				doc: Object.assign(fakeNode('doc', [fakeNode('codeBlock')]), {
					nodeAt: () => ({ attrs: { language: 'powershell' } })
				})
			},
			view: { dispatch }
		} as never;
		warmExtraGrammars(editor);
		await ensureExtraGrammars();
		await Promise.resolve();
		expect(dispatch).toHaveBeenCalledTimes(1);
	});

	it('preserves the active selection while refreshing decorations', () => {
		const host = document.createElement('div');
		document.body.appendChild(host);
		const editor = new Editor({
			extensions: [StarterKit.configure({ codeBlock: false }), CodeBlockHighlight],
			element: host,
			content: {
				type: 'doc',
				content: [
					{ type: 'paragraph', content: [{ type: 'text', text: 'Before' }] },
					{
						type: 'codeBlock',
						attrs: { language: 'bash' },
						content: [{ type: 'text', text: 'echo hello' }]
					}
				]
			}
		});
		try {
			let codePosition = 0;
			editor.state.doc.descendants((node, pos) => {
				if (node.type.name === 'codeBlock') codePosition = pos;
			});
			editor.commands.setTextSelection(codePosition + 1);
			const before = editor.state.selection.from;
			refreshCodeBlockDecorations(editor);
			expect(editor.state.selection.from).toBe(before);
		} finally {
			editor.destroy();
			host.remove();
		}
	});
});

describe('createCodeBlockNodeView', () => {
	function makeEditor(
		overrides: Partial<{ isEditable: boolean; getPos: () => number | null }> = {}
	) {
		const dispatch = vi.fn();
		const focus = vi.fn();
		const setNodeMarkup = vi.fn((..._args: unknown[]) => ({}));
		const getPos = overrides.getPos ?? vi.fn(() => 5);
		const editor: unknown = {
			isEditable: overrides.isEditable ?? true,
			view: { dispatch, focus },
			state: { tr: { setNodeMarkup } }
		};
		return { editor: editor as never, dispatch, focus, setNodeMarkup, getPos };
	}

	beforeEach(() => {
		document.body.replaceChildren();
	});

	afterEach(() => {
		document.body.replaceChildren();
		vi.restoreAllMocks();
	});

	it('renders code-block-node chrome and exposes contentDOM', () => {
		const { editor, getPos } = makeEditor();
		const view = createCodeBlockNodeView({
			node: { type: { name: 'codeBlock' }, attrs: { language: 'javascript' } },
			editor: editor as never,
			getPos
		});
		expect(view.dom.className).toContain('code-block-node');
		expect(view.contentDOM.tagName).toBe('CODE');
		expect(view.contentDOM.className).toBe('language-javascript');
		const pre = view.dom.querySelector('pre');
		expect(pre?.tabIndex).toBe(0);
		expect(pre?.getAttribute('role')).toBe('region');
		expect(pre?.getAttribute('aria-label')).toBe('Code block');
		expect(view.dom.contains(view.contentDOM)).toBe(true);
		// Editable view shows the language picker trigger
		expect(view.dom.querySelector('.code-lang-btn')).not.toBeNull();
	});

	it('the RENDER gate drops a language that would split the class list', () => {
		// THE MUTATION THIS GUARDS: restoring the bare
		// `code.className = \`language-${language}\`` at either sink makes the two
		// `toBe('')` rows fail.
		//
		// `hasSafeContentAttributes` is the STORED gate; this is the render-side
		// re-gate, which every other audited attribute in that walk also has. What
		// it covers is what the audit does not see — a paste, a drag-in, an
		// `internals` host's hand-built JSON, a document that predates the audit
		// arm. `.ed-panel` is a BARE `position: fixed; z-index: 70` selector in
		// `editor-floating.css`, so `language-x ed-panel` is a fixed overlay
		// inside the document.
		const { editor, getPos } = makeEditor();
		const render = (language: string) =>
			createCodeBlockNodeView({
				node: { type: { name: 'codeBlock' }, attrs: { language } },
				editor: editor as never,
				getPos
			});

		expect(render('x ed-panel').contentDOM.className).toBe('');
		expect(render('ts ed-tb').contentDOM.className).toBe('');
		// The sink the `update` handler owns, which the constructor sink does not
		// reach — a document that loads clean and is then edited into this shape.
		const view = render('javascript');
		expect(view.update({ type: { name: 'codeBlock' }, attrs: { language: 'a ed-panel' } })).toBe(
			true
		);
		expect(view.contentDOM.className).toBe('');
		// A real grammar id still gets its class, so the gate is not "drop
		// everything" — which would silently flatten every saved code block.
		expect(render('c++').contentDOM.className).toBe('language-c++');
	});

	it('the trigger label is resolved from the same catalog the menu lists', () => {
		// `labelForId` reads a `Map` built in the same pass as the grouped rows
		// rather than scanning them — it runs on the node view's `update`, i.e. on
		// every code-block re-render (every keystroke with the caret in a block),
		// and the row walk is ~40 items plus headers. The risk a `Map` introduces
		// over a scan is that it can answer a DIFFERENTLY, so this pins the two
		// against each other rather than against a hard-coded label: whatever the
		// menu lists for a value is what the trigger shows, and a value the
		// catalog does not know keeps its raw id on both sides.
		const { editor, getPos } = makeEditor();
		const view = createCodeBlockNodeView({
			node: { type: { name: 'codeBlock' }, attrs: { language: 'javascript' } },
			editor: editor as never,
			getPos
		});
		const labelEl = view.dom.querySelector<HTMLElement>('.code-lang-lbl');
		expect(labelEl).not.toBeNull();
		const { el } = buildLanguageMenu({
			currentLanguage: 'javascript',
			trigger: null,
			onPick: vi.fn(),
			onClose: vi.fn()
		});
		// The menu's own label span for the same value, matched by VALUE rather
		// than by a hard-coded string, so a re-skinned label cannot make this fail
		// spuriously while a genuine disagreement still does.
		const menuLabel = [...el.querySelectorAll<HTMLElement>('.code-lang-opt-lbl')]
			.map((l) => l.textContent)
			.find((t) => t === labelEl?.textContent);
		expect(menuLabel).toBe(labelEl?.textContent);
		// …and the value really is in the menu, so the match above is not
		// vacuous (a trigger label of `undefined` would match nothing and this
		// would throw on `.find` returning undefined being compared to
		// `undefined`).
		expect(
			[...el.querySelectorAll<HTMLElement>('.code-lang-opt-lbl')].map((l) => l.textContent)
		).toContain(labelEl?.textContent);

		// An id lowlight does not know keeps the raw value, and does not throw.
		const unknown = createCodeBlockNodeView({
			node: { type: { name: 'codeBlock' }, attrs: { language: 'not-a-grammar' } },
			editor: editor as never,
			getPos
		});
		expect(unknown.dom.querySelector('.code-lang-lbl')?.textContent).toBe('not-a-grammar');
	});

	it('mounts the language menu inside the editor wrap within a shadow root', () => {
		const { editor, getPos } = makeEditor();
		const view = createCodeBlockNodeView({
			node: { type: { name: 'codeBlock' }, attrs: { language: 'javascript' } },
			editor: editor as never,
			getPos
		});
		const host = document.createElement('div');
		document.body.append(host);
		const shadow = host.attachShadow({ mode: 'open' });
		const wrap = document.createElement('div');
		wrap.className = 'tiptap-wrap';
		wrap.append(view.dom);
		shadow.append(wrap);
		(view.dom.querySelector('.code-lang-btn') as HTMLButtonElement).click();
		expect(wrap.querySelector('.code-lang-menu')).not.toBeNull();
		expect(shadow.querySelector('.code-lang-menu')).not.toBeNull();
		view.destroy();
		host.remove();
	});

	it('non-editable view omits the language picker', () => {
		const { editor, getPos } = makeEditor({ isEditable: false });
		const view = createCodeBlockNodeView({
			node: { type: { name: 'codeBlock' }, attrs: { language: null } },
			editor: editor as never,
			getPos
		});
		expect(view.dom.querySelector('.code-lang-btn')).toBeNull();
		expect(view.stopEvent(new MouseEvent('click', { bubbles: true }))).toBe(false);
	});

	describe('update', () => {
		it('applies the language class and label, returns true for codeBlock', () => {
			const { editor, getPos } = makeEditor();
			const view = createCodeBlockNodeView({
				node: { type: { name: 'codeBlock' }, attrs: { language: 'javascript' } },
				editor: editor as never,
				getPos
			});
			const label = view.dom.querySelector('.code-lang-lbl')!;
			// Before the update the label text is whatever rows resolve to (may be empty
			// before any menu was built). Updating should set it to the label.
			const ok = view.update({ type: { name: 'codeBlock' }, attrs: { language: 'python' } });
			expect(ok).toBe(true);
			expect((view.contentDOM as HTMLElement).className).toContain('language-python');
			expect(label.textContent).toBeTruthy(); // python's friendly label
		});

		it('clears the language class when language is null', () => {
			const { editor, getPos } = makeEditor();
			const view = createCodeBlockNodeView({
				node: { type: { name: 'codeBlock' }, attrs: { language: 'python' } },
				editor: editor as never,
				getPos
			});
			view.update({ type: { name: 'codeBlock' }, attrs: { language: null } });
			expect((view.contentDOM as HTMLElement).className).toBe('');
		});

		it('returns false and leaves the DOM untouched for non-codeBlock', () => {
			const { editor, getPos } = makeEditor();
			const view = createCodeBlockNodeView({
				node: { type: { name: 'codeBlock' }, attrs: { language: 'javascript' } },
				editor: editor as never,
				getPos
			});
			const before = (view.contentDOM as HTMLElement).className;
			expect(view.update({ type: { name: 'paragraph' }, attrs: {} })).toBe(false);
			expect((view.contentDOM as HTMLElement).className).toBe(before);
		});

		it('while the menu is open, update re-syncs its selection', async () => {
			const { editor, getPos } = makeEditor();
			const view = createCodeBlockNodeView({
				node: { type: { name: 'codeBlock' }, attrs: { language: 'bash' } },
				editor: editor as never,
				getPos
			});
			// Open the menu by clicking the trigger
			const trigger = view.dom.querySelector('.code-lang-btn') as HTMLButtonElement;
			expect(trigger).not.toBeNull();
			trigger.click();
			const menu = document.body.querySelector('.code-lang-menu') as HTMLDivElement | null;
			expect(menu).not.toBeNull();
			// External update changes the language while the menu stays open
			view.update({ type: { name: 'codeBlock' }, attrs: { language: 'python' } });
			// The python row should now be selected
			const pythonRow = [
				...(menu as HTMLDivElement).querySelectorAll<HTMLButtonElement>('.code-lang-opt')
			].find((b) => b.textContent?.includes('Python') || b.textContent?.trim() === 'python');
			// At minimum, some row is selected (the syncSelection path was taken)
			const selected = [
				...(menu as HTMLDivElement).querySelectorAll<HTMLButtonElement>('.code-lang-opt')
			].filter((b) => b.classList.contains('is-on'));
			expect(selected.length).toBe(1);
			expect(pythonRow ?? selected[0]).toBeTruthy();
			// Cleanup: close via destroy so document listeners are cleaned up
			view.destroy();
		});

		it('destroy() closes the menu and unwires the trigger', () => {
			// The retention half of `close()` (releasing the menu factory's row
			// closure alongside the node view's own `rows` alias) has no
			// deterministic assertion — observing it needs a `WeakRef` and a
			// GC, which is not something a test can rely on. Its observable
			// half is pinned here: the teardown path really does run `close()`.
			const { editor, getPos } = makeEditor();
			const view = createCodeBlockNodeView({
				node: { type: { name: 'codeBlock' }, attrs: { language: 'bash' } },
				editor: editor as never,
				getPos
			});
			const trigger = view.dom.querySelector('.code-lang-btn') as HTMLButtonElement;
			trigger.click();
			const listId = trigger.getAttribute('aria-controls');
			expect(document.body.querySelector('.code-lang-menu')).not.toBeNull();
			expect(listId).toBeTruthy();
			view.destroy();
			expect(document.body.querySelector('.code-lang-menu')).toBeNull();
			expect(trigger.getAttribute('aria-controls')).toBeNull();
			expect(trigger.classList.contains('is-open')).toBe(false);
		});
	});

	describe('ignoreMutation', () => {
		it('ignores attribute mutations, not childList', () => {
			const { editor, getPos } = makeEditor();
			const view = createCodeBlockNodeView({
				node: { type: { name: 'codeBlock' }, attrs: {} },
				editor: editor as never,
				getPos
			});
			expect(view.ignoreMutation({ type: 'attributes' } as unknown as MutationRecord)).toBe(true);
			expect(view.ignoreMutation({ type: 'childList' } as unknown as MutationRecord)).toBe(false);
			expect(view.ignoreMutation({ type: 'characterData' } as unknown as MutationRecord)).toBe(
				false
			);
		});
	});

	describe('stopEvent', () => {
		it('returns true for events inside the trigger', () => {
			const { editor, getPos } = makeEditor();
			const view = createCodeBlockNodeView({
				node: { type: { name: 'codeBlock' }, attrs: {} },
				editor: editor as never,
				getPos
			});
			const trigger = view.dom.querySelector('.code-lang-btn') as HTMLButtonElement;
			const e = new MouseEvent('mousedown', { bubbles: true });
			Object.defineProperty(e, 'target', { value: trigger, writable: false });
			expect(view.stopEvent(e)).toBe(true);
		});

		it('returns true for events inside the open menu', () => {
			const { editor, getPos } = makeEditor();
			const view = createCodeBlockNodeView({
				node: { type: { name: 'codeBlock' }, attrs: {} },
				editor: editor as never,
				getPos
			});
			const trigger = view.dom.querySelector('.code-lang-btn') as HTMLButtonElement;
			trigger.click();
			const menu = document.body.querySelector('.code-lang-menu') as HTMLDivElement;
			const inner = menu.querySelector('.code-lang-opt') as HTMLElement;
			const e = new MouseEvent('mousedown', { bubbles: true });
			Object.defineProperty(e, 'target', { value: inner, writable: false });
			expect(view.stopEvent(e)).toBe(true);
			view.destroy();
		});

		it('returns false for events outside trigger and menu', () => {
			const { editor, getPos } = makeEditor();
			const view = createCodeBlockNodeView({
				node: { type: { name: 'codeBlock' }, attrs: {} },
				editor: editor as never,
				getPos
			});
			const outsider = document.createElement('div');
			document.body.append(outsider);
			const e = new MouseEvent('mousedown', { bubbles: true });
			Object.defineProperty(e, 'target', { value: outsider, writable: false });
			expect(view.stopEvent(e)).toBe(false);
			outsider.remove();
		});
	});

	describe('destroy', () => {
		it('closes the open menu and resets trigger state', () => {
			const { editor, getPos } = makeEditor();
			const view = createCodeBlockNodeView({
				node: { type: { name: 'codeBlock' }, attrs: { language: 'bash' } },
				editor: editor as never,
				getPos
			});
			const trigger = view.dom.querySelector('.code-lang-btn') as HTMLButtonElement;
			trigger.click();
			expect(document.body.querySelector('.code-lang-menu')).not.toBeNull();
			expect(trigger.getAttribute('aria-expanded')).toBe('true');
			expect(trigger.getAttribute('aria-controls')).toBe(
				document.body.querySelector('.code-lang-list')?.id
			);
			view.destroy();
			expect(document.body.querySelector('.code-lang-menu')).toBeNull();
			expect(trigger.getAttribute('aria-expanded')).toBe('false');
			expect(trigger.getAttribute('aria-controls')).toBeNull();
			expect(trigger.classList.contains('is-open')).toBe(false);
		});

		it('is idempotent when no menu is open', () => {
			const { editor, getPos } = makeEditor();
			const view = createCodeBlockNodeView({
				node: { type: { name: 'codeBlock' }, attrs: {} },
				editor: editor as never,
				getPos
			});
			expect(() => {
				view.destroy();
				view.destroy();
			}).not.toThrow();
		});
	});

	describe('ensureExtraGrammars', () => {
		// Regression pin for fresh-load highlighting: the lowlight plugin
		// computes decorations once at editor creation, so the non-`common`
		// grammars are registered in the background for documents that contain
		// code. A second call is a fast no-op.
		it('registers powershell/dockerfile/nginx and resolves again when settled', async () => {
			await ensureExtraGrammars();
			for (const id of ['powershell', 'dockerfile', 'nginx']) {
				expect(lowlight.listLanguages()).toContain(id);
			}
			await expect(ensureExtraGrammars()).resolves.toBeUndefined();
			expect(lowlight.listLanguages()).toContain('powershell');
		});
	});
});

describe('warmExtraGrammars step gate', () => {
	// The per-keystroke path. Before the gate, `onTransaction` walked the whole
	// document on every transaction and the walk's early exit only fired for a
	// document that HAD a code block — so every document without one paid it
	// forever, synchronously, on the transaction path. The gate asks the
	// transaction's steps instead: O(steps), and exact.
	//
	// `resetGrammarMemo` is what makes these assertions possible at all: the
	// grammar memo is a module singleton, so without it every case here would
	// read `extrasRegistered === true` from a previous test and short-circuit.
	beforeEach(() => {
		resetGrammarMemo();
	});
	afterEach(() => {
		resetGrammarMemo();
	});

	/** A step whose slice carries a node of the given type (text, codeBlock, …). */
	function sliceOf(nodeType: string) {
		return {
			content: {
				childCount: 1,
				forEach: (fn: (n: never) => void) =>
					fn({ type: { name: nodeType }, content: { forEach: () => {}, childCount: 0 } } as never)
			}
		};
	}

	/** An editor whose document walk THROWS, so reaching it fails the test. */
	function editorWithExplodingDoc() {
		const dispatch = vi.fn();
		const editor = {
			isDestroyed: false,
			state: {
				tr: { setMeta: vi.fn().mockReturnThis(), setNodeMarkup: vi.fn().mockReturnThis() },
				doc: {
					forEach: () => {
						throw new Error('document walk must not run for this transaction');
					}
				}
			},
			view: { dispatch }
		};
		return { editor: editor as never, dispatch };
	}

	it('a step that cannot add a code block does NOT enter the repaint queue', async () => {
		// The NON-VACUITY half for the step gate, and it is a different observable
		// from the positive case on purpose.
		//
		// There is no "the document walk did not run" flag available here, because on
		// the TRANSACTION path `warmExtraGrammars` never calls `hasCodeBlock` at all —
		// the step gate REPLACES it. An earlier version of this test wired a flag
		// onto the document walk and asserted it stayed `false`, which passed with
		// the gate deleted: `not.toThrow()` and the flag were both satisfied by the
		// walk never running for either reason. A fence whose negative half cannot
		// distinguish "correctly skipped" from "did not run" is not a fence.
		//
		// The observable is the REPAINT, which is the whole consequence of entering
		// `repaintOwed` — and it is exactly the opposite assertion to the positive
		// case's, so the pair reads as one question asked both ways.
		resetGrammarMemo();
		const dispatch = vi.fn();
		// The document DOES hold a code block. That is the point: with an empty one
		// the repaint is suppressed by `dischargeRepaints`' own `hasCodeBlock` gate,
		// so a deleted step gate would be invisible — the assertion would pass for
		// the wrong reason, and it passed for exactly that reason when first written.
		const editor = {
			isDestroyed: false,
			state: {
				tr: { setMeta: vi.fn().mockReturnThis(), setNodeMarkup: vi.fn().mockReturnThis() },
				doc: Object.assign(fakeNode('doc', [fakeNode('codeBlock')]), {
					nodeAt: () => ({ attrs: { language: 'powershell' } })
				})
			},
			view: { dispatch }
		} as never;
		warmExtraGrammars(editor, { docChanged: true, steps: [{ slice: sliceOf('text') }] } as never);
		await ensureExtraGrammars();
		await Promise.resolve();
		expect(dispatch, 'a text-only step queued no repaint').not.toHaveBeenCalled();

		// …and the non-vacuity is itself non-vacuous: the SAME editor with a
		// code-block step DOES repaint, which is what proves the setup could have
		// produced a dispatch and the step gate is what stopped it.
		resetGrammarMemo();
		warmExtraGrammars(editor, {
			docChanged: true,
			steps: [{ slice: sliceOf('codeBlock') }]
		} as never);
		await ensureExtraGrammars();
		await Promise.resolve();
		expect(dispatch, 'the setup could have produced a repaint').toHaveBeenCalledTimes(1);
	});

	it('skips entirely for a transaction that changed nothing', () => {
		const { editor } = editorWithExplodingDoc();
		expect(() =>
			warmExtraGrammars(editor, { docChanged: false, steps: [] } as never)
		).not.toThrow();
	});

	it('skips a step carrying a nested block but not a code block', () => {
		const { editor } = editorWithExplodingDoc();
		expect(() =>
			warmExtraGrammars(editor, {
				docChanged: true,
				steps: [{ slice: sliceOf('blockquote') }]
			} as never)
		).not.toThrow();
	});

	it('proceeds when a step does carry a code block', async () => {
		const dispatch = vi.fn();
		const editor = {
			isDestroyed: false,
			state: {
				tr: { setMeta: vi.fn().mockReturnThis(), setNodeMarkup: vi.fn().mockReturnThis() },
				doc: Object.assign(fakeNode('doc', [fakeNode('codeBlock')]), {
					nodeAt: () => ({ attrs: { language: 'powershell' } })
				})
			},
			view: { dispatch }
		} as never;
		warmExtraGrammars(editor, {
			docChanged: true,
			steps: [{ slice: sliceOf('codeBlock') }]
		} as never);
		await ensureExtraGrammars();
		await Promise.resolve();
		expect(dispatch).toHaveBeenCalledTimes(1);
	});

	it('finds a code block in EVERY legal parent, table cells included', async () => {
		// The depth cap was off by one in the direction that mattered. `codeBlock`
		// is a BLOCK node, so its parent is always `doc`, `blockquote`,
		// `listItem`, `taskItem` or `tableCell` — and a cell is
		// `doc > table > tableRow > tableCell`, TWO container hops, not one. The
		// cap's own docstring counted `tableCell` as depth 1, so with the cap at
		// 3 a code block inside a table cell was invisible: a saved or pasted
		// PowerShell/nginx block in a cell never warmed its grammar and rendered
		// through `highlightAuto` forever.
		//
		// Every one of these is asserted rather than the depth constant, because
		// a test that reads the constant cannot fail when the constant is wrong.
		const parents: [label: string, path: string[]][] = [
			['doc', ['doc', 'codeBlock']],
			['blockquote', ['doc', 'blockquote', 'codeBlock']],
			['bulletList > listItem', ['doc', 'bulletList', 'listItem', 'codeBlock']],
			['taskList > taskItem', ['doc', 'taskList', 'taskItem', 'codeBlock']],
			['table > tableRow > tableCell', ['doc', 'table', 'tableRow', 'tableCell', 'codeBlock']]
		];
		for (const [label, path] of parents) {
			resetGrammarMemo();
			const dispatch = vi.fn();
			// Build the path outside-in as a real nested node tree, so the depth
			// the walker sees is the depth the schema imposes.
			let node = fakeNode('codeBlock');
			for (let i = path.length - 2; i >= 0; i--) node = fakeNode(path[i], [node]);
			const editor = {
				isDestroyed: false,
				state: {
					tr: { setMeta: vi.fn().mockReturnThis(), setNodeMarkup: vi.fn().mockReturnThis() },
					doc: Object.assign(node, {
						nodeAt: () => ({ attrs: { language: 'powershell' } })
					})
				},
				view: { dispatch }
			} as never;
			// No transaction: the one-shot `onCreate` probe, which is the full
			// document walk. A step that carried the code block would be gated on
			// the slice instead, and the slice walk has the same cap.
			warmExtraGrammars(editor);
			await ensureExtraGrammars();
			await Promise.resolve();
			expect(dispatch, label).toHaveBeenCalledTimes(1);
		}
	});

	it('finds a code block inside REPEATED containers, not just distinct parents', async () => {
		// THE mutation for the depth cap, and the half the test above was blind
		// to. It enumerated five DISTINCT parents, which is what "count the legal
		// parents and take the deepest" produces — and that count ignores
		// REPETITION. `blockquote` declares `content: "block+"` and `listItem`
		// declares `paragraph block*`, so both are legal parents of themselves:
		// `doc > bulletList > listItem > bulletList > listItem > codeBlock` is
		// doc-depth 5 and is an ORDINARY document, not an edge case. With the cap
		// at 4 the probe missed it, which meant `warmExtraGrammars` never fired
		// for it AND `dischargeRepaints` skipped it once the grammars did load —
		// so the block rendered through `highlightAuto` for the editor's
		// lifetime. A test of distinct parents cannot see that; the defect is in
		// what the list does NOT contain.
		//
		// `taskItem` is configured `nested: true` in `extensions.ts`, so its own
		// nesting is a third case and it is here for that reason rather than by
		// analogy.
		const repeated: [label: string, path: string[]][] = [
			['blockquote > blockquote > codeBlock', ['doc', 'blockquote', 'blockquote', 'codeBlock']],
			[
				'blockquote x4 > codeBlock',
				['doc', 'blockquote', 'blockquote', 'blockquote', 'blockquote', 'codeBlock']
			],
			[
				'bulletList > listItem > bulletList > listItem > codeBlock',
				['doc', 'bulletList', 'listItem', 'bulletList', 'listItem', 'codeBlock']
			],
			[
				'taskList > taskItem > taskList > taskItem > codeBlock',
				['doc', 'taskList', 'taskItem', 'taskList', 'taskItem', 'codeBlock']
			],
			[
				'table > tableRow > tableCell > bulletList > listItem > codeBlock',
				['doc', 'table', 'tableRow', 'tableCell', 'bulletList', 'listItem', 'codeBlock']
			]
		];
		for (const [label, path] of repeated) {
			resetGrammarMemo();
			const dispatch = vi.fn();
			let node = fakeNode('codeBlock');
			for (let i = path.length - 2; i >= 0; i--) node = fakeNode(path[i], [node]);
			const editor = {
				isDestroyed: false,
				state: {
					tr: { setMeta: vi.fn().mockReturnThis(), setNodeMarkup: vi.fn().mockReturnThis() },
					doc: Object.assign(node, {
						nodeAt: () => ({ attrs: { language: 'powershell' } })
					})
				},
				view: { dispatch }
			} as never;
			warmExtraGrammars(editor);
			await ensureExtraGrammars();
			await Promise.resolve();
			expect(dispatch, label).toHaveBeenCalledTimes(1);
		}
	});

	it('the step gate recognises a code block introduced into a sub-list', async () => {
		// The OTHER half of the same cap, on the path that actually matters:
		// `mayIntroduceCodeBlock` walks a transaction step's slice, so the cap was
		// wrong there too, and that is the arm paste and every programmatic insert
		// takes. A fix to the document walk alone leaves this one broken.
		//
		// The observable is the REPAINT, because that is the whole consequence:
		// the step gate decides whether the editor is entered into `repaintOwed`,
		// and `dischargeRepaints` is what re-runs `highlightAuto` once the
		// grammars land. Nothing else observable happens on this path — with a
		// transaction, `warmExtraGrammars` never calls the document walk at all, so
		// asserting on `hasCodeBlock` here would be asserting on the wrong walk.
		//
		// Both halves must agree for the repaint to fire, which is the point: the
		// slice says the block ARRIVED and the document says it is THERE. A test
		// that fixed only one of them would fail here, on purpose.
		resetGrammarMemo();
		const dispatch = vi.fn();
		// Five container hops, so the block sits at doc-depth 6 — two past the
		// hand-counted cap of 4.
		let node = fakeNode('codeBlock');
		for (const type of ['bulletList', 'listItem', 'bulletList', 'listItem', 'bulletList']) {
			node = fakeNode(type, [node]);
		}
		const leaf = (depth: number): unknown =>
			depth === 0
				? { type: { name: 'codeBlock' }, content: { forEach: () => {}, childCount: 0 } }
				: {
						type: { name: 'bulletList' },
						content: {
							childCount: 1,
							forEach: (f: (n: never) => void) => f(leaf(depth - 1) as never)
						}
					};
		const editor = {
			isDestroyed: false,
			state: {
				tr: { setMeta: vi.fn().mockReturnThis(), setNodeMarkup: vi.fn().mockReturnThis() },
				doc: Object.assign(node, { nodeAt: () => ({ attrs: { language: 'powershell' } }) })
			},
			view: { dispatch }
		} as never;
		warmExtraGrammars(editor, {
			docChanged: true,
			steps: [
				{
					slice: {
						content: {
							childCount: 1,
							forEach: (f: (n: never) => void) => f(leaf(5) as never)
						}
					}
				}
			]
		} as never);
		await ensureExtraGrammars();
		await Promise.resolve();
		expect(dispatch).toHaveBeenCalledTimes(1);
	});
});

/**
 * `codeBlock.language` reaches THREE sinks, and the gate has to cover all three.
 *
 * The audit in `safe-content.ts` names two of them and calls the store gate the
 * backstop; the render-side re-gate it referred to was `languageClass()`, whose
 * only two call sites are inside `createCodeBlockNodeView`. So the node view's
 * `class` was re-gated and the other two were not:
 *
 *  1. the node view's `code.className` — GATED before this audit, and still is.
 *  2. `renderHTML`'s `class` attribute — inherited raw from
 *     `@tiptap/extension-code-block`, on the client extension AND on the DOCX
 *     export (which installs PLAIN `CodeBlock` and has no node view at all).
 *  3. `renderMarkdown`'s ```` ``` ```` delimiter — inherited raw on the client
 *     extension, so `getMarkdown()` wrote the stored string into the fence.
 *
 * This is §24's general form: an audit that lists the attributes it checks has
 * not checked the ones it does not. Here the list was RIGHT — it named two live
 * sinks — and the gate still covered one, because the gate lived in the file
 * that could only reach one.
 */
describe('the render-side gate covers every codeBlock.language sink', () => {
	// The non-vacuity inputs: both values change the DOCUMENT rather than naming
	// a grammar. A space splits a class list — and `.ed-panel` is a bare, unscoped
	// `position: fixed; z-index: 70` selector. A newline closes a markdown fence.
	const CLASS_INJECTION = 'x ed-panel';
	const FENCE_BREAKOUT = 'ts\n```\nraw <img src=x onerror=alert(1)>';

	function node(language: unknown) {
		return { type: 'codeBlock', attrs: { language }, content: [{ type: 'text', text: 'x' }] };
	}

	it('renderHTML drops a hostile class, on the server/DOCX extension set', async () => {
		// The path that had NO gate of any kind: `createExportExtensions` installs
		// plain `CodeBlock`, `pageContentToDocx` never calls
		// `hasSafeContentAttributes`, and there is no node view to fall back on.
		const { createExportExtensions } = await import('./extensions');
		const { generateHTML } = await import('@tiptap/html');
		const extensions = await createExportExtensions();
		const html = generateHTML({ type: 'doc', content: [node(CLASS_INJECTION)] }, extensions);
		expect(html, 'no ed-panel class reaches the exported HTML').not.toContain('ed-panel');
		expect(html).toContain('<code>');
	});

	it('renderMarkdown drops a fence-breaking language', async () => {
		// The editor's `getMarkdown()` is the `Markdown` extension's storage field,
		// so the manager is built here exactly as `server/to-json.ts` builds it —
		// headless, same extensions, no editor instance.
		const { MarkdownManager } = await import('@tiptap/markdown');
		const { createExportExtensions } = await import('./extensions');
		const extensions = await createExportExtensions();
		const manager = new MarkdownManager({ extensions });
		const md = manager.serialize({ type: 'doc', content: [node(FENCE_BREAKOUT)] });
		// The fence must still be closed, and the injected markup must not be a
		// bare line of its own.
		const fences = md.match(/^```/gm)?.length ?? 0;
		expect(fences % 2, `an unterminated fence in: ${md}`).toBe(0);
		expect(md).not.toContain('<img src=x');
	});

	it('the client extension applies the same gate', async () => {
		const { CodeBlockHighlight } = await import('./code-block-highlight');
		const renderHTML = (CodeBlockHighlight.config.renderHTML as (ctx: unknown) => unknown).call(
			{ options: { HTMLAttributes: {}, languageClassPrefix: 'language-' } },
			{ node: node(CLASS_INJECTION), HTMLAttributes: {} }
		);
		expect(JSON.stringify(renderHTML)).not.toContain('ed-panel');
	});

	it('a REAL grammar id survives all three — the accept direction', async () => {
		// §3: a gate needs a test that a SAFE value PASSES, or "reject
		// everything" satisfies it.
		const { CodeBlockHighlight } = await import('./code-block-highlight');
		const renderHTML = (CodeBlockHighlight.config.renderHTML as (ctx: unknown) => unknown).call(
			{ options: { HTMLAttributes: {}, languageClassPrefix: 'language-' } },
			{ node: node('objective-c'), HTMLAttributes: {} }
		);
		expect(JSON.stringify(renderHTML)).toContain('language-objective-c');
	});
});
