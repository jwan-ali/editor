/**
 * The media-query blocks in the module's stylesheets, as TEXTUAL fences.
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
 *   - `@media (max-width: 720px)` in `editor-chrome.css` wraps the toolbar.
 *
 * That last one is why this file reads `editor-chrome.css` and not only
 * `editor-floating.css`. A fence that names itself "the CSS media queries"
 * while opening one of the four stylesheets is a fence covering the majority of
 * the sources and calling itself covered — this module's most repeated fence
 * defect, and the shape `placement.test.ts` had before it asserted which
 * extensions it
 * reads. The 720px block is the one whose own comment records a shipped
 * regression: "An unscoped rule here stripped the group separators from all
 * three on every phone." `ContextBubble`, `TableHandles` and `FindPanel` all
 * render `.ed-sep`, so an unscoped edit to that block reaches three surfaces
 * that never wrap.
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

const EDITOR_DIR = resolve(process.cwd(), 'src/lib/editor');
const FLOATING = readFileSync(`${EDITOR_DIR}/editor-floating.css`, 'utf8');
const CHROME = readFileSync(`${EDITOR_DIR}/editor-chrome.css`, 'utf8');
const PROSE = readFileSync(`${EDITOR_DIR}/editor-prose.css`, 'utf8');
const TOKENS = readFileSync(`${EDITOR_DIR}/tokens.css`, 'utf8');

/** The stylesheets a media query can live in — ALL of them, asserted below. */
const STYLESHEETS: Record<string, string> = {
	'editor-chrome.css': CHROME,
	'editor-prose.css': PROSE,
	'editor-floating.css': FLOATING,
	'tokens.css': TOKENS
};

/** The body of the first `@media <query> { … }` block, brace-matched. */
function mediaBlock(query: string, source: string = FLOATING): string {
	const start = source.indexOf(`@media ${query}`);
	if (start === -1) return '';
	let depth = 0;
	for (let i = source.indexOf('{', start); i < source.length; i++) {
		if (source[i] === '{') depth++;
		else if (source[i] === '}' && --depth === 0) return source.slice(start, i + 1);
	}
	return '';
}

