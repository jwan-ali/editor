/**
 * @vitest-environment jsdom
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
	applyLink,
	isFetchableImageUrl,
	isHttpOrRootRelativeUrl,
	isSafeHref,
	markdownAlt,
	markdownLinkText,
	normalizeUrl,
	openInNewTab,
	safeHrefOrNull
} from './link-url';
import { isAllowedUri } from '@tiptap/extension-link';

describe('normalizeUrl', () => {
	it('leaves absolute http/https URLs untouched', () => {
		expect(normalizeUrl('https://example.com')).toBe('https://example.com');
		expect(normalizeUrl('http://example.com/x?y=1#z')).toBe('http://example.com/x?y=1#z');
	});

	it('leaves other known schemes untouched', () => {
		expect(normalizeUrl('mailto:a@b.com')).toBe('mailto:a@b.com');
		expect(normalizeUrl('tel:+123456')).toBe('tel:+123456');
		expect(normalizeUrl('ftp://files.example.com')).toBe('ftp://files.example.com');
		expect(normalizeUrl('file:///C:/doc.pdf')).toBe('file:///C:/doc.pdf');
	});

	it('prepends https:// to bare domains', () => {
		expect(normalizeUrl('weblars.com')).toBe('https://weblars.com');
		expect(normalizeUrl('www.weblars.com/kb/page')).toBe('https://www.weblars.com/kb/page');
		expect(normalizeUrl('example.co.uk/about#team')).toBe('https://example.co.uk/about#team');
	});

	it('prepends mailto: to email shapes', () => {
		expect(normalizeUrl('info@weblars.com')).toBe('mailto:info@weblars.com');
	});

	it('prepends mailto: to dotless hosts (user@localhost)', () => {
		expect(normalizeUrl('user@localhost')).toBe('mailto:user@localhost');
		expect(normalizeUrl('user@intranet')).toBe('mailto:user@intranet');
		expect(isSafeHref(normalizeUrl('user@localhost'))).toBe(true);
	});

	// ReDoS guards. `normalizeUrl` runs on every keystroke of the link form's
	// URL field and once per link token of an imported markdown document, so
	// both shape heuristics must stay linear: a mailto pattern that allows
	// ~2^k decompositions of a k-dot run takes 4.5s at 61 chars, and a
	// bare-domain pattern that backtracks quadratically is no better. The assertions are a wall-clock budget
	// rather than an exact time so they are not flaky on a loaded CI box — the
	// old code blew past this by five orders of magnitude.
	describe('pathological inputs stay fast', () => {
		it('a long dotted mailto shape does not backtrack exponentially', () => {
			const attack = `a@a${'.a'.repeat(400)}`;
			const started = performance.now();
			const out = normalizeUrl(attack);
			const elapsed = performance.now() - started;
			expect(out).toBe(`mailto:${attack}`);
			expect(elapsed).toBeLessThan(250);
		});

		it('a long dotted non-mailto shape does not backtrack either', () => {
			// The `/x` tail puts this past the mailto pattern, so the OLD
			// spelling explored every decomposition before failing. It must now
			// be rejected linearly — and rejected, not normalized to a mailto.
			const attack = `a@a${'.a'.repeat(400)}/x`;
			const started = performance.now();
			const out = normalizeUrl(attack);
			const elapsed = performance.now() - started;
			expect(out).not.toMatch(/^mailto:/);
			expect(elapsed).toBeLessThan(250);
		});

		it('a long dotted bare-domain shape does not backtrack quadratically', () => {
			const attack = `${'a'.repeat(60)}${'.'.repeat(4000)}`;
			const started = performance.now();
			const out = normalizeUrl(attack);
			const elapsed = performance.now() - started;
			// Past MAX_SHAPE_TEST_LENGTH the heuristic is skipped, so the value
			// comes back verbatim rather than gaining an https:// prefix.
			expect(out).toBe(attack);
			expect(elapsed).toBeLessThan(250);
		});

		it('still accepts a real multi-label host of realistic length', () => {
			expect(normalizeUrl('info@mail.corp.weblars.co.uk')).toBe(
				'mailto:info@mail.corp.weblars.co.uk'
			);
			expect(normalizeUrl('a.b.c.d.example.com/deep/path?q=1#f')).toBe(
				'https://a.b.c.d.example.com/deep/path?q=1#f'
			);
		});

		// TWO magnitudes, because a single sample point cannot see growth. This
		// block's whole defect was a 250ms budget measured at 400 dots (4ms)
		// sitting next to a claim of "three orders of magnitude under budget"
		// while 64,000 dots took 14 SECONDS — 56x over. Deleting the length gate
		// at the mailto call site leaves both of these green, so the fence has to
		// read the shape of the curve, not one coordinate on it.
		it('stays under budget across two magnitudes of dot count, not one', () => {
			for (const dots of [400, 12_800]) {
				// The `/x` tail is the FAILING shape: it is what forces the engine
				// to explore every decomposition rather than accept on the first.
				const attack = `a@a${'.a'.repeat(dots)}/x`;
				const started = performance.now();
				const out = normalizeUrl(attack);
				const elapsed = performance.now() - started;
				expect(out, `${dots} dots`).not.toMatch(/^mailto:/);
				expect(elapsed, `${dots} dots took ${elapsed.toFixed(1)}ms`).toBeLessThan(250);
			}
		});

		it('skips the mailto heuristic past its ceiling rather than running it', () => {
			// The observable consequence of the gate, so the mutation that removes
			// the gate fails HERE and not only in a wall-clock number: a
			// mailto-shaped value long enough to be skipped comes back verbatim
			// instead of gaining the `mailto:` prefix, exactly as the bare-domain
			// branch already documented for its own ceiling.
			const attack = `a@a${'.a'.repeat(2000)}`; // > MAX_SHAPE_TEST_LENGTH
			expect(attack.length).toBeGreaterThan(2048);
			expect(normalizeUrl(attack)).toBe(attack);
			// And one comfortably under the ceiling still gets the prefix, so this
			// cannot be satisfied by dropping the branch altogether.
			const short = `a@a${'.a'.repeat(200)}`;
			expect(normalizeUrl(short)).toBe(`mailto:${short}`);
		});
	});

	it('prepends http:// to schemeless loopback shapes', () => {
		expect(normalizeUrl('localhost:3000/kb/page')).toBe('http://localhost:3000/kb/page');
		expect(normalizeUrl('127.0.0.1:4000')).toBe('http://127.0.0.1:4000');
		expect(normalizeUrl('[::1]:4000/x')).toBe('http://[::1]:4000/x');
		// Bare loopback normalizes too (a verbatim "localhost" href would
		// resolve as a relative path, not the dev server).
		expect(normalizeUrl('localhost')).toBe('http://localhost');
		expect(isSafeHref(normalizeUrl('localhost:3000/kb/page'))).toBe(true);
	});

	it('keeps site-relative paths and anchors intact', () => {
		expect(normalizeUrl('/kb/page')).toBe('/kb/page');
		expect(normalizeUrl('../up/page')).toBe('../up/page');
		expect(normalizeUrl('./sibling')).toBe('./sibling');
		expect(normalizeUrl('#section')).toBe('#section');
	});

	it('trims whitespace and treats empty as remove', () => {
		expect(normalizeUrl('  https://example.com  ')).toBe('https://example.com');
		expect(normalizeUrl('')).toBe('');
		expect(normalizeUrl('   ')).toBe('');
		expect(normalizeUrl(null)).toBe('');
	});

	it('passes through single words that are not domains (intranet paths etc.)', () => {
		expect(normalizeUrl('intranet')).toBe('intranet');
	});

	it('preserves internal spaces in relative output (browser encodes on click)', () => {
		// The scheme TEST strips whitespace everywhere (so `java\tscript:`
		// cannot hide), but the RETURNED relative value keeps its spaces —
		// `my notes/page` is a filename, not an obfuscated scheme.
		expect(normalizeUrl('my notes/page')).toBe('my notes/page');
		expect(isSafeHref('my notes/page')).toBe(true);
	});

	it('rejects custom-host ports both ways (unknown scheme — use http:// explicitly)', () => {
		// normalizeUrl leaves it verbatim (no dot, not loopback)…
		expect(normalizeUrl('intranet:3000')).toBe('intranet:3000');
		// …and isSafeHref rejects the unknown scheme, so applyLink removes
		// instead of inserting an `href="intranet:…"`.
		expect(isSafeHref('intranet:3000')).toBe(false);
		expect(isSafeHref(normalizeUrl('intranet:3000'))).toBe(false);
		expect(normalizeUrl('http://intranet:3000/x')).toBe('http://intranet:3000/x');
		expect(isSafeHref('http://intranet:3000/x')).toBe(true);
	});

	it('leaves bare filenames verbatim instead of prefixing https', () => {
		expect(normalizeUrl('notes.md')).toBe('notes.md');
		expect(normalizeUrl('report.pdf')).toBe('report.pdf');
		expect(normalizeUrl('photo.JPG')).toBe('photo.JPG');
		// Domains (and domains with paths) still get https.
		expect(normalizeUrl('weblars.com')).toBe('https://weblars.com');
		expect(normalizeUrl('example.com/about')).toBe('https://example.com/about');
	});

	it('strips C0/whitespace before the scheme test (parity with isSafeHref)', () => {
		// Interior obfuscation must not dodge the scheme branch into a bogus
		// https:// host or a verbatim return.
		expect(normalizeUrl('https:\t//example.com')).toBe('https://example.com');
		expect(normalizeUrl('java\tscript:alert(1)')).toBe('java\tscript:alert(1)');
		expect(isSafeHref(normalizeUrl('java\tscript:alert(1)'))).toBe(false);
		// Control-only input is empty, not a link.
		expect(normalizeUrl('\x00')).toBe('');
	});
});

describe('openInNewTab', () => {
	it('clicks an attached anchor and cleans it up; empty urls are no-ops', () => {
		let connectedAtClick: boolean | null = null;
		const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
			this: HTMLAnchorElement
		) {
			connectedAtClick = this.isConnected;
		});
		try {
			openInNewTab('https://example.com/x');
			expect(click).toHaveBeenCalledTimes(1);
			expect(connectedAtClick).toBe(true);
			expect(document.body.querySelector('a')).toBe(null);
			openInNewTab('');
			openInNewTab(null);
			openInNewTab(undefined);
			expect(click).toHaveBeenCalledTimes(1);
		} finally {
			click.mockRestore();
		}
	});

	it('refuses javascript:/data:/vbscript:/blob: URLs (DOM-XSS sink)', () => {
		const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
		try {
			for (const bad of [
				'javascript:alert(1)',
				'  javascript:alert(1)',
				'JAVASCRIPT:alert(1)',
				'\x01javascript:alert(1)',
				'data:text/html,<script>alert(1)</script>',
				'vbscript:msgbox(1)',
				'blob:https://example.com/x'
			]) {
				openInNewTab(bad);
			}
			expect(click).not.toHaveBeenCalled();
		} finally {
			click.mockRestore();
		}
	});

	it('mounts the transient anchor under an explicit container (shadow-root seam)', () => {
		const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
		try {
			const mount = document.createElement('div');
			document.body.append(mount);
			openInNewTab('https://example.com/x', mount);
			expect(click).toHaveBeenCalledTimes(1);
			expect(mount.querySelector('a')).toBe(null); // cleaned up after click
			mount.remove();
		} finally {
			click.mockRestore();
		}
	});

	it('no-ops instead of throwing when there is no mount target (null body)', () => {
		const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
		const body = document.body;
		// Simulate head-phase SSR/hydration with a null body.
		Object.defineProperty(document, 'body', { value: null, configurable: true });
		try {
			expect(() => openInNewTab('https://example.com/x')).not.toThrow();
			expect(click).not.toHaveBeenCalled();
		} finally {
			Object.defineProperty(document, 'body', { value: body, configurable: true });
			click.mockRestore();
		}
	});
});

describe('isSafeHref', () => {
	it('allows allowlisted schemes, anchors, relative paths and bare domains', () => {
		for (const ok of [
			'https://example.com',
			'mailto:a@b.com',
			'#section',
			'/kb/page',
			'./sibling',
			'../up',
			'file:///C:/doc.pdf',
			'example.com',
			'intranet',
			'localhost',
			'localhost:3000',
			'localhost:3000/kb/page',
			'127.0.0.1',
			'127.0.0.1:4000/kb/page',
			'[::1]:3000/kb'
		]) {
			expect(isSafeHref(ok)).toBe(true);
		}
	});

	it('still rejects unknown schemes (the loopback widening is not a blanket pass)', () => {
		for (const bad of ['evil:payload', 'foo:bar']) {
			expect(isSafeHref(bad)).toBe(false);
		}
		// Scheme-less IPs have no executable scheme — the browser resolves
		// them relative to the page, so they stay in the relative bucket.
		expect(isSafeHref('192.168.1.10')).toBe(true);
	});

	it('rejects executable schemes case-insensitively and with C0 prefixes', () => {
		for (const bad of [
			'javascript:alert(1)',
			'JAVASCRIPT:alert(1)',
			'\x01javascript:alert(1)',
			'data:text/html,x',
			'vbscript:x',
			'blob:x',
			'evil:payload'
		]) {
			expect(isSafeHref(bad)).toBe(false);
		}
		expect(isSafeHref('')).toBe(false);
		expect(isSafeHref(null)).toBe(false);
	});

	it('classifies backslash and whitespace-obfuscated relatives as the parser does', () => {
		// The prefix branches test the parser view (C0/DEL/space removed,
		// `\` folded to `/`), so these are recognized as what they really are
		// rather than as innocent root-relative paths. A single leading
		// backslash is just a separator (`\evil.com/x` → `/evil.com/x`, still
		// same-origin); TWO of them are an authority marker and go off-origin.
		const oneBackslash = String.raw`\evil.com/x`;
		const twoBackslashes = String.raw`\\evil.com/x`;
		for (const relative of [
			'/kb/page',
			'/kb/my page',
			'/\n//evil.com/x',
			oneBackslash,
			twoBackslashes,
			String.raw`/\/evil.com/x`
		]) {
			expect(isSafeHref(relative)).toBe(true);
		}
		// …but the off-origin ones are not, which is the distinction
		// `isHttpOrRootRelativeUrl` exists to make.
		expect(isHttpOrRootRelativeUrl('/kb/page')).toBe(true);
		expect(isHttpOrRootRelativeUrl('/kb/my page')).toBe(true);
		expect(isHttpOrRootRelativeUrl(oneBackslash)).toBe(true);
		expect(isHttpOrRootRelativeUrl('//evil.com/x')).toBe(false);
		expect(isHttpOrRootRelativeUrl(String.raw`/\/evil.com/x`)).toBe(false);
		expect(isHttpOrRootRelativeUrl('/\n//evil.com/x')).toBe(false);
		expect(isHttpOrRootRelativeUrl(twoBackslashes)).toBe(false);
		expect(isHttpOrRootRelativeUrl('https://cdn.example.com/a.png')).toBe(true);
	});

	it('never lets a backslash smuggle a scheme past the gate', () => {
		// A `\` can never *start* a scheme, so this is relative, not
		// executable — and it stays root-relative (`/javascript:alert(1)`).
		expect(isSafeHref(String.raw`\javascript:alert(1)`)).toBe(true);
		expect(isSafeHref(String.raw`\\javascript:alert(1)`)).toBe(true);
		expect(isHttpOrRootRelativeUrl(String.raw`\javascript:alert(1)`)).toBe(true);
		// `normalizeUrl` returns the two-backslash form verbatim (it IS
		// protocol-relative) rather than letting the bare-domain branch
		// prepend `https://` and produce a value that displays as a path but
		// navigates off-origin.
		const offOrigin = String.raw`\\evil.com/x`;
		expect(normalizeUrl(offOrigin)).toBe(offOrigin);
		expect(new URL(normalizeUrl(offOrigin), 'https://host.example/kb/x').host).toBe('evil.com');
	});
});

describe('isHttpOrRootRelativeUrl', () => {
	it('accepts absolute http(s) and root-relative shapes only', () => {
		for (const ok of [
			'https://example.com/a.png',
			'http://example.com/a.png',
			'/uploads/a.png',
			'./a.png',
			'../a.png'
		]) {
			expect(isHttpOrRootRelativeUrl(ok)).toBe(true);
		}
		for (const bad of [
			'//evil.com/a.png',
			'javascript:alert(1)',
			'data:image/png;base64,AAA',
			'',
			null
		]) {
			expect(isHttpOrRootRelativeUrl(bad)).toBe(false);
		}
	});
});

describe('isSafeHref / normalizeUrl agreement', () => {
	// The two must agree on values that `String.prototype.trim()` strips
	// but the C0/DEL parser view does not: `isSafeHref('\uFEFF')` is true while
	// `normalizeUrl('\uFEFF')` was '', so a value could clear the gate and still
	// normalize to an empty destination (which is how the image renderer ended
	// up emitting `![](<>)`). `isSafeHref` now rejects what trims away.
	for (const blank of ['\u00A0', '\u3000', '\uFEFF', '\u202F', ' \t ']) {
		it(`rejects a whitespace-only value (${JSON.stringify(blank)})`, () => {
			expect(isSafeHref(blank)).toBe(false);
			expect(normalizeUrl(blank)).toBe('');
			expect(safeHrefOrNull(blank)).toBe(null);
		});
	}
});

describe('safeHrefOrNull', () => {
	it('rejects an unallowlisted protocol', () => {
		expect(safeHrefOrNull('javascript:alert(1)')).toBe(null);
		expect(safeHrefOrNull('data:text/html,<script>')).toBe(null);
	});
	it('normalizes what it accepts', () => {
		expect(safeHrefOrNull('example.com/x')).toBe('https://example.com/x');
		expect(safeHrefOrNull('user@host.com')).toBe('mailto:user@host.com');
		expect(safeHrefOrNull('https://example.com/x')).toBe('https://example.com/x');
		// Internal spaces survive in a returned relative value (the browser
		// encodes on click) — the gate must not strip them.
		expect(safeHrefOrNull('my notes/page')).toBe('my notes/page');
	});
	it('rejects non-string input instead of coercing it', () => {
		// The regression: `safeHrefOrNull` took `unknown` and ran
		// `String(raw ?? '')` in front of the gate, so a non-string became a
		// DESTINATION. It could never be an executable one (the scheme gate still
		// runs, on the coerced string), so this was never a security hole — it was
		// wrong destinations plus a compile hole, because the `unknown` parameter
		// let `extensions.ts:109` pass `node.attrs?.src` (typed `any` by tiptap)
		// with no error. Concretely `safeHrefOrNull({a:1})` returned
		// `'[object Object]'`, which the image renderer wrote into
		// `markdownDestination(src)` as `![alt](<%5Bobject%20Object%5D>)`.
		//
		// `undefined`/`null` are `null` for the same reason they always were, and
		// the object whose `toString` is `javascript:` is still refused — now
		// because it is not a string, which is a stronger reason than the gate
		// declining its coercion.
		expect(safeHrefOrNull(undefined)).toBe(null);
		expect(safeHrefOrNull(null)).toBe(null);
		expect(safeHrefOrNull(42)).toBe(null);
		expect(safeHrefOrNull({})).toBe(null);
		expect(safeHrefOrNull({ toString: () => 'javascript:alert(1)' })).toBe(null);
		expect(safeHrefOrNull(['https://example.com'])).toBe(null);
		// And the positive control: a string is unaffected.
		expect(safeHrefOrNull('https://example.com')).toBe('https://example.com');
	});
});

describe('applyLink', () => {
	// Minimal chain stub: records the command sequence + payloads so the
	// collapsed-vs-range branching is pinned without loading tiptap.
	function mockEditor(opts: {
		empty: boolean;
		selectedText?: string;
		inLink?: boolean;
		linkRange?: { from: number; to: number };
		runResult?: boolean;
	}) {
		const calls: string[] = [];
		const seen: { setLink?: unknown; insert?: unknown; insertAt?: unknown[] } = {};
		let selection = opts.empty ? { from: 2, to: 2, empty: true } : { from: 0, to: 5, empty: false };
		const editor = {
			state: {
				get selection() {
					return selection;
				},
				set selection(v: { from: number; to: number; empty: boolean }) {
					selection = v;
				},
				doc: { textBetween: () => opts.selectedText ?? '' }
			},
			isActive: () => !!opts.inLink,
			chain: () => {
				const api: Record<string, (...args: never[]) => unknown> = {};
				api.focus = () => {
					calls.push('focus');
					return api;
				};
				api.extendMarkRange = () => {
					calls.push('extend');
					// Simulate ProseMirror expanding a collapsed link caret to
					// the whole link range.
					if (selection.empty && opts.inLink && opts.linkRange) {
						selection = { ...opts.linkRange, empty: false };
					}
					return api;
				};
				api.setLink = (...args: never[]) => {
					calls.push('setLink');
					seen.setLink = args[0];
					return api;
				};
				api.unsetLink = () => {
					calls.push('unset');
					return api;
				};
				api.insertContent = (...args: never[]) => {
					calls.push('insert');
					seen.insert = args[0];
					return api;
				};
				api.insertContentAt = (...args: never[]) => {
					calls.push('insertAt');
					seen.insertAt = args;
					return api;
				};
				api.run = () => opts.runResult ?? true;
				return api;
			}
		};
		return { editor: editor as never, calls, seen };
	}

	it('inserts a new linked node on a collapsed caret (never a stored mark)', () => {
		const { editor, calls, seen } = mockEditor({ empty: true });
		expect(applyLink(editor, 'https://example.com', 'Docs')).toBe('applied');
		expect(calls).toContain('insert');
		expect(calls).not.toContain('setLink');
		expect(seen.insert).toMatchObject({ text: 'Docs' });
		expect((seen.insert as { marks: { attrs: { href: string } }[] }).marks[0].attrs.href).toBe(
			'https://example.com'
		);
	});

	it('falls back to the URL as text when the label is empty on insert', () => {
		const { editor, seen } = mockEditor({ empty: true });
		applyLink(editor, 'https://example.com', '   ');
		expect(seen.insert).toMatchObject({ text: 'https://example.com' });
	});

	it('links a range in place when the text is unchanged', () => {
		const { editor, calls, seen } = mockEditor({ empty: false, selectedText: 'Docs' });
		applyLink(editor, 'https://example.com', 'Docs');
		expect(calls).toContain('setLink');
		expect(calls).not.toContain('insert');
		expect(seen.setLink).toMatchObject({ href: 'https://example.com' });
	});

	it('replaces a range when the display text was edited', () => {
		const { editor, calls, seen } = mockEditor({ empty: false, selectedText: 'Docs' });
		applyLink(editor, 'https://example.com', 'Guide');
		expect(calls).toContain('insertAt');
		expect(calls).not.toContain('setLink');
		expect(seen.insertAt?.[1]).toMatchObject({ text: 'Guide' });
	});

	it('treats whitespace-only differences as unchanged (no replace churn)', () => {
		// textBetween joins block gaps with spaces while the dialog holds the
		// raw newlines — an exact compare mis-detected an untouched
		// multi-line selection as edited and replaced the range.
		const { editor, calls } = mockEditor({ empty: false, selectedText: 'Docs Guide' });
		applyLink(editor, 'https://example.com', 'Docs\nGuide');
		expect(calls).toContain('setLink');
		expect(calls).not.toContain('insertAt');
	});

	it('replaces the whole link when a collapsed link caret edits the text', () => {
		const { editor, calls } = mockEditor({
			empty: true,
			inLink: true,
			linkRange: { from: 0, to: 4 }
		});
		applyLink(editor, 'https://example.com', 'Guide');
		expect(calls).toContain('extend');
		expect(calls).toContain('insertAt');
	});

	it('empty URL removes the link', () => {
		const { editor, calls } = mockEditor({ empty: false, selectedText: 'Docs' });
		expect(applyLink(editor, '', 'Docs')).toBe('removed');
		expect(calls).toContain('unset');
	});

	it('returns failed when the editor command rejects the change', () => {
		const { editor } = mockEditor({ empty: false, selectedText: 'Docs', runResult: false });
		expect(applyLink(editor, 'https://example.com', 'Docs')).toBe('failed');
	});
});

/**
 * A bare filename with an interior space must survive normalization.
 *
 * `parserView` strips every `\x00-\x20`, and the FILE-LIKE branch returned
 * `view` — so `normalizeUrl('my notes.md')` came back as `'mynotes.md'`. Through
 * `safeHrefOrNull` that corrupted path is what got stored in the document, which
 * makes this a data-loss bug rather than a display one.
 *
 * It was invisible because the two halves were fenced separately:
 * `my notes/page` takes the `isRelativeRef` branch (it starts with `.`), and
 * `notes.md` has no space to lose. Only the conjunction was untested.
 */
