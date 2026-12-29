// Stored document → WordprocessingML, block by block. An unknown node or mark throws rather
// than being skipped. See docs/details/editor-docx.md §The Word writer.

import type { JSONContent } from "@tiptap/core";
import {
  AlignmentType,
  BorderStyle,
  Document,
  ExternalHyperlink,
  HeadingLevel,
  ImageRun,
  LevelFormat,
  Packer,
  Paragraph,
  ShadingType,
  Tab,
  Table,
  TableCell,
  TableRow,
  TextRun,
  VerticalMergeType,
  WidthType,
  type ILevelsOptions,
  type IParagraphOptions,
  type IRunOptions,
  type ParagraphChild,
} from "docx";
import JSZip from "jszip";
import { safeRenderableHrefOrNull } from "../../link-url.js";
import { TABLE_ALIGNMENTS, TEXT_ALIGNMENTS, isSafeColwidth } from "../../safe-content.js";
import { cssColorToHex } from "./css-color.js";
import { imageInfo } from "./image-size.js";

// Twips (1/1440 inch); one CSS pixel is 15.
const PAGE_WIDTH = 11906;
const PAGE_MARGIN = 1440;
const TEXT_WIDTH = PAGE_WIDTH - 2 * PAGE_MARGIN;
const TWIPS_PER_PX = 15;
const LIST_STEP = 720;
const HANGING = 360;
const QUOTE_STEP = 360;
const CELL_PADDING = 216;
const MIN_COLUMN = 360;
/** Deep nesting stops indenting here, so it never runs off the page. */
const MIN_LINE = 1440;
/** Word's list definitions have nine levels. */
const LIST_LEVELS = 9;

/** A table's grid is columns × rows, which spans make far larger than the stored cells. */
const MAX_TABLE_COLUMNS = 1000;
export const MAX_TABLE_GRID_CELLS = 50_000;

const CODE_FONT = "Courier New";
const CODE_FILL = "F2F2F2";
/** What a highlight with no colour of its own looks like in the editor. */
const DEFAULT_HIGHLIGHT = "FFFF00";

const fill = (color: string) => ({ fill: color, type: ShadingType.CLEAR, color: "auto" });
const line = (color: string, size: number, space: number) => ({
  style: BorderStyle.SINGLE,
  color,
  size,
  space,
});

const ALIGNMENT = {
  left: AlignmentType.LEFT,
  center: AlignmentType.CENTER,
  right: AlignmentType.RIGHT,
  justify: AlignmentType.JUSTIFIED,
} as const;
type Align = keyof typeof ALIGNMENT;

const HEADINGS = [
  HeadingLevel.HEADING_1,
  HeadingLevel.HEADING_2,
  HeadingLevel.HEADING_3,
  HeadingLevel.HEADING_4,
  HeadingLevel.HEADING_5,
  HeadingLevel.HEADING_6,
];

const NUMBER_FORMATS = new Map<unknown, (typeof LevelFormat)[keyof typeof LevelFormat]>([
  ["a", LevelFormat.LOWER_LETTER],
  ["A", LevelFormat.UPPER_LETTER],
  ["i", LevelFormat.LOWER_ROMAN],
  ["I", LevelFormat.UPPER_ROMAN],
]);

// Characters XML 1.0 cannot hold: one of them makes Word refuse the whole file.
const NOT_XML =
  // eslint-disable-next-line no-control-regex
  /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

const clean = (value: unknown): string =>
  typeof value === "string" ? value.replace(/\r\n?/g, "\n").replace(NOT_XML, "") : "";

const unknown = (kind: string, type: unknown) =>
  new Error(`Cannot export to Word: unknown ${kind} "${String(type)}".`);

/** Where a block sits. */
type Place = {
  /** Left indent, in twips. */
  indent: number;
  /** Width left for content after the indent. */
  width: number;
  listDepth: number;
  quoted: boolean;
  align?: Align;
  style?: string;
};

type Block = Paragraph | Table;

type Writer = {
  numbering: { reference: string; levels: ILevelsOptions[] }[];
  hasWebp: boolean;
};

function indented(place: Place, step: number): Place {
  const taken = Math.max(0, Math.min(step, place.width - MIN_LINE));
  return { ...place, indent: place.indent + taken, width: place.width - taken };
}

