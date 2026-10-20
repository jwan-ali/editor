// ---------------------------------------------------------------------------
// Stored KB content → .docx, server-side (Word export only).
//
// The stored ProseMirror JSON document is serialized to HTML with the
// editor's own headless renderer (`@tiptap/html`'s `generateHTML`, over the
// same extensions as the editor — mirroring how the WordPress import parses
// markdown with the editor's own parser, see ../to-json.ts), then the
// HTML is converted to a .docx buffer by `html-to-docx`. Both are pure JS and
// dynamically imported so they only load when an export actually runs. See
// docs/details/kb-word-import-export.md.
// ---------------------------------------------------------------------------

import type { JSONContent } from '@tiptap/core';
import { readFile, stat } from 'node:fs/promises';
import { basename, resolve } from 'node:path';
import { MAX_IMAGE_BYTES, oversizeMessage } from '../../constants';
import {
	MAX_CONTENT_WALK_DEPTH,
	SAFE_DATA_IMAGE_RE,
	clampTableSpans,
	emptyDoc,
	isContentShape,
	isRecord
} from '../../safe-content';
import { MAX_DOCX_IMAGE_BYTES, MAX_DOCX_IMAGES, truncateWordTitle } from './convert';
import { DEFAULT_UPLOADS_DIR, LOCAL_UPLOAD_PREFIX } from './uploads';

