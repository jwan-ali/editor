// Word and Google Docs markup that the schema's parser would flatten or misread.
// See docs/details/editor-clipboard.md §Cleaning pasted HTML.

import { isStorableImageSource } from "./safe-content";

/** Office puts a picture of the copied text on the clipboard beside the text itself. */
export function isOfficeHtml(html: string): boolean {
  return /urn:schemas-microsoft-com:office|content=["']?(?:Word|Excel|PowerPoint)\./i.test(html);
}

/** `editorProps.transformPastedHTML`. Markup from anywhere else comes back untouched. */
export function cleanPastedHtml(html: string): string {
  const word = /mso-list|mso-highlight/i.test(html);
  const docs = html.includes("docs-internal-guid");
  if ((!word && !docs) || typeof DOMParser === "undefined") return html;
  const body = new DOMParser().parseFromString(html, "text/html").body;
  if (word) {
    wordLists(body);
    wordHighlights(body);
  }
  if (docs) {
    docsChecklists(body);
    docsSkippedLevels(body);
    docsColours(body);
  }
  return body.innerHTML;
}

/** How many `<img>`s the parser will refuse: local files, `data:`, protocol-relative. */
export function countRefusedImages(html: string): number {
  if (typeof DOMParser === "undefined" || !/<img/i.test(html)) return 0;
  const images = new DOMParser().parseFromString(html, "text/html").querySelectorAll("img[src]");
  return [...images].filter((img) => {
    // Tracking pixels and spacers are not content anyone would miss.
    const tiny = Number(img.getAttribute("width") ?? 2) <= 1;
    return !tiny && !isStorableImageSource(img.getAttribute("src"));
  }).length;
}

const style = (element: Element) => element.getAttribute("style") ?? "";

/** Word writes a list as paragraphs carrying `mso-list: l0 level2` and a typed-out marker. */
function wordLists(body: HTMLElement): void {
  const doc = body.ownerDocument;
  let open: { level: number; list: Element }[] = [];
  for (const paragraph of body.querySelectorAll("p")) {
    const level = Number(/mso-list:\s*l\d+\s+level(\d+)/i.exec(style(paragraph))?.[1]);
    if (!level) continue;
    const marker = [...paragraph.querySelectorAll("span")].find((span) =>
      /mso-list:\s*ignore/i.test(style(span)),
    );
    const typed = marker?.textContent?.trim() ?? "";
    marker?.remove();
    const counter = /^\(?(\d+|[a-z]{1,4}|[A-Z]{1,4})[.)]/.exec(typed)?.[1];
    const tag = counter ? "OL" : "UL";
    // Anything between two list paragraphs ends the list.
    if (open[0] && paragraph.previousElementSibling !== open[0].list) open = [];
    while (open.length && open.at(-1)!.level > level) open.pop();
    if (open.at(-1)?.level === level && open.at(-1)!.list.tagName !== tag) open.pop();
    if (!open.length || open.at(-1)!.level < level) {
      const list = doc.createElement(tag);
      if (Number(counter) > 1) list.setAttribute("start", counter!);
      const parent = open.at(-1)?.list.lastElementChild;
      if (parent) parent.append(list);
      else paragraph.before(list);
      open.push({ level, list });
    }
    const item = doc.createElement("li");
    const text = doc.createElement("p");
    text.style.textAlign = paragraph.style.textAlign;
    text.append(...paragraph.childNodes);
    item.append(text);
    open.at(-1)!.list.append(item);
    paragraph.remove();
  }
}

/** Highlight is read from `<mark>`; both sources write a background on a span. */
function mark(span: Element, colour: string): void {
  const marked = span.ownerDocument.createElement("mark");
  marked.setAttribute("data-color", colour);
  marked.append(...span.childNodes);
  span.append(marked);
}

/** `mso-highlight` is the highlighter pen; a plain background is shading, and stays out. */
function wordHighlights(body: HTMLElement): void {
  for (const span of body.querySelectorAll("span")) {
    const colour = /mso-highlight:\s*(#[0-9a-f]{3,8}|[a-z]+)/i.exec(style(span))?.[1];
    if (colour) mark(span, colour);
  }
}

function docsChecklists(body: HTMLElement): void {
  for (const list of body.querySelectorAll("ul")) {
    const items = [...list.children].filter((child) => child.tagName === "LI");
    if (!items.length || items.some((item) => item.getAttribute("role") !== "checkbox")) continue;
    list.setAttribute("data-type", "taskList");
    for (const item of items) {
      item.setAttribute("data-type", "taskItem");
      item.setAttribute("data-checked", String(item.getAttribute("aria-checked") === "true"));
      // The drawn checkbox.
      for (const child of [...item.children]) if (child.tagName === "IMG") child.remove();
    }
  }
}

/**
 * Docs puts a list straight inside another when levels are skipped or a selection starts deep,
 * and each would paste as an empty item. A list with no item above it makes no level.
 * After `docsChecklists`, so a checklist is not merged into plain bullets.
 */
function docsSkippedLevels(body: HTMLElement): void {
  const kind = (list: Element) => `${list.tagName} ${list.getAttribute("data-type")}`;
  for (const list of body.querySelectorAll("ul, ol")) {
    let child = list.firstElementChild;
    while (child?.matches("ul, ol")) {
      if (kind(child) === kind(list)) child.replaceWith(...child.childNodes);
      else list.before(child);
      child = list.firstElementChild;
    }
    if (!child) list.remove();
  }
}

/** Docs spells out black on every run and white or transparent behind it. */
function docsColours(body: HTMLElement): void {
  const black = /^(?:black|#(?:000){1,2}|rgb\(0,\s*0,\s*0\))$/i;
  const blank = /^(?:|transparent|white|#(?:fff){1,2}|rgb\(255,\s*255,\s*255\))$/i;
  for (const span of body.querySelectorAll("span")) {
    const { color, backgroundColor } = span.style;
    if (!blank.test(backgroundColor)) mark(span, backgroundColor);
    if (black.test(color)) span.style.removeProperty("color");
  }
}