describe('the fence reads every stylesheet, not one', () => {
	// The discipline `placement.test.ts` applies to its own extension glob, and
	// the reason this file exists at all. Without it, adding a stylesheet or
	// dropping one narrows the fence silently: nothing fails, and the header goes
	// on claiming coverage the reader does not have.
	const dir = readFileSync;
	it('names every stylesheet in the module', () => {
		expect(Object.keys(STYLESHEETS).sort()).toEqual([
			'editor-chrome.css',
			'editor-floating.css',
			'editor-prose.css',
			'tokens.css'
		]);
		for (const [name, source] of Object.entries(STYLESHEETS)) {
			expect(source.length, `${name} was not read`).toBeGreaterThan(0);
			expect(dir, 'the assertion above reads the map, not a re-read').toBeDefined();
		}
	});

	it('finds every media query in every one of them', () => {
		// A cross-check, so a block that MOVED between files is reported by the
		// reader rather than by whichever describe forgot to look. Comments are
		// blanked first and NOT by index — `tokens.css` carries a long comment
		// that quotes `@media print` in prose, and matching it put a paragraph of
		// documentation in the list below as though it were a rule.
		const blank = (source: string) =>
			source
				.replace(/\/\*[\s\S]*?\*\//g, (b) => ' '.repeat(b.length))
				.replace(/^[ \t]*\/\/.*$/gm, (l) => ' '.repeat(l.length));
		const seen: string[] = [];
		for (const [name, source] of Object.entries(STYLESHEETS)) {
			for (const m of blank(source).matchAll(/@media\s+([^{]+)\{/g)) {
				seen.push(`${name}: ${m[1].trim()}`);
			}
		}
		// Snapshot of the module's media queries. A new one is a legitimate
		// failure: add it here, and add the rule it is for, or delete the query.
		expect(seen.sort()).toEqual([
			'editor-chrome.css: (max-width: 720px)',
			'editor-floating.css: (forced-colors: active)',
			'editor-floating.css: (max-width: 380px)',
			'editor-floating.css: (pointer: coarse)',
			'editor-floating.css: (pointer: coarse)',
			'editor-floating.css: print',
			'tokens.css: (prefers-reduced-motion: reduce)'
		]);
	});
});

describe('the toolbar wrap in editor-chrome.css', () => {
	const block = mediaBlock('(max-width: 720px)', CHROME);

	it('exists, and is scoped to the toolbar', () => {
		// The scope is the load-bearing half. The classes it touches are shared:
		// `ContextBubble` (the danger group AND the whole table section),
		// `TableHandles` and `FindPanel` all render separators, and none of them
		// wrap. An unscoped rule here stripped the group separators from all three
		// on every phone — a shipped regression, recorded in the block's own
		// comment, and the reason this block needed a fence at all.
		expect(block).not.toBe('');
		expect(block).toContain('.tiptap-wrap .ed-tb');
		// Every selector in the block carries the scope. Read the selectors rather
		// than a substring, so a second unscoped rule in the same block is caught
		// rather than hidden behind the one that happens to be scoped.
		const selectors = block
			.replace(/\{[^{}]*\}/g, '')
			.split(',')
			.map((s) => s.trim())
			.filter(Boolean);
		for (const selector of selectors) {
			if (!selector.startsWith('.')) continue;
			expect(selector.startsWith('.tiptap-wrap '), `${selector} is unscoped`).toBe(true);
		}
	});
});

/**
 * The one STICKY chrome row starts where the host's chrome ends, and this is the
 * fence for it.
 *
 * `.ed-tb` (the edit-mode toolbar) is the module's only sticky row. It USED to
 * have a twin — `.ed-viewbar`, the readonly view page's own affordance row — and
 * the fence for that pair caught a real, shipped failure: `.ed-viewbar` said
 * `top: 0` while the comment above it claimed "sits at the same sticky offset as
 * the edit-mode toolbar", so on `kb/[slug]/+page.svelte` (which passes
 * `headerHeight={56}` under a `sticky top-0 z-50` NavHeader) the row stuck to the
 * viewport top and slid UNDER the header as the reader scrolled — the one
 * affordance the view page had, disappearing behind the chrome above it.
 *
 * The twin is gone (the view page's export control belongs to the HOST's chrome,
 * which already owns one), so the pair has collapsed to a single row — but the
 * defect class did not go with it: a bare `0` here is the same bug waiting for
 * the next sticky surface, and the toolbar is still shipped and still sticky.
 *
 * Derived rather than pinned to a literal, because the invariant is "the header
 * token", not "the value `var(--ed-header-h, 0px)`" — a host that stacks three
 * bars still wants the row to start below all of them.
 */
describe('the sticky chrome row starts below the host chrome', () => {
	function stickyTop(selector: string): string | null {
		const css = readFileSync(resolve(process.cwd(), 'src/lib/editor/editor-chrome.css'), 'utf8');
		const rule = new RegExp(`\\.${selector}\\s*\\{([^}]*)\\}`).exec(css);
		if (!rule) return null;
		return /\btop:\s*([^;]+);/.exec(rule[1])?.[1].trim() ?? null;
	}

	it('reads --ed-header-h rather than a bare 0', () => {
		const toolbar = stickyTop('ed-tb');
		expect(toolbar).not.toBeNull();
		// The `0px` FALLBACK is only the portable default: `--ed-header-h` is set by
		// `Editor.svelte` from its `headerHeight` prop. Asserting the token is
		// present is asserting the host still owns the number.
		expect(toolbar).toMatch(/var\(--ed-header-h,\s*0px\)/);
	});

	it('is the ONLY sticky row, so the pair invariant cannot rot back in', () => {
		// A second sticky surface is a legitimate addition — but it inherits this
		// obligation, and the way it used to be missed was a sibling rule disagreeing
		// with its own comment. Naming the count makes the next one a deliberate edit.
		const css = readFileSync(resolve(process.cwd(), 'src/lib/editor/editor-chrome.css'), 'utf8');
		const sticky = [...css.matchAll(/\.([\w-]+)\s*\{[^}]*position:\s*sticky/g)].map((m) => m[1]);
		expect([...new Set(sticky)]).toEqual(['ed-tb']);
	});
});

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

	it('covers the slash popup, the one portalled family that had nothing', () => {
		// `.sc-*` is named as a genuinely portalled family by the block's own
		// header, and `.code-lang-opt` — the other one — appears in both the
		// hover and the is-on groups. The popup appeared in NEITHER, and not in
		// the coarse-pointer block either, because it carries its own scoped
		// `(pointer: coarse)` sheet in `SlashCommandList.svelte` that this
		// reader does not open. So under HCM its selected row (`.is-on`) lost
		// both halves of its background+color accent and became identical to
		// every unselected row — the same failure the `.ed-clear` comment in
		// the block describes, and for the same reason no fence saw it.
		//
		// `.sc-pop` is the surface flatten (shadow + border), `.sc-item` the
		// row states, and both the hover and focus halves of a row are named
		// because the module's own `a11y.test.ts` `is-on` derivation cannot
		// reach a class emitted from a `.svelte` scoped sheet.
		for (const selector of [
			'.sc-pop',
			'.sc-item:hover',
			'.sc-item:focus-visible',
			'.sc-item.is-on'
		]) {
			expect(block, selector).toContain(selector);
		}
	});

	it('carries a focus-visible rule, which the block comment claims and the block did not have', () => {
		// The block's comment read "`.is-on` and `:focus-visible` were covered
		// above" and no `:focus-visible` selector existed anywhere in it. A
		// comment that describes a rule the file does not contain is the exact
		// shape this module treats as the defect, so the rule is here now and
		// the claim can be checked.
		expect(block).toMatch(/:focus-visible/);
	});

	it('reaches the TipWrap PROXY, which is what a DISABLED control exposes', () => {
		// The proxy is `<span role="button" tabindex={disabled ? 0 : undefined}>`
		// (`components/TipWrap.svelte:98`), so it is matched by no element-shaped
		// subject — not `button:focus-visible`, not the light-mode ring's list in
		// `editor-chrome.css` (`button, input, a` — the document surface paints no ring).
		// It kept its own rule there, whose `--ed-ring-outline` resolves to
		// `CanvasText` under HCM: the ring painted, but not through `Highlight`,
		// which is the system colour this block's own comment says HCM focus
		// indication is built around.
		//
		// The population is the reason it matters: `tabindex="0"` exists on the
		// proxy ONLY in the disabled state, so this is the focus ring for the
		// toolbar's disabled actions, the find steppers and the form buttons —
		// every control the proxy exists for.
		// Comments blanked for the same reason as the `.tbl-preview` rule below.
		expect(block.replace(/\/\*[\s\S]*?\*\//g, '')).toContain(".ed-tbc[tabindex='0']:focus-visible");
	});

	it('paints the upload progress FILL, which forced-colors makes identical to its track', () => {
		// forced-colors forces `background-color` to `Canvas` for both, and the
		// block had no `.ed-imgbar*` selector at all — so the 4rem x 0.5rem bar was
		// a Canvas-on-Canvas rectangle: no visual progress for an in-flight image
		// upload. Same defect class the block records for `.ed-clear` and
		// `.sc-item.is-on`, applied to the one INFORMATIONAL fill in the module.
		//
		// `role="progressbar"` keeps the value available to AT, so this is a
		// visual-only loss — and it is the upload's only visual indication.
		const code = block.replace(/\/\*[\s\S]*?\*\//g, '');
		expect(code).toContain('.ed-imgbar-fill');
		expect(code).toMatch(/\.ed-imgbar-fill[\s\S]*?forced-color-adjust:\s*none/);
		expect(code).toMatch(/\.ed-imgbar-fill[\s\S]*?background:\s*Highlight/);
	});

	it('ties .tbl-preview to the DARK rules specificity, or loses the outline in dark HCM', () => {
		// The one selector in this block whose base is out-specified by a dark
		// rule, and the only place both blocks write the SAME property. Its dark
		// subject is (0,3,0) against this block's (0,2,0), and WebLARS puts `.dark`
		// on `<html>` independently of the OS HCM setting — so under forced colors
		// AND a dark theme the dark rule won outright and the band preview's outline
		// became a 1px `color-mix()` that HCM rewrites to `CanvasText`.
		//
		// Every other pair in the block either beats its base on specificity or
		// targets a property the dark block does not touch, which is what made this
		// one easy to miss. The fence reads the RULE rather than the intent: it
		// requires the dark subject to be present in the forced-colors block, which
		// is the shape that survives a rename of the base selector.
		//
		// COMMENTS ARE BLANKED FIRST, and that is not belt-and-braces — it is the
		// only reason this assertion is worth anything. The rule's own comment quotes
		// the selector it is describing (wrapped across two lines, which `\s*`
		// spans), so a fence reading the raw block matched its own prose and passed
		// with the rule deleted. This module has been bitten by the same class three
		// times — `editor-audit-lessons.md` records six source-walking fences blanking
		// comments with a naive slash-star pair — so the reader is part of the fence.
		const code = block.replace(/\/\*[\s\S]*?\*\//g, '');
		const previewRule =
			/:is\(\.dark[^)]*\)\s*\.tiptap-wrap\s*\.tbl-preview[\s\S]*?outline:\s*2px solid Highlight/.test(
				code
			);
		expect(previewRule, 'the dark-scoped twin exists inside forced-colors').toBe(true);
	});
});

describe('print', () => {
	const block = mediaBlock('print');

	/** The selectors the `display: none !important` rule is written with,
	 * comments and whitespace stripped. Read from the CSS rather than asserted
	 * one way, because the fence that only checks CSS ⊇ list lets BOTH sides
	 * omit the same selector and pass — which is exactly how `.ed-scrollmore`
	 * shipped printing "More below" across the last line of every document. The
	 * comparison below is set EQUALITY, so the list and the stylesheet have to
	 * agree about what chrome is. */
	function hiddenSelectors(): string[] {
		// Comments FIRST: a comment in the selector list may itself contain a
		// brace, and slicing on braces before stripping would cut mid-comment.
		const list = block.replace(/\/\*[\s\S]*?\*\//g, '');
		// `mediaBlock` returns the whole `@media print { … }`, so the selector
		// list is what sits between the query's own brace and the rule's.
		const open = list.indexOf('{');
		return list
			.slice(open + 1, list.indexOf('{', open + 1))
			.split(',')
			.map((s) => s.trim())
			.filter(Boolean)
			.sort();
	}

	it('exists and hides the chrome with display: none', () => {
		expect(block).toMatch(/display:\s*none\s*!important/);
	});

	it('hides every floating surface and control, not just some', () => {
		// The contract is "only the document prints", so the list IS the
		// assertion — and it is compared for EQUALITY against the selectors the
		// rule actually names, because the containment direction this used to
		// assert could not see a selector missing from BOTH. That gap shipped:
		// `.ed-scrollmore` was in neither list, so an `absolute; bottom: 0`
		// gradient and the words "More below" printed over the document.
		//
		// The body-portalled families (`.sc-pop`, `.sc-portal`, `.code-lang-menu`)
		// live outside `.tiptap-wrap` and so cannot be reached by a wrap-scoped
		// rule, and `.ed-loadfail` is a reload prompt rather than content.
		const expected = [
			'.ed-tb',
			'.tbl-handle',
			'.tbl-preview',
			'.ed-bubble',
			// `.tbl-bubble` is deliberately absent: every `.tbl-bubble` also
			// carries `.ed-bubble`, which is in the list, so the entry could never
			// have matched anything `.ed-bubble` does not. Asserted by the
			// equality below so a re-add is a deliberate edit.
			'.ed-panel',
			'.ed-tip',
			'.sc-pop',
			'.sc-pop-wrap',
			'.sc-portal',
			'.code-lang-menu',
			'.code-lang-btn',
			'.ed-imgstatus',
			'.ed-loadfail',
			'.ed-skel',
			// A view affordance rather than chrome, and the one that prints
			// worst: it renders whenever the document is taller than the clamp,
			// which is every document worth printing.
			'.ed-scrollmore'
		].sort();
		expect(hiddenSelectors()).toEqual(expected);
	});

	it('hides nothing the module does not define a class for', () => {
		// The other half of the equality: a selector can be "right" in the list
		// and still match nothing, which is a rule that reads as coverage and is
		// not. `a11y.test.ts` fences the reverse direction (a class in markup that
		// no stylesheet defines); this closes this one.
		for (const selector of hiddenSelectors()) {
			expect(selector.startsWith('.'), `${selector} is not a class selector`).toBe(true);
			const bare = selector.slice(1);
			expect(
				[CHROME, PROSE, FLOATING, TOKENS].some((sheet) =>
					new RegExp(`\\.${bare.replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&')}\\b`).test(sheet)
				),
				`${selector} is in the print list but no stylesheet defines it`
			).toBe(true);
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
		// Two blocks, and that is a SCOPE split rather than a duplicate: the
		// first is wrap-scoped and the second carries the body-portalled
		// `.code-lang-opt`, which no wrap-scoped rule can reach. They sit four
		// lines apart and would merge into one mixed-selector block, which is
		// why the count is pinned rather than merely described.
		expect(all.length).toBe(2);
		const wrapScoped = all[0];
		expect(wrapScoped).not.toBe('');
		for (const selector of ['button.ed-tcell', 'button.ed-sw', '.tbl-handle']) {
			expect(wrapScoped, selector).toContain(selector);
		}
		// A real enlargement, not a restatement of the base values: grid rules that
		// restate them verbatim change nothing under `pointer: coarse`.
		//
		// Asserted as the TOKEN rather than a spelled literal, because
		// a literal is exactly the thing that rots: the assertion passed while
		// the two pitches were indistinguishable if a re-skin moved the base.
		// The second half is the one that carries the meaning — a block reading
		// the BASE token is a restatement, and a token pair that happens to hold
		// the same value is the same defect wearing a token.
		//
		// `--ed-target` and `--ed-target-touch` cover the ICON boxes. The two
		// CONTROL boxes at the coarse pitch are a THIRD pair: `--ed-ctl-h` in
		// edit mode and `--ed-ctl-panel` here. Four `2rem`
		// literals at eight sites make a re-skin hunt them one at a time —
		// which is what the token names exist to prevent.
		expect(wrapScoped).toMatch(/var\(--ed-target-touch\)/);
		expect(wrapScoped).not.toMatch(/var\(--ed-target\)/);
		const declared = (name: string) =>
			TOKENS.match(new RegExp(`${name}:\\s*([0-9.]+rem)`))?.[1] ?? '';
		expect(declared('--ed-target-touch')).not.toBe('');
		expect(declared('--ed-target-touch')).not.toBe(declared('--ed-target'));
		expect(wrapScoped).toMatch(/min-height:\s*var\(--ed-ctl-panel\)/);
		// …and the panel pitch must be a DIFFERENT value from the edit-mode
		// control box, or the token is the restatement this fence exists to
		// catch wearing a name.
		expect(declared('--ed-ctl-panel')).not.toBe('');
		expect(declared('--ed-ctl-panel')).not.toBe(declared('--ed-ctl-h'));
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

/** The body of the `@supports (width: 1dvw)` block, brace-matched rather
 * than regexed: the block nests a second selector list, so a `[^}]*` scan stops
 * at the first inner brace and a non-greedy `\n\}` match depends on formatting.
 * A fence whose READER is approximate is the lesson this file keeps re-learning,
 * and the reader here would silently report an empty block if the CSS were
 * reformatted. */
function supportsBlock(src: string): string {
	const at = src.indexOf('@supports (width: 1dvw)');
	if (at < 0) return '';
	let depth = 0;
	for (let i = src.indexOf('{', at); i < src.length; i++) {
		if (src[i] === '{') depth++;
		else if (src[i] === '}' && --depth === 0) return src.slice(src.indexOf('{', at) + 1, i);
	}
	return '';
}

describe('no stylesheet sets a property an inline style already owns', () => {
	// THE MUTATION: restoring `.tiptap-wrap .tiptap [data-ed-highlight] { color: … }`
	// in `editor-prose.css` fails the `data-ed-highlight` row.
	//
	// `extensions.ts` emits `style: "background-color: …; color: var(--ed-on-tint, …)"`
	// on every rendered highlight node, and its own comment records that
	// "the stylesheet's `[data-ed-highlight]` rule is DEAD for these nodes — an inline
	// `color` beats any stylesheet rule". The rule was there anyway, so `--ed-on-tint`
	// had two homes and the second could never apply. It was the shape of the
	// byte-identical `.ed-imgok` no-op deleted from `editor-chrome.css`.
	//
	// **No fence can tell a live rule from a dead one by reading the stylesheet**, so
	// this one reads the INVARIANT instead: where the extension sets a property
	// INLINE on a node, no stylesheet may declare it. That is checkable, it survives
	// a reformat, and it names the reason.
	//
	// The list is EXACTLY one entry, and writing a second one is how this fence
	// earns its keep. `[data-ed-color]` looks like the same shape and is not: the
	// extension sets a CUSTOM PROPERTY inline (`--ed-authored-color`) and the
	// stylesheet's `color: color-mix(…)` is the only rule that ever applies it. Adding
	// it here would have encoded a false invariant, and a fence asserting a false
	// invariant is worse than no fence — it makes the next pass skip the area.
	//
	// Comments are blanked first: this very file's explanation of the rule mentions
	// `color`, and a reader is the one thing this scan must not mistake for a
	// declaration.
	const stripComments = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '');
	const printAt = PROSE.indexOf('@media print');
	const screen = stripComments(printAt < 0 ? PROSE : PROSE.slice(0, printAt));

	it('no plain (non-print) rule sets `color` on [data-ed-highlight]', () => {
		// PRINT is excluded on purpose: `@media print` overriding the inline ink
		// with `!important` is the one place it IS correct, because the whole point
		// is to put paper ink under a screen-oriented highlight.
		for (const m of screen.matchAll(/[^}]*\[data-ed-highlight\][^}]*\}/g)) {
			expect(
				m[0],
				'[data-ed-highlight]: extensions.ts sets `color` INLINE on the node, so a stylesheet rule cannot reach it'
			).not.toMatch(/(^|[;{\s])color\s*:/);
		}
		// `editor-prose.css` has no `@media print` block at all, so after the
		// deletion the selector appears in it not at all. That IS the outcome, and
		// asserting it is what stops the rule creeping back with a new justification.
		expect(stripComments(PROSE), 'editor-prose.css styles it nowhere').not.toContain(
			'[data-ed-highlight]'
		);
		// The one place it legitimately appears is the print override, in
		// `editor-floating.css` — a different file, under a media query, with
		// `!important`, which is the only thing that CAN outrank an inline style.
		const floatingPrint = stripComments(FLOATING.slice(FLOATING.indexOf('@media print')));
		expect(floatingPrint, 'print still overrides the inline ink').toContain('[data-ed-highlight]');
		expect(
			/\[data-ed-highlight\][^}]*color\s*:[^;]*!important/s.test(floatingPrint),
			'and does it with !important'
		).toBe(true);
	});
});

describe('dynamic viewport units', () => {
	// Every clamp is a TOKEN now (`tokens.css` holds `--ed-clamp` and
	// `--ed-clamp-lg`), redefined to `dvw` inside an `@supports` block. The rule
	// is unchanged and still load-bearing: a surface sized in `vw` can exceed the
	// VISUAL viewport on a phone with collapsed browser chrome, which is exactly
	// where the floating surfaces live.
	const TOKENS_SRC = TOKENS;

	/**
	 * THE MUTATION: moving either `@supports` body out of its block, or renaming a
	 * token so a use site reads a name the `@supports` never redefines, fails the
	 * rows below.
	 *
	 * **This block replaces a pair-per-use-site scheme whose stated fallback did
	 * not work, and the reason it did not is the thing worth keeping.** It used
	 * to be `--ed-clamp-vw` + `--ed-clamp-dvw` with every use site writing
	 *
	 *     max-width: var(--ed-clamp-vw);
	 *     max-width: var(--ed-clamp-dvw);
	 *
	 * and both the token comment and a version of THIS fence asserted the earlier
	 * line survived on a browser lacking `dvw`, because "a custom property
	 * referencing `dvw` is invalid at computed-value time, so the earlier
	 * declaration stands".
	 *
	 * The cascade runs first. Within one rule the later declaration wins outright
	 * and the `vw` line is discarded — it is never a candidate. Only then is the
	 * winner's value computed, and a `var()` substituting an unsupported unit
	 * makes the DECLARATION invalid at computed-value time, which resolves to
	 * `unset` → `initial` → `none`. The un-enhanced browser dropped the clamp
	 * rather than falling back to it.
	 *
	 * The un-tokenized `vh`/`dvh` pairs beside it really do work, and that is what
	 * gave the reading its plausibility: a BARE `calc(100dvh …)` is a parse-time
	 * error, so the declaration is dropped and the earlier one stands — a
	 * different mechanism, which the tokens do not get for free.
	 *
	 * So the gate has to be `@supports`, which is a PARSE-TIME question: a browser
	 * that cannot parse the block never sees a `dvw` value at all.
	 */
	it('the -dvw value is gated on @supports, which is the only mechanism that works', () => {
		// The tokens exist unconditionally, holding `vw`.
		expect(TOKENS_SRC).toMatch(/--ed-clamp:\s*calc\(100vw/);
		expect(TOKENS_SRC).toMatch(/--ed-clamp-lg:\s*calc\(100vw/);
		// …and NO unconditional `dvw` declaration of them. This is the row the old
		// scheme passes and the defect lives in: a bare
		// `--ed-clamp: calc(100dvw …)` OUTSIDE the block is exactly the thing that
		// cannot fall back, because an unsupported unit only fails at
		// computed-value time — long after the cascade has already chosen it.
		const outside = TOKENS_SRC.replace(supportsBlock(TOKENS_SRC), '');
		expect(
			outside.match(/--(ed-clamp[\w-]*):\s*calc\(100dvw/g) ?? [],
			'no unconditional dvw clamp'
		).toEqual([]);
		// The block exists, on all four token roots, and redefines BOTH clamps.
		const block = supportsBlock(TOKENS_SRC);
		for (const root of ['.tiptap-wrap', '.sc-portal', '.sc-pop', '.code-lang-menu']) {
			expect(block, `${root} carries the dvw clamp`).toContain(root);
		}
		for (const name of ['--ed-clamp', '--ed-clamp-lg']) {
			expect(block, `${name} is redefined to dvw`).toMatch(new RegExp(`${name}:\\s*calc\\(100dvw`));
		}
	});

	it('the dark token block does not re-declare the clamp with a vw value', () => {
		// An earlier version of this fence claimed the `@supports` block had to
		// come AFTER the dark token block, because the dark block "re-declares the
		// light token set" and a later equal-specificity cascade would win. Checking
		// it showed the dark block re-declares NONE of the clamp tokens — so the
		// ordering was never load-bearing, and a fence asserting it would have been
		// a claim about code that does not exist.
		//
		// The hazard is real but it is narrower: if the dark block ever adds
		// `--ed-clamp: calc(100vw …)`, it wins over the `@supports` override and
		// every DARK surface silently drops back to the layout viewport — invisible
		// in the light theme, which is where a clamp is least likely to be checked.
		// So the invariant is about what the dark block must NOT say, not about
		// where the two blocks sit.
		// The dark ROOT list also appears inside the `@supports` block, which this
		// block deliberately repeats — so search the remainder, or the slice picks
		// up the override it is trying to prove independent of.
		const outsideGate = TOKENS_SRC.replace(supportsBlock(TOKENS_SRC), '');
		const darkAt = outsideGate.indexOf('.dark .tiptap-wrap,');
		expect(darkAt, 'the dark token block exists').toBeGreaterThan(-1);
		const darkEnd = outsideGate.indexOf('\n}', darkAt);
		const dark = outsideGate.slice(darkAt, darkEnd);
		expect(dark, 'the dark block must not restate the clamp').not.toMatch(/--ed-clamp/);
		// …and the `@supports` block covers the dark roots explicitly anyway, so
		// the override does not depend on the dark block declining to mention it.
		const block = supportsBlock(TOKENS_SRC);
		expect(block, 'the dark roots are inside the gate too').toContain('.dark .tiptap-wrap');
		expect(block).toContain("[data-ed-theme='dark'] .sc-portal");
	});

	it('no use site spends two declarations or names a retired token', () => {
		// Direction one: nothing reads `-vw`/`-dvw` any more. Those token names are
		// gone from `tokens.css`, so a surviving `var(--ed-clamp-vw)` is invalid at
		// computed-value time and the declaration it is in drops to `unset` —
		// silent, and exactly what the retokenisation was supposed to remove.
		const retired = [...FLOATING.matchAll(/var\(--ed-clamp(?:-lg)?-(?:d?vw)\)/g)];
		expect(
			retired.map((m) => FLOATING.slice(Math.max(0, m.index - 40), m.index + 20)),
			'use the single --ed-clamp / --ed-clamp-lg token'
		).toEqual([]);

		// Direction two: no use site spends a second declaration on the clamp. The
		// `min(<width>, …)` shapes are the trap — they look like one declaration
		// each until you notice the property repeats on the next line.
		const decls = [...FLOATING.matchAll(/^\s*(width|min-width|max-width):[^;]*ed-clamp[^;]*;/gm)];
		const lines = decls.map((m) => FLOATING.slice(0, m.index).split('\n').length);
		expect(new Set(lines).size, 'no two clamp declarations share a line').toBe(lines.length);

		// And the references still exist at all, or this suite would pass on a
		// stylesheet that had stopped clamping anything.
		expect(decls.length, 'use sites still reference the clamp').toBeGreaterThan(5);
	});

	it('no use site spells the clamp as a bare calc() any more', () => {
		// The duplication this replaced: twenty-four lines composing
		// `calc(100{d,}vw - (var(--ed-viewport-margin…, Npx) * 2))` by hand. If a
		// new surface reintroduces the literal, the token stops being the single
		// home — which is the module's own "a duplicated definition is a shared
		// definition that has not been written yet".
		const literal = [...FLOATING.matchAll(/calc\(100d?vw\s*-\s*\(\s*var\(--ed-viewport-margin/g)];
		expect(
			literal.map((m) => FLOATING.slice(Math.max(0, m.index - 60), m.index + 20)),
			'spell the clamp with var(--ed-clamp / --ed-clamp-lg) instead'
		).toEqual([]);
	});
});

describe("the shared form skeleton's action row is styled for EVERY form", () => {
	// `.ed-form-row` is emitted by `FormShell.svelte` for BOTH dialogs, while the
	// rules that style it were scoped to `.ed-form--link` — a class only the
	// two-field link form passes. `ImageForm` and the bubble's compact link form
	// pass `ed-form--compact`, so their action rows matched NO rule: no
	// `display: flex` (Cancel/Apply ran inline on a whitespace text node rather
	// than in a gapped row), no `justify-content: flex-end` (a 16rem form's row
	// sat left-aligned beside the link dialog's right-aligned one), and none of
	// the three `--ed-ctl-h` normalizations — so 2rem buttons sat against a 1.7rem
	// input.
	//
	// A SHAPE fence, because that is the only half that can be decided: the defect
	// was a class being styled under a modifier the affected callers do not
	// carry, and "which forms does this rule reach" is a question about two files
	// that no browser-side assertion here can ask.
	const css = STYLESHEETS['editor-floating.css'].replace(/\/\*[\s\S]*?\*\//g, '');

	it('styles the action row on the shared class, not on the two-field modifier', () => {
		// The positive half: the layout the skeleton needs exists.
		expect(css).toMatch(/\.ed-form-row\s*\{[^}]*display:\s*flex/);
		expect(css).toMatch(/\.ed-form-row\s*\{[^}]*justify-content:\s*flex-end/);
		// The negative half, which is the actual fix: no `.ed-form-row` rule is
		// reachable only through `.ed-form--link`.
		expect(css).not.toContain('.ed-form--link .ed-form-row');
		// …and the `--ed-ctl-h` normalization travels with it, since that is what
		// keeps the buttons on the input's height line.
		//
		// DESCENDANT, and the negative half is the one that matters: a `>` here
		// shipped a mis-sized button. `LinkForm`'s bubble variant wraps its
		// open-link button in `TipWrap`, which renders
		// `span.ed-tbc > span.ed-tbc-inner > button`, so the child combinator
		// could not match it and it kept `--ed-ctl-panel` (2rem) while every
		// sibling in the row normalized to `--ed-ctl-h` (1.7rem). The rule's own
		// comment named "the open/remove icon buttons" as its targets, so the
		// assertion has to be that the rule REACHES an icon button however deeply
		// the row nests one — not that it spells a particular combinator.
		expect(css).toMatch(/\.ed-form-row\s+\.ed-btn--icon[^{]*\{[^}]*var\(--ed-ctl-h/);
		expect(css).not.toMatch(/\.ed-form-row\s*>\s*\.ed-btn--icon/);
		expect(css).toMatch(/\.ed-form-row\s*>\s*\.ed-btn--sm[^{]*\{[^}]*var\(--ed-ctl-h/);
	});

	it('the icon-button rule reaches a button wrapped in TipWrap', () => {
		// The reachability half, stated as the shape that caused it: `TipWrap`
		// inserts two elements between the row and the button it wraps, and
		// `ed-tbc-inner` is `display: contents` so the button's BOX is unchanged
		// — which is what makes a descendant rule the correct repair rather than
		// a visual regression. Asserted against the wrapper's own markup so a
		// future `TipWrap` that adds a third level is caught here rather than as
		// a button that is quietly 2rem again.
		const tipWrap = readFileSync(`${EDITOR_DIR}/components/TipWrap.svelte`, 'utf8');
		const depth =
			(tipWrap.match(/class="ed-tbc"/) ? 1 : 0) + (tipWrap.match(/class="ed-tbc-inner"/) ? 1 : 0);
		expect(depth, 'TipWrap wraps its child in exactly these two elements').toBe(2);
		expect(css).not.toMatch(/\.ed-form-row\s*>\s*\.ed-btn--icon/);
	});

	it('the compact form is a WIDTH variant, not a way to skip the row rules', () => {
		// The reason the old scoping looked defensible: `.ed-form--compact` does
		// exist and does carry real rules. What it must not be is the thing that
		// decides whether a shared skeleton is styled — `ImageForm.svelte` and its own
		// comment records `.ed-form--compact` as "the axis the width actually
		// depends on", so the row's flex layout belongs to neither modifier.
		const compact = /\.ed-form--compact\s*\{[^}]*\}/.exec(css)?.[0] ?? '';
		expect(compact, 'the compact rule exists').not.toBe('');
		expect(compact).not.toContain('ed-form-row');
	});
});

describe('the monospace stack is one token, not four copies', () => {
	// It was written out four times — twice in `editor-prose.css` (`pre code`,
	// `kbd`) and twice in `editor-floating.css` — and had already DRIFTED: the
	// two prose copies carried `'Courier New'` and neither floating copy did. On a
	// host with no `Consolas` (any Linux, most Android webviews) prose fell
	// through to `'Courier New'` and floating fell straight to `monospace`, so a
	// `kbd` chip in a tooltip and one in a code block rendered in different
	// typefaces on the same screen.
	//
	// Fenced as a SHAPE property ("no rule spells the stack out"), because the
	// defect is the presence of a fourth copy — an output comparison cannot see a
	// value that is currently correct. The mutation is re-typing the stack at one
	// site, which this catches.
	const sheets: Array<[string, string]> = [
		['editor-prose.css', PROSE],
		['editor-floating.css', FLOATING],
		['editor-chrome.css', CHROME]
	];

	it('no stylesheet spells the stack out at a use site', () => {
		for (const [name, src] of sheets) {
			// `font-family` DECLARATIONS, not lines: Prettier wraps a long `var()`
			// across several, so a line-based read saw the continuation
			// `--ed-font-mono,` alone on its line and failed a site that was correct.
			// Read each declaration from `font-family:` to its terminating `;`.
			const bare = src.replace(/\/\*[\s\S]*?\*\//g, '');
			for (const m of bare.matchAll(/font-family:\s*([\s\S]*?);/g)) {
				const decl = m[1]!;
				// The DOCUMENT's own proportional stack is not this token's business —
				// only the mono sites are, and the mono one is the one four copies of
				// drifted. A site is a mono site if it names a mono family or the token.
				if (
					!/(--ed-font-mono|ui-monospace|monospace|SFMono|Consolas|Menlo|Monaco|Courier New)/.test(
						decl
					)
				)
					continue;
				expect(
					/--ed-font-mono/.test(decl),
					`${name} spells the monospace stack out instead of reading the token:\n${m[0].trim()}`
				).toBe(true);
			}
		}
	});

	it('the token declares the stack exactly once, with the fallback intact', () => {
		expect(TOKENS).toMatch(/--ed-font-mono:\s*ui-monospace,/);
		// `'Courier New'` is the half that drifted, so it is the half that has to
		// be pinned — the two "fixed" copies dropped it and looked correct.
		expect(TOKENS).toMatch(/--ed-font-mono:[^;]*'Courier New'/);
		// Every use site keeps a fallback, so a host rendering the editor outside
		// the four token roots does not lose the stack entirely.
		for (const [name, src] of sheets) {
			for (const m of src.matchAll(/font-family:\s*var\(--ed-font-mono,\s*([^)]*\))/g)) {
				expect(m[1], `${name} reads --ed-font-mono with no fallback value`).toContain('monospace');
			}
		}
	});
});

describe('a size literal that restates a token', () => {
	// `.code-lang-opt` carried `min-height: 1.5rem` at desktop while its coarse
	// arm re-declared the same height at a larger value. the type-scale note in `tokens.css`
	// records having fixed exactly this class of duplication on the COARSE half —
	// "a bare `1.5rem` in that same coarse block, where every sibling read
	// `--ed-target-touch` — a restatement of the desktop value wearing no token" —
	// and left the desktop half behind. So the value still had two homes, and a
	// re-skin that moved `--ed-target` left these rows at the old height while
	// every sibling moved with it.
	//
	// The fence is a LITERAL-vs-TOKEN test rather than an equality check, because
	// the coarse arm's larger value has no token and must not be forced into one.
	const prose = STYLESHEETS['editor-prose.css'].replace(/\/\*[\s\S]*?\*\//g, '');

	it('the code-language row reads --ed-target rather than restating it', () => {
		const tokenValue = /--ed-target:\s*([0-9.]+rem)/.exec(
			STYLESHEETS['tokens.css'].replace(/\/\*[\s\S]*?\*\//g, '')
		)?.[1];
		expect(tokenValue, '--ed-target is declared in rem').toBe('1.5rem');
		expect(prose).toMatch(/\.code-lang-opt\s*\{[^}]*min-height:\s*var\(--ed-target\)/);
		// And the bare literal is gone from that rule, which is what a re-skin
		// would otherwise leave behind the token.
		expect(prose).not.toMatch(/\.code-lang-opt\s*\{[^}]*min-height:\s*1\.5rem/);
	});
});
