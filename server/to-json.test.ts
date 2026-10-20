import { describe, it, expect, vi } from 'vitest';
import type { JSONContent } from '@tiptap/core';
import { MAX_MARKDOWN_BYTES, markdownToPageContent } from './to-json';

describe('markdownToPageContent', () => {
	it('parses into the editor schema: code fence, tasks, table, link', async () => {
		const json = await markdownToPageContent(
			[
				'# Title',
				'',
				'```powershell',
				'Get-Service',
				'```',
				'',
				'- [x] done task',
				'',
				'| a | b |',
				'|---|----|',
				'| 1 | 2 |',
				'',
				'[docs](https://example.com)'
			].join('\n')
		);
		const doc = JSON.parse(json);
		expect(doc.type).toBe('doc');

		const types = doc.content.map((n: { type: string }) => n.type);
		expect(types).toEqual(['heading', 'codeBlock', 'taskList', 'table', 'paragraph']);

		const code = doc.content[1];
		expect(code.attrs.language).toBe('powershell');
		expect(code.content[0].text).toBe('Get-Service');

		const task = doc.content[2].content[0];
		expect(task.type).toBe('taskItem');
		expect(task.attrs.checked).toBe(true);

		const header = doc.content[3].content[0].content[0];
		expect(header.type).toBe('tableHeader');

		const link = doc.content[4].content[0];
		expect(link.marks).toEqual([
			{ type: 'link', attrs: { href: 'https://example.com', title: null } }
		]);
	});

	it('drops link destinations outside the safe protocol allowlist', async () => {
		const json = await markdownToPageContent('[click](javascript:alert(1))');
		const doc = JSON.parse(json);
		const node = doc.content[0].content[0];
		expect(node.text).toBe('click');
		expect(node.marks).toBeUndefined();
	});

	it('serializes empty markdown to the empty string', async () => {
		expect(await markdownToPageContent('')).toBe('');
	});

	it('rejects imports over MAX_MARKDOWN_BYTES instead of OOMing the parse', async () => {
		await expect(markdownToPageContent('x'.repeat(MAX_MARKDOWN_BYTES + 1))).rejects.toThrow(
			/Import too large/
		);
	});

	// The audit path. `hasSafeContentAttributes` is the last line of defence for
	// a KB write, and the only case exercised above is the byte cap — which
	// fires BEFORE `getManager()` is ever awaited, so neither the schema
	// validation nor the unsafe-attribute throw had ever run in a test.
	it('rejects markdown whose parsed content fails the stored-content audit', async () => {
		// Inline base64 is the shape the audit refuses and the render path allows
		// (`isSafeImageSource` vs `isStorableImageSource`): it is never persisted,
		// so it must not survive an import. The image extension's OWN parse gate
		// catches it first (it returns `false`, so no node is produced at all),
		// which is why this surfaces as the schema-validation throw rather than
		// the audit's — two independent gates, either is sufficient.
		await expect(markdownToPageContent('![x](data:image/png;base64,AAAA)')).rejects.toThrow(
			/invalid editor content/i
		);
		// A protocol-relative image src: a silent subresource fetch that would
		// leak the reader's IP and Referer. The markdown parse gate re-checks
		// `isStorableImageSource` after normalizing specifically so this cannot
		// slip through the way it would through `isSafeHref` alone.
		await expect(markdownToPageContent('![x](//evil.example/pixel.png)')).rejects.toThrow(
			/invalid editor content/i
		);
		// A root-relative src is fine, so the rejections above are the shape gate
		// and not "images are always refused".
		const ok = JSON.parse(await markdownToPageContent('![x](/uploads/a.png)'));
		expect(ok.content[0].attrs.src).toBe('/uploads/a.png');
	});

	it('a rejected import does not poison later ones', async () => {
		// The promise-reset contract. `getManager`/`getImportExtensions` cache
		// their resolved promise, and a transient failure (offline chunk, cold
		// start) must not leave a REJECTED promise cached for the life of the
		// process — the bug the `.catch(() => { … = null })` handlers exist to
		// prevent, and which no test reached because the one failure case threw
		// before the memo was ever read.
		//
		// This is the closest reachable proxy without injecting a factory: run a
		// rejection, then a good import, in the same module instance. If the memo
		// were poisoned the second call would reject too.
		await expect(markdownToPageContent('![x](data:image/png;base64,AAAA)')).rejects.toThrow();
		const good = await markdownToPageContent('# still works');
		expect(good).toContain('"heading"');
	});
});

