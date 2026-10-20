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
import { DEFAULT_UPLOADS_BASE, DEFAULT_UPLOADS_DIR } from './uploads';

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

/**
 * Reject an over-large archive from its TRAILER, before anything parses it.
 *
 * `MAX_DOCX_ENTRIES` used to be enforced by `assertDocxArchiveSize`, which runs on
 * `Object.values(archive.files)` — i.e. AFTER `JSZip.loadAsync` has walked the whole
 * central directory, allocated a `ZipEntry` per record and seeked a local header for
 * each one. The guard was real and the ordering defeated it: a STORE-only archive
 * needs 46 bytes of central-directory record plus a one-character name per entry, so
 * roughly 1.15 M entries fit inside the 50 MB `MAX_DOCX_BYTES` this function's caller
 * already accepts. Measured on the real `loadAsync`: 200 000 entries in a 16.3 MB zip
 * cost 678 ms and **+244 MB of heap**, which extrapolates to ~1.3 GB for one request
 * before a single module guard ran.
 *
 * The End-Of-Central-Directory record carries the entry count at offset 10, so
 * the answer costs three `readUInt16LE` calls and no allocation. That is the
 * whole reason this is a separate pass rather than a stricter jszip option:
 * jszip 3.10 has no `maxFiles`, and a streaming reader that could abort mid-parse
 * is a much larger change than reading 22 bytes.
 *
 * **It is not at `length - 22`.** APPNOTE 4.3.16 allows an archive COMMENT of up
 * to 65535 bytes AFTER the EOCD, so a perfectly valid .docx that carries one put
 * its final 22 bytes inside that comment. The signature check then failed and
 * this guard threw `'Word document is not a readable ZIP archive.'` — the
 * module's own "your file is not a ZIP" message, blaming the user's file for the
 * offset assumption. `JSZip.loadAsync` parsed the same buffer without complaint.
 * {@link findEocdOffset} does the backward scan instead.
 *
 * **The zip64 branch is not optional.** A writer that exceeds either 16-bit field
 * stores `0xFFFF` there and puts the real count in the zip64 EOCD64 record, which the
 * locator (immediately before the EOCD, signature `0x07064b50`) points at. Reading the
 * saturated value as if it were a count would accept an archive of exactly 65 535
 * entries — which is under `MAX_DOCX_ENTRIES` anyway, so the safe reading of a
 * saturated field is "ask the 64-bit record", and the safe reading of a MISSING zip64
 * record is to reject rather than assume.
 *
 * `assertDocxArchiveSize` stays as the post-parse backstop: this reads what the
 * trailer CLAIMS, and a lying trailer is exactly what the streamed re-count below it
 * exists to catch.
 */

// 22 is the fixed EOCD size; a zip64 EOCD64 record sits BEFORE it, so a buffer
// with no room for both cannot be one we can reason about.
const EOCD_SIZE = 22;
const EOCD_SIGNATURE = 0x06054b50;
const ZIP64_LOCATOR_SIGNATURE = 0x07064b50;
const ZIP64_EOCD_SIGNATURE = 0x06064b50;
const COUNT_16_MAX = 0xffff;
/** The comment length field is the last two bytes of the fixed record. */
const EOCD_COMMENT_LENGTH_OFFSET = 20;
/** APPNOTE 4.3.16 caps the trailing archive comment at 65535 bytes. */
const MAX_EOCD_COMMENT_BYTES = 0xffff;

/**
 * Byte offset of the End-Of-Central-Directory record, or `-1`.
 *
 * Bounded backward scan over the only window a legal EOCD can occupy — the last
 * `EOCD_SIZE + MAX_EOCD_COMMENT_BYTES` bytes — so the cost is a memchr-shaped
 * walk, not a re-parse of the file.
 *
 * A signature match is NOT sufficient on its own: `PK\x05\x06` occurs inside
 * compressed entry data all the time, and the real record is always the LAST one
 * whose comment-length field exactly accounts for the rest of the buffer
 * (`at + EOCD_SIZE + commentLength === length`). That equality is what makes this
 * a scan rather than a guess — it is the same relation the spec defines, so a
 * false positive would require a byte sequence that also satisfies it.
 */
function findEocdOffset(buffer: Buffer): number {
	const floor = Math.max(0, buffer.length - EOCD_SIZE - MAX_EOCD_COMMENT_BYTES);
	for (let at = buffer.length - EOCD_SIZE; at >= floor; at--) {
		if (buffer.readUInt32LE(at) !== EOCD_SIGNATURE) continue;
		const commentLength = buffer.readUInt16LE(at + EOCD_COMMENT_LENGTH_OFFSET);
		if (at + EOCD_SIZE + commentLength === buffer.length) return at;
	}
	return -1;
}

