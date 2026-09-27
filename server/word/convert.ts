// ---------------------------------------------------------------------------
// .docx → stored KB content, server-side (Word import only).
//
// A Word document is a ZIP of WordprocessingML; `mammoth` does the .docx →
// HTML conversion (headings, paragraphs, lists, tables, code blocks and
// images). The HTML then goes through the SAME converter pipeline as the
// WordPress import — `htmlToMarkdown` (turndown) → `markdownToPageContent`
// (the editor's headless tiptap parser into the stored ProseMirror JSON
// document) — so the produced node types match the editor's schema. See
// docs/details/kb-word-import-export.md.
//
// Images are embedded inside the .docx (media parts), never referenced by
// URL, so they are extracted with mammoth's `convertImage` handler and written
// to `static/uploads` — the same place the WordPress import re-hosts remote
// images (docs/frontend-conventions.md#uploads). The uploads dir is a
// parameter so tests can point it at a temp directory.
//
// The three helpers this pipeline borrows from the host app arrive as a
// required `helpers` argument (see DocxConversionHelpers): with them injected,
// this module imports nothing from `$lib` — the editor module is portable
// (docs/editor.md).
// ---------------------------------------------------------------------------

import JSZip from 'jszip';
import { randomBytes } from 'node:crypto';
import { mkdir, unlink, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { markdownToPageContent } from '../to-json';

import { MAX_IMAGE_BYTES, MAX_IMPORT_CONTENT_BYTES, oversizeMessage } from '../../constants';
import { SAFE_IMAGE_MIME_RE } from '../../safe-content';

/** Cap for the input buffer: a whole .docx is re-encoded via Buffer and can
 * otherwise consume an unreasonable amount of memory, so reject oversized
 * inputs early instead of OOMing the import route. Exported so routes/tests pin
 * the contract instead of re-deriving it. */
export const MAX_DOCX_BYTES = 50 * 1024 * 1024;
export const MAX_DOCX_IMAGES = 100;
export const MAX_DOCX_IMAGE_BYTES = 50 * 1024 * 1024;
export const MAX_DOCX_CONTENT_BYTES = MAX_IMPORT_CONTENT_BYTES;
export const MAX_DOCX_HTML_BYTES = 20 * 1024 * 1024;
/** The budget block as a whole: `server/` has no barrel by design (server code
 * must never reach a client chunk), so there is no `internals`-style seam
 * behind these `export` keywords — they are here for the IMPORTING ROUTE and
 * for `convert.test.ts`, and nothing else. That is a deliberate trade, not
 * dead surface: `MAX_DOCX_ENTRIES` and `MAX_DOCX_UNCOMPRESSED_BYTES` are
 * asserted as boundary values (`cap + 1`) and cross-checked against each other,
 * which a test cannot do without reading the numbers from here. The two
 * archive helpers below are the same story one level up — a 40-line ZIP guard
 * and a metadata validator, unit-tested directly rather than only through the
 * route. Do not de-export any of them to tidy the surface; that only moves the
 * magic numbers into the test. */
export const MAX_DOCX_ENTRIES = 10_000;
export const MAX_DOCX_UNCOMPRESSED_BYTES = 200 * 1024 * 1024;

const DEFAULT_UPLOADS_DIR = resolve('static/uploads');

/** Exported for the same reason as the caps above: the malformed-metadata
 * branch is unit-tested directly, and it is the branch a route can least
 * afford to have regress. */
export function sumDocxUncompressedBytes(entries: readonly unknown[]): number {
	return entries.reduce<number>((total, entry) => {
		if ((entry as { dir?: unknown } | null)?.dir === true) return total;
		const size = (entry as { _data?: { uncompressedSize?: unknown } } | null)?._data
			?.uncompressedSize;
		if (typeof size !== 'number' || !Number.isFinite(size) || size < 0) {
			throw new Error('Word document contains invalid ZIP size metadata.');
		}
		return total + size;
	}, 0);
}

type ZipEntryStream = {
	on: (event: string, callback: (value?: unknown) => void) => ZipEntryStream;
	resume: () => ZipEntryStream;
	pause: () => ZipEntryStream;
};

type ZipEntryWithStream = {
	dir?: unknown;
	internalStream?: (type: 'nodebuffer') => ZipEntryStream;
};

function countStreamedEntry(entry: unknown, maxBytes: number): Promise<number> {
	const candidate = entry as ZipEntryWithStream | null;
	if (!candidate || typeof candidate.internalStream !== 'function') {
		return Promise.reject(new Error('Word document contains an unreadable ZIP entry.'));
	}
	// `candidate` is a const already narrowed by the guard above, so the
	// `!` only hid a future signature change. Hoisted out of the Promise: it
	// cannot throw for a validated JSZip entry, and if it ever does the
	// caller's `.catch` handles it without a rejection wrapper.
	const stream = candidate.internalStream('nodebuffer');
	return new Promise<number>((resolve, reject) => {
		let bytes = 0;
		let settled = false;
		const fail = (error: unknown) => {
			if (settled) return;
			settled = true;
			try {
				stream.pause();
			} catch {
				reject(error instanceof Error ? error : new Error(String(error)));
				return;
			}
			reject(error instanceof Error ? error : new Error(String(error)));
		};
		stream.on('data', (value) => {
			if (settled) return;
			if (!(value instanceof Uint8Array)) {
				fail(new Error('Word document contains an invalid ZIP entry.'));
				return;
			}
			bytes += value.byteLength;
			if (bytes > maxBytes) {
				fail(new Error('Word document expands beyond the allowed size.'));
			}
		});
		stream.on('error', fail);
		stream.on('end', () => {
			if (settled) return;
			settled = true;
			resolve(bytes);
		});
		try {
			stream.resume();
		} catch (error) {
			fail(error);
		}
	});
}

/** Exported for the same reason as the caps above: this is the 40-line ZIP
 * guard, and its own ceiling argument is what makes each of its three failure
 * branches reachable in a test without building a 200 MB archive. */
export async function assertDocxArchiveSize(
	entries: readonly unknown[],
	maxBytes = MAX_DOCX_UNCOMPRESSED_BYTES
): Promise<number> {
	if (entries.length > MAX_DOCX_ENTRIES) {
		throw new Error('Word document contains too many entries.');
	}
	if (sumDocxUncompressedBytes(entries) > maxBytes) {
		throw new Error('Word document expands beyond the allowed size.');
	}
	let actualBytes = 0;
	for (const entry of entries) {
		if ((entry as { dir?: unknown } | null)?.dir === true) continue;
		actualBytes += await countStreamedEntry(entry, maxBytes - actualBytes);
		if (actualBytes > maxBytes) {
			throw new Error('Word document expands beyond the allowed size.');
		}
	}
	return actualBytes;
}

/** Injectable public base path for written images (tests point `uploadsDir`
 * at a temp dir whose URL is unresolvable — pass the matching base there).
 * Defaults to the WebLARS `/uploads` mount. */
const DEFAULT_UPLOADS_BASE = '/uploads';

/** Enforce a UTF-8 byte cap, reporting through the SHARED `oversizeMessage`
 * builder (`constants.ts`).
 *
 * The `label` + `maxBytes` pair is the whole signature, and passing both is the
 * point: the three guards in `docxToPageContent` used to take a pre-built
 * message string and each spelled its own bare "is too large." sentence — which
 * quotes NO cap at all, so a user who trips the 10 MB content limit is told
 * only that it is too large with no indication of the threshold, and there is
 * nothing in the message to drift *from* the guard. Building it here from the
 * same `maxBytes` the guard compares against makes that impossible by
 * construction, which is the reason `oversizeMessage` exists. */
function assertByteLimit(value: string, maxBytes: number, label: string): void {
	const bytes = Buffer.byteLength(value, 'utf8');
	if (bytes > maxBytes) throw new Error(oversizeMessage(label, bytes, maxBytes));
}

/** Host-injected dependencies — the WebLARS implementations live in `$lib/server`.
 * Kept required (not defaulted) so the module's portability contract can't silently regress. */
export interface DocxConversionHelpers {
	/** Magic-byte image sniffing (PNG/JPEG/WebP), `null` for anything else. */
	sniffImage: (buf: Buffer) => { mime: string; ext: string } | null;
	/** The shared turndown pipeline (wpautop/Gutenberg passes are no-ops on mammoth's output). */
	htmlToMarkdown: (html: string) => string;
	/** Named + numeric HTML entity decoder, for title extraction. */
	decodeEntities: (s: string) => string;
}

/**
 * What a successful import produced. Named and imported by the import route
 * (`kb/import/word/+page.server.ts`) so the destructured shape is one contract
 * rather than an inferred one — it was exported with zero readers, so nothing
 * held it to the return type it is paired with.
 */
export interface DocxConversionResult {
	/** The stored ProseMirror JSON document ('' for an empty document). */
	content: string;
	/** Text of the first heading in the document, or null when it has none. */
	title: string | null;
	/** How many embedded images were written to `uploadsDir`. */
	imagesSaved: number;
	/** Absolute paths of images written during conversion, for failure cleanup. */
	writtenFiles: string[];
}

/**
 * Convert a .docx buffer to the stored KB content format.
 *
 * `uploadsDir` is injectable for tests; it defaults to `static/uploads`, which
 * is created lazily. `uploadsBase` is the matching public URL base (defaults
 * to `/uploads`) — temp-dir tests pass their own so emitted URLs resolve.
 * Unwritable/unsniffable images are skipped (not embedded): a multi-MB
 * data-URI fallback would trip the 10 MB markdown cap into a 500 anyway and
 * never renders usefully.
 */
export async function docxToPageContent(
	buffer: Buffer,
	helpers: DocxConversionHelpers,
	uploadsDir: string = DEFAULT_UPLOADS_DIR,
	uploadsBase: string = DEFAULT_UPLOADS_BASE
): Promise<DocxConversionResult> {
	if (buffer.length > MAX_DOCX_BYTES) {
		throw new Error(oversizeMessage('Word document', buffer.length, MAX_DOCX_BYTES));
	}
	const archive = await JSZip.loadAsync(buffer);
	const entries = Object.values(archive.files);
	await assertDocxArchiveSize(entries);
	// mammoth is a big pure-JS dependency used only by this import surface —
	// dynamically imported so it never loads at startup.
	const { convertToHtml, images } = await import('mammoth');

	let saved = 0;
	let imageBytes = 0;
	const writtenFiles: string[] = [];
	// Both failure paths below remove the files this run wrote. One helper so
	// the list cannot grow a second un-removed file when a branch is added.
	const cleanupWritten = () =>
		Promise.all(writtenFiles.map((path) => unlink(path).catch(() => undefined)));
	// One uploads-dir ensure per import, not per image. A failed ensure
	// degrades every image to an empty src (dropped downstream) via the
	// write below — the import still succeeds. (Empty src, not a data-URI
	// fallback: embedding multi-MB data-URIs would trip the markdown cap.)
	await mkdir(uploadsDir, { recursive: true }).catch(() => {});
	let result: Awaited<ReturnType<typeof convertToHtml>>;
	try {
		result = await convertToHtml(
			{ buffer },
			{
				convertImage: images.imgElement(async (image) => {
					if (
						saved >= MAX_DOCX_IMAGES ||
						imageBytes >= MAX_DOCX_IMAGE_BYTES ||
						!SAFE_IMAGE_MIME_RE.test(image.contentType)
					) {
						return { src: '' };
					}
					const raw = Buffer.from(await image.readAsBuffer());
					if (raw.length > MAX_IMAGE_BYTES || imageBytes + raw.length > MAX_DOCX_IMAGE_BYTES) {
						return { src: '' };
					}
					const sniffed = helpers.sniffImage(raw);
					if (!sniffed || !/^[a-z0-9]+$/i.test(sniffed.ext)) return { src: '' };
					try {
						const name = docxImageFileName(sniffed.ext.toLowerCase());
						const path = resolve(uploadsDir, name);
						await writeFile(path, raw);
						saved++;
						imageBytes += raw.length;
						writtenFiles.push(path);
						return { src: `${uploadsBase}/${name}` };
					} catch {
						return { src: '' };
					}
				})
			}
		);
	} catch (error) {
		await cleanupWritten();
		throw error;
	}

	let content: string;
	try {
		assertByteLimit(result.value, MAX_DOCX_HTML_BYTES, 'Converted Word document HTML');
		const markdown = helpers.htmlToMarkdown(result.value);
		assertByteLimit(markdown, MAX_DOCX_CONTENT_BYTES, 'Converted Word document');
		content = await markdownToPageContent(markdown);
		assertByteLimit(content, MAX_DOCX_CONTENT_BYTES, 'Converted Word document');
	} catch (error) {
		await cleanupWritten();
		throw error;
	}
	return {
		content,
		title: extractTitle(result.value, helpers.decodeEntities),
		imagesSaved: saved,
		writtenFiles
	};
}

/** Title truncation for Word import/export (headings + core-properties):
 * single home so the two surfaces cannot drift. Units are Unicode code points
 * (titles are short UI strings, not byte-budgeted filenames — see
 * `MAX_FILENAME_BYTES` for the byte side). */
export const WORD_TITLE_MAX = 200;

export function truncateWordTitle(title: string, maxLength = WORD_TITLE_MAX): string {
	if (title.length <= maxLength) return title;
	return Array.from(title).slice(0, maxLength).join('');
}

/** How much of the converted HTML the title search looks at.
 *
 * The heading regex below is `[\s\S]*?` between an opening and a closing
 * heading tag, which restarts its forward scan at EVERY `<h[1-6]` occurrence
 * and only terminates at a `</h[1-6]>`. On a crafted `.docx` whose body is
 * `"<h1"` repeated with no closing tag that is O(n²/4) — about 10^11 character
 * comparisons for a 1 MB payload, i.e. minutes of pinned CPU, from an
 * authenticated user on a route whose whole design goal is rejecting
 * pathological input early (see the `MAX_DOCX_*` cluster above).
 *
 * A document title lives in the FIRST heading, so bounding the window is not a
 * heuristic that can miss a real title: 64 KB of HTML is far more than any
 * heading plus its lead-in. The regex is unchanged, so the accept set is
 * identical inside the window.
 */
const TITLE_SEARCH_BYTES = 64 * 1024;

/** First heading's text (`<h1>`…`<h6>`), entity-decoded, truncated, or null. */
function extractTitle(html: string, decodeEntities: (s: string) => string): string | null {
	// `slice` on a JS string is by UTF-16 code unit, not bytes — the constant
	// names the budget in bytes because that is how the sibling caps are
	// expressed, and one code unit is at most 3 bytes of UTF-8, so the window
	// is conservative either way.
	const window = html.length > TITLE_SEARCH_BYTES ? html.slice(0, TITLE_SEARCH_BYTES) : html;
	const m = window.match(/<h[1-6][^>]*>([\s\S]*?)<\/h[1-6]>/i);
	if (!m) return null;
	// Strip tags without breaking on `a > b`: only `<letter …>` looks like a tag.
	const text = decodeEntities(m[1].replace(/<\/?[a-zA-Z][^>]*>/g, '')).trim();
	if (!text) return null;
	return truncateWordTitle(text);
}

/**
 * Non-colliding basename for an extracted docx image. `docx-` prefix tells an
 * operator where the file came from; 64 random bits prevent two imports of
 * the same document overwriting each other.
 */
function docxImageFileName(ext: string): string {
	return `docx-${randomBytes(8).toString('hex')}.${ext}`;
}