/**
 * The two shapes `@tiptap/markdown` emits invalid JSON for, and the shapes it
 * does not.
 *
 * Every case below was a real WordPress post skipped with
 * "Imported markdown produced invalid editor content", and the `RangeError` named
 * the fault precisely: `Invalid content for node paragraph: <"Remote Host Name…",
 * image>` and `Invalid collection of marks for node text: bold,code`. The parser
 * builds JSON directly and never runs ProseMirror's content-expression or
 * `excludes` rules on its own output, so ordinary markdown produces a document
 * the editor's own schema rejects.
 */
describe('structural normalisation', () => {
	it('hoists a block node out of a text-flow block', async () => {
		// The WordPress shape: turndown emits `text\n![img](url)` with no blank
		// line, and `image` is a block here, which `inline*` does not admit.
		const content = await markdownToPageContent(
			'Remote Host Name sollte eingetragen sein\n![alt](https://example.test/a.png)\n'
		);
		const doc = JSON.parse(content);
		// The image is KEPT, and it is a sibling of the paragraph rather than a
		// child of it — hoisting is a placement change, not a deletion.
		const [paragraph, image] = doc.content;
		expect(paragraph.type).toBe('paragraph');
		expect(paragraph.content.every((n: { type: string }) => n.type === 'text')).toBe(true);
		expect(image).toMatchObject({ type: 'image', attrs: { src: 'https://example.test/a.png' } });
	});

	it('keeps the heading and hoists a same-line image out of it', async () => {
		const doc = JSON.parse(
			await markdownToPageContent('# Titel ![alt](https://example.test/a.png)\n')
		);
		expect(doc.content[0].type).toBe('heading');
		expect(doc.content[0].content[0].text).toContain('Titel');
		expect(doc.content[1].type).toBe('image');
	});

	it('drops a heading that was ONLY an image rather than storing it empty', async () => {
		// An AT navigation artifact the source never had: `# ![img]` is an image
		// that happened to be a heading, not a heading with no title.
		const doc = JSON.parse(await markdownToPageContent('# ![alt](https://example.test/a.png)\n'));
		expect(doc.content).toHaveLength(1);
		expect(doc.content[0].type).toBe('image');
	});

	it('repairs a table cell whose only content is an image', async () => {
		// The cell's content expression is `block+`, so the cell itself may not
		// become empty — which is why the hoist is one level up and the emptiness
		// check asks the schema.
		const doc = JSON.parse(
			await markdownToPageContent('| a |\n| - |\n| ![i](https://example.test/a.png) |\n')
		);
		// The image is hoisted OUT of the cell's paragraph and becomes a sibling
		// INSIDE the cell, where `block+` admits it. The paragraph it left behind
		// held nothing, so it is dropped rather than stored as an empty cell
		// paragraph — the emptiness check asks the schema, and a `tableCell` is
		// `block+`, so the CELL itself is never dropped.
		const cell = doc.content[0].content[1].content[0];
		expect(cell.type).toBe('tableCell');
		expect(cell.content).toEqual([
			{ type: 'image', attrs: { src: 'https://example.test/a.png', title: null, alt: 'i' } }
		]);
	});

	it('repairs a blockquote holding text and an image', async () => {
		const doc = JSON.parse(
			await markdownToPageContent('> quote\n> ![alt](https://example.test/a.png)\n')
		);
		expect(JSON.stringify(doc)).toContain('https://example.test/a.png');
	});

	it('repairs two images on one line', async () => {
		const doc = JSON.parse(
			await markdownToPageContent(
				'![a](https://example.test/a.png) ![b](https://example.test/b.png)\n'
			)
		);
		expect(doc.content.filter((n: { type: string }) => n.type === 'image')).toHaveLength(2);
	});

	it('collapses a repeated mark, honouring the schema not a name list', async () => {
		// `****doubled****` is `[{bold},{bold}]`, which is not a valid mark set.
		const doc = JSON.parse(await markdownToPageContent('****doubled****\n'));
		const marks = doc.content[0].content[0].marks;
		expect(marks).toEqual([{ type: 'bold' }]);
	});

	it('keeps the EXCLUDING mark and drops the excluded one, per the spec', async () => {
		// `code` carries `excludes: '_'`, so `{bold,code}` is an invalid set — and
		// the resolution is ASYMMETRIC, which is the part that is easy to get
		// backwards: `code` is the one that survives, because it is the one whose
		// spec excludes. The other direction (`{code,bold}`) would drop `code`
		// under a naive "last mark wins", and the repair must not depend on the
		// order the parser happened to emit them in.
		const doc = JSON.parse(await markdownToPageContent('**bold `code` italic**\n'));
		const codeRun = doc.content[0].content.find((n: { text: string }) => n.text === 'code');
		expect(codeRun.marks).toEqual([{ type: 'code' }]);
		// The bold run either side is untouched, so the fix is local.
		for (const node of doc.content[0].content) {
			if (node.text === 'code') continue;
			expect((node.marks ?? []).every((m: { type: string }) => m.type === 'bold')).toBe(true);
		}
	});

	it('collapses an excluded mark in EITHER order', async () => {
		// The order-independence assertion, because ProseMirror's own
		// `Mark.addToSet` is order-dependent: it only asks whether the ADDED mark
		// excludes the present ones, so `{code,bold}` survives intact while
		// `{bold,code}` collapses. A repair built on it would fix half the posts.
		const doc = JSON.parse(await markdownToPageContent('*italic `code` italic*\n'));
		const codeRun = doc.content[0].content.find((n: { text: string }) => n.text === 'code');
		expect(codeRun.marks).toEqual([{ type: 'code' }]);
	});

	it('leaves already-valid markdown byte-identical', async () => {
		// A repair that rewrites valid content is not a repair. Mark attributes are
		// the trap: `addToSet` builds a Mark and so fills in its type's DEFAULTS, so
		// round-tripping a good `[link]` would store `class: null, rel, target` the
		// source never had.
		const md = '# Titel\n\nEin [Link](https://example.com) und `code`.\n\n- a\n- b\n';
		const before = await markdownToPageContent(md);
		expect(await markdownToPageContent(md)).toBe(before);
		// Find the link run by its mark rather than by index: a positional
		// assertion here would be a fourth place to break when the parser's
		// segmentation changes, and the thing under test is the ATTRS.
		const runs = JSON.parse(before).content[1].content;
		const link = runs.find((n: { marks?: { type: string }[] }) =>
			n.marks?.some((m) => m.type === 'link')
		);
		expect(link).toBeDefined();
		// No `class`, no `rel`, no `target` — the defaults `Mark.create` would have
		// filled in had the mark been rebuilt.
		expect(
			Object.keys(link.marks.find((m: { type: string }) => m.type === 'link').attrs).sort()
		).toEqual(['href', 'title']);
	});

	it('is NOT a blanket accept: raw HTML becomes literal text, not a node', async () => {
		// Recorded because the obvious "unrepairable" input is not one: the markdown
		// parser turns `<div>` into TEXT, so the document is valid and the import
		// succeeds — with the markup escaped in the body. That is the parser's
		// correct behaviour, and it means the repair never sees a node type the
		// schema lacks, so the validator's real remaining job is the attribute walk
		// (next test) rather than the content expression.
		const doc = JSON.parse(await markdownToPageContent('<div class="x">raw html</div>\n'));
		expect(doc.content[0].type).toBe('paragraph');
		expect(doc.content[0].content[0].text).toBe('<div class="x">raw html</div>');
	});

	it('leaves the stored-content audit in force after repairing', async () => {
		// The repair moves nodes and drops marks; it must not weaken the safety
		// walk, which runs after it. An unsafe image destination still throws.
		await expect(markdownToPageContent('![x](javascript:alert(1))\n')).rejects.toThrow();
	});
});

