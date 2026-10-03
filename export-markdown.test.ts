/**
 * @vitest-environment jsdom
 */
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { downloadMarkdownFile, markdownFilename } from './export-markdown';
import { safeFilenameBase, docxContentDisposition } from './filename';

describe('markdownFilename', () => {
	it('appends .md to the sanitized stem', () => {
		expect(markdownFilename('My Page')).toBe(`${safeFilenameBase('My Page')}.md`);
	});

	it('strips markdown suffixes, trims, and handles nullish/reserved/overlong titles', () => {
		expect(markdownFilename('notes.md')).toBe('notes.md');
		expect(markdownFilename('notes.MD ')).toBe('notes.md');
		expect(markdownFilename('x.md.md')).toBe('x.md');
		expect(markdownFilename('archive.markdown')).toBe('archive.md');
		expect(markdownFilename(null)).toBe('untitled.md');
		expect(markdownFilename(undefined)).toBe('untitled.md');
		expect(markdownFilename('con.md')).toBe('_con.md');
		const long = markdownFilename('A very '.repeat(80));
		expect(long.endsWith('.md')).toBe(true);
		expect(long.length).toBeLessThanOrEqual(100 + 3);
	});

	it('shares ONE extension policy with the .docx download', () => {
		// The two download formats disagreed about which trailing extension to
		// strip: this one stripped `.md`/`.markdown`, `docxContentDisposition`
		// stripped nothing, and the file each lives in claimed they agreed. A page
		// titled `Report.docx` therefore exported as `Report.docx.md` here and as
		// `filename="Report.docx.docx"` there.
		//
		// Asserted against the OTHER function rather than against a list, so the
		// two cannot drift by one gaining an extension the other lacks.
		for (const title of ['Report.docx', 'notes.md', 'notes.txt', 'Install Guide']) {
			const md = markdownFilename(title).replace(/\.md$/, '');
			expect(docxContentDisposition(title), `docx stem for "${title}"`).toContain(
				`filename="${md ? md.replace(/ /g, '-') : 'untitled'}.docx"`
			);
		}
	});
});

describe('downloadMarkdownFile', () => {
	beforeEach(() => {
		vi.useFakeTimers();
		document.body.replaceChildren();
	});

	afterEach(() => {
		vi.useRealTimers();
		vi.restoreAllMocks();
		document.body.replaceChildren();
	});

	it('clicks an attached download anchor and revokes the url after a grace period', async () => {
		const create = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:x');
		const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
		// Snapshot primitives inside the impl: vitest types the mock `this`
		// as never, so storing the element itself poisons the variable.
		let connectedAtClick = false;
		let clickedDownload: string | null = null;
		const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
			this: HTMLAnchorElement
		) {
			connectedAtClick = this.isConnected;
			clickedDownload = this.getAttribute('download');
		});
		try {
			downloadMarkdownFile('page.md', '# hi');
			expect(create).toHaveBeenCalledTimes(1);
			expect(click).toHaveBeenCalledTimes(1);
			expect(connectedAtClick).toBe(true);
			expect(clickedDownload).toBe('page.md');
			// Not revoked synchronously — the browser needs a tick to take
			// its own reference for the download.
			expect(revoke).not.toHaveBeenCalled();
			expect(document.body.querySelector('a')).toBe(null);
			await vi.advanceTimersByTimeAsync(1000);
			expect(revoke).toHaveBeenCalledWith('blob:x');
		} finally {
			click.mockRestore();
		}
	});

	it('REPORTS whether the download started, instead of returning void', () => {
		// The function used to return `void` and discard `clickTransientAnchor`'s own
		// boolean, so three genuinely different failures were indistinguishable from
		// success: a CSP-blocked synthetic click, no `document.body` to mount on, and
		// a browser refusing the download. The production caller had nothing to
		// branch on, so "Export markdown" silently did nothing.
		//
		// Asserted as a return value because that IS the fix — a caller cannot
		// report a failure it is never told about.
		//
		// Only the `true` half is reachable under jsdom: `clickTransientAnchor`
		// answers `false` solely when there is no mount target at all, which in a
		// DOM means no `document.body` and no container — and the server path is
		// this function's own `typeof document` guard. Asserting the reachable
		// half plus the throw path (above) covers both answers a browser can give.
		vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:ok');
		vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
		const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
		try {
			expect(downloadMarkdownFile('page', '# hi'), 'the happy path reports success').toBe(true);
		} finally {
			click.mockRestore();
		}
	});

	it('still releases the anchor and revokes the url when the click throws', async () => {
		// The composition: `clickTransientAnchor` owns the anchor release and
		// rethrows, and this function's own `finally` owns the object URL. Both
		// must fire, and the throw must reach the caller — a CSP-blocked click is
		// a fault to report, not a download that quietly did not happen.
		vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:y');
		const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
		const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {
			throw new Error('CSP blocked the download');
		});
		document.body.replaceChildren();
		try {
			expect(() => downloadMarkdownFile('page.md', '# hi')).toThrow('CSP blocked');
			// The `finally` is the reason the URL is not leaked on that path.
			await vi.advanceTimersByTimeAsync(1000);
			expect(revoke).toHaveBeenCalledWith('blob:y');
			expect(document.body.querySelector('a')).toBe(null);
		} finally {
			click.mockRestore();
		}
	});
});
