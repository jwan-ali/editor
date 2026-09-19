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
});
