import { describe, it, expect } from 'vitest';
import { markdownToPageContent } from './to-json';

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
		const { MAX_MARKDOWN_BYTES } = await import('./to-json');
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
