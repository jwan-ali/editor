/**
 * @vitest-environment jsdom
 */
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { mount } from 'svelte';
import { createFormIds } from '../state/form-ids.svelte';
import type { Component } from 'svelte';

/**
 * Two module-wide invariants that are cheap to break and invisible when broken.
 *
 * **1. An `aria-pressed` / `aria-checked` a sighted user cannot see is half an
 * implementation.** The module expresses every on/off state as a `class:is-on`,
 * and NO stylesheet rule keys off the ARIA attribute — so a control that sets
 * one without the class announces its state to assistive tech and shows nothing.
 * Three did: the handle bubble's two header toggles (`TableHandles`'s
 * `bubbleButton`, which set `aria-pressed` with no `is-on` while its twin in
 * `ContextBubble` had it), the palette's "None" swatch (`Swatches`' `.ed-clear`,
 * which had no `is-on` rule in CSS either), and the find bar's replace-fold
 * chevron. All three now carry the class, and all three now have a rule.
 *
 * **2. `createFormIds` is a supported rewire seam with an untested contract.**
 * `internals.ts` exports it precisely because it is the module's
 * hydration-safe id allocator, and its whole safety argument is two lines of
 * behaviour: `uid === null` before mount so the attribute is OMITTED on the
 * server instead of rendering `id="undefined"`, and a unique, monotonic
 * counter per instance so two co-mounted editors cannot collide. A host that
 * hand-rolled a replacement gets neither guarantee, and nothing failed.
 */

/** Every `.svelte` in the module, plus the CSS files the `is-on` rules live in. */
function moduleFiles<T extends string>(dir: string, ext: string): T[] {
	const out: string[] = [];
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const path = `${dir}/${entry.name}`;
		if (entry.isDirectory()) out.push(...moduleFiles<T>(path, ext));
		else if (entry.name.endsWith(ext) && !/\.test\.ts$/.test(entry.name)) out.push(path);
	}
	return out as T[];
}

const CSS_FILES = [
	'src/lib/editor/editor-chrome.css',
	'src/lib/editor/editor-prose.css',
	'src/lib/editor/editor-floating.css'
].map((p) => stripCssComments(readFileSync(resolve(process.cwd(), p), 'utf8')));

/** Comments carry prose that legitimately names the attributes; a rule cannot. */
function stripCssComments(css: string): string {
	return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

/** Every stylesheet the module can style its own markup with. `tokens.css`
 *  counts: it owns `.ed-spin` and `.ed-sr-only`, and the body-portalled
 *  families import it directly. */
const ALL_STYLESHEETS = [
	...CSS_FILES,
	stripCssComments(readFileSync(resolve(process.cwd(), 'src/lib/editor/tokens.css'), 'utf8'))
].join('\n');

/**
 * The class names a component can actually put on the DOM.
 *
 * Two Svelte forms have to be unwrapped, or the fence reads Svelte syntax as
 * class names (`class="tiptap-wrap {a ? 'tiptap-view' : 'tiptap-edit'}"` would
 * yield `.?`, `.:` and `.'tiptap-view'`):
 *   - `class="a {expr}"` — bare tokens OUTSIDE the braces, plus every quoted
 *     literal INSIDE them, since either can end up on the node.
 *   - `class:foo={expr}` — a toggle, so the emitted class is `foo` and the
 *     expression is not a name at all.
 */
function emittedClasses(source: string): Set<string> {
	const out = new Set<string>();
	for (const [, value] of source.matchAll(/\bclass(?::[a-z-]+)?="([^"]*)"/g)) {
		let outside = value;
		// Innermost-first, repeatedly: a class attribute can nest braces
		// (`class="a {fn({ x: 'b' })}"`), and a single pass leaves the outer
		// pair behind, which then reads as two more class names.
		for (let inner = /\{([^{}]*)\}/; inner.test(outside);) {
			outside = outside.replace(inner, (_all, expr: string) => {
				for (const [, lit] of expr.matchAll(/'([^']+)'|"([^"]+)"/g)) out.add(lit[1] ?? lit[2]);
				return ' ';
			});
		}
		for (const token of outside.split(/\s+/)) if (token) out.add(token);
	}
	for (const [, name] of source.matchAll(/\bclass:([a-z][a-z0-9-]*)=/g)) out.add(name);
	return out;
}

