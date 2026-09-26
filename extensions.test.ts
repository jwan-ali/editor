/**
 * @vitest-environment jsdom
 */
import { describe, expect, it, vi } from 'vitest';
import { Editor, type JSONContent } from '@tiptap/core';
import { MarkdownManager } from '@tiptap/markdown';
import { isSafeCssColor } from './constants';
import {
	createClientExtensions,
	createExportExtensions,
	createImportExtensions
} from './extensions';

// Keep the real slash-command module (the factory's dynamic import is what we
// assert) but stub its heavy leaves — @lucide/svelte compiles ~12 individual
// icon components and SlashCommandList pulls the svelte mount runtime — which
// made this file time out when run in isolation (cold vitest transform cache).
vi.mock('@lucide/svelte', () => ({
	Heading1: {},
	Heading2: {},
	Heading3: {},
	Heading4: {},
	Image: {},
	List: {},
	ListChecks: {},
	ListOrdered: {},
	Minus: {},
	Quote: {},
	SquareCode: {},
	Table2: {},
	Text: {}
}));
vi.mock('./SlashCommandList.svelte', () => ({ default: {} }));

function names(exts: { name: string }[]): string[] {
	return exts.map((e) => e.name);
}

describe('extensions factories', () => {
	it('client includes TextStyle when called with defaults', async () => {
		const exts = await createClientExtensions();
		expect(names(exts as { name: string }[])).toContain('textStyle');
		expect(names(exts as { name: string }[])).toContain('color');
	});

	it('client with slash adds slashCommand', async () => {
		const exts = await createClientExtensions({ withSlash: true });
		expect(names(exts as { name: string }[])).toContain('slashCommand');
	});

	it('client without slash omits slashCommand', async () => {
		const exts = await createClientExtensions({ withSlash: false });
		expect(names(exts as { name: string }[])).not.toContain('slashCommand');
	});

	it('client includes the task-list toggle keymap (toolbar shortcut is real)', async () => {
		const exts = await createClientExtensions({ withSlash: true });
		expect(names(exts as { name: string }[])).toContain('weblarsTaskListKeymap');
	});

	it('server sets stay keymap-free (no edit affordances)', async () => {
		const [i, e] = await Promise.all([createImportExtensions(), createExportExtensions()]);
		expect(names(i as { name: string }[])).not.toContain('weblarsTaskListKeymap');
		expect(names(e as { name: string }[])).not.toContain('weblarsTaskListKeymap');
	});

	it('placeholder advertises slash only when the palette exists', async () => {
		const withSlash = (await createClientExtensions({ withSlash: true })) as {
			name: string;
			options: { placeholder?: string };
		}[];
		const without = (await createClientExtensions({ withSlash: false })) as {
			name: string;
			options: { placeholder?: string };
		}[];
		const editHint = withSlash.find((e) => e.name === 'placeholder')?.options.placeholder;
		const viewHint = without.find((e) => e.name === 'placeholder')?.options.placeholder;
		expect(editHint).toContain('/');
		expect(viewHint).not.toContain('/');
		expect(
			(
				withSlash.find((e) => e.name === 'placeholder')?.options as {
					showOnlyWhenEditable?: boolean;
				}
			).showOnlyWhenEditable
		).toBe(false);
	});

	it('renders authored colors with a theme-adjustable marker', async () => {
		const extensions = await createImportExtensions();
		const host = document.createElement('div');
		document.body.appendChild(host);
		const editor = new Editor({
			extensions,
			element: host,
			contentType: 'json',
			content: {
				type: 'doc',
				content: [
					{
						type: 'paragraph',
						content: [
							{
								type: 'text',
								text: 'colored',
								marks: [{ type: 'textStyle', attrs: { color: '#ef4444' } }]
							}
						]
					}
				]
			}
		});
		try {
			expect(editor.getHTML()).toContain('data-ed-color="#ef4444"');
		} finally {
			editor.destroy();
			host.remove();
		}
	});

	it('drops unsafe table alignment values before rendering', async () => {
		const extensions = await createImportExtensions();
		const host = document.createElement('div');
		document.body.append(host);
		const editor = new Editor({
			extensions,
			element: host,
			contentType: 'json',
			content: {
				type: 'doc',
				content: [
					{
						type: 'table',
						content: [
							{
								type: 'tableRow',
								content: [
									{
										type: 'tableCell',
										attrs: { align: 'center; position: fixed' },
										content: [{ type: 'paragraph', content: [{ type: 'text', text: 'x' }] }]
									}
								]
							}
						]
					}
				]
			}
		});
		try {
			expect(editor.getHTML()).not.toContain('position: fixed');
		} finally {
			editor.destroy();
			host.remove();
		}
	});

	it('drops unsafe authored style values before rendering', async () => {
		expect(isSafeCssColor('#ef4444')).toBe(true);
		expect(isSafeCssColor('rgb(1 2 3 / 50%)')).toBe(true);
		expect(isSafeCssColor('red; position: fixed')).toBe(false);
		expect(isSafeCssColor('url(https://example.com/x)')).toBe(false);
		const extensions = await createImportExtensions();
		const host = document.createElement('div');
		document.body.appendChild(host);
		const editor = new Editor({
			extensions,
			element: host,
			contentType: 'json',
			content: {
				type: 'doc',
				content: [
					{
						type: 'paragraph',
						content: [
							{
								type: 'text',
								text: 'unsafe',
								marks: [{ type: 'textStyle', attrs: { color: 'red; position: fixed' } }]
							}
						]
					}
				]
			}
		});
		try {
			const html = editor.getHTML();
			expect(html).not.toContain('position: fixed');
			expect(html).not.toContain('--ed-authored-color');
		} finally {
			editor.destroy();
			host.remove();
		}
	});

	it('export set includes TextStyle (setColor guard)', async () => {
		const exts = await createExportExtensions();
		expect(names(exts as { name: string }[])).toContain('textStyle');
	});

	it('import set does NOT need TextStyle (no color)', async () => {
		const exts = await createImportExtensions();
		// Import set is minimal — still should include core nodes
		expect(names(exts as { name: string }[])).toContain('image');
	});

	it('all three sets contain SafeLink (no raw link)', async () => {
		const [c, i, e] = await Promise.all([
			createClientExtensions(),
			createImportExtensions(),
			createExportExtensions()
		]);
		for (const set of [c, i, e]) {
			expect(names(set as { name: string }[])).toContain('link');
		}
	});

	// TrailingNode (StarterKit default) appends an empty paragraph after a
	// trailing non-paragraph block on the first transaction: opening a page
	// ending with a heading/image/table and clicking once lit the host dirty
	// indicator with no visible change. It stays disabled in baseExtensions;
	// this pins the behavior on the real edit-mode set (GapCursor still
	// covers escaping a trailing node).
	it('a selection-only transaction on trailing non-paragraph blocks fires no update', async () => {
		const extensions = await createClientExtensions({ withSlash: true });
		const docs: JSONContent[] = [
			{
				type: 'doc',
				content: [{ type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Hi' }] }]
			},
			{
				type: 'doc',
				content: [
					{
						type: 'table',
						content: [
							{
								type: 'tableRow',
								content: [
									{
										type: 'tableCell',
										content: [{ type: 'paragraph', content: [{ type: 'text', text: 'a' }] }]
									}
								]
							}
						]
					}
				]
			},
			{
				type: 'doc',
				content: [{ type: 'image', attrs: { src: '/x.png', alt: 'x' } }]
			}
		];
		for (const content of docs) {
			let updates = 0;
			const editor = new Editor({
				extensions,
				contentType: 'json',
				content,
				onUpdate: () => updates++
			});
			const before = JSON.stringify(editor.getJSON());
			// What a plain click dispatches: selection-only, no doc change.
			editor.commands.setTextSelection(2);
			expect(updates).toBe(0);
			expect(JSON.stringify(editor.getJSON())).toBe(before);
			editor.destroy();
		}
	});

	// The toolbar advertises Mod+Shift+9 for Task list. Tiptap ships no
	// binding for toggleTaskList, so the client-only keymap extension is what
	// makes that label real — this drives the real keymap plugin (a DOM
	// keydown, the same path a user's keystroke takes) rather than trusting
	// the extension's presence in the set.
	it('the Task-list toolbar shortcut (Mod+Shift+9) actually toggles the list', async () => {
		const extensions = await createClientExtensions();
		const host = document.createElement('div');
		document.body.appendChild(host);
		const editor = new Editor({
			extensions,
			element: host,
			contentType: 'json',
			content: {
				type: 'doc',
				content: [{ type: 'paragraph', content: [{ type: 'text', text: 'x' }] }]
			}
		});
		try {
			editor.commands.setTextSelection(1);
			expect(editor.isActive('taskList')).toBe(false);
			// `Mod` resolves to Ctrl on the jsdom platform (ProseMirror's own
			// mac sniff), so fire Ctrl here — the keymap binding is the same.
			// Dispatch on view.dom (the contenteditable ProseMirror binds),
			// not the host element.
			editor.view.dom.dispatchEvent(
				new KeyboardEvent('keydown', { key: '9', shiftKey: true, ctrlKey: true, bubbles: true })
			);
			expect(editor.isActive('taskList')).toBe(true);
		} finally {
			editor.destroy();
			host.remove();
		}
	});

	it('the Divider toolbar shortcut inserts a horizontal rule', async () => {
		const extensions = await createClientExtensions();
		const host = document.createElement('div');
		document.body.appendChild(host);
		const editor = new Editor({
			extensions,
			element: host,
			contentType: 'json',
			content: { type: 'doc', content: [{ type: 'paragraph' }] }
		});
		try {
			editor.view.dom.dispatchEvent(
				new KeyboardEvent('keydown', { key: '-', altKey: true, ctrlKey: true, bubbles: true })
			);
			expect(editor.getJSON().content?.some((node) => node.type === 'horizontalRule')).toBe(true);
		} finally {
			editor.destroy();
			host.remove();
		}
	});

	it('rejects unsafe markdown image destinations and escapes image markdown', async () => {
		const extensions = await createImportExtensions();
		const manager = new MarkdownManager({ extensions });
		const parsed = manager.parse('![x](javascript:alert(1))');
		expect(JSON.stringify(parsed)).not.toContain('javascript:');
		expect(JSON.stringify(parsed)).not.toContain('"type":"image"');
		const rendered = manager.serialize({
			type: 'doc',
			content: [{ type: 'image', attrs: { src: '/uploads/a(b).png', alt: 'a]b', title: 'a "b"' } }]
		});
		// Parens in the destination are percent-encoded — left literal they
		// terminate the destination early and change the parsed src.
		expect(rendered).toContain('![a\\]b](</uploads/a%28b%29.png> "a \\"b\\"")');
	});
});
