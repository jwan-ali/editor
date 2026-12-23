import TurndownService from "turndown";

const GUTENBERG_COMMENT_RE = /<!--\s*\/?wp:[^>]*-->/g;
const SHORTCODE_RE =
  /\[(?<tag>gallery|caption|embed)[^\]]*\][\s\S]*?\[\/\k<tag>\]|\[(?:gallery|caption|embed)[^\]]*?\]/gi;
const HTML_COMMENT_RE = /<!--[\s\S]*?-->/g;
const WPAUTOP_BLOCK_RE =
  /<(h[1-6]|p|div|section|article|aside|header|footer|ul|ol|li|table|thead|tbody|tfoot|tr|td|th|pre|blockquote|figure|figcaption|iframe|audio|video|form)\b[^>]*>[\s\S]*?<\/\1>|<(hr|br|img)\b[^>]*\/?>/gi;
const PROTECT_TAG_RE = /<\/?(?:code|pre)(?:\s[^>]*)?>/gi;
const TAG_PLACEHOLDER = "\uE000";
const TAG_PLACEHOLDER_RE = /\uE000(\d+)\uE000/g;

function escapeImageAlt(value: string): string {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/\]/g, "\\]")
    .replace(/[\r\n]+/g, " ");
}

function imageDestination(value: string): string {
  if (!/[\s()<>]/.test(value)) return value;
  return `<${value.replace(/\\/g, "%5C").replace(/</g, "%3C").replace(/>/g, "%3E")}>`;
}