function exportImageName(src: string): string | null {
	if (!src.startsWith(LOCAL_UPLOAD_PREFIX)) return null;
	const raw = src.slice(LOCAL_UPLOAD_PREFIX.length).split(/[?#]/, 1)[0] ?? '';
	let name: string;
	try {
		name = decodeURIComponent(raw);
	} catch {
		return null;
	}
	return name && basename(name) === name && name !== '.' && name !== '..' ? name : null;
}

function exportImageMime(name: string, bytes: Buffer): string | null {
	const lower = name.toLowerCase();
	if (
		lower.endsWith('.png') &&
		bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
	)
		return 'image/png';
	if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) {
		return bytes[0] === 0xff && bytes[1] === 0xd8 ? 'image/jpeg' : null;
	}
	if (
		lower.endsWith('.webp') &&
		bytes.subarray(0, 4).toString() === 'RIFF' &&
		bytes.subarray(8, 12).toString() === 'WEBP'
	)
		return 'image/webp';
	return null;
}

async function inlineLocalExportImages(
	node: JSONContent,
	uploadsDir: string,
	budget: ExportImageBudget
): Promise<JSONContent> {
	// **There is no depth cap in this function, and that is not an oversight.**
	// It used to carry `if (depth > MAX_CONTENT_WALK_DEPTH) return source` inside
	// the `Array.isArray(source.content)` arm, promising a truncated render for a
	// pathological document — but the branch was UNREACHABLE. Its only caller
	// (`pageContentToDocx`) hands it `sanitizeExportImages(...)`, and that walker
	// drops `content` at exactly `depth > MAX_CONTENT_WALK_DEPTH` with the SAME
	// imported constant, so by the time this loop runs every node past the cap
	// has `content === undefined`, `Array.isArray` is `false`, and the guard was
	// never evaluated. The rationale was therefore promising a protection this
	// function was not providing, and a reader counting arms would budget for two
	// where one existed.
	//
	// The cap that DOES hold is the caller's, and it holds under the shared number
	// rather than a second one: `sanitizeExportImages` is the outer walker and it
	// runs first at depth 0, so the tree handed over is at most
	// `MAX_CONTENT_WALK_DEPTH + 1` levels deep. That is why the `depth` parameter
	// is gone — carrying a counter whose only use was an unreachable comparison
	// would be the second spelling of the invariant the comment above states. If a
	// second caller ever appears, it inherits this bound by composing after
	// `sanitizeExportImages`, and that is the requirement the docstring records.
	const source = isRecord(node) ? node : emptyDoc();
	const attrs = isRecord(source.attrs) ? { ...source.attrs } : {};
	// Did anything about THIS node change? Only nodes on the spine to a
	// rewritten image need a fresh object — rebuilding the whole tree would
	// double peak memory on a 10 MB document and await once per node for no
	// reason.
	let changed = false;
	if (
		source.type === 'image' &&
		typeof attrs.src === 'string' &&
		attrs.src.startsWith(LOCAL_UPLOAD_PREFIX)
	) {
		changed = true;
		const name = exportImageName(attrs.src);
		if (!name) {
			attrs.src = '';
		} else {
			// `undefined` means "not looked at yet"; `null` is a CACHED negative
			// (missing, wrong magic bytes, or over the per-image cap). One `get`
			// distinguishes the two by identity — the `has()` + `get()` pair it
			// replaces could only ever agree.
			let cached = budget.cache.get(name);
			if (cached === undefined) {
				// The probe budget, NOT `budget.count`. `count` counts EMBEDDED
				// images, so it only advances on success: a document whose local
				// uploads are all missing — exactly the "host rewires `uploadsDir`"
				// case `uploads.ts` documents — advanced it zero times, and this
				// guard degenerated to one sequential `open()` per distinct name.
				// Against `MAX_PAGE_CONTENT_BYTES` that is ~125k syscalls for one
				// export, and `cache` grew one entry per name besides.
				//
				// Past the cap the name is not cached at all: caching a negative we
				// will never read is the unbounded half of the same bug, and a
				// second reference to the name re-takes this branch and returns
				// `null` without touching the disk.
				if (budget.probes >= MAX_DOCX_IMAGES || budget.bytes >= MAX_DOCX_IMAGE_BYTES) {
					cached = null;
				} else {
					budget.probes++;
					try {
						// `stat` BEFORE the read, for the same reason the probe
						// budget above counts ATTEMPTS rather than embeddings (§19:
						// when the property is "how much work did you do", count the
						// work). `readFile` buffers the WHOLE file, so the
						// `bytes.length <= MAX_IMAGE_BYTES` check that used to sit
						// after it meant a multi-GB file in `static/uploads` — an
						// operator-planted one, or one left over from before the
						// upload endpoint capped writes — was fully resident before
						// it could be rejected. It also gives the CACHE its bound,
						// below.
						const path = resolve(uploadsDir, name);
						const { size } = await stat(path);
						if (size > MAX_IMAGE_BYTES) {
							cached = null;
						} else if (budget.cacheBytes + size > MAX_DOCX_IMAGE_BYTES) {
							// The cache is bounded in BYTES, not only in entries.
							// `budget.bytes` advances only when an image is
							// EMBEDDED, so it cannot bound what the cache HOLDS:
							// a document that references 100 distinct names embeds
							// at most 50 MB of them while all 100 stayed resident as
							// base64 — about 667 MB with the current constants, and
							// reachable from ~3 KB of JSON. Past the cap the name is
							// not cached, which is the "caching a negative we will
							// never read is the unbounded half" rule above applied
							// to the POSITIVE half.
							cached = null;
						} else {
							const bytes = await readFile(path);
							const actualMime = exportImageMime(name, bytes);
							cached =
								actualMime && bytes.length <= MAX_IMAGE_BYTES
									? {
											src: `data:${actualMime};base64,${bytes.toString('base64')}`,
											bytes: bytes.length
										}
									: null;
							if (cached) budget.cacheBytes += cached.bytes;
						}
					} catch {
						cached = null;
					}
					budget.cache.set(name, cached);
				}
			}
			if (
				cached &&
				budget.count < MAX_DOCX_IMAGES &&
				budget.bytes + cached.bytes <= MAX_DOCX_IMAGE_BYTES
			) {
				budget.count++;
				budget.bytes += cached.bytes;
				attrs.src = cached.src;
			} else {
				attrs.src = '';
			}
		}
	}
	const content: JSONContent[] = [];
	if (Array.isArray(source.content)) {
		for (const child of source.content) {
			const next = await inlineLocalExportImages(child as JSONContent, uploadsDir, budget);
			if (next !== child) changed = true;
			content.push(next);
		}
	}
	if (!changed) return source as JSONContent;
	return {
		...source,
		...(Object.keys(attrs).length ? { attrs } : {}),
		...(content.length ? { content } : {})
	} as JSONContent;
}

/**
 * The walk-depth cap, shared with `safe-content.ts` (and so with the markdown
 * importer and the KB save validator). Single-sourced rather than redeclared so
 * the number cannot drift: the policies stay deliberately different — these
 * walkers truncate so a pathological document renders instead of vanishing,
 * `hasSafeContentAttributes` accepts the subtree uninspected because every
 * caller schema-validates first — but all of them now answer "is this deeper
 * than the cap?" with the same comparison, under the one imported name. A second
 * name for a value the whole module shares is the exact shape of thing that
 * later drifts, even when it does not today.
 *
 * **Past the cap this returns TRUE — returning `false` is the whole bug.** It is a
 * SHAPE check — "is this a document node tree at all" — and it is not where the
 * past-cap policy belongs, because a `false` here takes the WHOLE document down
 * with it: `safeParseContent` turns that into `emptyDoc()`, so the truncation
 * arms in `sanitizeExportImages` and `inlineLocalExportImages` below could never
 * run for the one case they exist for, and a document nested 99 blockquotes deep
 * exported as a valid, 200-OK, completely empty `.docx` while its own two
 * docstrings promised the opposite ("it truncates the subtree so the export
 * degrades instead of vanishing"). Accepting the unchecked remainder hands the
 * past-cap decision back to the one place that has a real policy for it, which
 * is what the two walkers below are.
 *
 * **The structural lines are the SHARED shape check, and they are SHARED rather
 * than restated.** `isContentShape` in `safe-content.ts` answers the same
 * question, and this function CALLS it — it did not, and the copy it used to
 * hold was missing a line.
 *
 * That missing line was the `marks` array check, and it was not cosmetic: a
 * stored document carrying `marks: [null]` passed this exporter's gate and
 * then threw `RangeError: Invalid input for Mark.fromJSON` inside ProseMirror,
 * uncaught, on a route whose own contract is "every degradation on this path is
 * a repair" (`safeParseContent` falls back to an empty document rather than
 * throwing into a 500, `isContentNode` accepts a too-deep tree so the
 * truncation arms can run, and `sanitizeExportImages` drops a remote `src`
 * rather than refusing the document). A 500 on the export route is the one
 * response this module stopped choosing.
 *
 * So the two walkers over one JSON cannot disagree about the same malformed
 * input, and the shared predicate is what makes that impossible rather than
 * merely unlikely. `hasSafeContentAttributes` in `safe-content.ts` walks the
 * same trees with the same rules, and it carries the same shape guard.
 */
function isContentNode(value: unknown, depth = 0): value is JSONContent {
	if (depth > MAX_CONTENT_WALK_DEPTH) return true;
	if (!isContentShape(value)) return false;
	return (value.content ?? []).every((child) => isContentNode(child, depth + 1));
}

export function sanitizeExportImages(node: JSONContent, depth = 0): JSONContent {
	const source = isRecord(node) ? node : emptyDoc();
	const attrs = isRecord(source.attrs) ? { ...source.attrs } : {};
	if (source.type === 'image' && typeof attrs.src === 'string') {
		const src = attrs.src.trim();
		attrs.src = src;
		// Local uploads (embedded below) or an inert `data:` image. Narrower
		// than the render gate on purpose: a remote src is not fetched, it is
		// dropped, because this exporter can only inline bytes it can read.
		if (!(src.startsWith(LOCAL_UPLOAD_PREFIX) || SAFE_DATA_IMAGE_RE.test(src))) attrs.src = '';
	}
	if (depth > MAX_CONTENT_WALK_DEPTH) {
		// Too deep to inspect further: drop the subtree rather than recurse.
		const { content: _dropped, ...shallow } = source;
		return { ...shallow, ...(Object.keys(attrs).length ? { attrs } : {}) } as JSONContent;
	}
	const content = Array.isArray(source.content)
		? source.content.map((child) => sanitizeExportImages(child as JSONContent, depth + 1))
		: undefined;
	return {
		...source,
		...(Object.keys(attrs).length ? { attrs } : {}),
		...(content ? { content } : {})
	} as JSONContent;
}

/** Parse stored content defensively: invalid JSON or a valid-JSON non-doc
 * (e.g. a persisted `{}`) falls back to an empty document instead of
 * throwing into a 500 — mirroring the editor's own `onContentError`
 * contract on the mount path (see `mount-editor.ts`). Uses console.warn as
 * the server breadcrumb (no app logger inside the portable module); callers
 * seeing repeated warnings should surface their own signal. */
function safeParseContent(content: string): JSONContent {
	if (!content) return emptyDoc();
	let parsed: unknown;
	try {
		parsed = JSON.parse(content);
		// `isContentNode` walks the whole tree, depth-capped — but past the cap it
		// ACCEPTS the remainder, so a too-deep document still reaches the walkers
		// below and is truncated there rather than replaced wholesale. Keep the
		// call inside this try so any other surprise in an attacker-shaped document
		// still degrades to an empty doc instead of a 500.
		if (!isContentNode(parsed) || parsed.type !== 'doc') {
			console.warn('Editor: stored content is not a valid document — exporting an empty document.');
			return emptyDoc();
		}
	} catch {
		console.warn('Editor: stored content is not valid JSON — exporting an empty document.');
		return emptyDoc();
	}
	return parsed;
}

/**
 * Convert stored KB content (ProseMirror JSON, '' for empty) to a .docx
 * buffer. `title` becomes the document's core-properties title (truncated —
 * core-properties carries no length limit, but an uncapped heading would
 * bloat every export). Cap shared with the import path (`WORD_TITLE_MAX`,
 * counted in UNICODE CODE POINTS — `Array.from(title).slice(0, max)`, as
 * `truncateWordTitle` in `convert.ts` documents. It is not UTF-16 length, and
 * the two disagree for any astral-plane title (an emoji in a heading is not
 * exotic), so a host budgeting a filename from the cap would be off by one
 * unit per surrogate pair).
 */
// Exported for `convert.test.ts`, which cross-checks it against the IMPORT
// caps (the export ceiling must exceed the import HTML ceiling). `server/` has
// no barrel by design, so there is no rewiring seam behind the keyword — see
// the budget-block note in `convert.ts`.
export const MAX_DOCX_EXPORT_BYTES = 100 * 1024 * 1024;

type CachedExportImage = { src: string; bytes: number };

type ExportImageBudget = {
	/** Resolved or known-unavailable, keyed by upload name. Bounded TWICE — by
	 * `MAX_DOCX_IMAGES` entries and by `MAX_DOCX_IMAGE_BYTES` of resident bytes.
	 * The entry bound alone is not a bound: the values are base64 strings, so
	 * 100 of them at the per-image ceiling is several times the export's own
	 * byte budget, held for the whole export. `cacheBytes` is the second half,
	 * because `bytes` counts only what was EMBEDDED. */
	cache: Map<string, CachedExportImage | null>;
	/** Bytes of base64 held by `cache`, charged when an entry is added. */
	cacheBytes: number;
	/** Distinct names READ from disk this export. Advances on ATTEMPT, which is
	 * what bounds the I/O; `count` below advances on SUCCESS, which is what
	 * bounds the embedded bytes. Two counters because those are two questions. */
	probes: number;
	count: number;
	bytes: number;
};

export async function pageContentToDocx(
	content: string,
	title: string,
	uploadsDir = DEFAULT_UPLOADS_DIR
): Promise<Buffer> {
	// **What is gated here, and what is not — stated because "the stored-content
	// audit does not run on this path" reads as a hole and is not one.**
	//
	// `hasSafeContentAttributes` is the module's STORE gate (`safe-content.ts`),
	// run by the markdown importer at `../to-json.ts` and by the KB save validator
	// on the way in. It is deliberately NOT run here, and running it would be
	// WRONG rather than merely redundant:
	//
	//  - It is the STORE gate, and its image arm is deliberately the stricter of
	//    the pair (`isStorableImageSource` excludes `data:` — inline base64 is
	//    never persisted). This path's own output is `data:` URLs: the walker below
	//    replaces every local upload with one, and `sanitizeExportImages` keeps an
	//    inert `data:` image on purpose. Auditing AFTER them would reject this
	//    function's own output; auditing BEFORE them would reject documents saved
	//    before the audit arms existed — converting a function whose contract is
	//    "always produce a file" into a 500.
	//  - It REJECTS, and every degradation on this path is a repair. `safeParseContent`
	//    falls back to an empty document rather than throwing into a 500,
	//    `isContentNode` accepts a too-deep tree so the truncation arms can run at
	//    all, and `sanitizeExportImages` DROPS a remote src rather than refusing the
	//    document. A throw is the one response this module stopped choosing.
	//
	// So the coverage is not "nothing" — it is the RENDER-side re-gate, and it runs
	// because `createExportExtensions` IS `createImportExtensions`: `generateHTML`
	// walks the same extension set the client editor renders with, so `SafeLink`'s
	// `isAllowedUri` plus its per-attribute `renderHTML` arms (`href`, `target`,
	// `rel`, `class`), `safeColor` on a `textStyle`/`highlight`, `safeTableCell`'s
	// re-derivation from `TABLE_ALIGNMENTS`, the `TEXT_ALIGNMENTS` filter on
	// `textAlign` and `withGatedCodeLanguage` all execute here exactly as they do on
	// a reader's mount. Only `sanitizeExportImages`'s image-`src` allowlist is this
	// path's own, and it is narrower than the render gate by design.
	//
	// **The one attribute no render gate covers is the table span, so it is
	// CLAMPED here rather than left to the store gate.** `MAX_TABLE_SPAN` bounds
	// `@tiptap/extension-table`'s `TableView.updateColumns`, which has no
	// `renderHTML` to gate it — and `html-to-docx` is the same shape on this path:
	// measured against the pinned converter, a cell's span drives its per-column
	// table work LINEARLY (2 → 21 kB, 20 000 → 681 kB), so `colspan: 5000000` —
	// eight digits of stored JSON — asks for a ~170 MB package and OOM'd the test
	// worker before a byte of it was written. `clampTableSpans` is the SAME repair
	// the editor mount applies, so this is one predicate answering one question at
	// two ends of the pipe; what is added here is only that this path needs the
	// repair too. Degrade, not reject, for the reason the rest of this function
	// degrades: the cell loses its absurd span and the page still exports.
	//
	// Before the clamp it was also the only attribute the STORE gate refuses that
	// this path carried through — the concrete form of "the audit does not run
	// here", and worth one sentence rather than a general hedge.
	const parsed = safeParseContent(content);
	clampTableSpans(parsed);
	const doc = await inlineLocalExportImages(sanitizeExportImages(parsed), uploadsDir, {
		cache: new Map(),
		cacheBytes: 0,
		probes: 0,
		count: 0,
		bytes: 0
	});

	const html = await docToHtml(doc);
	const { default: htmlToDocx } = await import('html-to-docx');
	// html-to-docx's parser crashes on a completely empty body (no element to
	// convert); an empty KB page still exports as an empty paragraph. The
	// second arg is the library's header/footer slot (unused → null).
	const safeTitle = truncateWordTitle(title);
	// The empty-body fallback is SCOPED to the one failure it names, and that
	// scoping is the fix.
	//
	// `docs/details/editor-urls-and-content.md` claims the fallback is "scoped to a
	// render failure, so a failed chunk load for the renderer rejects to the route
	// (a 500)". That is true of `docToHtml` above — deliberately uncaught — and it
	// was read as covering this catch too, which caught EVERYTHING: an abort or an
	// OOM on a large payload, a parser fault on gated-but-hostile markup, an
	// internal library error. Each returned a VALID, EMPTY `.docx` at HTTP 200
	// with only a `console.warn` to explain it, which is the exact shape
	// `audit-lessons §11` records ("a half-applied fix … produced a valid, empty
	// `.docx` at HTTP 200").
	//
	// So the catch now names its cause. `html-to-docx` throws on a body with no
	// element to convert, and the caller already handles that case structurally —
	// `html || '<p></p>'` below guarantees a non-empty body — so the fallback is
	// scoped to exactly that and every other throw rejects to the route.
	const EMPTY_BODY_RE = /no element|cannot convert|empty (?:body|document)/i;
	const run = (source: string): Promise<ArrayBuffer | Blob> =>
		// The widened return type is the module's own, not `html-to-docx`'s: its
		// types declare `ArrayBuffer | Blob` but the runtime in Node always yields
		// a `Buffer`, which the `Buffer.isBuffer` assertion a dozen lines below
		// re-checks. Naming the union here is what lets the `.catch` below compile
		// at all — `html-to-docx`'s declared type is not an intersection, so a
		// rejection handler typed to return one of its members does not fit.
		htmlToDocx(source, null, { title: safeTitle }) as Promise<ArrayBuffer | Blob>;
	const buf = await (run(html || '<p></p>').catch((error: unknown) => {
		const message = error instanceof Error ? error.message : String(error);
		if (!EMPTY_BODY_RE.test(message)) throw error;
		console.warn('Editor: stored content had no convertible body — exporting an empty document.');
		return run('<p></p>');
	}) as unknown as Promise<Buffer>);
	// This module statically imports `node:fs/promises` and `node:path`, so it
	// can only run in Node, where `html-to-docx` always resolves a Buffer. The
	// `instanceof Blob` branch the @types invite is unreachable here — and
	// `Buffer.from(blobAsArrayBuffer)` would throw a confusing TypeError if it
	// ever were reached. Assert once, with a message that says which library
	// changed, instead of two half-guards.
	if (!Buffer.isBuffer(buf)) {
		throw new TypeError('html-to-docx did not return a Buffer.');
	}
	if (buf.byteLength > MAX_DOCX_EXPORT_BYTES) {
		// Through the shared `oversizeMessage` builder like every other cap in
		// the module — a hand-written bare "is too large." with no number in it
		// is precisely what the builder exists to stop.
		throw new Error(
			oversizeMessage('Exported Word document', buf.byteLength, MAX_DOCX_EXPORT_BYTES)
		);
	}
	return buf;
}

async function docToHtml(doc: JSONContent): Promise<string> {
	// **Nothing here is caught.** This used to degrade a render failure to
	// `'<p></p>'`, and the comment above that catch argued it was safe because
	// it fires only for "a genuine render error on a valid tree".
	//
	// **That distinction is not available at this point** — the catch has no way
	// to know the tree was valid, because failing to render IS the evidence that
	// it was not, and nothing on this path has consulted the STORED-content gate
	// (`hasSafeContentAttributes`, which `pageContentToDocx`'s own block above
	// explains is deliberately absent here, and why). So the catch could swallow a
	// chunk-load failure from `@tiptap/html` or from the ~9 dynamic imports
	// `createExportExtensions()` performs, a `renderHTML` override's throw, and a
	// genuinely corrupt document, all as "<p></p>".
	//
	// Every one of those produced a VALID, CONTENT-FREE `.docx` at HTTP 200 and
	// lost a whole article without a word — which is the outcome this function's
	// own header says it exists to prevent, and which this module has now been
	// bitten by three times (see docs/details/editor-audit-lessons.md §11). The
	// cost of letting it reject is that one bad document cannot be exported at
	// all, which is visible, retryable and reported; the cost of swallowing it is
	// an admin downloading a file with nothing in it and never knowing.
	//
	// An EMPTY page is still exported as an empty paragraph — that is the
	// caller's `html || '<p></p>'`, below, and it is not a failure.
	const [{ generateHTML }, { createExportExtensions }] = await Promise.all([
		import('@tiptap/html'),
		import('../../extensions')
	]);
	const extensions = await createExportExtensions();
	return generateHTML(doc, extensions);
}
