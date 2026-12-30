// What a typed or stored URL becomes, and whether it is safe. See
// docs/details/editor-urls-and-content.md.

import { FILE_PROTOCOL, SAFE_PROTOCOLS } from "./constants.js";
import { clickTransientAnchor } from "./menu-dom.js";
import type { Editor, JSONContent } from "@tiptap/core";

import { focusedChain } from "./menu-dom.js";
import { reportDegradation } from "./state/defer.js";
function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
/** Single source of truth for "already has a usable protocol" — shares the
 * `constants.ts` allowlist so a URL accepted here is never stripped by SafeLink. */
const ALLOWED_URL_RE = new RegExp(
  `^(${[...SAFE_PROTOCOLS, FILE_PROTOCOL].map(escapeRegExp).join("|")}):`,
  "i",
);

/**
 * What the browser resolves against the current page. Tested on the parser view, where
 * `/\n//evil.com` is the protocol-relative URL it really is.
 */
function isRelativeRef(view: string): boolean {
  return (
    view.startsWith("#") || view.startsWith("/") || view.startsWith("./") || view.startsWith("../")
  );
}

// This machine, with an optional port and path. `normalizeUrl` and `isSafeHref` must agree on it.
const LOOPBACK_RE = /^(localhost|127(?:\.\d{1,3}){3}|\[::1\])(:\d+)?([/?#].*)?$/i;

// `user@host`, on the parser view. No dot is needed: `user@localhost` is an address too. Linear.
const MAILTO_SHAPE_RE = /^[^\s/@]+@[^\s@/]+$/;

/** A leading `scheme:` as written: what tells an absolute URL from a relative one. */
const SCHEME_RE = /^[a-z][a-z0-9+.-]*:/i;

/** The `&` opening a character reference. A numeric one counts without its `;`: an HTML
 * parser still reads it, and `marked` copies it into the `href` unescaped. */
const REFERENCE_AMP_RE = /&(?=#\d|#x[\da-f]|[a-z][a-z\d]*;)/gi;

/**
 * `name.tld` at the start, with an optional path, query or fragment: a dot after at least one
 * character, and at least two characters between it and the first `/`. Written out because the
 * pattern for it is quadratic; `link-url.dom.test.ts` holds the two together.
 */
function isBareDomainShape(view: string): boolean {
  const slash = view.indexOf("/");
  const tokenEnd = slash === -1 ? view.length : slash;
  const dot = view.indexOf(".", 1);
  return dot !== -1 && dot <= tokenEnd - 3;
}

// Endings that look like a domain and are a file: `notes.md`.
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
 * What is stripped before the scheme test. A superset of what tiptap strips, and `\s` is not
 * enough: it leaves U+200B, U+200C and U+180E. See docs/details/editor-urls-and-content.md.
 */
const URL_IGNORED_RE = /[\0- \x7F\u00A0\u1680\u180E\u2000-\u202F\u205F\u3000\uFEFF]/g;

/**
 * `raw` as the URL parser sees it: the ignored code points gone, `\` as `/`. Every decision here
 * runs on it, because `/\n//evil.com` and `/\/evil.com` only LOOK local.
 */
function parserView(raw: string): string {
  return raw.replace(URL_IGNORED_RE, "").replace(/\\/g, "/");
}

/**
 * What to STORE for a URL of a known shape: without the ignored code points, but with its plain
 * spaces, which the parser encodes. Dropping them would link to another file.
 *
 * Only for a KNOWN shape: stripping an unknown one would turn `java\tscript:` into a working
 * scheme.
 */
function storedValue(raw: string): string {
  return raw.replace(URL_IGNORED_RE, (ch) => (ch === " " ? ch : ""));
}

/**
 * A typed URL for the `link` mark: `https://` in front of a bare domain, `mailto:` in front of an
 * address, anything else as it was. `''` when empty.
 *
 * NOT a safety gate: pair it with `isSafeHref`, or use `safeHrefOrNull`. See
 * docs/details/editor-urls-and-content.md.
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
  if (MAILTO_SHAPE_RE.test(view)) return `mailto:${stored}`;
  // Without a dot or a scheme it would be read as a path on this page.
  if (LOOPBACK_RE.test(view)) return `http://${stored}`;
  // A single letter after the dot is no domain (`a.b`), and a file name is left as typed.
  // `intranet:3000` is left too and refused later: it cannot be told from a scheme.
  if (isBareDomainShape(view)) {
    const bare = /^([^\s/?#]+)$/.exec(view);
    if (bare) {
      const suffix = view.slice(view.lastIndexOf(".") + 1).toLowerCase();
      // As typed: `java\tscript:alert(1) notes.md` ends like a file, and must not be cleaned into a
      // scheme.
      if (FILE_LIKE_EXTENSIONS.has(suffix)) return value;
    }
    return `https://${stored}`;
  }
  // An unknown shape: as typed. See `storedValue`.
  return value;
}

/**
 * Safe to STORE as a link: an allowed scheme, an anchor, a path, or a value without a scheme.
 * {@link isRenderableHref} is the narrower gate for showing one. See
 * docs/details/editor-urls-and-content.md.
 */
export function isSafeHref(raw: string | null | undefined): boolean {
  if (!raw) return false;
  // `normalizeUrl` trims, so a value that is only spaces has to be refused here.
  const value = raw.trim();
  if (!value) return false;
  const view = parserView(value);
  if (!view) return false;
  if (isRelativeRef(view)) return true;
  // Scheme test runs against the fully-stripped view so interior
  // obfuscation cannot hide an executable protocol.
  if (ALLOWED_URL_RE.test(view)) return true;
  // The scheme test below would read `localhost:` as an unknown scheme.
  if (LOOPBACK_RE.test(view)) return true;
  // No scheme at all → browser-resolved relative, never executable.
  if (!SCHEME_RE.test(view)) return true;
  return false;
}

/** Two leading slashes, one of them a `\`: a network share to anything but a browser. */
const UNC_RE = /^(?:\\[\\/]|\/\\)/;

/** RENDER/OPEN answer to `isSafeHref`'s STORAGE question: identical except that
 * `file:` and UNC paths are refused. See `docs/details/editor-urls-and-content.md`. */
export function isRenderableHref(raw: string | null | undefined): boolean {
  if (typeof raw !== "string" || !isSafeHref(raw)) return false;
  if (UNC_RE.test(raw.replace(URL_IGNORED_RE, ""))) return false;
  // `parserView` so the obfuscated spellings the store gate sees through cannot
  // slip past this one instead.
  return !/^file:/i.test(parserView(raw.trim()));
}

/** `ctx.href` for a menu action: `''` in place of a URL that is not opened. */
export function actionHref(href: string | undefined): string | undefined {
  return href === undefined || isRenderableHref(href) ? href : "";
}

/**
 * The parser view of an `http(s)` URL or a path on this site, else `null`. Stricter than a link: a
 * `//host` image is fetched without a click and would hand the reader's address to a third party.
 * Any `https` host passes, because assets live on CDNs.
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
 * The gate every write path needs: refuse an unsafe scheme, then normalize. `null` means "write it
 * as plain text", and is also the answer for a value that is no string.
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

/** U+2028 and U+2029 end a line for several Markdown readers. */
const LINE_END_RE = /[\r\n\u2028\u2029]+/g;

/**
 * A Markdown destination: in `<…>`, with everything encoded that would end or restructure it.
 * Without a written scheme `&` becomes `%26`, because a reader decodes `javascript&colon;x`.
 */
export function markdownDestination(value: string): string {
  const encoded = value
    .replace(/\\/g, "%5C")
    .replace(/</g, "%3C")
    .replace(/>/g, "%3E")
    .replace(/\(/g, "%28")
    .replace(/\)/g, "%29")
    .replace(/\s/g, "%20");
  // After a written scheme a reference cannot change it, and the URL stays as it is.
  return `<${SCHEME_RE.test(encoded) ? encoded : encoded.replace(REFERENCE_AMP_RE, "%26")}>`;
}

/** Escape a link/image title. Never `\\`, which `marked` misreads: see editor-markdown.md. */
export function markdownTitle(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/\\/g, "&#92;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, '\\"')
    .replace(LINE_END_RE, " ");
}

const TITLE_REFERENCE_RE = /&(amp|lt|gt|#92);/g;
const TITLE_REFERENCES: Record<string, string> = { amp: "&", lt: "<", gt: ">", "#92": "\\" };

/** A title as `marked` hands it over: backslash escapes read, the references not. */
export function readMarkdownTitle(value: string): string {
  return value.replace(TITLE_REFERENCE_RE, (_match, name: string) => TITLE_REFERENCES[name]!);
}

/** Markdown LINK TEXT: escapes the backslash, both brackets and line ends. */
export function markdownLinkText(value: string): string {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/([[\]])/g, "\\$1")
    .replace(LINE_END_RE, " ");
}

/**
 * Markdown ALT text: the link text's set, and backticks, `&`, `<` and `>`. `marked` reads no image
 * where a backtick has no partner, which would leave HTML in the alt live. {@link readMarkdownAlt}
 * reads it back.
 */
export function markdownAlt(value: string): string {
  const encoded = value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  // After the link text's escapes, which would double this backslash.
  return markdownLinkText(encoded).replace(/`/g, "\\`");
}

/** A backslash before ASCII punctuation, or one of the references {@link markdownAlt} writes. */
const ALT_ESCAPE_RE = /\\([!-/:-@[-`{-~])|&(amp|lt|gt);/g;
const ALT_REFERENCES: Record<string, string> = { amp: "&", lt: "<", gt: ">" };

/** An image's alt text as markdown writes it, read back: `marked` hands it over unread. */
export function readMarkdownAlt(value: string): string {
  return value.replace(
    ALT_ESCAPE_RE,
    (_match, escaped: string | undefined, name: string) => escaped ?? ALT_REFERENCES[name]!,
  );
}

/**
 * Open `url` in a new tab, unless it is unsafe. Inside a shadow root, pass the container for the
 * anchor.
 */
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

/** For comparing display texts, never for storing one. */
function collapseWS(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}

/**
 * Apply the link dialog's text and URL:
 *
 * - no URL: remove the link;
 * - a caret outside a link: INSERT linked text. `setLink` there would link everything typed next;
 * - a changed text: replace the selection, or the whole link the caret is in;
 * - otherwise: set the link on what is there.
 */
export function applyLink(
  editor: Editor,
  rawUrl: string | null | undefined,
  rawText: string | null | undefined,
): "applied" | "removed" | "failed" {
  // An empty field and a refused URL alike.
  const removeLink = (): "removed" | "failed" =>
    focusedChain(editor).extendMarkRange("link").unsetLink().run() === false ? "failed" : "removed";
  // `insertContent` bypasses tiptap's own filter, so this is the gate.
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
  // Compared without regard to whitespace: `textBetween` joins blocks with spaces, and the dialog
  // holds line breaks.
  if (text) {
    // A caret in a link targets ALL of it. Compared as "", the label lost its formatting.
    if (sel.empty && focusedChain(editor).extendMarkRange("link").run() === false) return "failed";
    const target = editor.state.selection;
    let current = "";
    if (!target.empty) {
      try {
        current = editor.state.doc.textBetween(target.from, target.to, " ");
      } catch (error) {
        // Reported, because it changes what is written: "text unchanged" sets the link instead of
        // replacing the text.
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
 * Safe as an `<img src>`: `relativeUrlView` without the anchors. `<img src="#x">` fetches the
 * current page and tries to read it as an image. A link keeps them.
 */
export function isFetchableImageUrl(raw: string | null | undefined): boolean {
  const view = relativeUrlView(raw);
  if (view === null) return false;
  return !view.startsWith("#");
}