describe('a spaced filename is left verbatim, not space-stripped', () => {
	it('keeps the interior space in normalizeUrl', () => {
		expect(normalizeUrl('my notes.md')).toBe('my notes.md');
		expect(normalizeUrl('report final.pdf')).toBe('report final.pdf');
		expect(normalizeUrl('a b.json')).toBe('a b.json');
	});

	it('keeps it through safeHrefOrNull, which is what gets stored', () => {
		// The half with the consequence: this is the value a pasted or imported
		// link is written as.
		expect(safeHrefOrNull('my notes.md')).toBe('my notes.md');
	});

	it('still refuses an unsafe spaced value', () => {
		// Non-vacuity for the fix: returning `value` must not open the door the
		// stripped `view` was closed against. A space cannot START a scheme, so
		// these were already relative before and stay relative.
		expect(isSafeHref('my notes.md')).toBe(true);
		expect(normalizeUrl('java\tscript:alert(1) notes.md')).not.toMatch(/^javascript:/i);
	});

	it('the unspaced filename and the relative path are unchanged', () => {
		// Two neighbouring cases that must not move, so the fix is shown to be narrow.
		expect(normalizeUrl('notes.md')).toBe('notes.md');
		expect(normalizeUrl('my notes/page')).toBe('my notes/page');
		expect(normalizeUrl('example.com/a b')).toBe('https://example.com/ab');
	});
});

