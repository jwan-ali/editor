import { describe, expect, it, vi } from 'vitest';
import { filterCommands, slashCommands, type SlashCommandItem } from './slash-command.svelte';

// Icons are the heavy leaves of the module (~12 svelte-compiled components);
// this suite only exercises filtering, so stub them like extensions.test.ts.
vi.mock('@lucide/svelte', () => ({
	Heading1: {},
	Heading2: {},
	Heading3: {},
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

	it('the shipped command set survives its own keyword filtering', () => {
		for (const cmd of slashCommands) {
			const words = [cmd.title, ...Object.values(cmd.keywords ?? [])];
			expect(words.length).toBeGreaterThan(0);
			expect(filterCommands(slashCommands, words[0].split(' ')[0]).length).toBeGreaterThan(0);
		}
	});
});