/** The paragraph properties every block in `place` shares. */
function paragraphProps(place: Place): IParagraphOptions {
  return {
    ...(place.indent ? { indent: { left: place.indent } } : {}),
    ...(place.quoted ? { border: { left: line("CCCCCC", 18, 8) } } : {}),
    ...(place.align ? { alignment: ALIGNMENT[place.align] } : {}),
    ...(place.style ? { style: place.style } : {}),
  };
}

/** `text` as runs: a newline is a line break and a tab is a Word tab. */
function textRuns(text: string, options: IRunOptions): TextRun[] {
  return text.split("\n").flatMap((part, index) => {
    const children = part
      .split(/(\t)/)
      .filter(Boolean)
      .map((piece) => (piece === "\t" ? new Tab() : piece));
    if (!index && !children.length) return [];
    return [new TextRun({ ...options, ...(index ? { break: 1 } : {}), children })];
  });
}

function runStyle(marks: JSONContent["marks"]): { options: IRunOptions; href: string | null } {
  const options: Record<string, unknown> = {};
  let href: string | null = null;
  for (const mark of marks ?? []) {
    const attrs = (mark.attrs ?? {}) as { color?: unknown; href?: unknown };
    const color = typeof attrs.color === "string" ? cssColorToHex(attrs.color) : null;
    switch (mark.type) {
      case "bold":
        options.bold = true;
        break;
      case "italic":
        options.italics = true;
        break;
      case "underline":
        options.underline = {};
        break;
      case "strike":
        options.strike = true;
        break;
      case "code":
        options.font = CODE_FONT;
        options.shading = fill(CODE_FILL);
        break;
      case "textStyle":
        if (color) options.color = color;
        break;
      case "highlight":
        // A colour Word cannot take still reads as highlighted.
        options.shading = fill(color ?? DEFAULT_HIGHLIGHT);
        break;
      case "link":
        // Word has no page to take `//host` from, and may read it as a network share.
        href = safeRenderableHrefOrNull(attrs.href)?.replace(/^\/{2,}/, "https://") ?? null;
        if (href) options.style = "Hyperlink";
        break;
      default:
        throw unknown("mark", mark.type);
    }
  }
  return { options: options as IRunOptions, href };
}

const positive = (value: unknown): number | null => {
  const number = typeof value === "number" || typeof value === "string" ? Number(value) : NaN;
  return Number.isFinite(number) && number > 0 ? number : null;
};

/** The picture, or its description in words when there are no bytes to embed. */
function image(node: JSONContent, widthTwips: number, writer: Writer): ParagraphChild {
  const attrs = node.attrs ?? {};
  const alt = clean(attrs.alt);
  const title = clean(attrs.title);
  const data = /^data:image\/[a-z]+(?:;[^;,]*)*;base64,/i.exec(String(attrs.src ?? ""));
  const bytes = data ? Buffer.from(String(attrs.src).slice(data[0].length), "base64") : null;
  const info = bytes && imageInfo(bytes);
  if (!bytes || !info) {
    const label = alt || title;
    return new TextRun({ text: label ? `[Image: ${label}]` : "[Image]", italics: true });
  }
  const ratio = info.height / info.width;
  const storedWidth = positive(attrs.width);
  const storedHeight = positive(attrs.height);
  let width = storedWidth ?? (storedHeight ? storedHeight / ratio : info.width);
  let height = storedHeight ?? width * ratio;
  const max = Math.floor(widthTwips / TWIPS_PER_PX);
  if (width > max) [width, height] = [max, (height * max) / width];
  if (info.type === "webp") writer.hasWebp = true;
  return new ImageRun({
    // The library's types stop at what it declares content types for; see `declareWebp`.
    type: info.type as "png",
    data: bytes,
    transformation: { width: Math.max(1, width), height: Math.max(1, height) },
    altText: { name: title || alt || "Image", title, description: alt },
  });
}