describe('visible toggle state', () => {
	// A control that reports a pressed/checked state to AT.
	const STATE_ATTR = /aria-(?:pressed|checked)=\{/;

	it('every aria-pressed/aria-checked control also renders class:is-on', () => {
		const offenders: string[] = [];
		for (const path of moduleFiles<string>(resolve(process.cwd(), 'src/lib/editor'), '.svelte')) {
			const source = readFileSync(path, 'utf8');
			const base = path.slice(path.lastIndexOf('/') + 1);
			// Button-ish openings only — an `<input type="checkbox">` is styled
			// by the browser's own checked rendering, and the module has none.
			for (const [tag] of source.matchAll(/<button\b[\s\S]*?>/g)) {
				if (!STATE_ATTR.test(tag)) continue;
				if (!/class:is-on=/.test(tag)) offenders.push(`${base}: ${tag.replace(/\s+/g, ' ')}`);
			}
		}
		expect(offenders).toEqual([]);
	});

	it('every toggle class the module uses has a matching .is-on rule', () => {
		// The other half of the same invariant, and the one that let `.ed-clear`
		// ship broken: it reported `aria-checked` while no `.ed-clear.is-on`
		// rule existed, so the class would have been a no-op even once set. The
		// list is the module's toggle classes, not every `is-on` in the CSS —
		// the rest (`is-editor-empty`, `selectedCell`, the find decorations) are
		// prose decorations emitted by tiptap.
		const TOGGLE_CLASSES = ['ed-clear', 'ed-cmb', 'ed-sw', 'ed-btn--ghost', 'ed-tbb', 'ed-item'];
		for (const c of TOGGLE_CLASSES) {
			const hasRule = CSS_FILES.some((css) => css.includes(`.${c}.is-on`));
			expect(hasRule, `${c} has no .${c}.is-on rule`).toBe(true);
		}
	});

	it('no stylesheet rule keys off aria-pressed/aria-checked', () => {
		// The premise of the two tests above. If this ever becomes true, the
		// class and the attribute stop being two halves of one thing and both
		// fences need rethinking rather than extending.
		for (const css of CSS_FILES) {
			expect(css).not.toMatch(/aria-(?:pressed|checked)/);
		}
	});
});

describe('an accessible name and the tip that describes it are one value', () => {
	// `docs/editor.md` states the rule: never write one string twice in a tag.
	// The counter-example it records was the table handle buttons, where
	// `aria-label` and `data-tip` were the same `"Row N actions"` template
	// written twice with nothing linking them, so renaming one left the other
	// describing a control that no longer existed.
	//
	// Four tags had drifted back into that shape with the SAME value on both
	// attributes — `FindPanel`'s replace-fold chevron, `LinkForm`'s open-current
	// link anchor, its remove-link button, and the TipWrap'd open button (which
	// also restated the name as the wrapper's `label`). They now share one
	// `{@const}`, the pattern `TableHandles` and `Swatches` already use.
	//
	// A DIFFERENT pair of strings is fine and is not what this bans: the
	// unsafe-Open button is named "Open link" and described as "Open link —
	// unavailable until the URL is valid" on purpose (WCAG 2.5.3), and
	// `FindPanel`'s close button is named "Close find and replace" with the
	// deliberately shorter "Close" as its tip. Only identical literals are the
	// duplication, because only those can drift apart silently.
	it('no tag writes the same literal into aria-label and data-tip', () => {
		const offenders: string[] = [];
		for (const path of moduleFiles<string>(resolve(process.cwd(), 'src/lib/editor'), '.svelte')) {
			const source = readFileSync(path, 'utf8');
			const base = path.slice(path.lastIndexOf('/') + 1);
			for (const [tag] of source.matchAll(/<(?:button|a)\b[\s\S]*?>/g)) {
				const label = /aria-label="([^"]+)"/.exec(tag)?.[1];
				const tip = /data-tip="([^"]+)"/.exec(tag)?.[1];
				if (label !== undefined && label === tip) {
					offenders.push(`${base}: "${label}" on both aria-label and data-tip`);
				}
			}
		}
		expect(offenders).toEqual([]);
	});
});

