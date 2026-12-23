// Link URL normalization shared by every link apply path (toolbar panel,
// hover-bubble edit form). Keeps the page's own relative URLs intact while
// making bare domains usable.
//
// See docs/details/editor-urls-and-content.md.

import { FILE_PROTOCOL, SAFE_PROTOCOLS } from "./constants";
import { clickTransientAnchor } from "./menu-dom";
import type { Editor, JSONContent } from "@tiptap/core";

import { focusedChain } from "./menu-dom";
import { reportDegradation } from "./state/defer";
function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
/** Single source of truth for "already has a usable protocol" — shares the
 * `constants.ts` allowlist so a URL accepted here is never stripped by SafeLink. */
const ALLOWED_URL_RE = new RegExp(
  `^(${[...SAFE_PROTOCOLS, FILE_PROTOCOL].map(escapeRegExp).join("|")}):`,
  "i",
);

/** Root-relative, dot-relative or a same-page anchor — the shapes a browser
 * resolves against the current document. Tested on the parser view so
 * `/\n//evil.com/x` is recognized as the protocol-relative URL it actually
 * becomes. Hoisted because `normalizeUrl`, `isSafeHref` and the image-src gate
 * must agree on the set: a copy-pasted prefix list is exactly how that parity
 * silently breaks. */
function isRelativeRef(view: string): boolean {
  return (
    view.startsWith("#") || view.startsWith("/") || view.startsWith("./") || view.startsWith("../")
  );
}

