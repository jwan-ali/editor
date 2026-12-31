// The parts of a Markdown link or image, escaped, and read back from what `marked` hands over. See
// docs/details/editor-markdown.md.

import { SCHEME_RE } from "./link-url.js";

/** U+2028 and U+2029 end a line for several Markdown readers. */
const LINE_END_RE = /[\r\n\u2028\u2029]+/g;

/** The `&` opening a character reference. A numeric one counts without its `;`: an HTML
 * parser still reads it, and `marked` copies it into the `href` unescaped. */
const REFERENCE_AMP_RE = /&(?=#\d|#x[\da-f]|[a-z][a-z\d]*;)/gi;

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
function markdownTitle(value: string): string {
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

/** `[text](destination "title")`, from text that is escaped already. An image is that after a `!`. */
export function markdownLink(text: string, url: string, title: unknown): string {
  // A stored title can be a number.
  const written = String(title ?? "");
  return `[${text}](${markdownDestination(url)}${written && ` "${markdownTitle(written)}"`})`;
}