/**
 * The two bracketed markdown positions are ONE escaper, and the alias is the
 * thing that says so.
 *
 * `markdownAlt` (image alt, `extensions.ts`) and `markdownLinkText` (link text,
 * `safe-link.ts`) shipped byte-identical bodies under two names, defended by a
 * comment claiming the split made "a change to one" unable to "silently change
 * the other". It does the opposite: two copies of an answer are two answers, and
 * the drift lands in the one half with a security consequence — the link-text
 * copy is what stops a code-marked link label from re-parsing as a link.
 *
 * Both names are kept (each call site reads as the position it writes to), so
 * identity is the assertion: if a body is ever pasted back under one of them,
 * these stop being the same function and this fails on the spot rather than on a
 * markdown round-trip nobody ran.
 */
describe('markdownAlt and markdownLinkText are one escaper under two names', () => {
	it('are the same function, not two copies', () => {
		expect(markdownLinkText).toBe(markdownAlt);
		// …and the source has no second body to drift: ONE `escapeMarkdownBracketed`
		// definition, and no exported wrapper spelling its own chain of replaces.
		const src = readFileSync(join(import.meta.dirname, 'link-url.ts'), 'utf8');
		expect([...src.matchAll(/function escapeMarkdownBracketed/g)]).toHaveLength(1);
	});

	it('escape the bracketed positions identically', () => {
		// The cases the escaping exists for, in both names: a `]` that would close
		// the position, a `[` that would open a label, a backslash that would
		// escape the escape, and a line end that several markdown readers treat as
		// a break.
		for (const raw of ['a]b', 'a[b', 'a\\]b', '](javascript:alert(1))', 'a\nb', 'a\r\nb', '']) {
			expect(markdownLinkText(raw), raw).toBe(markdownAlt(raw));
		}
		expect(markdownAlt('a]b')).toBe('a\\]b');
		expect(markdownAlt('a[b')).toBe('a\\[b');
		expect(markdownAlt('a\\b')).toBe('a\\\\b');
		// Interior spaces survive; only the LINE-END set collapses.
		expect(markdownAlt('a b')).toBe('a b');
		expect(markdownAlt('a\nb')).toBe('a b');
	});
});