/** Inline content; neighbouring runs of one link share a hyperlink. */
function inline(nodes: JSONContent[], place: Place, writer: Writer): ParagraphChild[] {
  const out: ParagraphChild[] = [];
  let link: { href: string; runs: ParagraphChild[] } | null = null;
  const close = () => {
    if (link) out.push(new ExternalHyperlink({ link: link.href, children: link.runs }));
    link = null;
  };
  for (const node of nodes) {
    let href: string | null = null;
    let runs: ParagraphChild[];
    if (node.type === "text") {
      if (typeof node.text !== "string") throw new Error("Cannot export to Word: invalid text.");
      const style = runStyle(node.marks);
      href = style.href;
      runs = textRuns(clean(node.text), style.options);
    } else if (node.type === "hardBreak") {
      runs = [new TextRun({ break: 1 })];
    } else if (node.type === "image") {
      runs = [image(node, place.width, writer)];
    } else {
      throw unknown("node", node.type);
    }
    if (link && link.href !== href) close();
    if (!href) out.push(...runs);
    else (link ??= { href, runs: [] }).runs.push(...runs);
  }
  close();
  return out;
}

const alignOf = (value: unknown, allowed: ReadonlySet<string>): Align | undefined =>
  typeof value === "string" && allowed.has(value) ? (value as Align) : undefined;

/** A paragraph or heading. `prefix` and `props` are how a list item marks its first one. */
function textBlock(
  node: JSONContent | undefined,
  place: Place,
  writer: Writer,
  props: IParagraphOptions = {},
  prefix: ParagraphChild[] = [],
): Paragraph {
  const align = alignOf(node?.attrs?.textAlign, TEXT_ALIGNMENTS);
  // An unknown level renders as 1 in the editor.
  const level = Number(node?.attrs?.level);
  return new Paragraph({
    ...paragraphProps(place),
    ...(align ? { alignment: ALIGNMENT[align] } : {}),
    ...(node?.type === "heading" ? { heading: HEADINGS[level - 1] ?? HEADINGS[0] } : {}),
    ...props,
    children: [...prefix, ...inline(node?.content ?? [], place, writer)],
  });
}

/** Defines one ordered list's numbering and returns its name. */
function orderedNumbering(node: JSONContent, writer: Writer): string {
  const reference = `ed-ordered-${writer.numbering.length}`;
  const stored = node.attrs?.start;
  const start = typeof stored === "number" && Number.isSafeInteger(stored) ? stored : 1;
  writer.numbering.push({
    reference,
    levels: Array.from({ length: LIST_LEVELS }, (_, level) => ({
      level,
      format: NUMBER_FORMATS.get(node.attrs?.type) ?? LevelFormat.DECIMAL,
      text: `%${level + 1}.`,
      start: Math.max(0, start),
    })),
  });
  return reference;
}

function list(node: JSONContent, place: Place, writer: Writer): Block[] {
  const reference =
    node.type === "orderedList"
      ? orderedNumbering(node, writer)
      : node.type === "bulletList"
        ? "ed-bullet"
        : null;
  const body: Place = { ...indented(place, LIST_STEP), listDepth: place.listDepth + 1 };
  const level = Math.min(place.listDepth, LIST_LEVELS - 1);
  const hanging = { left: body.indent, hanging: HANGING };
  return (node.content ?? []).flatMap((item) => {
    const content = item.content ?? [];
    const first = content[0]?.type === "paragraph" ? content[0] : undefined;
    // A task's box is text, so it is still there after a re-import.
    const box = reference
      ? []
      : [new TextRun({ children: [item.attrs?.checked === true ? "☒" : "☐", new Tab()] })];
    const opener = textBlock(
      first,
      body,
      writer,
      { indent: hanging, ...(reference ? { numbering: { reference, level } } : {}) },
      box,
    );
    return [opener, ...blocks(first ? content.slice(1) : content, body, writer)];
  });
}

function codeBlock(node: JSONContent, place: Place): Paragraph {
  const code = (node.content ?? [])
    .map((child) => {
      if (child.type === "hardBreak") return "\n";
      if (child.type !== "text") throw unknown("node", child.type);
      return clean(child.text);
    })
    .join("");
  return new Paragraph({
    ...paragraphProps(place),
    style: "SourceCode",
    children: textRuns(code, {}),
  });
}

type GridCell = {
  cell?: JSONContent;
  column: number;
  span: number;
  merge?: (typeof VerticalMergeType)[keyof typeof VerticalMergeType];
};

const spanOf = (value: unknown) =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 1 ? value : 1;