/**
 * The list shapes: a block hoisted out of a list item's paragraph.
 *
 * A third failure class, and the one the first two repairs made WORSE before they
 * made it right. `- ![img](url)` is a list item whose only content is an image, so
 * the hoist empties the paragraph and leaves the item with nothing — which fails
 * as `Invalid content for node listItem: <>`. Two things had to be true at once,
 * and each was wrong on its own first:
 *
 *   - "can this parent hold the child AT ALL" is not "can it be the FIRST child".
 *     `contentMatch.matchType` asks the latter, so the image was hoisted out of
 *     the item to the LIST level, leaving an unlabelled bullet with the image
 *     beside it. The real question needs the type's minimal valid content as the
 *     starting point (`createAndFill().contentMatchAt(childCount)`).
 *   - the required PREFIX then has to be re-inserted: `listItem` is
 *     `paragraph block*`, so an item holding only an image is invalid. The schema
 *     names the prefix (`createAndFill` with the kept content), and it must be
 *     asked about the child's OWN repaired content — a probe built with
 *     `type.create(attrs)` is an empty child, and `createAndFill` only fills the
 *     level it was asked about, so it returned `{ type: 'listItem' }` with no
 *     content and the item failed exactly as before.
 *
 * Every case below is one that failed in the production import, or the
 * structural neighbour of one that did.
 */
