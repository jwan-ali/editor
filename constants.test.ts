import { describe, it, expect } from 'vitest';
import {
	COLOR_NAMES,
	HIGHLIGHT_COLORS,
	IMAGE_COMMAND_TITLE,
	MAX_IMAGE_BYTES,
	MAX_IMAGE_MB,
	TEXT_COLORS,
	imageTooLargeMessage,
	imagesInsertedMessage
} from './constants';

describe('palette ramp invariant', () => {
	it('text and highlight palettes walk the same hues in the same order', () => {
		// A swatch addition must touch both arrays; the DEV console.warn in
		// constants.ts is not CI-pinned, so pin the lengths here.
		expect(TEXT_COLORS.length).toBe(HIGHLIGHT_COLORS.length);
		expect(TEXT_COLORS.length).toBeGreaterThan(0);
	});

	it('uses singular and plural image summaries', () => {
		expect(imagesInsertedMessage(1)).toBe('1 image inserted.');
		expect(imagesInsertedMessage(2)).toBe('2 images inserted.');
	});

	it('every swatch hex has an accessible name', () => {
		// COLOR_NAMES is keyed by SwatchHex, so a missing name is a compile
		// error — this pins the runtime shape instead (no extras, no gaps).
		const hexes = new Set([...TEXT_COLORS, ...HIGHLIGHT_COLORS]);
		expect(new Set(Object.keys(COLOR_NAMES))).toEqual(hexes);
	});
});

describe('size constants', () => {
	it('MAX_IMAGE_MB is the byte cap divided, and the message quotes the byte cap', () => {
		// `MAX_IMAGE_MB` is on the PUBLIC barrel and nothing in the app imported
		// it, and no test pinned it — so editing `MAX_IMAGE_BYTES` would have
		// silently changed a public value with nothing to catch it. The
		// `constants.ts` comment says "tests pin this, not the division"; this
		// is that pin.
		expect(MAX_IMAGE_BYTES).toBe(MAX_IMAGE_MB * 1024 * 1024);
		// The oversize sentence must quote the BYTE cap (the guard it sits
		// behind), not a re-derived one — that is the whole reason
		// `oversizeMessage` takes the cap as an argument.
		expect(imageTooLargeMessage(MAX_IMAGE_BYTES + 1)).toContain(`${MAX_IMAGE_BYTES / 1024 / 1024}`);
	});
});

describe('the slash Image row sentinel', () => {
	it('IMAGE_COMMAND_TITLE is a non-empty, trimmed, single-line title', () => {
		// The slash row's title is also the SENTINEL `isImageUploadingRow`
		// matches, so a host that relabels the row breaks the
		// disabled-mid-upload state. `isImageUploadingRow` is in
		// `slash-command.svelte.ts` (tied to the suggestion plugin) and is
		// covered in `slash-command.test.ts`; this pins the constant's own
		// shape, since a trailing space or a newline in the label would make
		// the sentinel comparison fail at runtime with no type error.
		expect(IMAGE_COMMAND_TITLE).toBe(IMAGE_COMMAND_TITLE.trim());
		expect(IMAGE_COMMAND_TITLE.length).toBeGreaterThan(0);
		expect(IMAGE_COMMAND_TITLE).not.toMatch(/[\r\n]/);
	});
});