/** Every row as the cells Word wants: merged continuations and short rows filled in. */
function tableGrid(rows: JSONContent[]): { grid: GridCell[][]; columns: number } {
  const tooLarge = () => new Error("Cannot export to Word: a table is too large.");
  // Rows still to be covered by a cell above, keyed by the column it starts in.
  const above = new Map<number, { rows: number; span: number }>();
  let columns = 0;
  let size = 0;
  const grid = rows.map((row) => {
    if (row.type !== "tableRow") throw unknown("table row", row.type);
    const cells = row.content ?? [];
    const out: GridCell[] = [];
    let column = 0;
    let next = 0;
    for (;;) {
      const covered = above.get(column);
      if (covered) {
        out.push({ column, span: covered.span, merge: VerticalMergeType.CONTINUE });
        if (--covered.rows === 0) above.delete(column);
        column += covered.span;
      } else {
        const ahead = Math.min(...[...above.keys()].filter((start) => start > column));
        const cell = cells[next];
        if (cell) {
          next++;
          if (cell.type !== "tableCell" && cell.type !== "tableHeader")
            throw unknown("table cell", cell.type);
          const span = Math.min(spanOf(cell.attrs?.colspan), ahead - column);
          const deep = spanOf(cell.attrs?.rowspan);
          if (deep > 1) above.set(column, { rows: deep - 1, span });
          out.push({
            cell,
            column,
            span,
            ...(deep > 1 ? { merge: VerticalMergeType.RESTART } : {}),
          });
          column += span;
        } else if (ahead < Infinity) {
          out.push({ column, span: ahead - column });
          column = ahead;
        } else break;
      }
      if (column > MAX_TABLE_COLUMNS) throw tooLarge();
    }
    columns = Math.max(columns, column);
    size += columns;
    if (size > MAX_TABLE_GRID_CELLS) throw tooLarge();
    return out;
  });
  for (const row of grid) {
    const end = row.length ? row.at(-1)!.column + row.at(-1)!.span : 0;
    if (end < columns) row.push({ column: end, span: columns - end });
  }
  return { grid, columns };
}

/** Column widths in twips: the stored pixels, and the rest of the room shared out. */
function columnWidths(grid: GridCell[][], columns: number, room: number): number[] {
  const stored = new Array<number>(columns).fill(0);
  for (const { cell, column, span } of grid.flat()) {
    const widths = cell?.attrs?.colwidth;
    if (!isSafeColwidth(widths)) continue;
    (widths as (number | null)[]).slice(0, span).forEach((width, i) => {
      if (width) stored[column + i] ||= width * TWIPS_PER_PX;
    });
  }
  const taken = stored.reduce((sum, width) => sum + width, 0);
  const unset = stored.filter((width) => !width).length;
  const share = unset ? Math.max(MIN_COLUMN, (room - taken) / unset) : 0;
  const widths = stored.map((width) => width || share);
  const total = widths.reduce((sum, width) => sum + width, 0);
  const scale = total > room ? room / total : 1;
  return widths.map((width) => Math.max(1, Math.floor(width * scale)));
}

function table(node: JSONContent, place: Place, writer: Writer): Block[] {
  const { grid, columns } = tableGrid(node.content ?? []);
  if (!columns) return [];
  const widths = columnWidths(grid, columns, place.width);
  const sum = (from: number, count: number) =>
    widths.slice(from, from + count).reduce((total, width) => total + width, 0);
  let heading = true;
  const rows = grid.map((row) => {
    heading &&= row.every(({ cell }) => cell?.type === "tableHeader");
    const cells = row.map(({ cell, column, span, merge }) => {
      const width = sum(column, span);
      const header = cell?.type === "tableHeader";
      const inside: Place = {
        indent: 0,
        width: Math.max(MIN_COLUMN, width - CELL_PADDING),
        listDepth: 0,
        quoted: false,
        align: alignOf(cell?.attrs?.align, TABLE_ALIGNMENTS),
        ...(header ? { style: "TableHeading" } : {}),
      };
      const children = blocks(cell?.content ?? [], inside, writer);
      // A Word cell has to end in a paragraph.
      if (!(children.at(-1) instanceof Paragraph))
        children.push(new Paragraph(paragraphProps(inside)));
      return new TableCell({
        children,
        width: { size: width, type: WidthType.DXA },
        ...(span > 1 ? { columnSpan: span } : {}),
        ...(merge ? { verticalMerge: merge } : {}),
        ...(header ? { shading: fill(CODE_FILL) } : {}),
      });
    });
    return new TableRow({ children: cells, ...(heading ? { tableHeader: true } : {}) });
  });
  return [
    new Table({
      rows,
      columnWidths: widths,
      width: { size: sum(0, columns), type: WidthType.DXA },
      ...(place.indent ? { indent: { size: place.indent, type: WidthType.DXA } } : {}),
    }),
  ];
}