describe('a block hoisted out of a list item', () => {
	it('keeps the image inside the item, after the required paragraph', async () => {
		const doc = JSON.parse(await markdownToPageContent('- ![i](https://x.test/a.png)\n'));
		const item = doc.content[0].content[0];
		expect(item.type).toBe('listItem');
		// The prefix is a real paragraph and the image is a SIBLING of it inside
		// the item — not hoisted out to the list, which is what the first version
		// did and what an unlabelled bullet in the document reads as.
		expect(item.content[0].type).toBe('paragraph');
		expect(item.content[1]).toMatchObject({ type: 'image' });
		// And nothing is left at the list level.
		expect(doc.content[0].content).toHaveLength(1);
	});

	it("preserves a task item's checked state through the refilled paragraph", async () => {
		// The reason the refilled content is taken and not the filled NODE's: a
		// task item carries `checked`, and taking `createAndFill()`\'s own node would
		// answer `false` for an item whose only content was a checkbox and an image.
		for (const [marker, expected] of [
			['- [ ] ![i](https://x.test/a.png)\n', false],
			['- [x] ![i](https://x.test/a.png)\n', true]
		] as const) {
			const doc = JSON.parse(await markdownToPageContent(marker));
			const item = doc.content[0].content[0];
			expect(item.type).toBe('taskItem');
			expect(item.attrs.checked).toBe(expected);
			expect(item.content[1].type).toBe('image');
		}
	});

	it('handles an item between two text items, and two image items', async () => {
		const middle = JSON.parse(
			await markdownToPageContent('- a\n- ![i](https://x.test/a.png)\n- b\n')
		);
		expect(middle.content[0].content).toHaveLength(3);
		const two = JSON.parse(
			await markdownToPageContent('- ![i](https://x.test/a.png)\n- ![j](https://y.test/b.png)\n')
		);
		expect(two.content[0].content).toHaveLength(2);
		for (const item of two.content[0].content) expect(item.content[1].type).toBe('image');
	});

	it('handles a nested list, and a list inside a blockquote', async () => {
		const nested = JSON.parse(await markdownToPageContent('- a\n  - ![i](https://x.test/a.png)\n'));
		// The nested list is a child of the OUTER ITEM, not of the outer list.
		const outerItem = nested.content[0].content[0];
		const inner = outerItem.content[1];
		expect(inner.type).toBe('bulletList');
		expect(inner.content[0].content[1].type).toBe('image');

		const quoted = JSON.parse(await markdownToPageContent('> - ![i](https://x.test/a.png)\n'));
		const list = quoted.content[0].content[0];
		expect(list.type).toBe('bulletList');
		expect(list.content[0].content[1].type).toBe('image');
	});

	it('keeps a caption beside the image in the same item', async () => {
		// Not a hoist at all — the item has real text — and it is here because it is
		// the case that must NOT change.
		const doc = JSON.parse(await markdownToPageContent('- ![i](https://x.test/a.png) caption\n'));
		const item = doc.content[0].content[0];
		expect(item.content[0].content[0].text).toContain('caption');
		expect(item.content[1].type).toBe('image');
	});
});

