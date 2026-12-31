// Colour, highlight and alignment, checked where they are read and written. Type-only tiptap imports,
// as in `extensions.ts`.

import type { Extensions } from "@tiptap/core";
import { isSafeCssColor } from "./constants.js";
import { TEXT_ALIGNMENTS } from "./safe-content.js";
// Not `warnOnce` from the menus, which would bring in every icon and a cycle.
import { reportDegradation } from "./state/defer.js";

type AnyExtension = Extensions[number];
/** Passed in, because tiptap loads late. */
type CoreGetStyleProperty = (typeof import("@tiptap/core"))["getStyleProperty"];

/**
 * `textAlign` writes only a known alignment: upstream puts the stored value into `style` unchecked.
 * It repeats upstream's `addGlobalAttributes`, which cannot be extended from outside; only
 * `renderHTML` differs. `extensions.dom.test.ts` pins it.
 */
export function safeTextAlign(align: AnyExtension): AnyExtension {
  return align.extend({
    addGlobalAttributes() {
      const options = this.options as {
        types: string[];
        alignments: string[];
        defaultAlignment: string | null;
      };
      // One list for reading and writing. A value the host configures and the safety set lacks
      // would otherwise be read and then lost at render.
      const allowed = options.alignments.filter((value) => TEXT_ALIGNMENTS.has(value));
      for (const dropped of options.alignments) {
        if (TEXT_ALIGNMENTS.has(dropped)) continue;
        if (reportedDropped.has(dropped)) continue;
        reportedDropped.add(dropped);
        reportDegradation(droppedTextAlignWarning(dropped));
      }
      return [
        {
          types: options.types,
          attributes: {
            textAlign: {
              default: options.defaultAlignment,
              parseHTML: (element: { style?: { textAlign?: string } }) => {
                const alignment = element.style?.textAlign;
                return alignment && allowed.includes(alignment)
                  ? alignment
                  : options.defaultAlignment;
              },
              renderHTML: (attrs: Record<string, unknown>) => {
                const value = attrs.textAlign;
                if (typeof value !== "string" || !TEXT_ALIGNMENTS.has(value)) return {};
                return { style: `text-align: ${value}` };
              },
            },
          },
        },
      ];
    },
  });
}

/** This runs on every schema build. */
const reportedDropped = new Set<string>();

/** Named, DEV-only, once per value. */
function droppedTextAlignWarning(value: string): string {
  return (
    `Editor: TextAlign alignments includes "${value}", which this module cannot render. ` +
    `It is dropped at parse time and never reaches the document. ` +
    `The renderable set is TEXT_ALIGNMENTS — see docs/details/editor-urls-and-content.md.`
  );
}

function safeColor(value: unknown): string | null {
  return isSafeCssColor(value) ? value.trim() : null;
}

/** The `color` attribute of a text-colour or highlight mark: checked on the way in and out, and
 * written as `dataName` beside its inline style. `readOther` is the fallback for foreign HTML. */
function colorAttribute(
  dataName: string,
  readOther: (element: HTMLElement) => string | null | undefined,
  style: (color: string) => string,
) {
  return {
    default: null,
    parseHTML: (element: HTMLElement) =>
      safeColor(element.getAttribute(dataName) || readOther(element)),
    renderHTML: (attributes: { color?: string | null }) => {
      const color = safeColor(attributes.color);
      return color ? { [dataName]: color, style: style(color) } : {};
    },
  };
}

/** Color, highlight and alignment, in the order the schema needs. */
export function stylingExtensions(
  parts: {
    TextStyle: AnyExtension;
    Color: AnyExtension;
    Highlight: AnyExtension;
    TextAlign: { configure: (opts: { types: string[] }) => AnyExtension };
  },
  readStyleProperty: CoreGetStyleProperty,
): Extensions {
  const color = parts.Color.extend({
    addGlobalAttributes() {
      return [
        {
          types: this.options.types,
          attributes: {
            color: colorAttribute(
              "data-ed-color",
              (element) =>
                element.style.getPropertyValue("--ed-authored-color") || element.style.color,
              (color) => `--ed-authored-color: ${color}`,
            ),
          },
        },
      ];
    },
  });
  const highlight = parts.Highlight.configure({ multicolor: true }).extend({
    addAttributes() {
      return {
        // A token, so that the host's theme applies, with a fallback for output that has no
        // stylesheet, such as the DOCX export.
        color: colorAttribute(
          "data-ed-highlight",
          (element) =>
            element.getAttribute("data-color") || readStyleProperty(element, "background-color"),
          (color) => `background-color: ${color}; color: var(--ed-on-tint, #171717)`,
        ),
      };
    },
  });
  return [
    parts.TextStyle,
    color,
    highlight,
    safeTextAlign(parts.TextAlign.configure({ types: ["heading", "paragraph"] })),
  ];
}