// Loopback hostnames with an optional port/path. Defined once because
// `normalizeUrl` and `isSafeHref` MUST agree on this set — the whole point of
// the loopback carve-out is that a pasted dev link behaves the same on both
// sides, and a copy-pasted regex is exactly how that parity silently breaks.
const LOOPBACK_RE = /^(localhost|127(?:\.\d{1,3}){3}|\[::1\])(:\d+)?([/?#].*)?$/i;

// `user@host`, tested on the parser view. The local part may not contain `@` or
// `/`; the host may not contain whitespace, `@` or `/`. A dot is NOT required,
// which is the point: dotless hosts (`user@localhost`, `user@intranet`) are the
// reason this branch exists — without it they fall through as relative paths.
//
// **Linear, and the accept set is IDENTICAL to the pattern it replaced.**
// It used to read `/^[^\s/@]+@[^\s@/]+(?:\.[^.\s@/]+)*$/`. That trailing group
// was inert: `[^\s@/]+` already admits `.`, so it could always swallow the
// whole host and leave the group matching zero times. The group contributed no
// acceptance — only BACKTRACKING, because every dot became an extra
// decomposition of the same run. Dropping it is an identity on the accept set
// (fenced exhaustively in `link-url.dom.test.ts`) and leaves one character-class
// run per side, so the test cannot backtrack at all.
//
// See docs/details/editor-urls-and-content.md.
const MAILTO_SHAPE_RE = /^[^\s/@]+@[^\s@/]+$/;

/**
 * The bare-domain shape, tested on a PARSER VIEW: `something-dot-something`
 * TLD-ish at the start, with an optional path/query/fragment tail.
 *
 * **Linear, and the accept set is IDENTICAL to the pattern it replaced.**
 * The pattern was `/^[^\s/]+\.[^\s/]{2,}([/?#].*)?$/`, which is quadratic in
 * its raw form because `[^\s/]+` and `[^\s/]{2,}` overlap across the literal
 * `.`: every dot is a split candidate and a failure re-explores each one. On a
 * VIEW the overlap is harmless to reason about, because `parserView` strips the
 * whole ignored class — a strict superset of `\s` — so no whitespace reaches
 * here at all and the two classes both mean "no `/`". The pattern then accepts
 * `S` iff some split point `j` satisfies:
 *   - `S[0..j)` has no `/`, a dot at index >= 1 (a non-empty label before it),
 *     and >= 2 characters after that dot;
 *   - `S[j..]` is empty or starts with `/`, `?`, or `#` (the tail).
 *
 * The token therefore ends at the FIRST `/`; `?` and `#` are ordinary token
 * characters, and the tail may begin at one too. That makes the no-split path
 * (up to the first `/`, or the end) the most permissive one, so the test
 * reduces to: a dot at index >= 1 with two characters between it and the token
 * end. The witness is the FIRST such dot — if it is closer to the end than the
 * floor, every later dot is closer still.
 *
 * `link-url.dom.test.ts` fences this against the pattern over a whitespace-free
 * corpus, which is every input this module can pass it.
 */
function isBareDomainShape(view: string): boolean {
  const slash = view.indexOf("/");
  const tokenEnd = slash === -1 ? view.length : slash;
  const dot = view.indexOf(".", 1);
  return dot !== -1 && dot <= tokenEnd - 3;
}

// File-ish suffixes that share the bare-domain shape (`notes.md` vs
// `example.com`). Matched only when the value carries no path/query/fragment
// — `docs/report.pdf` never reaches the domain branch (it contains a slash).
const FILE_LIKE_EXTENSIONS = new Set([
  "md",
  "markdown",
  "txt",
  "pdf",
  "doc",
  "docx",
  "xls",
  "xlsx",
  "ppt",
  "pptx",
  "csv",
  "json",
  "xml",
  "yml",
  "yaml",
  "log",
  "png",
  "jpg",
  "jpeg",
  "gif",
  "svg",
  "webp",
  "avif",
  "ico",
  "bmp",
  "heic",
  "heif",
  "mp3",
  "mp4",
  "wav",
  "avi",
  "mov",
  "webm",
  "ogg",
  "zip",
  "tar",
  "gz",
  "tgz",
  "rar",
  "7z",
  "tex",
  "epub",
  "html",
  "htm",
  "css",
  "js",
  "mjs",
  "cjs",
  "ts",
  "map",
  "woff",
  "woff2",
  "ttf",
  "otf",
  "eot",
]);

/**
 * Every code point stripped before the scheme test, as ONE class.
 *
 * A STRICT SUPERSET of tiptap's own `UNICODE_WHITESPACE_PATTERN`, because this
 * module decides what gets STORED and tiptap's decides what gets RENDERED — a
 * narrower store gate means two answers to "is this URL safe".
 *
 * `\s` is NOT the answer: JavaScript's `\s` excludes U+200B, U+200C and U+180E.
 * See docs/details/editor-urls-and-content.md.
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
  return raw.replace(URL_IGNORED_RE, "").replace(/\\/g, "/");
}

/**
 * The value to STORE for a URL whose SHAPE IS KNOWN: the trimmed raw, minus
 * the ignored code points, EXCEPT the plain space.
 *
 * The VIEW is the right thing to DECIDE on — over-stripping is safe there —
 * but it is the WRONG thing to store, because it drops the plain space from
 * the MIDDLE of the URL. `https://example.com/my doc.pdf` became
 * `https://example.com/mydoc.pdf`: a link to a DIFFERENT resource, stored
 * without an error anywhere. The file-like branch already had this repaired by
 * returning the raw value; the other branches did not, so the two answers
 * disagreed.
 *
 * The plain space is the one ignored code point the URL parser does not DROP:
 * it percent-encodes it (`my%20doc.pdf`), so the browser resolves the value
 * the user typed. Every OTHER ignored code point — the C0 controls, DEL and
 * the Unicode spaces — is either removed by the parser (tab, LF, CR) or
 * percent-encoded in the path.
 *
 * **Only for a KNOWN shape.** Where the shape is NOT known — a value that
 * matched no branch — the RAW value is returned instead, because stripping it
 * would RESOLVE an obfuscated scheme: `java\tscript:alert(1)` would come back
 * as `javascript:alert(1)`, an executable scheme in plain sight. The gate
 * rejects both, but a normalizer that hands back an executable scheme string
 * is one refactor away from storing one.
 */
function storedValue(raw: string): string {
  return raw.replace(URL_IGNORED_RE, (ch) => (ch === " " ? ch : ""));
}

/**
 * Normalize a user-typed URL for the `link` mark: trims whitespace, prepends
 * `https://` for a bare domain and `mailto:` for a `user@host` shape, and leaves
 * an absolute URL, an anchor and a site-relative path untouched (`''` if empty).
 *
 * Every prefix branch decides on the PARSER VIEW (the ignored-code-point class
 * removed, `\` folded to `/`), and only a branch that REWRITES returns the
 * stripped value — a value passed through keeps its internal spaces.
 *
 * NOT a safety gate: always pair it with `isSafeHref`, or use `safeHrefOrNull`.
 * See docs/details/editor-urls-and-content.md.
 */
export function normalizeUrl(raw: string | null | undefined): string {
  const value = raw?.trim() ?? "";
  if (!value) return "";
  const view = parserView(value);
  if (!view) return "";
  // The DECISION runs on the view; the RETURNED value is the stored one, which
  // keeps the interior spaces the view drops. See `storedValue`.
  const stored = storedValue(value);
  if (ALLOWED_URL_RE.test(view)) return stored;
  if (isRelativeRef(view)) return stored;
  // Dotless hosts (`user@localhost`, `user@intranet`) count too — without
  // this they fall through as relative paths and resolve to a 404. The regex
  // requires the literal `@` itself, so no second `includes('@')` guard is
  // needed. Tested against the parser view, like every other prefix branch:
  // `\s` does not match the C0 range below `\x0e` or DEL, so the raw value
  // would carry a `\x00` through into the stored href and into a `mailto:`
  // the browser reads as a different local part.
  if (MAILTO_SHAPE_RE.test(view)) return `mailto:${stored}`;
  // Dev-server/loopback shapes without a scheme (`localhost:3000/x`,
  // `127.0.0.1:4000`, `[::1]:4000`): the bare-domain branch below needs a
  // dot, so without this they stay scheme-less and resolve as relative
  // paths (404) even though `isSafeHref` accepts them. Normalize to http.
  if (LOOPBACK_RE.test(view)) return `http://${stored}`;
  // The `{2,}` floor rejects single-char suffixes (`a.b`, `notes.c`) so only
  // plausible TLDs gain `https://`; a filename (`notes.md`, `report.pdf`)
  // matches the same shape and is left verbatim rather than pointed at a
  // bogus https host.
  //
  // An unschemed `host:port` (`intranet:3000`) falls through verbatim HERE and
  // fails `isSafeHref` — it is indistinguishable from an executable scheme, so
  // the safe default is reject. Loopback is the deliberate exception.
  //
  // Linear since `isBareDomainShape` replaced the quadratic pattern, so this
  // branch is no longer length-gated — a long destination is scanned once,
  // not skipped. The gate's aggregate argument (a 10 MB import is thousands
  // of destinations) is why that mattered; see
  // docs/details/editor-urls-and-content.md.
  //
  // Only the DECISION runs on the view; the STORED value is returned, because
  // the view has every space removed and would rename the file. See
  // docs/details/editor-urls-and-content.md §Which view a branch TESTS with.
  if (isBareDomainShape(view)) {
    const bare = /^([^\s/?#]+)$/.exec(view);
    if (bare) {
      const suffix = view.slice(view.lastIndexOf(".") + 1).toLowerCase();
      // The RAW value, not the stored one — and the reason is the shape
      // test's own looseness: `java\tscript:alert(1) notes.md` has a
      // `.md` suffix, so the file-like branch matched it, and stripping
      // the tab would have handed back `javascript:alert(1) notes.md` —
      // an executable scheme in plain sight. The gate rejects it either
      // way, but a normalizer must not RESOLVE an obfuscation. The
      // interior space survives because the raw value keeps it.
      if (FILE_LIKE_EXTENSIONS.has(suffix)) return value;
    }
    return `https://${stored}`;
  }
  // The shape is UNKNOWN, so the RAW value: stripping it would resolve an
  // obfuscated scheme (`java\tscript:` → `javascript:`), and the whole point
  // of this function is that the gate — not the normalizer — decides whether
  // a URL is safe. See `storedValue`.
  return value;
}

/**
 * Whether `url` is safe to STORE as a link destination: an allowlisted absolute
 * protocol (`SAFE_PROTOCOLS` + explicit `file:`), a same-page anchor, a
 * site-relative path, or a protocol-less value the browser resolves without a
 * scheme. Anything else (`javascript:`, `data:`, `vbscript:`, `blob:`, …) is
 * rejected.
 *
 * The STORE answer: {@link isRenderableHref} is the narrower render/open gate.
 *
 * C0 controls, DEL and whitespace are stripped everywhere before the scheme
 * test, so `java\tscript:` cannot pass as "relative", and the relative-prefix
 * branch tests the same parser view. See
 * docs/details/editor-urls-and-content.md.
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

/** RENDER/OPEN answer to `isSafeHref`'s STORAGE question: identical except that
 * `file:` is refused (a local path or a UNC share is a navigation the reader never
 * asked for). See `docs/details/editor-urls-and-content.md`. */
export function isRenderableHref(raw: string | null | undefined): boolean {
  if (typeof raw !== "string" || !isSafeHref(raw)) return false;
  // `parserView` so the obfuscated spellings the store gate sees through cannot
  // slip past this one instead.
  return !/^file:/i.test(parserView(raw.trim()));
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
 * predicates in this file, and `surface.dom.test.ts` fences the barrel's surface.
 */
function relativeUrlView(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const view = parserView(raw.trim());
  if (!view) return null;
  if (/^https?:\/\//i.test(view)) return view;
  // Same prefix set as `isSafeHref`, minus the protocol-relative allowance —
  // that exclusion is the entire point of this predicate.
  return isRelativeRef(view) && !view.startsWith("//") ? view : null;
}

/**
 * The two-step href gate every markdown parse path needs: reject an
 * unallowlisted protocol, then normalize. `null` means "render this as plain
 * text" — which covers both an unsafe scheme and a value that normalizes to
 * nothing, so callers cannot forget the second check (the image renderer in
 * `extensions.ts` did, and emitted `![](<>)` for it).
 *
 * **No coercion.** The gate takes `unknown` and answers `null` for a
 * non-string, so a non-string can never become a destination.
 * `typeof raw !== 'string'` is the same answer `safe-content.ts#isSafeStringAttr`
 * already gives, from one shared rule.
 *
 * See docs/details/editor-urls-and-content.md.
 */
export function safeHrefOrNull(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  if (!isSafeHref(raw)) return null;
  return normalizeUrl(raw) || null;
}

/** `safeHrefOrNull` at the render end: the store path keeps a `file:` that this
 * path refuses, so the two cannot share one helper. */
export function safeRenderableHrefOrNull(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  if (!isRenderableHref(raw)) return null;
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
    .replace(/\\/g, "%5C")
    .replace(/</g, "%3C")
    .replace(/>/g, "%3E")
    .replace(/\(/g, "%28")
    .replace(/\)/g, "%29")
    .replace(/\s/g, "%20");
  return `<${encoded}>`;
}

/** Escape a markdown link/image title: backslashes and the delimiting quote. */
export function markdownTitle(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(LINE_END_RE, " ");
}

/**
 * Escape a value for a BRACKETED markdown position — a link/image ALT and a
 * link's TEXT are the same position, so they are the same answer.
 *
 * One implementation, and the reason is the module's own rule: two byte-identical
 * bodies under two names is a second spelling of an answer, and two identical
 * escapers can drift apart silently. One implementation and two names cannot:
 * `markdownAlt` and `markdownLinkText` are aliases of this function, so each
 * call site still reads as the position it is writing to, and there is nothing
 * left to drift.
 *
 * `[` matters as much as `]`: an unescaped opening bracket starts a link label,
 * so `![a[x](<d>)](<d2>)` does not re-parse to the same alt text — and an
 * unescaped `]` closes the position outright.
 */
function escapeMarkdownBracketed(value: string): string {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/([[\]])/g, "\\$1")
    .replace(LINE_END_RE, " ");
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
  container?: HTMLElement | DocumentFragment | null,
): void {
  if (!url || !isRenderableHref(url)) return;
  if (typeof document === "undefined") return;
  const a = document.createElement("a");
  a.href = url;
  a.target = "_blank";
  a.rel = "noopener noreferrer";
  clickTransientAnchor(a, container);
}

/**
 * Collapse runs of whitespace (spaces, tabs, newlines from pasted
 * selections) so a display-text comparison is not defeated by layout
 * whitespace. Internal single spaces survive — only the comparison
 * normalizes, never the stored text.
 */
function collapseWS(s: string): string {
  return s.replace(/\s+/g, " ").trim();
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
 *   `setLink`.
 */
export function applyLink(
  editor: Editor,
  rawUrl: string | null | undefined,
  rawText: string | null | undefined,
): "applied" | "removed" | "failed" {
  // Both "no URL given" and "URL rejected" land here: an empty field is the
  // documented way to clear a link, and an unallowlisted scheme must not
  // leave a live mark behind either.
  const removeLink = (): "removed" | "failed" =>
    focusedChain(editor).extendMarkRange("link").unsetLink().run() === false ? "failed" : "removed";
  // `safeHrefOrNull`, not a hand-rolled pair: this is the path that WRITES an
  // `href` into the document, and the ORDER matters as much as the check —
  // the module's stated contract is reject-then-normalize, and normalizing
  // first inverts it. (Both orders reject the same values today, so the
  // difference is structural rather than live.) The reason the gate exists at
  // all: `insertContent` with link marks bypasses tiptap's `setLink` protocol
  // filter, so an executable scheme must never be inserted verbatim.
  const url = safeHrefOrNull(rawUrl);
  if (!url) return removeLink();
  const text = rawText?.trim() ?? "";
  const sel = editor.state.selection;
  const inLink = editor.isActive("link");
  if (sel.empty && !inLink) {
    const display = text || url;
    return focusedChain(editor)
      .insertContent({
        type: "text",
        text: display,
        marks: [{ type: "link", attrs: { href: url } }],
      })
      .run() === false
      ? "failed"
      : "applied";
  }
  // The target range is expanded to the whole link when the caret sits inside
  // one. Compared whitespace-insensitively: `textBetween` joins block gaps with
  // spaces while the dialog holds raw newlines, so an exact compare
  // mis-detected unchanged multi-line text as edited.
  if (text) {
    // A caret in a link targets ALL of it. Compared as "", the label lost its formatting.
    if (sel.empty && focusedChain(editor).extendMarkRange("link").run() === false) return "failed";
    const target = editor.state.selection;
    let current = "";
    if (!target.empty) {
      try {
        current = editor.state.doc.textBetween(target.from, target.to, " ");
      } catch (error) {
        // Selection out of range after unmount/schema change — treat as
        // empty. Reported rather than swallowed: unlike the other
        // catches in this module (which no-op), this one changes the
        // SHAPE of the document, because "text looks unchanged" routes
        // to `setLink` (a stored mark on the existing range) instead
        // of replacing the range.
        reportDegradation("could not read the selection text while applying a link.", error);
        current = "";
      }
    }
    if (collapseWS(text) !== collapseWS(current)) {
      if (focusedChain(editor).extendMarkRange("link").run() === false) return "failed";
      const { from, to } = editor.state.selection;
      const content: JSONContent = {
        type: "text",
        text,
        marks: [{ type: "link", attrs: { href: url } }],
      };
      const inserted =
        from === to
          ? focusedChain(editor).insertContent(content).run()
          : focusedChain(editor).insertContentAt({ from, to }, content).run();
      return inserted === false ? "failed" : "applied";
    }
  }
  const chain = focusedChain(editor).extendMarkRange("link").setLink({ href: url });
  // Extending selected the link; a caret goes back where it was.
  return (sel.empty ? chain.setTextSelection(sel.from) : chain).run() === false
    ? "failed"
    : "applied";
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
 * image. On the store side, `safe-content.ts#isStorableImageSource` inherits
 * this predicate, so a stored `{"type":"image","attrs":{"src":"#x"}}` is
 * rejected at validation rather than reaching a reader as a silent re-fetch of
 * the page they are already on.
 *
 * `isSafeHref` KEEPS the `#` allowance: a fragment is the correct href for a
 * jump link, which is a navigation the reader can see and back out of.
 */
export function isFetchableImageUrl(raw: string | null | undefined): boolean {
  // ONE pass: `relativeUrlView` is the function that builds the parser view, and
  // this is the only place that needs it — a second normalisation of untrusted
  // input on a path the stored-content audit walks once per image.
  const view = relativeUrlView(raw);
  if (view === null) return false;
  return !view.startsWith("#");
}