/**
 * The SHAPE gate, which has to run BEFORE the repair walks the parsed tree.
 *
 * `normaliseForSchema` dereferences `node.content` (`for (const raw of
 * node.content)`) and `hasSafeContentAttributes` — the function that opens with
 * `if (!isContentShape(node))` — did not run until EIGHT LINES LATER, outside the
 * `try` that exists to convert third-party parse faults into this module's own
 * dialect. `{"type":"paragraph","content":42}` therefore escaped as a raw
 * `TypeError: n.content is not iterable`, which both callers log as an
 * unclassified failure and neither can report as an import error.
 *
 * The payload has to come from the parser, since nothing downstream of it emits
 * one — so the `MarkdownManager` is subclassed (registration and lexer real, only
 * `parse`'s RETURN replaced), which is the same fixture shape as the parse-fault
 * case above. §16: the mock has to build the shape production has, or the test
 * passes on the wrong code path.
 */
describe('the parsed tree is shape-gated before anything walks it', () => {
	const withParsedDoc = async (parsed: unknown) => {
		vi.resetModules();
		vi.doMock('@tiptap/markdown', async (importOriginal) => {
			const actual = await importOriginal<typeof import('@tiptap/markdown')>();
			// `as JSONContent` is the defect under test, not a shortcut: the declared
			// return type is exactly what a malformed tree is NOT, and the gate is
			// what has to notice.
			class MalformedParse extends actual.MarkdownManager {
				override parse(): JSONContent {
					return parsed as JSONContent;
				}
			}
			return { ...actual, MarkdownManager: MalformedParse };
		});
		try {
			const { markdownToPageContent: fresh } = await import('./to-json');
			return await fresh('# hello');
		} finally {
			vi.doUnmock('@tiptap/markdown');
			vi.resetModules();
		}
	};

	it("rejects a node whose `content` is not an array, in this module's dialect", async () => {
		// The measured repro: the raw `TypeError` escaped from inside the repair,
		// which is a fault in a guard this module owns rather than in the dependency
		// it borrowed. Both wordings are asserted — the message is the new one, and
		// the old one is what must NOT come back out, because "it threw" was already
		// true before the fix.
		await expect(
			withParsedDoc({ type: 'doc', content: [{ type: 'paragraph', content: 42 }] })
		).rejects.toThrow(/malformed node/);
		await expect(
			withParsedDoc({ type: 'doc', content: [{ type: 'paragraph', content: 42 }] })
		).rejects.not.toThrow(/is not iterable/);
	});

	it('rejects a node whose `marks` is not an array — the shape the walker SILENTLY mis-handled', async () => {
		// `marks: 42` never crashed: `node.marks?.length` is `undefined` on a
		// number, so the repair skipped it and the value rode through to the audit
		// eight lines later. That is the more expensive half of the same ordering
		// bug — a malformed attribute that never trips a walker because the code
		// that would have tripped it never ran.
		await expect(
			withParsedDoc({
				type: 'doc',
				content: [{ type: 'text', text: 'x', marks: 42 }]
			})
		).rejects.toThrow(/malformed node/);
	});

	it('rejects a malformed ROOT, before `parsed.content?.length` dereferences it', async () => {
		// The root is gated separately because the gate is SHALLOW — it answers about
		// one node — so the children's gate cannot cover the line that reads
		// `parsed.content` to decide whether there is a repair to run at all.
		await expect(withParsedDoc({ type: 'doc', content: 42 })).rejects.toThrow(/malformed node/);
		await expect(withParsedDoc(null)).rejects.toThrow(/malformed node/);
	});

	it('preserves the offending node as `cause`, so a log can see the evidence', async () => {
		// A message naming a fault we guessed at would be the same defect the parse
		// arm above was rewritten for. The cause is the node the parser actually
		// produced.
		let caught: unknown;
		try {
			await withParsedDoc({ type: 'doc', content: [{ type: 'paragraph', content: 42 }] });
		} catch (error) {
			caught = error;
		}
		expect(caught).toBeInstanceOf(Error);
		expect((caught as Error).cause).toEqual({ type: 'paragraph', content: 42 });
	});

	it('still imports a WELL-FORMED document through the same harness', async () => {
		// The non-vacuity half, and it is not optional here: a blanket "reject
		// anything the fixture hands over" satisfies all four cases above. This one
		// returns the parsed document with the same repair and the same audit, so
		// the gate is the only difference.
		const json = await withParsedDoc({
			type: 'doc',
			content: [{ type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: 'T' }] }]
		});
		expect(JSON.parse(json).content[0].type).toBe('heading');
	});
});

