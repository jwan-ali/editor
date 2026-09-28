/**
 * @vitest-environment jsdom
 */
import { describe, expect, it, vi } from 'vitest';
import { isUploadInFlight } from './upload-lock';
import { filterCommands, slashCommands, type SlashCommandItem } from './slash-command.svelte';
// Canonical home for the handler registry — deliberately NOT re-exported from
// `./slash-command.svelte`, which would drag @tiptap/core into an eager graph.
import { setSlashErrorHandler, setSlashUploadHandler } from './slash-handlers';

// Icons are the heavy leaves of the module (~12 svelte-compiled components);
// this suite only exercises filtering, so stub them like extensions.test.ts.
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
// The Image command's picker/upload core is stubbed: this suite pins the
// single-upload guard, not the picker lifecycle (covered by upload.test.ts).
vi.mock('./upload', () => ({
	pickImageFile: vi.fn(),
	uploadAndInsertImage: vi.fn()
}));
import { pickImageFile } from './upload';

const items: SlashCommandItem[] = [
	{
		title: 'Heading 1',
		description: 'Large section heading',
		keywords: ['h1', 'title'],
		command: () => {}
	},
	{
		title: 'Bullet list',
		description: 'Unordered list',
		keywords: ['ul', 'list'],
		command: () => {}
	},
	{ title: 'Divider', description: 'Horizontal rule', keywords: ['hr'], command: () => {} }
];

describe('filterCommands', () => {
	it('returns everything for a blank query', () => {
		expect(filterCommands(items, '')).toHaveLength(3);
		expect(filterCommands(items, '   ')).toHaveLength(3);
	});

	it('matches titles case-insensitively', () => {
		expect(filterCommands(items, 'heading').map((i) => i.title)).toEqual(['Heading 1']);
	});

	it('matches descriptions', () => {
		expect(filterCommands(items, 'horizontal')).toEqual([items[2]]);
	});

	it('matches keywords', () => {
		// Keywords that cannot also appear as substrings of another item's
		// title/description ('ul' would hit Divider's "Horizontal rule").
		expect(filterCommands(items, 'h1').map((i) => i.title)).toEqual(['Heading 1']);
		expect(filterCommands(items, 'hr').map((i) => i.title)).toEqual(['Divider']);
	});

	it('returns nothing when nothing matches', () => {
		expect(filterCommands(items, 'zzz')).toEqual([]);
	});

	it('normalises each catalog entry once, not once per keystroke', () => {
		// The cache is keyed on the ARRAY (the catalog is host-overridable, so a
		// module-level constant would be wrong), and the point of it is that the
		// normalisation is not redone for every query. Counted by spying on
		// `String.prototype.normalize`, which is the expensive half and the only
		// one reachable from outside the module.
		const spy = vi.spyOn(String.prototype, 'normalize');
		try {
			spy.mockClear();
			filterCommands(items, 'head');
			const afterFirst = spy.mock.calls.length;
			expect(afterFirst).toBeGreaterThan(0);
			// A second query over the SAME array does no per-item work at all —
			// only the query itself is normalised.
			spy.mockClear();
			filterCommands(items, 'hor');
			expect(spy.mock.calls.length).toBeLessThanOrEqual(1);
			// A different array is a different catalog and gets its own index.
			spy.mockClear();
			filterCommands([...items], 'head');
			expect(spy.mock.calls.length).toBeGreaterThan(1);
		} finally {
			spy.mockRestore();
		}
	});

	it('gives a swapped catalog its own index rather than the cached one', () => {
		// The failure a module-level constant would have: the second call sees the
		// FIRST call's normalised fields.
		const first: SlashCommandItem[] = [{ title: 'Alpha', description: 'a', command: () => {} }];
		const second: SlashCommandItem[] = [{ title: 'Beta', description: 'b', command: () => {} }];
		expect(filterCommands(first, 'alpha').map((i) => i.title)).toEqual(['Alpha']);
		expect(filterCommands(second, 'alpha')).toEqual([]);
		expect(filterCommands(second, 'beta').map((i) => i.title)).toEqual(['Beta']);
	});

	it('ranks title-prefix above title-substring above description/keyword', () => {
		const ranked: SlashCommandItem[] = [
			{ title: 'Alpha', description: 'mentions zebra here', command: () => {} },
			{ title: 'A zebra', description: 'plain', command: () => {} },
			{ title: 'Zebra', description: 'plain', command: () => {} }
		];
		expect(filterCommands(ranked, 'zebra').map((i) => i.title)).toEqual([
			'Zebra',
			'A zebra',
			'Alpha'
		]);
	});

	it('the shipped command set survives its own keyword filtering', () => {
		for (const cmd of slashCommands) {
			const words = [cmd.title, ...Object.values(cmd.keywords ?? [])];
			expect(words.length).toBeGreaterThan(0);
			expect(filterCommands(slashCommands, words[0].split(' ')[0]).length).toBeGreaterThan(0);
		}
	});

	it('normalizes diacritics and whitespace runs in query and catalog', () => {
		const accented: SlashCommandItem[] = [
			{ title: 'Café callout', description: 'Quoted block', command: () => {} },
			{ title: 'Table', description: 'Grid of cells', command: () => {} }
		];
		expect(filterCommands(accented, 'cafe').map((i) => i.title)).toEqual(['Café callout']);
		expect(filterCommands(accented, '  CAFÉ  ').map((i) => i.title)).toEqual(['Café callout']);
		// Multi-space pasted queries still filter instead of matching nothing.
		expect(filterCommands(items, 'bullet   list').map((i) => i.title)).toEqual(['Bullet list']);
	});
});

describe('slash image single-upload guard', () => {
	function stubEditor() {
		return {
			isDestroyed: false,
			chain: () => ({ focus: () => ({ deleteRange: () => ({ run: () => {} }) }) }),
			// A truthy wrap keeps the container resolution off document.body
			// (this suite runs without jsdom).
			view: { dom: { closest: () => ({}), getRootNode: () => null } },
			on: vi.fn(),
			off: vi.fn()
		} as never;
	}

	it('a second Image pick while one is in flight reports instead of racing', async () => {
		const image = slashCommands.find((c) => c.title === 'Image')!;
		const editor = stubEditor();
		const onError = vi.fn();
		setSlashErrorHandler(editor, onError);
		setSlashUploadHandler(editor, async () => ({ url: '/u.png' }));
		try {
			let resolvePick!: (f: null) => void;
			vi.mocked(pickImageFile).mockImplementationOnce(
				() => new Promise((resolve) => (resolvePick = resolve as (f: null) => void))
			);
			image.command({ editor, range: { from: 1, to: 2 } });
			expect(isUploadInFlight(editor)).toBe(true);
			// Second pick: no second picker, error routed to this editor's handler.
			image.command({ editor, range: { from: 1, to: 2 } });
			expect(onError).toHaveBeenCalledWith(expect.stringContaining('picker is already open'));
			expect(pickImageFile).toHaveBeenCalledTimes(1);
			// Settling the pick (cancel) releases the guard.
			resolvePick(null);
			await vi.waitFor(() => expect(isUploadInFlight(editor)).toBe(false));
		} finally {
			setSlashErrorHandler(editor, null);
			setSlashUploadHandler(editor, null);
			vi.mocked(pickImageFile).mockReset();
		}
	});
});
