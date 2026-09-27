/**
 * The media-query blocks in `editor-floating.css`, as TEXTUAL fences.
 *
 * jsdom does not evaluate media queries, so these cannot be behavioural tests —
 * and pretending otherwise would be worse than not testing. What they do instead
 * is make the rules' EXISTENCE and their selector lists reviewable, so the
 * contracts docs/editor.md states as fact cannot silently evaporate:
 *
 *   - `forced-colors` covers the swatches, cells, find decorations, the tooltip
 *     and the panels. The doc records that without the swatch block "14
 *     overlapping swatches collapsed into one blob and a core feature became
 *     unusable" — a real regression, found by reading CSS, that no test could
 *     have caught.
 *   - `@media print` hides every piece of editor chrome, so only the document
 *     prints.
 *   - `@media (pointer: coarse)` enlarges the touch targets.
 *
 * The `z-index` scale and the token rules these depend on are already pinned
 * elsewhere (`state/table-grid.test.ts` for `--ed-tgrid-size`,
 * `placement.test.ts` for `--ed-viewport-margin`, and this file's sibling
 * `a11y.test.ts` for the `is-on` rules).
 *
 * If one of these fails, the right response is to restore the rule — not to
 * delete the test. That is the whole point of writing it down.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const FLOATING = readFileSync(resolve(process.cwd(), 'src/lib/editor/editor-floating.css'), 'utf8');

/** The body of the first `@media <query> { … }` block, brace-matched. */
function mediaBlock(query: string): string {
	const start = FLOATING.indexOf(`@media ${query}`);
	if (start === -1) return '';
	let depth = 0;
	for (let i = FLOATING.indexOf('{', start); i < FLOATING.length; i++) {
		if (FLOATING[i] === '{') depth++;
		else if (FLOATING[i] === '}' && --depth === 0) return FLOATING.slice(start, i + 1);
	}
	return '';
}

describe('forced-colors', () => {
	const block = mediaBlock('(forced-colors: active)');

	it('exists at all', () => {
		// The whole block is the fix for a real, shipped failure (see the header).
		expect(block).not.toBe('');
	});

	it('opts the swatch out and gives it a border, because a shadow is not painted', () => {
		// forced-colors forces `background-color` to Canvas and does not paint
		// box-shadow, so a swatch's separation ring vanished and the swatches
		// merged into one blob. The swatch is opted OUT (its colour IS the content)
		// and the ring is re-expressed as a border, which paints.
		expect(block).toMatch(/forced-color-adjust:\s*none/);
		expect(block).toMatch(/border/);
	});

	it('re-declares forced-color-adjust on the tooltip kbd chip', () => {
		// `forced-color-adjust` INHERITS, so without its own `auto` the chip
		// inherits the pill's opt-out and vanishes into it.
		expect(block).toMatch(/kbd[\s\S]*?forced-color-adjust:\s*auto/);
	});

	it('gives hover a visible outline, not only a background+color pair', () => {
		// The module expresses hover as background + color, and forced-colors
		// forces BOTH — so a pointer user got no hover feedback on any control
		// until the block carried a shared outline.
		expect(block).toMatch(/hover[\s\S]*?outline/);
	});

	it('covers the swatches, the grid cells, the find decorations, the tooltip and the panels', () => {
		for (const selector of [
			'button.ed-sw',
			'button.ed-tcell',
			'find-and-replace-result',
			'.ed-tip',
			'.ed-panel',
			'.ed-bubble',
			'.ed-tbb.is-on',
			'.tbl-preview'
		]) {
			expect(block, selector).toContain(selector);
		}
	});
});