/**
 * An `<img>` may not carry a same-page anchor.
 *
 * `#anchor` is the right href for a jump link and the wrong `src` for an image:
 * `<img src="#x">` resolves against the document URL exactly as `<img src="">`
 * does, so the browser fetches the current page and tries to decode it as an image.
 * `extensions.ts` states that rule for the empty case; a fragment is the same
 * request spelled differently.
 *
 * Both image gates route through `isFetchableImageUrl`, and the LINK gate keeps the
 * `#` — so this is the pair that pins the split rather than one side of it.
 */
describe('isFetchableImageUrl', () => {
	it('accepts the relative shapes that resolve same-origin', () => {
		for (const src of ['/uploads/a.png', './icon.png', '../icon.png', 'https://cdn/x.png']) {
			expect(isFetchableImageUrl(src), src).toBe(true);
		}
	});

	it('rejects a same-page anchor', () => {
		expect(isFetchableImageUrl('#x')).toBe(false);
		expect(isFetchableImageUrl('#')).toBe(false);
		// …after the parser view, so the padded and control-character spellings the
		// rest of this module works on are covered too.
		expect(isFetchableImageUrl('  #x  ')).toBe(false);
		expect(isFetchableImageUrl('#\tjavascript:alert(1)')).toBe(false);
	});

	it('still rejects the shapes the link gate also rejects', () => {
		for (const src of ['javascript:alert(1)', '//evil.example/x', 'data:image/png;base64,AA']) {
			expect(isFetchableImageUrl(src), src).toBe(false);
		}
	});

	it('leaves the LINK gate with its anchor allowance', () => {
		// The negative half, and the reason this is a separate predicate rather than
		// a tightening of the shared prefix list: `#id` is correct for a jump link.
		expect(isSafeHref('#section')).toBe(true);
	});
});