describe('every emitted class is styled by the module', () => {
	it('finds a class in the markup with no rule in any module stylesheet', () => {
		// A class with no rule is invisible when broken: the code still
		// type-checks, still renders, and every behavioural test passes —
		// the element just does whatever the cascade says, which for an
		// unstyled name is nothing.
		//
		// `class:hidden` in Editor.svelte was the live instance. Svelte's
		// `class:` directive toggles a CLASS, not the `hidden` attribute, so
		// the UA `[hidden]{display:none}` rule never applied and the class
		// resolved ONLY through the host's Tailwind build. The module's
		// portability contract is "tiptap + svelte, no host CSS", and every
		// other utility-shaped class in the module is hand-rolled for exactly
		// that reason (`ed-w-40/60/66/80`, `ed-gap`, `ed-sr-only`). So the
		// editor was transparent-but-present before mount, and the ~400px
		// `min-height` it is meant to hide rendered as a dead gap above the
		// skeleton — the precise failure the toggle exists to prevent.
		const offenders: string[] = [];
		for (const path of moduleFiles<string>(resolve(process.cwd(), 'src/lib/editor'), '.svelte')) {
			const source = readFileSync(path, 'utf8');
			const base = path.slice(path.lastIndexOf('/') + 1);
			// Scoped Svelte styles compile to `.token.svelte-hash`, so a class
			// styled in a component's own <style> never appears in the module
			// stylesheets. Those are self-contained by construction — the
			// component ships its rule with it — and the slash popup is the
			// only component with one.
			if (base === 'SlashCommandList.svelte') continue;
			for (const token of emittedClasses(source)) {
				if (!ALL_STYLESHEETS.includes(`.${token}`)) offenders.push(`${base}: .${token}`);
			}
		}
		expect(offenders).toEqual([]);
	});
});

describe('createFormIds', () => {
	// `createFormIds` calls `onMount`, so it has to be called DURING a
	// component's initialisation — the probe creates it and hands it back, which
	// is exactly how every form surface in the module uses it.
	const captured: ReturnType<typeof createFormIds>[] = [];
	const PanelIdProbe: Component = () => {
		captured.push(createFormIds('ed-link'));
		return {};
	};

	function mountProbe() {
		mount(PanelIdProbe, { target: document.createElement('div') });
		return captured[captured.length - 1];
	}

	it('allocates nothing before mount, so SSR omits the attribute', () => {
		// Not `id="undefined"`: a server-rendered attribute that becomes a
		// different value on the client is a hydration mismatch, and a
		// duplicated id is a broken `aria-controls` / `for` pairing. The
		// contract is about the state BETWEEN `createFormIds` and the `onMount`
		// flush, so it is asserted synchronously inside the component body —
		// that is the exact window the server render sees.
		let observed: { uid: string | null; id: (s: string) => string | undefined } | null = null;
		const Probe: Component = () => {
			observed = createFormIds('ed-link') as unknown as typeof observed;
			const ids = observed;
			// Read inside initialisation, before onMount runs.
			expect(ids?.uid).toBeNull();
			expect(ids?.id('panel')).toBeUndefined();
			return {};
		};
		mount(Probe, { target: document.createElement('div') });
		expect(observed).not.toBeNull();
	});

	it('allocates a unique id per suffix once mounted', async () => {
		const ids = mountProbe();
		await Promise.resolve();
		expect(ids.uid).toMatch(/^ed-link-\d+$/);
		const a = ids.id('panel');
		const b = ids.id('trigger');
		expect(a).toBe(`${ids.uid}-panel`);
		expect(b).toBe(`${ids.uid}-trigger`);
		expect(a).not.toBe(b);
	});

	it('gives two co-mounted instances disjoint ids', async () => {
		// The failure a hand-rolled replacement produces: two editors on one
		// page, both allocating from a shared or zero-based counter, and the
		// second one's tooltip / panel pointing at the first one's element.
		const one = mountProbe();
		const two = mountProbe();
		await Promise.resolve();
		expect(one.uid).not.toBe(two.uid);
		expect(one.id('panel')).not.toBe(two.id('panel'));
	});
});
