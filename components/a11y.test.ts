/**
 * @vitest-environment jsdom
 */
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { mount } from 'svelte';
import { createFormIds } from '../state/form-ids.svelte';
import { PLAIN_TEXT_INPUT_ATTRS, PROSE_INPUT_ATTRS } from '../constants';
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

/** Every `.css` the module ships, comment-stripped. DERIVED from the directory,
 * not listed: the list was hard-coded to the three behind the `editor.css`
 * barrel, so `tokens.css` was in the class-existence set but not in the
 * `.is-on` and no-ARIA-keying sets, and a fourth `editor-*.css` would have been
 * outside both. Every other fence in the module walks the directory; this one
 * sat next to a walker and did not use it. */
const CSS_FILES = moduleFiles<string>(resolve(process.cwd(), 'src/lib/editor'), '.css').map((p) =>
	stripCssComments(readFileSync(p, 'utf8'))
);

/** Comments carry prose that legitimately names the attributes; a rule cannot. */
function stripCssComments(css: string): string {
	return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

/** Every stylesheet the module can style its own markup with — the same set,
 * joined, for the fence that only needs "does any rule mention this class". */
const ALL_STYLESHEETS = CSS_FILES.join('\n');

/**
 * Does any rule in these stylesheets SELECT this class?
 *
 * A substring test (`css.includes('.ed-sw')`) also answers yes for `.ed-swatch`,
 * so a rename that leaves the old rule behind reads as "still styled" — which is
 * the exact failure this fence exists to catch. The trailing boundary is what
 * makes it a class test rather than a text search.
 */
function definesClass(token: string): boolean {
	return new RegExp(`\\.${token}(?![a-zA-Z0-9_-])`).test(ALL_STYLESHEETS);
}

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
 *
 * The `m[1] ?? m[2]` in the unwrap used to be `[, lit] … lit[1] ?? lit[2]`,
 * which reads as "the match array's group 1" and is not: `[, lit]` destructures
 * the MatchArray, so `lit` IS group 1 — a string — and `lit[1]` was its second
 * CHARACTER. Every interpolated class in the module was therefore extracted as
 * its own second letter (`'tiptap-view'` → `i`), and the fence has been checking
 * `.i` ever since. It passed only because the check was a substring test, and
 * `.i` is a prefix of `.is-loading`; tightening the check to a class boundary
 * (`definesClass`) is what finally surfaced it.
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
				for (const m of expr.matchAll(/'([^']+)'|"([^"]+)"/g)) out.add(m[1] ?? m[2]);
				return ' ';
			});
		}
		for (const token of outside.split(/\s+/)) if (token) out.add(token);
	}
	for (const [, name] of source.matchAll(/\bclass:([a-z][a-z0-9-]*)=/g)) out.add(name);
	return out;
}

/**
 * Class names a source file can put on the DOM, by either mechanism.
 *
 * `.svelte` goes through `emittedClasses` (attributes and `class:` toggles).
 * `.ts` has no attributes at all — the module builds the code-block language
 * menu and the slash portal wrapper by ASSIGNMENT (`el.className = '…'`,
 * `classList.add(…)`), and those names are as real as any in a template.
 * Reading only the `.svelte` half left eleven of them unwatched, which is the
 * same blind spot as a fence that reads one of two spellings.
 *
 * Only the two assignment forms, with no attribute fallback: the module writes
 * no `class="…"` in a `.ts` file, so a third pattern would only match prose.
 */