describe('print', () => {
	const block = mediaBlock('print');

	it('exists and hides the chrome with display: none', () => {
		expect(block).toMatch(/display:\s*none\s*!important/);
	});

	it('hides every floating surface and control, not just some', () => {
		// The contract is "only the document prints", so the list is the assertion.
		// The actual list, including the body-portalled families (`.sc-pop`,
		// `.sc-portal`, `.code-lang-menu`) which live outside `.tiptap-wrap` and
		// so cannot be reached by a wrap-scoped rule, and the transient
		// load-failure line (a reload prompt, not content).
		for (const selector of [
			'.ed-tb',
			'.tbl-handle',
			'.tbl-preview',
			'.ed-bubble',
			'.tbl-bubble',
			'.ed-panel',
			'.ed-tip',
			'.sc-pop',
			'.sc-portal',
			'.code-lang-menu',
			'.ed-imgstatus',
			'.ed-loadfail',
			'.ed-skel'
		]) {
			expect(block, selector).toContain(selector);
		}
	});
});

describe('coarse pointer', () => {
	// WCAG 2.5.8. The block is split in two because the portalled code-language
	// menu mounts at `document.body` and cannot be reached wrap-scoped — the same
	// two-scope policy the rest of the file documents.
	// `mediaBlock` returns the FIRST match each time, so collect them by index.
	const all = [...FLOATING.matchAll(/@media \(pointer: coarse\) \{/g)].map((m) =>
		braceBody(m.index)
	);

	it('enlarges the swatch, cell and handle targets', () => {
		expect(all.length).toBe(2);
		const wrapScoped = all[0];
		expect(wrapScoped).not.toBe('');
		for (const selector of ['button.ed-tcell', 'button.ed-sw', '.tbl-handle']) {
			expect(wrapScoped, selector).toContain(selector);
		}
		// A real enlargement, not a restatement of the base values — the block's
		// own comment records that the grid rules used to restate them verbatim,
		// so under `pointer: coarse` nothing changed.
		expect(wrapScoped).toMatch(/1\.75rem/);
		expect(wrapScoped).toMatch(/min-height:\s*2rem/);
	});

	it('covers the sub-24px chrome, including the two that were missing', () => {
		// `.ed-clear` (the palette's "None" row) and `.ed-form-open` (an `<a>`,
		// hence listed BARE — a `button.` prefix would make the rule inert) were
		// both absent, so those two stayed under 24px on a phone while every
		// sibling around them grew.
		const wrapScoped = all[0];
		for (const selector of ['ed-tbb', 'ed-cmb', 'ed-clear', '.ed-form-open']) {
			expect(wrapScoped, selector).toContain(selector);
		}
	});

	it('keeps the code-language picker visible (no hover on touch)', () => {
		expect(all[0]).toMatch(/code-lang-btn[\s\S]*?opacity:\s*1/);
	});

	it('also sizes the body-portalled language options', () => {
		expect(all[1]).toContain('.code-lang-opt');
	});
});

/** The `{ … }` body of the block starting at the given `@media` index. */
function braceBody(start: number): string {
	let depth = 0;
	for (let i = FLOATING.indexOf('{', start); i < FLOATING.length; i++) {
		if (FLOATING[i] === '{') depth++;
		else if (FLOATING[i] === '}' && --depth === 0) return FLOATING.slice(start, i + 1);
	}
	return '';
}

describe('dynamic viewport units', () => {
	it('every 100vw guard has a 100dvw twin declared after it', () => {
		// A surface sized in `vw` can exceed the VISUAL viewport on a phone with
		// collapsed browser chrome, which is exactly where the floating surfaces
		// live. The doc claims every `100vw` has a `100dvw` twin; this is that
		// claim, mechanically.
		const bare = [...FLOATING.matchAll(/100vw/g)];
		expect(bare.length).toBeGreaterThan(0);
		for (const m of bare) {
			const after = FLOATING.slice(m.index);
			const twin = after.indexOf('100dvw');
			const nextBare = after.indexOf('100vw', 1);
			expect(twin, `no 100dvw twin after a 100vw at index ${m.index}`).toBeGreaterThan(-1);
			if (nextBare > -1) expect(twin).toBeLessThan(nextBare);
		}
	});
});