function block(node: JSONContent, place: Place, writer: Writer): Block[] {
  switch (node.type) {
    case "paragraph":
    case "heading":
      return [textBlock(node, place, writer)];
    case "blockquote":
      return blocks(node.content ?? [], { ...indented(place, QUOTE_STEP), quoted: true }, writer);
    case "bulletList":
    case "orderedList":
    case "taskList":
      return list(node, place, writer);
    case "codeBlock":
      return [codeBlock(node, place)];
    case "horizontalRule":
      return [
        new Paragraph({ ...paragraphProps(place), border: { bottom: line("999999", 6, 1) } }),
      ];
    case "image":
      return [
        new Paragraph({
          ...paragraphProps(place),
          children: [image(node, place.width, writer)],
        }),
      ];
    case "table":
      return table(node, place, writer);
    // Outside their parent these are malformed: keep what they hold.
    case "listItem":
    case "taskItem":
    case "tableRow":
    case "tableCell":
    case "tableHeader":
      return blocks(node.content ?? [], place, writer);
    default:
      throw unknown("node", node.type);
  }
}

const INLINE: ReadonlySet<unknown> = new Set(["text", "hardBreak"]);

function blocks(nodes: JSONContent[], place: Place, writer: Writer): Block[] {
  const out: Block[] = [];
  let loose: JSONContent[] = [];
  const add = (next: Block[]) => {
    // Word joins two tables that touch.
    if (out.at(-1) instanceof Table && next[0] instanceof Table) out.push(new Paragraph({}));
    out.push(...next);
  };
  const flush = () => {
    if (loose.length) add([textBlock({ type: "paragraph", content: loose }, place, writer)]);
    loose = [];
  };
  for (const node of nodes) {
    if (node.text !== undefined && node.type !== "text") throw unknown("node with text", node.type);
    if (INLINE.has(node.type)) loose.push(node);
    else {
      flush();
      add(block(node, place, writer));
    }
  }
  flush();
  return out;
}

/** Word opens a part only with a declared content type, and the library declares none. */
async function declareWebp(docx: Buffer): Promise<Buffer> {
  const zip = await JSZip.loadAsync(docx);
  const types = "[Content_Types].xml";
  const xml = await zip.file(types)!.async("string");
  zip.file(
    types,
    xml.replace("</Types>", '<Default ContentType="image/webp" Extension="webp"/></Types>'),
  );
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
}

/** `doc` is a shape-checked, depth-capped tree with its local images already inlined. */
export async function buildDocx(doc: JSONContent, title: string): Promise<Buffer> {
  const writer: Writer = { numbering: [], hasWebp: false };
  writer.numbering.push({
    reference: "ed-bullet",
    levels: Array.from({ length: LIST_LEVELS }, (_, level) => ({
      level,
      format: LevelFormat.BULLET,
      text: ["•", "◦", "▪"][level % 3]!,
    })),
  });
  const page: Place = { indent: 0, width: TEXT_WIDTH, listDepth: 0, quoted: false };
  const children = blocks(doc.content ?? [], page, writer);
  if (!(children.at(-1) instanceof Paragraph)) children.push(new Paragraph({}));
  const document = new Document({
    title: clean(title),
    creator: "",
    lastModifiedBy: "",
    styles: {
      paragraphStyles: [
        {
          id: "SourceCode",
          name: "Source Code",
          basedOn: "Normal",
          run: { font: CODE_FONT, size: 20 },
          paragraph: { shading: fill(CODE_FILL) },
        },
        { id: "TableHeading", name: "Table Heading", basedOn: "Normal", run: { bold: true } },
      ],
    },
    numbering: { config: writer.numbering },
    sections: [
      {
        properties: {
          page: {
            size: { width: PAGE_WIDTH, height: 16838 },
            margin: {
              top: PAGE_MARGIN,
              right: PAGE_MARGIN,
              bottom: PAGE_MARGIN,
              left: PAGE_MARGIN,
            },
          },
        },
        children,
      },
    ],
  });
  const docx = await Packer.toBuffer(document);
  return writer.hasWebp ? declareWebp(docx) : docx;
}