export function assertDocxEntryCountFromTrailer(
	buffer: Buffer,
	maxEntries = MAX_DOCX_ENTRIES
): void {
	if (buffer.length < EOCD_SIZE) {
		throw new Error('Word document is not a readable ZIP archive.');
	}
	const eocd = findEocdOffset(buffer);
	if (eocd < 0) {
		// No trailer: either not a ZIP at all, or one `loadAsync` will reject. Saying
		// so here keeps the message about the ARCHIVE rather than surfacing a parser
		// error from three lines down.
		throw new Error('Word document is not a readable ZIP archive.');
	}
	const count = buffer.readUInt16LE(eocd + 10);
	if (count < COUNT_16_MAX) {
		if (count > maxEntries) throw new Error('Word document contains too many entries.');
		return;
	}
	// Saturated (or genuinely 65535): the real count lives in the zip64 EOCD64.
	const locator = eocd - 20;
	if (locator < 0 || buffer.readUInt32LE(locator) !== ZIP64_LOCATOR_SIGNATURE) {
		// 65535 is under any sane cap, but a saturated field with no zip64 record
		// behind it is malformed — and accepting it would be accepting a trailer we
		// cannot read.
		throw new Error('Word document is not a readable ZIP archive.');
	}
	const zip64Offset = Number(buffer.readBigUInt64LE(locator + 8));
	if (
		!Number.isSafeInteger(zip64Offset) ||
		zip64Offset < 0 ||
		zip64Offset + 56 > buffer.length ||
		buffer.readUInt32LE(zip64Offset) !== ZIP64_EOCD_SIGNATURE
	) {
		throw new Error('Word document is not a readable ZIP archive.');
	}
	// The 64-bit entry count is a BigInt: it can exceed Number.MAX_SAFE_INTEGER, and
	// a lossy read is precisely the sort of value this pass must not act on.
	const wide = buffer.readBigUInt64LE(zip64Offset + 32);
	if (wide > BigInt(maxEntries)) throw new Error('Word document contains too many entries.');
}

/** Exported for the same reason as the caps above: this is the 40-line ZIP
 * guard, and its own ceiling argument is what makes each of its three failure
 * branches reachable in a test without building a 200 MB archive. */