/**
 * The STORE gate must never be narrower than the RENDER gate.
 *
 * `isSafeHref` decides what may be persisted into the document;
 * `@tiptap/extension-link`'s `UNICODE_WHITESPACE_PATTERN` decides what reaches the
 * attribute at render. Two answers to "is this URL safe" is a real defect even
 * when nothing executes today, because today's safety rests on ProseMirror's
 * `setAttribute` and `generateHTML`'s `&`-escaping rather than on this module.
 *
 * The concrete gap was U+200B: `javascript\u200B:alert(1)` fails this module's
 * `^[a-z][a-z0-9+.-]*:` scheme test, so it read as "scheme-less, therefore a
 * relative path" and was ACCEPTED, while `SafeLink.isAllowedUri` (which strips
 * U+200B) rejected the identical string.
 */
describe('every code point tiptap strips is stripped here too', () => {
	// Read from the installed package rather than transcribed, so a tiptap bump that
	// widens the set is caught by this test instead of by a reader. Both build
	// outputs are tried because the class is INTERNAL — it cannot be imported, only
	// read — and only one of the two carries the named declaration verbatim. The
	// search starts at the resolved entry (already inside `dist/`, because the
	// package's `exports` map rejects a deeper subpath specifier).
	const distDir = dirname(require.resolve('@tiptap/extension-link'));
	const tiptapClass = ['index.js', 'index.cjs']
		.map((file) => {
			const path = join(distDir, file);
			if (!existsSync(path)) return undefined;
			const source = readFileSync(path, 'utf8') as string;
			return /UNICODE_WHITESPACE_PATTERN\s*=\s*("|')(\[[^\]]*\])\1/.exec(source)?.[2];
		})
		.find(Boolean);
	expect(tiptapClass, 'tiptap still declares its whitespace class').toBeTruthy();

	/** What a browser reading `href` would see after tiptap's own stripping. */
	const tiptapView = (raw: string): string => raw.replace(new RegExp(tiptapClass!, 'g'), '');

	// Cases tiptap's OWN class strips, so its render gate resolves them to a live
	// scheme. Both gates must refuse.
	const OBFUSCATED_SCHEMES = [
		'javascript\u200B:alert(1)', // ZWSP
		'java\u200Bscript:alert(1)', // interior ZWSP — the reported gap
		'java\u000Bscript:alert(1)', // LINE TAB
		'java\u180Escript:alert(1)', // MONGOLIAN VOWEL SEPARATOR
		'java\u00A0script:alert(1)', // NBSP
		'java\u3000script:alert(1)', // IDEOGRAPHIC SPACE
		'\u200Bjavascript:alert(1)', // leading ZWSP
		'java\u2028script:alert(1)' // LINE SEPARATOR
	];

	// Cases this module strips and tiptap does NOT. The store gate is STRICTER
	// here, which is the safe direction and the reason the class is a superset —
	// but it means the two gates legitimately disagree, so the invariant below is
	// one-directional and this list is what records why.
	const EXTRA_STRIPPED = ['java\uFEFFscript:alert(1)', 'java\u202Fscript:alert(1)'];

	for (const raw of OBFUSCATED_SCHEMES) {
		it(`refuses ${JSON.stringify(raw).slice(1, -1)}`, () => {
			// Non-vacuity on the premise: tiptap's strip really does turn this into
			// an executable scheme. Without that the test would pass on a gate that
			// strips nothing at all.
			expect(tiptapView(raw)).toMatch(/^javascript:/i);
			expect(isSafeHref(raw), 'store gate refuses what the render gate resolves').toBe(false);
			expect(safeHrefOrNull(raw), 'and nothing gets persisted').toBe(null);
		});
	}

	for (const raw of EXTRA_STRIPPED) {
		it(`refuses ${JSON.stringify(raw).slice(1, -1)}, which the render gate still allows`, () => {
			// Stated rather than asserted as agreement: tiptap keeps the code point,
			// so its `isAllowedUri` accepts the string as scheme-less. This module
			// refuses it anyway. The disagreement is deliberate and in the safe
			// direction, so the test's job is to keep it deliberate — if the class is
			// ever narrowed to match tiptap exactly, this fails rather than quietly
			// re-widening the store gate's exposure.
			expect(tiptapView(raw)).not.toMatch(/^javascript:/i);
			expect(isSafeHref(raw)).toBe(false);
			expect(safeHrefOrNull(raw)).toBe(null);
		});
	}

	it('agrees with the RENDER gate on every shape both can be asked about', () => {
		// Two independent implementations of one policy: this module decides what is
		// STORED, `isAllowedUri` decides what is RENDERED (it is the helper
		// `SafeLink` wraps and `Link.renderHTML` calls). Where both can be asked the
		// same question they must answer alike — so the table is deliberately wider
		// than the scheme cases, including the relative and file-like shapes this
		// module allows for reasons the protocol gate has no opinion about.
		const probe = (url: string) => !!isAllowedUri(url, []);
		for (const raw of [
			...OBFUSCATED_SCHEMES,
			'https://example.com',
			'/rel',
			'notes.md',
			'//host/x',
			'#anchor',
			'mailto:a@b.c'
		]) {
			expect(isSafeHref(raw), `disagreement on ${JSON.stringify(raw)}`).toBe(probe(raw));
		}
	});

	it('leaves the legitimate shapes the widened class could have caught', () => {
		// The widened class is a superset; non-vacuity in the other direction. A
		// space, a non-breaking space in prose and a normal URL must all survive.
		expect(normalizeUrl('my notes.md')).toBe('my notes.md');
		expect(isSafeHref('https://example.com/a b')).toBe(true);
		expect(normalizeUrl('https://example.com/x?y=1#z')).toBe('https://example.com/x?y=1#z');
		// A path that legitimately contains a U+00A0 between segments is unusual but
		// legal; the gate must not reject the SCHEME-LESS form on that account.
		expect(isSafeHref('/docs/a\u00A0b')).toBe(true);
	});
});