function codeFence(code: string): string {
  const longest = Math.max(3, ...[...code.matchAll(/`+/g)].map((match) => match[0].length + 1));
  return "`".repeat(longest);
}

function escapeTagContent(inner: string): string {
  const tags: string[] = [];
  const marked = inner.replace(PROTECT_TAG_RE, (t) => {
    tags.push(t);
    return `${TAG_PLACEHOLDER}${tags.length - 1}${TAG_PLACEHOLDER}`;
  });
  const escaped = marked.replace(/[<>]/g, (c) => (c === "<" ? "&lt;" : "&gt;"));
  return escaped.replace(TAG_PLACEHOLDER_RE, (_m, i: string) => tags[Number(i)]!);
}

const PRE_BLOCK_RE = /(<pre(?:\s[^>]*)?>)([\s\S]*?)(<\/pre>)/gi;
const CODE_ELEMENT_RE = /(<code(?:\s[^>]*)?>)([\s\S]*?)(<\/code>)/gi;

function escapeCodeMarkup(html: string): string {
  return html
    .replace(
      PRE_BLOCK_RE,
      (_m, open: string, inner: string, close: string) => open + escapeTagContent(inner) + close,
    )
    .replace(
      CODE_ELEMENT_RE,
      (_m, open: string, inner: string, close: string) => open + escapeTagContent(inner) + close,
    );
}

function stripWpMarkup(html: string): string {
  const noComments = html.replace(GUTENBERG_COMMENT_RE, "");
  return noComments.replace(SHORTCODE_RE, "");
}

function applyWpAutop(html: string): string {
  const stripped = html.replace(HTML_COMMENT_RE, "");
  let out = "";
  let cursor = 0;
  let m: RegExpExecArray | null;
  while ((m = WPAUTOP_BLOCK_RE.exec(stripped)) !== null) {
    out += wpParagraphs(stripped.slice(cursor, m.index));
    out += m[0];
    cursor = m.index + m[0].length;
  }
  return out + wpParagraphs(stripped.slice(cursor));
}

const WP_INLINE_RE =
  /<(\/?)(em|strong|b|i|a|code|span|u|s|mark|sub|sup|small|kbd|samp|var|q|cite)\b[^>]*>/gi;
const MARKER_TAG_RE = /^<(em|strong|b|i)\b/i;

function nlToBr(text: string): string {
  let out = "";
  let inlineDepth = 0;
  let cursor = 0;
  let pendingSpace = false;
  let prevTag = "";
  let m: RegExpExecArray | null;
  while ((m = WP_INLINE_RE.exec(text)) !== null) {
    const seg = text.slice(cursor, m.index);
    if (pendingSpace) {
      if (!/^\s/.test(seg)) out += " ";
      pendingSpace = false;
    }
    if (inlineDepth) {
      if (/\S/.test(seg)) {
        let s = seg;
        s = s.replace(/^\s*\n/, MARKER_TAG_RE.test(prevTag) ? "" : " ");
        s = s.replace(/\n/g, " ");
        if (m[1] && /\s$/.test(s)) {
          s = s.replace(/\s+$/, "");
          pendingSpace = true;
        }
        out += s;
      }
    } else {
      out += seg.replace(/\n/g, "<br>");
    }
    inlineDepth += m[1] ? -1 : 1;
    if (inlineDepth < 0) inlineDepth = 0;
    prevTag = m[0];
    cursor = m.index + m[0].length;
    out += m[0];
  }
  const tail = text.slice(cursor);
  if (pendingSpace && !/^\s/.test(tail)) out += " ";
  out += inlineDepth ? tail.replace(/\n/g, " ") : tail.replace(/\n/g, "<br>");
  return out;
}

function wpParagraphs(text: string): string {
  return text
    .split(/\n{2,}/)
    .map((run) => {
      let s = nlToBr(run).trim();
      s = s
        .replace(/<br\s*\/?>(?=\s*<\/[^>]+>)/gi, "")
        .replace(/(?<=<[a-zA-Z][^>]*>)\s*<br\s*\/?>/gi, "");
      s = s.replace(
        /(?<=<\/?(?:em|strong|b|i|a|code|span|u|s|mark|sub|sup|small|kbd|samp|var|q|cite)\b[^>]*>)\s*(?=<\/?(?:em|strong|b|i|a|code|span|u|s|mark|sub|sup|small|kbd|samp|var|q|cite)\b[^>]*>)/g,
        " ",
      );
      s = s.replace(/^(<br>\s*)+/, "").replace(/(\s*<br>)+$/, "");
      return s ? `<p>${s}</p>` : "";
    })
    .filter(Boolean)
    .join("\n");
}

let cachedService: TurndownService | null = null;

function service(): TurndownService {
  if (cachedService) return cachedService;
  const td = new TurndownService({
    headingStyle: "atx",
    codeBlockStyle: "fenced",
    bulletListMarker: "-",
  });

  td.addRule("figure", {
    filter: "figure",
    replacement: (content, node) => {
      const imgs = node.querySelectorAll("img");
      if (imgs.length !== 1) {
        return content.replace(/(\))!/g, "$1\n!");
      }
      const img = imgs[0];
      const caption = node.querySelector("figcaption");
      const alt = img?.getAttribute("alt") ?? "";
      const src = img?.getAttribute("src") ?? "";
      if (!src) return "";
      let md = `![${escapeImageAlt(alt)}](${imageDestination(src)})`;
      if (caption?.textContent?.trim()) {
        md += `\n*${caption.textContent.trim()}*`;
      }
      return md;
    },
  });

  td.addRule("figcaption", {
    filter: "figcaption",
    replacement: () => "",
  });

  td.addRule("barePre", {
    filter: (node) => {
      if (node.nodeName !== "PRE") return false;
      const first = node.firstChild;
      return !first || first.nodeName !== "CODE";
    },
    replacement: (_content, node) => {
      const cls = (node.getAttribute("class") ?? "").match(/language-(\S+)/);
      const language =
        (cls?.[1] ?? "") || node.getAttribute("data-enlighter-language")?.trim() || "";
      const code = (node.textContent ?? "").replace(/\n$/, "");
      const fence = codeFence(code);
      return `\n\n${fence}${language}\n${code}\n${fence}\n\n`;
    },
  });

  td.addRule("tableCell", {
    filter: ["td", "th"],
    replacement: (content) => ` ${content.replace(/\n+/g, " ").replace(/\|/g, "\\|").trim()} |`,
  });
  td.addRule("tableRow", {
    filter: "tr",
    replacement: (content) => `|${content}\n`,
  });
  td.addRule("table", {
    filter: "table",
    replacement: (content) => {
      const lines = content.trim().split("\n").filter(Boolean);
      if (lines.length === 0) return "";
      const [head, ...body] = lines;
      const cells = Math.max((head!.match(/\|/g) ?? []).length - 1, 1);
      const sep = `| ${"--- | ".repeat(cells)}`.trimEnd();
      return `\n\n${head}\n${sep}\n${body.join("\n")}\n\n`;
    },
  });

  cachedService = td;
  return td;
}

export function htmlToMarkdown(html: string): string {
  const stripped = stripWpMarkup(html);
  const normalized = applyWpAutop(stripped);
  const md = service().turndown(escapeCodeMarkup(normalized));
  return md.replace(/\n{3,}/g, "\n\n").trim();
}