export async function assertDocxArchiveSize(
	entries: readonly unknown[],
	maxBytes = MAX_DOCX_UNCOMPRESSED_BYTES,
	// BOTH ceilings as parameters, for the reason the block above gives for
	// exporting them: the tests cross-check them against each other and against
	// `cap + 1`. Parameterising one and hard-coding the other meant moving
	// `MAX_DOCX_ENTRIES` silently changed this function while
	// `assertDocxEntryCountFromTrailer` kept the old number — the "one value, two
	// spellings" shape the exported-constant decision exists to prevent.
	maxEntries = MAX_DOCX_ENTRIES
): Promise<number> {
	if (entries.length > maxEntries) {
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

/** Enforce a UTF-8 byte cap, reporting through the SHARED `oversizeMessage`
 * builder (`constants.ts`).
 *
 * The `label` + `maxBytes` pair is the whole signature, and passing both is the
 * point: the three guards in `docxToPageContent` take a pre-built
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
	// BEFORE the parse — see `assertDocxEntryCountFromTrailer`. The 50 MB byte cap
	// above is not a substitute: it bounds the COMPRESSED size, and a STORE-only
	// archive gets ~1.15 M entries inside it, each of which costs a `ZipEntry`
	// before any module guard has run.
	assertDocxEntryCountFromTrailer(buffer);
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
					// `readAsBuffer` materialises the whole part before either ceiling
					// can look at it, and `mammoth`'s `Image` exposes no size — only
					// `readAsArrayBuffer`/`readAsBase64String`/`readAsBuffer`, all of
					// which allocate. So `MAX_IMAGE_BYTES` is a POLICY cap ("do not keep
					// this image"), NOT a memory cap, and the module used to read as
					// though it were one. The MEMORY bound is
					// `MAX_DOCX_UNCOMPRESSED_BYTES`: `assertDocxArchiveSize` above
					// streams every entry and aborts at the cap, so no single part can
					// exceed it, and the cumulative `MAX_DOCX_IMAGE_BYTES` check above
					// stops the writes well before the archive total is spent. What is
					// NOT bounded here is the peak for one oversized part — and that is
					// the archive cap's job, stated here so the next reader does not
					// move the ceiling here and assume the peak moved with it.
					//
					// The conditional is what makes that bound TRUE rather than nominal.
					// `Buffer.from(buffer)` on a value that is already a `Buffer` is a
					// full SECOND allocation over the whole part, not a view — so the
					// unconditional spelling above doubled the peak for the one image
					// the comment is about, and the 200 MB it reasons about was really
					// 400 MB. `Buffer.isBuffer` first, and the copy survives only for a
					// build whose `readAsBuffer` resolves to an `ArrayBuffer`/`Uint8Array`,
					// which is the case the branch is for.
					const parts = await image.readAsBuffer();
					const raw = Buffer.isBuffer(parts) ? parts : Buffer.from(parts);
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
	let title: string | null;
	try {
		// ORDER IS LOAD-BEARING, and the HTML cap is the one that protects
		// memory rather than merely bounding output: it is turndown's INPUT
		// budget, so checking it before `htmlToMarkdown` is what bounds turndown's
		// peak (this string + its DOM + the markdown it emits). The two caps below
		// run after the work that produced their values, so a document that trips
		// them did the work first — bounding that would need a mid-flight abort
		// budget on the injected `htmlToMarkdown` helper, which its injected
		// signature does not have. All three are OUTPUT contracts.
		assertByteLimit(result.value, MAX_DOCX_HTML_BYTES, 'Converted Word document HTML');
		const markdown = helpers.htmlToMarkdown(result.value);
		assertByteLimit(markdown, MAX_DOCX_CONTENT_BYTES, 'Converted Word document');
		content = await markdownToPageContent(markdown);
		assertByteLimit(content, MAX_DOCX_CONTENT_BYTES, 'Converted Word document');
		// `extractTitle` is INSIDE the guarded block, and that is the whole point
		// of its position. It calls the HOST-INJECTED `helpers.decodeEntities`, so a
		// throw rejects `docxToPageContent` after `writtenFiles` were written and
		// BEFORE the caller ever receives them — which makes `cleanupWritten`'s
		// list unreachable and strands every image from the run in
		// `static/uploads`. Computing the title into a local first is what keeps the
		// cleanup list reachable for every failure after the images land.
		title = extractTitle(result.value, helpers.decodeEntities);
	} catch (error) {
		await cleanupWritten();
		throw error;
	}
	return { content, title, imagesSaved: saved, writtenFiles };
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

/** First heading's text (`<h1>`…`<h6>`), entity-decoded, truncated, or null.
 *
 * A LINEAR scan for the first open tag, then the first close tag after it.
 *
 * The regex this replaced was `<h[1-6][^>]*>([\s\S]*?)<\/h[1-6]>`, and it was
 * quadratic in the worst case: `[\s\S]*?` restarts its forward scan at EVERY
 * `<h[1-6]` occurrence and only terminates at a `</h[1-6]>`, so a body of
 * `"<h1"` repeated with no closing tag cost O(n²/4). Bounding the window to
 * 64 KB tamed the constant without touching the complexity — measured at
 * 1178 ms of pinned CPU inside a 64 KB window, still growing quadratically
 * below it, on an authenticated import route whose whole design goal is
 * rejecting pathological input early (see the `MAX_DOCX_*` cluster above).
 *
 * The backtracking buys nothing: a document title lives in the FIRST heading by
 * definition, so there is no later heading worth falling through to. The accept
 * set is unchanged, and the window is still a sane bound on the lead-in — it now
 * just bounds a linear scan, so it is belt-and-braces rather than the mitigation.
 */
const TITLE_SEARCH_BYTES = 64 * 1024;

function extractTitle(html: string, decodeEntities: (s: string) => string): string | null {
	// `slice` on a JS string is by UTF-16 code unit, not bytes — the constant
	// names the budget in bytes because that is how the sibling caps are
	// expressed, and one code unit is at most 3 bytes of UTF-8, so the window
	// is conservative either way.
	const window = html.length > TITLE_SEARCH_BYTES ? html.slice(0, TITLE_SEARCH_BYTES) : html;
	// The first `<h1`…`<h6` open tag, and the first `</h1>`…`</h6>` after it.
	// `indexOf` per candidate rather than one regex: a global regex would carry
	// its own restart cost, and the backtracking was the whole problem.
	let open = -1;
	let tagEnd = -1;
	for (let i = 0; i < window.length - 2; i++) {
		if (window.charCodeAt(i) !== 60 /* < */) continue;
		const level = window.charCodeAt(i + 1);
		// `h` or `H`, then 1–6.
		if (level !== 104 && level !== 72) continue;
		const digit = window.charCodeAt(i + 2);
		if (digit < 49 || digit > 54) continue;
		open = i;
		const close = window.indexOf('>', i + 3);
		tagEnd = close < 0 ? -1 : close + 1;
		break;
	}
	if (open < 0 || tagEnd < 0) return null;
	const inner = window.slice(tagEnd);
	let closeStart = -1;
	for (let i = 0; i < inner.length - 3; i++) {
		if (inner.charCodeAt(i) !== 60 /* < */ || inner.charCodeAt(i + 1) !== 47 /* / */) continue;
		const level = inner.charCodeAt(i + 2);
		if (level !== 104 && level !== 72) continue;
		const digit = inner.charCodeAt(i + 3);
		if (digit < 49 || digit > 54) continue;
		closeStart = i;
		break;
	}
	if (closeStart < 0) return null;
	// Strip tags without breaking on `a > b`: only `<letter …>` looks like a tag.
	const text = decodeEntities(inner.slice(0, closeStart).replace(/<\/?[a-zA-Z][^>]*>/g, '')).trim();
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