function assignedClasses(source: string, ext: '.svelte' | '.ts'): Set<string> {
	const out = new Set<string>();
	if (ext === '.svelte') return emittedClasses(source);
	// A value carrying a template hole (`className = lang ? \`language-${lang}\` :
	// ''`) is composed at runtime and is not a checkable class name, so it is
	// skipped rather than reported as an unstyled `.language-${lang}`. The
	// branches of such a ternary are separate matches and ARE checked.
	for (const [, , value] of source.matchAll(/\bclassName\s*=\s*(['"`])([^'"`]*)\1/g)) {
		if (value.includes('${')) continue;
		for (const token of value.split(/\s+/)) if (token) out.add(token);
	}
	for (const [, , value] of source.matchAll(
		/\bclassList\.(?:add|toggle)\(\s*(['"`])([^'"`]*)\1/g
	)) {
		for (const token of value.split(/\s+/)) if (token) out.add(token);
	}
	return out;
}

/**
 * An attribute's value from a start tag, in BOTH Svelte forms.
 *
 * `name="literal"` and `name={expr}` are the same attribute and the fences must
 * not care which one a component used. A fence that only reads the quoted form
 * is not a weaker version of one that reads both — it is a fence that silently
 * stops covering the module the moment a value stops being constant, which is
 * exactly the direction these attributes travel (a literal becomes a `{@const}`
 * when a second consumer appears).
 *
 * The form is returned alongside the value because the name/tip fence needs it:
 * two expressions must MATCH, while two literals must merely DIFFER (see
 * `DELIBERATE_SPLITS`).
 */
function attributeValue(
	tag: string,
	name: string
): { form: 'expr' | 'literal'; value: string } | undefined {
	const braced = new RegExp(`\\b${name}=\\{([^}]*)\\}`).exec(tag);
	if (braced) return { form: 'expr', value: braced[1].trim() };
	const quoted = new RegExp(`\\b${name}="([^"]*)"`).exec(tag);
	return quoted ? { form: 'literal', value: quoted[1] } : undefined;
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
		// rule existed, so the class would have been a no-op even once set.
		//
		// DERIVED from the markup, not curated. It was a hand-typed list of six,
		// and the module actually renders eight: `ed-ftgl` (the find bar's
		// replace-fold chevron — the very control this fence's own comment names
		// as the live violation), `ed-tcell` and `ed-trig` were missing, so
		// deleting any of their three `.is-on` rules left the suite green. A
		// curated list is a fence that only covers what someone remembered to
		// list, which is the failure mode a fence exists to remove.
		//
		// A class qualifies if it appears in the STATIC `class` of a `<button>`
		// that also toggles `class:is-on` — the shape the invariant is about. The
		// remaining `.is-on` rules in the CSS (`is-editor-empty`, `selectedCell`,
		// the find decorations) are tiptap-emitted prose decorations, not
		// classes a component puts a toggle next to.
		const offenders: string[] = [];
		const found: string[] = [];
		// A rule must have a BODY, and not merely a selector: `includes('.ed-clear.is-on')`
		// is satisfied by an empty rule, which styles exactly as much as no rule —
		// and an emptied rule is what a bad merge leaves behind. So the match is
		// a selector followed by a brace and at least one declaration.
		const hasRule = (token: string) =>
			CSS_FILES.some((css) =>
				new RegExp(`\\.${token}\\.is-on[^{}]*\\{[^{}]*[a-zA-Z][^{}]*\\}`).test(css)
			);
		for (const path of moduleFiles<string>(resolve(process.cwd(), 'src/lib/editor'), '.svelte')) {
			const source = readFileSync(path, 'utf8');
			const base = path.slice(path.lastIndexOf('/') + 1);
			for (const [tag] of source.matchAll(/<button\b[\s\S]*?>/g)) {
				if (!/class:is-on=/.test(tag)) continue;
				const statics = /class="([^"]*)"/.exec(tag)?.[1] ?? '';
				for (const token of statics.split(/\s+/)) {
					// `class={GHOST_BTN}` carries no literal, so its classes are not
					// discoverable this way; `is-on` is the toggle, not a subject.
					if (!token || token === 'is-on' || !/^ed-/.test(token)) continue;
					found.push(token);
					if (!hasRule(token)) offenders.push(`${base}: .${token} has no .${token}.is-on rule`);
				}
			}
		}
		expect(offenders).toEqual([]);
		// Non-vacuity, and the guard against a derivation that quietly stops
		// matching: eight toggle classes today, across four components.
		expect([...new Set(found)].sort()).toEqual([
			'ed-clear',
			'ed-cmb',
			'ed-ftgl',
			'ed-item',
			'ed-sw',
			'ed-tbb',
			'ed-tcell',
			'ed-trig'
		]);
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
	/**
	 * Name/tip pairs the fence must ACCEPT, each with its reason, keyed
	 * `file: name-value / tip-value`. The fence cannot tell a deliberate split
	 * from a drift, so the deliberate ones are stated here rather than being
	 * invisible by omission.
	 */
	const DELIBERATE_SPLITS = new Set<string>([
		// WCAG 2.5.3, the documented counter-example: a full name with a
		// deliberately shorter tip, because the close button's label has to name
		// the surface it closes.
		'FindPanel.svelte: Close find and replace / Close',
		// The TipWrap'd disabled control: the inner button takes the plain label,
		// the focusable proxy (which is what a disabled control actually exposes
		// to AT) takes the richer `accessibleLabel`. Same control, two surfaces,
		// two names by design.
		'Toolbar.svelte: accessibleLabel ?? label / label',
		// `BubbleButton`, the chrome both floating surfaces share. `aria-label`
		// and `data-tip` are two PROPS rather than the same expression, so the
		// text-level rule cannot see that they are one value — and they are: the
		// only caller that sets a tip (`TableHandles`) passes `action.label` to
		// both, and the other (`ContextBubble`) sets none, because its `TipWrap`
		// wrapper owns the tip and a second one would render it twice. So this is
		// the convention SATISFIED (one value, written once, in the one component
		// that pairs them) rather than drifted from — the fence simply cannot see
		// through a prop boundary. Refusing to list it would mean re-inlining the
		// two attributes in each caller, which is the duplication this component
		// exists to remove.
		'BubbleButton.svelte: label / dataTip'
	]);

	it('no tag writes one string into aria-label and data-tip twice', () => {
		// TWO rules, because there are two spellings and the first version of this
		// fence only read one of them.
		//
		// Rule 1 (the original): a quoted LITERAL on both, identical, is the drift
		// this fence was written for — `"Row N actions"` written twice with nothing
		// linking them, so renaming one leaves the other describing a control that
		// no longer exists. Two DIFFERENT literals are fine, which is why the
		// counter-example above needs listing rather than the rule banning it.
		//
		// Rule 2 (the half that was missing, and the reason the fence was
		// vacuous): the first version matched `aria-label="([^"]+)"`, which
		// requires a quoted value, and 19 of the module's 23 labels are `{expr}`.
		// So it compared exactly ONE pair — the counter-example, which passed —
		// and every one of the six sites it was written for was invisible.
		// Splitting any of their `{@const}`s back into two derivations, which is
		// the original bug, left the suite green. Rule 2 is the inverse
		// statement: two EXPRESSIONS must be the same expression. That is the
		// convention itself — "one value, never two writes of one string" — and
		// unlike the literal rule it is decidable. A mixed pair is undecidable
		// textually, so it is treated as a split and must be listed above.
		const offenders: string[] = [];
		let compared = 0;
		for (const path of moduleFiles<string>(resolve(process.cwd(), 'src/lib/editor'), '.svelte')) {
			const source = readFileSync(path, 'utf8');
			const base = path.slice(path.lastIndexOf('/') + 1);
			for (const [tag] of source.matchAll(/<(?:button|a)\b[\s\S]*?>/g)) {
				const label = attributeValue(tag, 'aria-label');
				const tip = attributeValue(tag, 'data-tip');
				if (label === undefined || tip === undefined) continue;
				compared++;
				const described = `${base}: ${label.value} / ${tip.value}`;
				if (label.form === 'expr' && tip.form === 'expr') {
					// The convention: ONE expression on both. Same expression is
					// the good case, and it is what the `{@const}` sites all do.
					if (label.value !== tip.value && !DELIBERATE_SPLITS.has(described))
						offenders.push(described);
					continue;
				}
				// Two different LITERALS is the allowed case (WCAG 2.5.3), not a
				// finding. Identical ones are the drift this fence was written for.
				if (label.form === 'literal' && tip.form === 'literal') {
					if (label.value === tip.value) offenders.push(described);
					continue;
				}
				// Mixed: undecidable textually, so treated as a split and stated.
				if (!DELIBERATE_SPLITS.has(described)) offenders.push(described);
			}
		}
		expect(offenders).toEqual([]);
		// Non-vacuity. A fence that compares nothing passes, and this one did for
		// its whole life. Ten today: eight same-expression pairs, the two
		// deliberate splits above. It can only go UP, since sharing a name is the
		// convention rather than a deviation from it.
		expect(compared).toBeGreaterThanOrEqual(10);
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
		//
		// `.svelte` AND `.ts`, because the module does not only write markup:
		// `code-block-highlight.ts` builds a whole floating surface by
		// assignment (`className = 'code-lang-menu'`, `'code-lang-opt'`, …) and
		// `slash-command.svelte.ts` names `sc-portal` the same way. Those
		// eleven names were invisible here — running this extractor over every
		// `.ts` in the module used to return an empty set — so a rename on
		// either side of one of those assignments broke the styling with the
		// suite green.
		const offenders: string[] = [];
		let found = 0;
		for (const ext of ['.svelte', '.ts'] as const) {
			for (const path of moduleFiles<string>(resolve(process.cwd(), 'src/lib/editor'), ext)) {
				const source = readFileSync(path, 'utf8');
				const base = path.slice(path.lastIndexOf('/') + 1);
				// Scoped Svelte styles compile to `.token.svelte-hash`, so a class
				// styled in a component's own <style> never appears in the module
				// stylesheets. Those are self-contained by construction — the
				// component ships its rule with it — and the slash popup is the
				// only component with one.
				if (base === 'SlashCommandList.svelte') continue;
				for (const token of assignedClasses(source, ext)) {
					if (!definesClass(token)) offenders.push(`${base}: .${token}`);
					found++;
					if (!ALL_STYLESHEETS.includes(`.${token}`)) offenders.push(`${base}: .${token}`);
				}
			}
		}
		expect(offenders).toEqual([]);
		// Non-vacuity across BOTH halves: a `class` attribute in markup and a
		// `className`/`classList` assignment in a `.ts` file.
		expect(found).toBeGreaterThan(100);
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

describe('no form field re-spells the no-autocorrect block', () => {
	// `PLAIN_TEXT_INPUT_ATTRS` / `PROSE_INPUT_ATTRS` (constants.ts) replaced
	// four byte-identical four-attribute copies plus a near-copy nobody had
	// written a reason for. The drift is invisible in the way this file's other
	// fences exist to catch: a narrower or wider set still compiles, still
	// renders, and passes every behavioural test. The one that mattered in
	// practice was `autocapitalize` — a phone keyboard capitalising the first
	// character of a URL, so the link form silently produced `Https://…`.
	it('finds an <input> that hand-writes any of the four attributes', () => {
		const offenders: string[] = [];
		let spread = 0;
		// `moduleFiles` + `process.cwd()`, the same walker the other three
		// fences in this file use — NOT `__dirname`, which is not defined the
		// way this file's other fences assume under vitest's transform.
		for (const path of moduleFiles<string>(resolve(process.cwd(), 'src/lib/editor'), '.svelte')) {
			const name = path.slice(path.lastIndexOf('/') + 1);
			const src = readFileSync(path, 'utf8')
				.replace(/<!--[\s\S]*?-->/g, '')
				.replace(/\/\*[\s\S]*?\*\//g, '')
				.replace(/^[^\S\n]*\/\/.*$/gm, '');
			for (const m of src.matchAll(/<input\b[\s\S]*?\/>/g)) {
				const tag = m[0];
				// Count the spread form for the non-vacuity assert BELOW, but do
				// NOT skip the attribute check: a tag that spreads the block AND
				// hand-writes one attribute is the exact drift this fence is
				// for, and an early `continue` here made it pass silently.
				if (/\{\.\.\.(?:PLAIN_TEXT|PROSE)_INPUT_ATTRS\}/.test(tag)) spread++;
				for (const attr of ['autocomplete', 'autocapitalize', 'autocorrect', 'spellcheck']) {
					if (new RegExp(`\\b${attr}=`).test(tag)) {
						offenders.push(`${name}: a hand-written ${attr}=`);
					}
				}
			}
		}
		expect(offenders).toEqual([]);
		// Non-vacuity: the fence has to be seeing the spread form, or a
		// narrowing of the `<input` match would pass silently.
		expect(spread).toBeGreaterThanOrEqual(5);
	});

	it('the two blocks differ only in spellcheck, and the prose one keeps autocorrect', () => {
		// `ImageForm`'s alt text is the only prose field: a red squiggle under a
		// sentence is noise, but an alt-text AUTOCORRECTION is still wrong — so
		// the variant re-declares `spellcheck` over the plain block rather than
		// being a second full spelling that can drift on any of the other three.
		expect(PROSE_INPUT_ATTRS.spellcheck).toBe('true');
		expect(PLAIN_TEXT_INPUT_ATTRS.spellcheck).toBe('false');
		for (const key of ['autocomplete', 'autocapitalize', 'autocorrect'] as const) {
			expect(PROSE_INPUT_ATTRS[key]).toBe(PLAIN_TEXT_INPUT_ATTRS[key]);
		}
	});
});

describe("a trigger's aria-haspopup is the role its panel renders", () => {
	it('no MENU trigger derives its popup kind from a name list', () => {
		// `Toolbar`'s command-list trigger and `MenuPanel` were two functions in
		// two files answering one question — "what kind of popup is this" — from
		// two different inputs. The trigger used a NAME list
		// (`name !== 'blockType' && name !== 'align'`) because it had no access
		// to the items; the panel used its DATA
		// (`items.length === 0 ? 'dialog' : 'menu'`).
		//
		// They agreed only while both catalogs are non-empty constants, so the
		// drift had no reachable instance and no test could see it. A host that
		// filtered a catalog to nothing would get a trigger promising
		// `aria-haspopup="menu"` over a `role="dialog"` — the same
		// silently-labelled popup the empty state was fixed for. Both sides now
		// read `menuPanelHasPopup` / `menuPanelRole`.
		//
		// The fence is deliberately narrow, and the narrowness IS the rule. A
		// LITERAL `aria-haspopup` is fine and is not what this bans: three exist
		// and each is statically true — `ContextBubble`'s ctx-palette triggers
		// (always a `PalettePanel`, so always a dialog) and the code-language
		// trigger's `listbox`. What cannot be statically true is a value
		// COMPUTED in the markup, because a computed value is a second source of
		// truth for a fact the panel derives from its own data. So the offence
		// is the computation, and `menuPanelHasPopup(...)` is the one permitted
		// form of it.
		const offenders: string[] = [];
		const seen = new Set<string>();
		for (const path of moduleFiles<string>(resolve(process.cwd(), 'src/lib/editor'), '.svelte')) {
			// Comments stripped in place, so line numbers stay true and a
			// comment naming the banned pattern is not an offence.
			const lines = readFileSync(path, 'utf8')
				.replace(/\/\*[\s\S]*?\*\//g, (b) => b.replace(/[^\n]/g, ' '))
				.split('\n');
			lines.forEach((code, i) => {
				const line = code.replace(/^\s*\/\/.*$/, '');
				if (!line.includes('aria-haspopup')) return;
				const value = line.match(/aria-haspopup=(?:"([^"]*)"|\{([^}]*)\})/);
				if (!value) return;
				const expr = value[2];
				// A literal cannot disagree with itself. Only an expression can.
				if (expr === undefined) return;
				// The one other permitted form, and it is a PARAMETER rather than a
				// second decision: `Toolbar`'s shared `toolDropdown` snippet takes
				// `haspopup` as an argument, so each caller states the role of the
				// panel it opens and the snippet cannot infer one from its own name.
				// That is what makes it safe where the name list was not — the value
				// arrives from the caller that also renders the panel.
				if (/^(haspopup|menuPanelHasPopup\(.+\))$/.test(expr.trim())) {
					seen.add(path);
					return;
				}
				offenders.push(
					`${path.slice(path.lastIndexOf('/') + 1)}:${i + 1}  aria-haspopup={${expr}}`
				);
			});
		}
		expect(offenders).toEqual([]);
		// Non-vacuity: the extractor has to actually be seeing the shared call,
		// or a narrowing of the `aria-haspopup` match would pass silently.
		expect(seen.size, 'no aria-haspopup is derived from menuPanelHasPopup').toBeGreaterThan(0);
	});
});
