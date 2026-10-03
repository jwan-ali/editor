/**
 * @vitest-environment jsdom
 */
import { describe, expect, it } from 'vitest';
import { isImageUploadingRow, slashCommands } from './slash-command.svelte';
import type { SlashCommandPopupState } from './slash-command.svelte';

/**
 * The `$state` fence for the uploading-row predicate.
 *
 * **Why this file exists, and why it is `.svelte.test.ts`.** `isImageUploadingRow`
 * shipped matching on OBJECT IDENTITY against the shipped Image catalog entry:
 *
 * ```ts
 * state.items[index] === IMAGE_COMMAND_ITEM
 * ```
 *
 * The popup state is created with `$state` (`slash-command.svelte.ts`, inside the
 * suggestion plugin's `render()`), so `state.items` and every element read out of
 * it come back through Svelte's deep-proxy `get` trap, wrapped. `===` against the
 * raw module object is therefore `false` for every row — always, in every
 * environment, including a browser.
 *
 * Twenty-six audit passes missed it because **every test that exercised this
 * predicate built its state as a plain object literal.** That is the one shape
 * under which identity comparison works. The tests were not lying; they were
 * testing a shape production never has.
 *
 * A `.test.ts` file gets no runes transform, so `$state` cannot be written in one
 * — which is why every existing state test in this module reached for a literal.
 * `.svelte.test.ts` does get it, and that is what lets this file construct the
 * shape production actually has. If you are adding a fence for anything that
 * reads `$state` behind a prop, this is the filename it belongs under.
 */
describe('isImageUploadingRow through a real $state proxy', () => {
	const image = slashCommands.find((item) => item.title === 'Image');
	const paragraph = slashCommands.find((item) => item.title === 'Paragraph');

	function stateFor(items: SlashCommandPopupState['items']): SlashCommandPopupState {
		// The production shape: `$state`, deep-proxied, items assigned from the
		// catalog the way `onStart` does it.
		const state = $state<SlashCommandPopupState>({
			items,
			selectedIndex: 0,
			announcedIndex: 0,
			uploading: true,
			onSelect: () => {}
		});
		state.items = items;
		return state;
	}

	it('the shipped catalog carries a sentinel id on exactly the Image row', () => {
		// The old version derived the sentinel with an unchecked `.find()` cast,
		// so a rename held `undefined` while its type said `SlashCommandItem`.
		// Asserting the id EXISTS is what makes the predicate's answer mean
		// something: with no id on the row, every case below would pass
		// vacuously by matching nothing.
		expect(image, 'shipped catalog must still have an Image row').toBeDefined();
		expect(image!.id, 'the Image row must carry the sentinel id').toBeTruthy();
		const withIds = slashCommands.filter((item) => item.id !== undefined);
		expect(withIds, 'exactly one shipped row is the sentinel').toHaveLength(1);
		expect(withIds[0]).toBe(image);
	});

	it('finds the uploading Image row even though $state proxies every element', () => {
		const state = stateFor(slashCommands);
		const found = state.items.findIndex((_item, i) => isImageUploadingRow(state, i));
		expect(
			found,
			'the predicate must locate the Image row through the proxy'
		).toBeGreaterThanOrEqual(0);
		// …and it is the row the catalog says it is, not merely "some row".
		expect(state.items[found]?.title).toBe('Image');
	});

	it('answers the same on a plain literal, so the two shapes cannot disagree', () => {
		// The pairing the fix rests on: a string `id` is proxy-transparent, so the
		// literal and the `$state` answers are identical. If this ever diverges,
		// the predicate has picked up a shape-dependent read again.
		const state = stateFor(slashCommands);
		const plain: SlashCommandPopupState = {
			items: slashCommands,
			selectedIndex: 0,
			announcedIndex: 0,
			uploading: true,
			onSelect: () => {}
		};
		for (let i = 0; i < slashCommands.length; i++) {
			expect(isImageUploadingRow(state, i), `row ${i}`).toBe(isImageUploadingRow(plain, i));
		}
	});

	it('is false for every row when no upload is in flight', () => {
		const state = stateFor(slashCommands);
		state.uploading = false;
		expect(state.items.some((_item, i) => isImageUploadingRow(state, i))).toBe(false);
	});

	it('is false for a host row that merely shares the Image title', () => {
		// The catalog is a documented extension point (`addOptions`, and
		// `internals` re-exports `slashCommands`), so a host command titled
		// `Image` is not unusual. The old title-based sentinel matched it too,
		// and both rows went dead for the duration of an unrelated upload.
		const hostLookalike = {
			title: 'Image',
			description: 'Insert an image from a URL',
			command: () => {}
		};
		const state = stateFor([hostLookalike, image!]);
		expect(isImageUploadingRow(state, 0), 'host row must stay enabled').toBe(false);
		expect(isImageUploadingRow(state, 1), 'the real Image row is locked').toBe(true);
	});

	it('is false for every non-Image shipped row', () => {
		const state = stateFor([paragraph!, image!]);
		expect(isImageUploadingRow(state, 0)).toBe(false);
		expect(isImageUploadingRow(state, 1)).toBe(true);
		// Out of range, and a sparse row — both are shapes a narrowed list
		// produces mid-keystroke.
		expect(isImageUploadingRow(state, 99)).toBe(false);
		expect(isImageUploadingRow(state, -1)).toBe(false);
	});
});
