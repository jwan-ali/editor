// Link URL normalization shared by every link apply path (toolbar panel,
// hover-bubble edit form). Keeps the page's own relative URLs intact while
// making bare domains usable.

import { FILE_PROTOCOL, MAX_SHAPE_TEST_LENGTH, SAFE_PROTOCOLS } from './constants';
import { clickTransientAnchor } from './menu-dom';
import type { Editor, JSONContent } from '@tiptap/core';

import { focusedChain } from './menu-dom';
function escapeRegExp(s: string): string {
	return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
/** Single source of truth for "already has a usable protocol" — shares the
 * `constants.ts` allowlist so a URL accepted here is never stripped by SafeLink. */
const ALLOWED_URL_RE = new RegExp(
	`^(${[...SAFE_PROTOCOLS, FILE_PROTOCOL].map(escapeRegExp).join('|')}):`,
	'i'
);

/** Root-relative, dot-relative or a same-page anchor — the shapes a browser
 * resolves against the current document. Tested on the parser view so
 * `/\n//evil.com/x` is recognized as the protocol-relative URL it actually
 * becomes. Hoisted because `normalizeUrl`, `isSafeHref` and the image-src gate
 * must agree on the set: a copy-pasted prefix list is exactly how that parity
 * silently breaks. */
function isRelativeRef(view: string): boolean {
	return (
		view.startsWith('#') || view.startsWith('/') || view.startsWith('./') || view.startsWith('../')
	);
}

// Loopback hostnames with an optional port/path. Defined once because
// `normalizeUrl` and `isSafeHref` MUST agree on this set — the whole point of
// the loopback carve-out is that a pasted dev link behaves the same on both
// sides, and a copy-pasted regex is exactly how that parity silently breaks.
const LOOPBACK_RE = /^(localhost|127(?:\.\d{1,3}){3}|\[::1\])(:\d+)?([/?#].*)?$/i;

// `user@host`, tested on the parser view. The local part may not contain `@` or
// `/`, and the REPEATED host label may not contain `.` — that exclusion is
// what keeps the group from having two ways to consume the same dot run, which
// is the exponential shape this branch exists to avoid. The obvious spelling
// `(\.[^\s/@/]+)*` lets the label class swallow the `.` its own leading
// literal matches, so a run of k dots has ~2^k decompositions: `a@a.a.a…/x` was
// measured at 4.5s for 61 characters and 74s for 69, and `normalizeUrl` runs on
// every keystroke of the link form's URL field (`LinkForm.svelte`) and once per
// link token of an imported markdown document. Excluding `.` accepts exactly
// the same values with no exponential blowup.
//
// The FIRST host label, `[^\s@/]+` after the `@`, deliberately still admits
// dots, and the branch is therefore QUADRATIC in the dot count, not linear:
// with the first label greedy, `a@a.a.a.a` splits several ways. Measured on
// `'a@a' + '.a'.repeat(n) + '/x'` (the `/x` tail forces the failure that makes
// it explore every decomposition): 35ms at 3200 dots, 561ms at 12800, and
// 14.0s at 64000 — so the security conclusion did NOT hold at the length this
// branch was reachable at. It is now length-gated like the bare-domain branch
// below, sharing one ceiling.
// The DURABLE claim is `link-url.test.ts`'s budget, and it pins TWO magnitudes
// for exactly this reason: a single sample point cannot see growth. Sampling
// one point on a quadratic curve is what let the "three orders of magnitude
// under budget" reading survive next to a 56x over-budget measurement.
// Excluding `.` from the first label too would make it linear AND change the
// accept set (it would reject a bare `host`), so it is left alone
// deliberately — the gate bounds the work instead, which is what the sibling
// branch does and why the two now agree.
const MAILTO_SHAPE_RE = /^[^\s/@]+@[^\s@/]+(?:\.[^.\s@/]+)*$/;

// The ceiling these two share is `MAX_SHAPE_TEST_LENGTH` in `./constants` —
// it is there rather than here because `extensions.ts#mayHaveCodeBlock` bounds a
// third superlinear shape test with it, and a ceiling written twice is two
// ceilings that drift. The full argument is the constant's own.
// The loopback branch stays ungated (it is linear and has no overlapping
// character-class runs), so the loopback/`isSafeHref` parity holds at any length.

// something-dot-something TLD-ish at the start, no spaces, with an optional
// path/query/fragment tail. Hoisted beside the other shape patterns so all
// three read as one block, and paired with the length gate at the call site.
const BARE_DOMAIN_SHAPE_RE = /^[^\s/]+\.[^\s/]{2,}([/?#].*)?$/;

// File-ish suffixes that share the bare-domain shape (`notes.md` vs
// `example.com`). Matched only when the value carries no path/query/fragment
// — `docs/report.pdf` never reaches the domain branch (it contains a slash).
const FILE_LIKE_EXTENSIONS = new Set([
	'md',
	'markdown',
	'txt',
	'pdf',
	'doc',
	'docx',
	'xls',
	'xlsx',
	'ppt',
	'pptx',
	'csv',
	'json',
	'xml',
	'yml',
	'yaml',
	'log',
	'png',
	'jpg',
	'jpeg',
	'gif',
	'svg',
	'webp',
	'avif',
	'ico',
	'bmp',
	'heic',
	'heif',
	'mp3',
	'mp4',
	'wav',
	'avi',
	'mov',
	'webm',
	'ogg',
	'zip',
	'tar',
	'gz',
	'tgz',
	'rar',
	'7z',
	'tex',
	'epub',
	'html',
	'htm',
	'css',
	'js',
	'mjs',
	'cjs',
	'ts',
	'map',
	'woff',
	'woff2',
	'ttf',
	'otf',
	'eot'
]);

/**
 * Every code point stripped before the scheme test, as ONE class.
 *
 * A STRICT SUPERSET of `@tiptap/extension-link`'s own
 * `UNICODE_WHITESPACE_PATTERN` (`[\0- \xA0\u1680\u180E\u2000-\u2029\u205F\u3000]`),
 * which is the set the RENDER path applies before writing the attribute. That
 * direction matters: this module decides what gets STORED, tiptap's decides what
 * gets rendered, and a store gate narrower than the render gate means a value can
 * be accepted here that a different reader would reject there — two answers to
 * "is this URL safe", which is the disagreement the extra coverage is buying.
 *
 * It used to be `[\x00-\x20\x7F]` — C0 and space only — while `parserView`'s own
 * docstring below claimed "whitespace is stripped everywhere". The gap was real
 * and reachable from the STORE path: `javascript\u200B:alert(1)` fails the
 * `^[a-z][a-z0-9+.-]*:` scheme test (ZWSP is not in `[a-z0-9+.-]`), so
 * `isSafeHref` read it as "scheme-less, therefore a relative path" and returned
 * `true`. `SafeLink`'s `isAllowedUri` strips U+200B and rejects the same string.
 * `applyLink` stored it.
 *
 * Not exploitable today — ProseMirror's `setAttribute` and `generateHTML`'s
 * `&`-escaping both keep the entity literal, so the reader got
 * `href="&amp;#106;avascript:alert(1)"` — but that is a property of two other
 * libraries' serialisers, not of this gate, and the failure mode of a future
 * change in either is silent acceptance rather than a caught rejection.
 *
 * `\s` is NOT the answer here: JavaScript's `\s` covers BOM and NNBSP but
 * **excludes** U+200B, U+200C and U+180E (removed from the class in ES5), which
 * is why the list is spelled out rather than delegated.
 *
 * DEL is kept from the previous class even though tiptap's omits it: it is a C0
 * control, browsers drop it from URLs, and stripping it on the store side costs
 * nothing.
 */
const URL_IGNORED_RE = /[\0- \x7F\u00A0\u1680\u180E\u2000-\u202F\u205F\u3000\uFEFF]/g;

/**
 * What the URL parser actually sees for `raw`: {@link URL_IGNORED_RE} removed
 * everywhere (the parser drops tab/LF/CR mid-string and trims leading and
 * trailing C0+space), then `\` folded to `/` — the parser treats a
 * backslash as a path separator for every *special* scheme, which is every
 * scheme a relative value here can resolve against.
 *
 * Every prefix branch in this module decides on this view, never on the raw
 * string. Otherwise `/\n//evil.com/x` and `/\/evil.com/x` both read as
 * "root-relative" and the browser resolves them to `//evil.com/x` —
 * cross-origin. Not an XSS vector (a `\` can never *start* a scheme, so
 * `javascript:` still cannot execute) but it breaks the contract this module
 * documents, and it lets `normalizeUrl` return a value that *looks* local
 * while navigating off-origin.
 */
function parserView(raw: string): string {
	return raw.replace(URL_IGNORED_RE, '').replace(/\\/g, '/');
}

/**
 * Normalize a user-typed URL for the `link` mark:
 * - trims whitespace
 * - prepends `https://` for bare domains (`example.com/x`, `www.example.com`)
 * - prepends `mailto:` for `user@host` shapes
 * - leaves anything already absolute (`https:`, `http:`, `mailto:`, `tel:`),
 *   anchors (`#x`), and site-relative paths (`/x`, `../x`) untouched
 * - empty/null returns '' so callers can treat it as "remove link"
 *
 * The scheme test runs against a C0/DEL/whitespace-stripped copy (the same
 * rule as `isSafeHref` — the URL parser drops those at click time, so
 * `https:\t//x` must normalize as https, not as a bare domain) and a
 * scheme-matched URL returns the stripped candidate, mirroring what
 * `SafeLink` stores.
 *
 * Internal spaces are preserved in the RETURNED value (a relative
 * `my notes/page` stays verbatim — the browser encodes it on click), while
 * the scheme TEST strips them everywhere so `java\tscript:` cannot hide an
 * executable protocol behind whitespace. Same split as `isSafeHref`, which
 * only ever tests (it returns a boolean, never a URL).
 *
 * The relative-prefix branch decides on the parser view too, so
 * `\\evil.com/x` is returned verbatim (it IS protocol-relative, and the
 * browser navigates to `evil.com`) rather than gaining an `https://` prefix
 * that would make it display as a path while navigating off-origin.
 *
 * NOT a safety gate. An unschemed `host:port` shape (`intranet:3000`) is
 * indistinguishable from an executable scheme, so `normalizeUrl` returns it
 * verbatim and `isSafeHref` rejects it afterwards. Always pair the two
 * (`isSafeHref(normalizeUrl(x))`), or use `safeHrefOrNull` which is the
 * single two-step gate.
 */
export function normalizeUrl(raw: string | null | undefined): string {
	const value = raw?.trim() ?? '';
	if (!value) return '';
	const view = parserView(value);
	if (!view) return '';
	if (ALLOWED_URL_RE.test(view)) return view;
	if (isRelativeRef(view)) return value;
	// Dotless hosts (`user@localhost`, `user@intranet`) count too — without
	// this they fall through as relative paths and resolve to a 404.
	// The regex requires the literal `@` itself, so no second `includes('@')`
	// guard is needed. Tested against the parser view, like every other
	// prefix branch: `\s` does not match the C0 range below `\x0e` or DEL,
	// so the raw value would carry a `\x00` through into the stored href and
	// into a `mailto:` the browser reads as a different local part.
	// (See `MAILTO_SHAPE_RE` for why the host labels exclude `.`, and why this
	// branch is length-gated where the loopback one is not.)
	if (view.length <= MAX_SHAPE_TEST_LENGTH && MAILTO_SHAPE_RE.test(view)) return `mailto:${view}`;
	// Dev-server/loopback shapes without a scheme (`localhost:3000/x`,
	// `127.0.0.1:4000`, `[::1]:4000`): the bare-domain branch below needs a
	// dot, so without this they stay scheme-less and resolve as relative
	// paths (404) even though `isSafeHref` accepts them. Normalize to http.
	if (LOOPBACK_RE.test(view)) return `http://${view}`;
	// The `{2,}` floor rejects single-char suffixes (`a.b`, filenames like
	// `notes.c`) so only plausible TLDs gain `https://`. Filenames
	// (`notes.md`, `report.pdf`) match the same shape — when there
	// is no path/query/fragment and the suffix is a known file extension,
	// leave the value verbatim instead of pointing it at a bogus https host.
	// Custom-host ports (`intranet:3000`) intentionally fall through verbatim
	// here AND fail `isSafeHref` (unknown `intranet:` scheme): an unschemed
	// `host:port` is indistinguishable from an executable scheme, so the safe
	// default is reject — use `http://intranet:3000` explicitly. Loopback
	// (`localhost`, `127.x`, `[::1]`) is the deliberate exception, allowlisted
	// in both functions.
	// Tested against the parser view: on the raw value `x.com\x00/../evil`
	// matched this branch and came back as
	// `https://x.com\x00/../../evil`, which the browser resolves to
	// `https://evil/` — the exact "looks local, navigates off-origin" shape
	// the view exists to prevent. Length-bounded because this pattern backtracks
	// quadratically, like the mailto one — see `MAX_SHAPE_TEST_LENGTH`.
	//
	// Only the DECISION runs on the view; the filename it returns does not.
	// `view` has every space removed, so returning it silently RENAMED the
	// file: `normalizeUrl('my notes.md')` → `'mynotes.md'`, and through
	// `safeHrefOrNull` that corrupted path was written into the document. A
	// bare spaced filename reaches this branch rather than the
	// `isRelativeRef` one above — it has no `.`/`/` prefix to match on — which
	// is why the two halves were fenced by separate tests and the conjunction
	// was not. `value`, because this branch's whole contract is the comment
	// above: "leave the value verbatim", and the function's own docstring
	// promises internal spaces survive into the returned value. The URL parser
	// percent-encodes an interior space rather than dropping it, so there is
	// nothing here that needs stripping.
	//
	// The `https://` prefix below IS a rewrite, so that one keeps the stripped
	// view — which is what the docstring's "a scheme-matched URL returns the
	// stripped candidate" clause covers. A value being re-expressed behind a
	// scheme is normalized on the way; a value being passed through is not.
	if (view.length <= MAX_SHAPE_TEST_LENGTH && BARE_DOMAIN_SHAPE_RE.test(view)) {
		const bare = /^([^\s/?#]+)$/.exec(view);
		if (bare) {
			const suffix = view.slice(view.lastIndexOf('.') + 1).toLowerCase();
			if (FILE_LIKE_EXTENSIONS.has(suffix)) return value;
		}
		return `https://${view}`;
	}
	return value;
}

/**
 * Whether `url` is safe to open/navigate to: an allowlisted absolute protocol
 * (`SAFE_PROTOCOLS` + explicit `file:`), a same-page anchor, a site-relative
 * path, or a protocol-less value (bare domain, relative file, and
 * protocol-relative `//host/…` — resolved by the browser without an
 * executable scheme, so allowed by intent) the browser resolves without a
 * scheme. Anything else (`javascript:`, `data:`, `vbscript:`, `blob:`, …) is
 * rejected. C0 controls / DEL / whitespace are stripped everywhere (not just
 * leading) before the scheme test — the URL parser drops them at click time,
 * so `java\tscript:` / `java\x00script:` must not pass as "relative"
 * (defense-in-depth alongside `SafeLink`). The relative-prefix branch tests
 * the same parser view, so a value the browser will read as
 * protocol-relative is recognized as one (`//host/…` and `/\/host/…` alike).
 */
export function isSafeHref(raw: string | null | undefined): boolean {
	if (!raw) return false;
	// `normalizeUrl` trims before it decides, so a value that trims away to
	// nothing (`'\uFEFF'`, a bare non-breaking space) would clear every test
	// below and still normalize to an empty destination. Reject it up front so
	// the two agree — `safeHrefOrNull` depends on that agreement.
	const value = raw.trim();
	if (!value) return false;
	const view = parserView(value);
	if (!view) return false;
	if (isRelativeRef(view)) return true;
	// Scheme test runs against the fully-stripped view so interior
	// obfuscation cannot hide an executable protocol.
	if (ALLOWED_URL_RE.test(view)) return true;
	// Dev-server/loopback shapes (`localhost`, `127.0.0.1`, `[::1]`, each
	// with optional port/path): no dot, so they never reach the bare-domain
	// branch — and the generic scheme test below would read `localhost:` as
	// an unknown scheme and reject them. Allowlisted explicitly: none can
	// execute script (the browser treats them as hostnames that simply fail
	// to resolve off-host), and blocking them breaks pasted dev links.
	if (LOOPBACK_RE.test(view)) return true;
	// No scheme at all → browser-resolved relative, never executable.
	if (!/^[a-z][a-z0-9+.-]*:/i.test(view)) return true;
	return false;
}

/**
 * Whether `url` is safe to use as an `<img src>`: an absolute `http(s)` URL,
 * or a document-relative path the parser will not read as protocol-relative.
 *
 * Deliberately stricter than `isSafeHref`, which allows `//host/…` for links —
 * a navigation the user can see and back out of. An image `src` is a silent
 * subresource fetch, so a protocol-relative one hands the reader's IP and
 * Referer to a third party with no visible destination. The upload/insert path
 * uses this gate; the link path uses `isSafeHref`.
 *
 * "Document-relative" — not literally "root-relative" as the name's second
 * half suggests — because the shared `isRelativeRef` prefix set also admits
 * `#anchor`, `./x` and `../x`. `./x` and `../x` resolve same-origin, so the
 * leak this predicate exists to stop (a third-party host) is still stopped.
 * `#anchor` is admitted HERE for the LINK path and rejected by
 * {@link isFetchableImageUrl} for the image path — see its docstring for why
 * the same prefix cannot serve both. The name is kept because it is the name
 * the public surface and the docs use; the accepted shape is spelled out here
 * so nobody tightens the prefix set by accident.
 *
 * Named for the *shape* it accepts, not an origin comparison: it deliberately
 * permits any `https` host (the server answers for a CDN, and rejecting
 * off-origin images would break every hosted asset). It rejects the
 * scheme-less and protocol-relative shapes, which is the whole point.
 */
export function isHttpOrRootRelativeUrl(raw: string | null | undefined): boolean {
	return relativeUrlView(raw) !== null;
}

/**
 * The normalised parser VIEW for a relative-or-http(s) URL, or `null`.
 *
 * Split out of {@link isHttpOrRootRelativeUrl} because two of its three callers
 * need the view itself and were rebuilding it: `isFetchableImageUrl` called
 * `parserView(raw.trim())` a second time to test for a `#` fragment, which on a
 * document with many stored image `src`s walks every one of them twice with two
 * extra whole-string allocations. The predicate is not long enough to justify
 * that, and its own docstring claims the module "decides on the `parserView`
 * … rather than the raw string" — so the view is now returned by the one
 * function that already built it.
 *
 * Not exported on the module barrel: it is an internal seam between two
 * predicates in this file, and `surface.test.ts` fences the barrel's surface.
 */
function relativeUrlView(raw: string | null | undefined): string | null {
	if (!raw) return null;
	const view = parserView(raw.trim());
	if (!view) return null;
	if (/^https?:\/\//i.test(view)) return view;
	// Same prefix set as `isSafeHref`, minus the protocol-relative allowance —
	// that exclusion is the entire point of this predicate.
	return isRelativeRef(view) && !view.startsWith('//') ? view : null;
}

/**
 * The two-step href gate every markdown parse path needs: reject an
 * unallowlisted protocol, then normalize. `null` means "render this as plain
 * text" — which covers both an unsafe scheme and a value that normalizes to
 * nothing, so callers cannot forget the second check (the image renderer in
 * `extensions.ts` did, and emitted `![](<>)` for it).
 *
 * **No coercion.** `String(raw ?? '')` used to sit in front of the gate, so this
 * accepted `unknown` and turned a non-string into a destination: `applyLink`
 * below and `SafeLink.parseMarkdown` are both reachable from `.docx` and markdown
 * imports, and `safeHrefOrNull({a:1})` returned `'[object Object]'` — which
 * `extensions.ts`'s image renderer then wrote into `markdownDestination(src)` as
 * `![alt](<%5Bobject%20Object%5D>)`. It cannot produce an EXECUTABLE url (the
 * scheme gate still runs, on the coerced string), so this was never a security
 * hole; it was wrong destinations plus a compile hole, because an `unknown`
 * parameter let `extensions.ts`'s image renderer pass `node.attrs?.src` — which tiptap types
 * as `any` — with no error at all. `typeof raw !== 'string'` is the same answer
 * `safe-content.ts#isSafeStringAttr` already gives, from one shared rule.
 */
export function safeHrefOrNull(raw: unknown): string | null {
	if (typeof raw !== 'string') return null;
	if (!isSafeHref(raw)) return null;
	return normalizeUrl(raw) || null;
}

/** Collapse the line terminators a markdown consumer may treat as a break.
 * `destination` collapses all `\\s` (any of them terminates a `<…>`
 * destination); title/alt collapse the line-end set only, so interior
 * spaces survive. U+2028/U+2029 are in the set — they are line terminators
 * to several markdown readers and were passing through verbatim. */
const LINE_END_RE = /[\r\n\u2028\u2029]+/g;

/**
 * Markdown serialization escapers, shared by every renderer in the module
 * (`safe-link.ts` and `extensions.ts` each carried a copy, and they
 * had already drifted). `destination` wraps in `<…>` and percent-encodes the
 * characters that would otherwise terminate or restructure the destination —
 * including `(` and `)`, without which `![a](x/a)b)` parses as a different
 * src, and whitespace, which terminates the destination outright.
 */
export function markdownDestination(value: string): string {
	const encoded = value
		.replace(/\\/g, '%5C')
		.replace(/</g, '%3C')
		.replace(/>/g, '%3E')
		.replace(/\(/g, '%28')
		.replace(/\)/g, '%29')
		.replace(/\s/g, '%20');
	return `<${encoded}>`;
}

/** Escape a markdown link/image title: backslashes and the delimiting quote. */
export function markdownTitle(value: string): string {
	return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(LINE_END_RE, ' ');
}

/**
 * Escape a value for a BRACKETED markdown position — a link/image ALT and a
 * link's TEXT are the same position, so they are the same answer.
 *
 * One implementation, and the reason is the module's own rule: two byte-identical
 * bodies under two names is a second spelling of an answer, and the pair was
 * defended by a comment arguing the opposite ("named separately … so a change to
 * one cannot silently change the other"). Two identical escapers can drift apart
 * silently — which is precisely what the comment promised they could not. One
 * implementation and two names cannot: `markdownAlt` and `markdownLinkText` are
 * aliases of this function, so each call site still reads as the position it is
 * writing to, and there is nothing left to drift.
 *
 * `[` matters as much as `]`: an unescaped opening bracket starts a link label,
 * so `![a[x](<d>)](<d2>)` does not re-parse to the same alt text — and an
 * unescaped `]` closes the position outright.
 */
function escapeMarkdownBracketed(value: string): string {
	return value
		.replace(/\\/g, '\\\\')
		.replace(/([[\]])/g, '\\$1')
		.replace(LINE_END_RE, ' ');
}

/**
 * Escape markdown link/image alt text — an ALIAS of the one bracketed escaper,
 * named for the ALT position so the `extensions.ts` image renderer reads as the
 * thing it writes.
 */
export const markdownAlt = escapeMarkdownBracketed;

/**
 * Escape markdown LINK TEXT — the SAME implementation as {@link markdownAlt},
 * aliased rather than copied, and deliberately: the two names survive so each
 * call site names its own position, while the single body is what makes "a
 * change to one silently changes the other" impossible rather than merely
 * discouraged in a comment.
 *
 * It exists at all because the escaping that reaches link text is upstream's, not
 * ours, and it has a hole: `@tiptap/markdown`'s `encodeTextForMarkdown` returns
 * the text RAW inside a `code` context. A link whose text carries a code mark
 * therefore emits its `](` unescaped, and the exported `.md` re-parses into a
 * link the editor never created. Re-import is gated (`SafeLink#parseMarkdown`
 * runs `safeHrefOrNull`), so the blast radius is a third-party consumer of the
 * download — which is exactly the audience an `.md` export has.
 */
export const markdownLinkText = escapeMarkdownBracketed;

/** Open `url` in a new tab via a transient anchor (noopener+noreferrer). No-op when
 * `url` is empty or uses a non-allowlisted protocol (e.g. `javascript:` from
 * a typed draft or legacy stored content) — see `isSafeHref`. Shared by the
 * context-menu Open action and the link form's "open draft" button. `container`
 * is where the transient anchor mounts — pass the host's container when the
 * page runs inside a shadow root (defaults to body, same seam as
 * `pickImageFile`/`downloadMarkdownFile`).
 *
 * The mount/click/remove triple is `clickTransientAnchor`'s, shared with
 * `downloadMarkdownFile`: the anchor has to be ATTACHED (older Safari/WebKit
 * ignores clicks on nodes outside the document) and it has to be REMOVED even
 * when the click throws, which is what a trailing `a.remove()` after the
 * throwing statement did not do. */
export function openInNewTab(
	url: string | null | undefined,
	container?: HTMLElement | DocumentFragment | null
): void {
	if (!url || !isSafeHref(url)) return;
	if (typeof document === 'undefined') return;
	const a = document.createElement('a');
	a.href = url;
	a.target = '_blank';
	a.rel = 'noopener noreferrer';
	clickTransientAnchor(a, container);
}

/**
 * Collapse runs of whitespace (spaces, tabs, newlines from pasted
 * selections) so a display-text comparison is not defeated by layout
 * whitespace. Internal single spaces survive — only the comparison
 * normalizes, never the stored text.
 */
function collapseWS(s: string): string {
	return s.replace(/\s+/g, ' ').trim();
}

/**
 * Apply a link from the two-field (Text + URL) dialog. The single entry
 * point for the toolbar form and the bubble edit form, so both surfaces
 * share the collapsed-caret fix:
 *
 * - Empty URL → remove the link (`extendMarkRange` + `unsetLink`), matching
 *   the single-field "clear to remove" behavior.
 * - Collapsed caret outside a link → INSERT a new linked text node at the
 *   caret (`display text || url`). Never `setLink` on a collapsed
 *   selection: that sets a stored mark, so everything typed afterwards
 *   stayed linked with no visible feedback (the bug this replaces).
 * - Range selection (or caret inside a link) with edited text → replace the
 *   target range with the new text carrying the link. The range is expanded
 *   with `extendMarkRange('link')` first so editing a collapsed link's text
 *   replaces the whole link, not just the caret.
 * - Otherwise (text unchanged / empty meaning "keep") → `extendMarkRange` +
 *   `setLink`, the historical selection path.
 */
export function applyLink(
	editor: Editor,
	rawUrl: string | null | undefined,
	rawText: string | null | undefined
): 'applied' | 'removed' | 'failed' {
	// Both "no URL given" and "URL rejected" land here: an empty field is the
	// documented way to clear a link, and an unallowlisted scheme must not
	// leave a live mark behind either.
	const removeLink = (): 'removed' | 'failed' =>
		focusedChain(editor).extendMarkRange('link').unsetLink().run() === false ? 'failed' : 'removed';
	// `safeHrefOrNull`, not a hand-rolled pair: this is the path that WRITES an
	// `href` into the document, and the ORDER matters as much as the check —
	// the module's stated contract is reject-then-normalize, and normalizing
	// first inverts it. (`normalizeUrl` returns the input verbatim for an
	// unschemed `host:port`, so both orders happen to reject the same values
	// today; a second spelling in the write path is the one place a future
	// change to either half would silently skip.) The reason the gate exists at
	// all: `insertContent` with link marks bypasses tiptap's `setLink` protocol
	// filter, so an executable scheme must never be inserted verbatim.
	const url = safeHrefOrNull(rawUrl);
	if (!url) return removeLink();
	const text = rawText?.trim() ?? '';
	const sel = editor.state.selection;
	const inLink = editor.isActive('link');
	// Fresh insert: no selection to attach to, so create the linked text.
	if (sel.empty && !inLink) {
		const display = text || url;
		return focusedChain(editor)
			.insertContent({
				type: 'text',
				text: display,
				marks: [{ type: 'link', attrs: { href: url } }]
			})
			.run() === false
			? 'failed'
			: 'applied';
	}
	// Edited display text → replace the target range (expanded to the whole
	// link when the caret sits inside one). Compared whitespace-insensitively:
	// `textBetween` joins block gaps with spaces while the dialog holds raw
	// newlines, so an exact compare mis-detected unchanged multi-line text
	// as edited.
	if (text) {
		let current = '';
		if (!sel.empty) {
			try {
				current = editor.state.doc.textBetween(sel.from, sel.to, ' ');
			} catch (error) {
				// Selection out of range after unmount/schema change — treat as
				// empty. Reported rather than swallowed: unlike the other
				// catches in this module (which no-op), this one changes the
				// SHAPE of the document, because "text looks unchanged" routes
				// to `setLink` (a stored mark on the existing range) instead
				// of replacing the range.
				if (import.meta.env.DEV) {
					console.warn('Editor: could not read the selection text while applying a link.', error);
				}
				current = '';
			}
		}
		if (collapseWS(text) !== collapseWS(current)) {
			if (focusedChain(editor).extendMarkRange('link').run() === false) return 'failed';
			const { from, to } = editor.state.selection;
			const content: JSONContent = {
				type: 'text',
				text,
				marks: [{ type: 'link', attrs: { href: url } }]
			};
			const inserted =
				from === to
					? focusedChain(editor).insertContent(content).run()
					: focusedChain(editor).insertContentAt({ from, to }, content).run();
			return inserted === false ? 'failed' : 'applied';
		}
	}
	return focusedChain(editor).extendMarkRange('link').setLink({ href: url }).run() === false
		? 'failed'
		: 'applied';
}

/**
 * `isHttpOrRootRelativeUrl`, MINUS the same-page anchor.
 *
 * The prefix set is shared with the link gate on purpose — one list, so the two
 * cannot drift — but `#anchor` has to come back off for an image, and
 * `isHttpOrRootRelativeUrl` is used by BOTH paths, so the exclusion lives here
 * rather than in the shared predicate.
 *
 * `<img src="#x">` resolves against the document URL exactly as `<img src="">`
 * does: the browser fetches the current page and tries to decode it as an
 * image. `extensions.ts` already states the rule for the empty case — "Drop `src`
 * rather than blanking it: `<img src="">` is NOT inert — the browser resolves it
 * against the document URL and re-requests the current page as an image" — and a
 * fragment is the same request with a different spelling. On the store side,
 * `safe-content.ts#isStorableImageSource` inherits this predicate, so a stored
 * `{"type":"image","attrs":{"src":"#x"}}` is rejected at validation rather than
 * reaching a reader as a silent re-fetch of the page they are already on.
 *
 * `isSafeHref` KEEPS the `#` allowance: a fragment is the correct href for a
 * jump link, which is a navigation the reader can see and back out of.
 */
export function isFetchableImageUrl(raw: string | null | undefined): boolean {
	// ONE pass: `relativeUrlView` is the function that builds the parser view, and
	// this used to be the second place in the module that built one from the same
	// string. The old comment called the extra work "a length check", which it is
	// not — it is a second normalisation of untrusted input on a path the
	// stored-content audit walks once per image.
	const view = relativeUrlView(raw);
	if (view === null) return false;
	return !view.startsWith('#');
}