/**
 * A 3 KB import must not take the process down.
 *
 * `marked` is a recursive-descent lexer, so deeply nested blockquotes overflow the
 * stack. Measured against the pinned `marked@17.0.6` (what `@tiptap/markdown`
 * resolves to): `'>'.repeat(3114)` is **3,119 bytes** — roughly 3,300x under
 * `MAX_MARKDOWN_BYTES` — and throws `RangeError: Maximum call stack size
 * exceeded` out of `marked.lexer`.
 *
 * Two things had to change for that to be a typed import failure rather than an
 * unclassified throw, and the test needs both: the byte cap does not fire at 3 KB,
 * and `marked` trips BEFORE this module's own walker would have (which survives to
 * depth 3,281).
 */
describe('markdownToPageContent refuses pathological nesting', () => {
	it('does not blame DEPTH for a failure that is not a stack overflow', async () => {
		// The catch around `manager.parse` asserted "it is nested too deeply" for
		// EVERY failure. `marked`'s recursion is one of several things that throws
		// there — a `@tiptap/markdown` parser fault, an extension's
		// `parseMarkdown` throwing, a plain `TypeError` — so the WordPress
		// importer's per-post log and the `.docx` route's 400 both reported a
		// false root cause. `cause` was preserved, so the original was never lost;
		// the MESSAGE was the guess.
		//
		// An extension whose `parseMarkdown` throws is the realistic non-`RangeError`
		// case, and the only way to produce one here without a hand-built parser
		// stub. The dynamic import is load-bearing: `to-json.ts` memoizes its
		// `MarkdownManager`, and the top-of-file static import means a `vi.doMock`
		// applied afterwards would be ignored (§2 — the fixture has to build the
		// shape production has).
		vi.resetModules();
		vi.doMock('@tiptap/markdown', async (importOriginal) => {
			const actual = await importOriginal<typeof import('@tiptap/markdown')>();
			// Subclass, so registration and the lexer are the REAL ones and the only
			// difference is the throw. A stub class would drop `registerExtension`,
			// every node type would fail to resolve, and the test would pass on the
			// wrong error — §16: ask what the production dependency does.
			class ParseExplodes extends actual.MarkdownManager {
				override parse(): never {
					throw new TypeError('extension hook exploded');
				}
			}
			return { ...actual, MarkdownManager: ParseExplodes };
		});
		try {
			const { markdownToPageContent: mocked } = await import('./to-json');
			await expect(mocked('# hello')).rejects.toThrow(/could not be parsed \(TypeError\)/i);
			// The specific claim is only for the case it is true of.
			await expect(mocked('# hello')).rejects.not.toThrow(/nested too deeply/);
		} finally {
			vi.doUnmock('@tiptap/markdown');
			vi.resetModules();
		}
	});

	it('rejects 3000 nested blockquotes instead of overflowing the stack', async () => {
		// No `expect(...).rejects` shape that would also pass on ANY error: the
		// message is the assertion, because "it threw" was already true before.
		await expect(markdownToPageContent(`${'>'.repeat(3000)}hello`)).rejects.toThrow(
			/nested too deeply/
		);
	});

	it('rejects a deep nest that is only 3 KB — the byte cap does not cover this', async () => {
		const input = `${'>'.repeat(3000)}hello`;
		expect(Buffer.byteLength(input, 'utf8')).toBeLessThan(MAX_MARKDOWN_BYTES);
		await expect(markdownToPageContent(input)).rejects.toThrow(/nested too deeply/);
	});

	it('preserves the cause, so a log can still say it was a stack overflow', async () => {
		// The `cause` is the difference between "import failed" and "import failed
		// because of a RangeError in a dependency" — which is the line a reader of the
		// importer's `logger.warn` needs.
		let caught: unknown;
		try {
			await markdownToPageContent(`${'>'.repeat(3000)}hello`);
		} catch (error) {
			caught = error;
		}
		expect(caught).toBeInstanceOf(Error);
		expect((caught as Error).cause).toBeInstanceOf(RangeError);
	});

	it('still accepts ordinary nesting', async () => {
		// The non-vacuity half: a blanket "reject anything deep" would satisfy the
		// three above and break every real document with a quoted reply in it.
		const json = await markdownToPageContent(`${'>'.repeat(8)}hello\n`);
		expect(json).toContain('blockquote');
	});
});
