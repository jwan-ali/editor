// The contrast fence the module has never had.
//
// `docs/details/editor-styling-motion.md` records how it came to be needed: a
// 10px `kbd` chip shipped at 1.99:1 light / 1.59:1 dark while the rule's own
// comment calculated 8.6:1, because the comment described the fallback's ink and
// the rule used the other branch's. Nothing in the suite measured a colour, so
// the pair could only be wrong, never RED. `tokens.css` is the one place the
// light and dark values are both written down, so the pairs that render text (or
// the edge of a control) are walked here and measured.
//
// This reads the stylesheet rather than a component's computed style on purpose:
// jsdom paints nothing and resolves no cascade, so a rendering-based assertion
// would pass for every pair, which is the failure mode this file exists to end.
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { readSource } from "./testing/read-source";
import { TEXT_COLORS } from "./constants";

const CSS = readSource(resolve(import.meta.dirname, "tokens.css"));
// Most values are references to the kit's tokens, so both files are read.
const KIT_CSS = readFileSync(
  resolve(process.cwd(), "node_modules/@ja/ui/dist/components/ui/tokens.css"),
  "utf8",
).replace(/\/\*[\s\S]*?\*\//g, "");

/** The declarations of one top-level kit block. */
function kitBlock(selector: string): Theme {
  const start = KIT_CSS.indexOf(`\n${selector} {`);
  const body = KIT_CSS.slice(start, KIT_CSS.indexOf("\n}", start));
  return new Map([...body.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map((m) => [m[1]!, m[2]!.trim()]));
}
const kitLight = kitBlock(":root");
const kitDark = kitBlock('[data-theme="dark"]');

type Theme = Map<string, string>;

/**
 * Split the token file into its light and dark declarations.
 *
 * Per-LINE rather than per-rule, because the selector lists are multi-line and a
 * regex over `selector { … }` would read the list's last line as the whole
 * selector (`.code-lang-menu`, which names no theme) and lose the light block.
 * Comments are stripped FIRST: they quote the very values this file measures,
 * and a declaration-shaped line inside one would be read as the token's value.
 */
function parseThemes(source: string): { light: Theme; dark: Theme } {
  const clean = source.replace(/\/\*[\s\S]*?\*\//g, "");
  const light: Theme = new Map();
  const dark: Theme = new Map();
  const stack: string[] = [];
  let pending: string[] = [];
  for (const raw of clean.split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    if (line === "}") {
      stack.pop();
      continue;
    }
    if (line.endsWith("{")) {
      const selector = [...pending, line.slice(0, -1)].join(" ");
      pending = [];
      stack.push(selector);
      continue;
    }
    const decl = /^(--ed-[\w-]+):\s*(.+?);$/.exec(line);
    if (decl) {
      // A block is DARK if any enclosing selector in its chain says so, and
      // LIGHT only when it is the base token scope (`.tiptap-wrap` and the
      // three portalled roots). Everything else — a media query's inner
      // rule, the print pair — is deliberately not a theme value.
      const chain = stack.join(" ");
      if (/data-theme=['"]dark['"]/.test(chain)) dark.set(decl[1]!, decl[2]!.trim());
      else if (/\.tiptap-wrap/.test(chain)) light.set(decl[1]!, decl[2]!.trim());
      continue;
    }
    // Selector text continued on the next line.
    pending.push(line);
  }
  return { light, dark };
}

const { light, dark } = parseThemes(CSS);

/** `dark` INHERITS the light block: a dark-only override of one token is the
 * normal shape here. A `var()` is followed into the same theme. */
function token(theme: "light" | "dark", name: string): string | undefined {
  const value = name.startsWith("--ed-")
    ? ((theme === "dark" ? dark.get(name) : undefined) ?? light.get(name))
    : ((theme === "dark" ? kitDark.get(name) : undefined) ?? kitLight.get(name));
  const reference = value && /^var\((--[\w-]+)\)$/.exec(value);
  if (reference) return token(theme, reference[1]!);
  // The kit's softer borders: one colour mixed into another.
  const mix =
    value && /^color-mix\(in srgb, var\((--[\w-]+)\) ([\d.]+)%, var\((--[\w-]+)\)\)$/.exec(value);
  if (mix) {
    const [a, b] = [mix[1]!, mix[3]!].map((part) => toRgba(token(theme, part) ?? ""));
    const share = Number(mix[2]) / 100;
    const channel = (key: "r" | "g" | "b") => a![key] * share + b![key] * (1 - share);
    return a && b ? `rgb(${channel("r")} ${channel("g")} ${channel("b")})` : value;
  }
  // The kit's state washes: a colour mixed into `transparent` is that colour at that alpha.
  const wash =
    value && /^color-mix\(in srgb, var\((--[\w-]+)\) ([\d.]+)%, transparent\)$/.exec(value);
  const ink = wash && toRgba(token(theme, wash[1]!) ?? "");
  return ink ? `rgb(${ink.r} ${ink.g} ${ink.b} / ${wash[2]}%)` : value;
}

type Rgba = { r: number; g: number; b: number; a: number };

function toRgba(value: string): Rgba | null {
  const text = value.trim();
  const hex = /^#([0-9a-f]{3,8})$/i.exec(text);
  if (hex) {
    const digits = hex[1]!;
    const full = (
      digits.length === 3 || digits.length === 4 ? [...digits].map((d) => d + d).join("") : digits
    )!;
    if (full.length !== 6 && full.length !== 8) return null;
    const [r, g, b] = [0, 2, 4].map((i) => Number.parseInt(full.slice(i, i + 2), 16));
    const a = full.length === 8 ? Number.parseInt(full.slice(6, 8), 16) / 255 : 1;
    return { r: r!, g: g!, b: b!, a };
  }
  const rgb =
    /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:\s*[/,]\s*([\d.]+%?))?\s*\)$/i.exec(text);
  if (!rgb) return null;
  const alpha =
    rgb[4] === undefined
      ? 1
      : rgb[4].endsWith("%")
        ? Number(rgb[4].slice(0, -1)) / 100
        : Number(rgb[4]);
  return { r: Number(rgb[1]), g: Number(rgb[2]), b: Number(rgb[3]), a: alpha };
}

/** Composite a translucent colour over its backdrop — the module's dark ring is
 * `rgb(255 255 255 / 0.7)` and the tab-boundary tokens are alpha washes, so an
 * alpha value has to be resolved before it can be measured at all. */
function over(fg: Rgba, bg: Rgba): Rgba {
  if (fg.a >= 1) return fg;
  const mix = (f: number, b: number) => f * fg.a + b * (1 - fg.a);
  return { r: mix(fg.r, bg.r), g: mix(fg.g, bg.g), b: mix(fg.b, bg.b), a: 1 };
}

function luminance({ r, g, b }: Rgba): number {
  const channel = (value: number) => {
    const c = value / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

function contrast(a: Rgba, b: Rgba): number {
  const [l1, l2] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (l1! + 0.05) / (l2! + 0.05);
}

/**
 * The pairs that render text or the boundary of a control, with the ratio WCAG
 * asks for and why the pair exists.
 *
 * 4.5:1 is WCAG 2.2 AA for body-size text (1.4.3) and 3:1 is the non-text
 * contrast floor (1.4.11) for a control edge and a focus indicator. The tooltip
 * chip is NOT listed: its ink is a `color-mix` of the pill's own tokens, which
 * this file cannot resolve — that rule's docstring carries the measured pair.
 */
const PAIRS: { fg: string; bg: string; min: number; why: string }[] = [
  { fg: "--ed-fg", bg: "--ed-popover-bg", min: 4.5, why: "body text on a surface" },
  { fg: "--ed-popover-fg", bg: "--ed-popover-bg", min: 4.5, why: "panel text" },
  { fg: "--ed-muted-fg", bg: "--ed-popover-bg", min: 4.5, why: "secondary text on a surface" },
  { fg: "--ed-muted-fg", bg: "--ed-muted-bg", min: 4.5, why: "secondary text on a wash" },
  { fg: "--ed-accent-fg", bg: "--ed-accent-bg", min: 4.5, why: "hover/selected row text" },
  { fg: "--ed-primary-fg", bg: "--ed-primary", min: 4.5, why: "primary button label" },
  { fg: "--ed-destructive", bg: "--ed-popover-bg", min: 4.5, why: "danger label" },
  // INLINE CODE's ink, and it is inherited rather than declared: `.tiptap code`
  // sets a `--ed-muted-bg` background and no `color`, so the text on it is
  // whatever the surrounding run already had. Two cases, both measured: the
  // body ink (`--ed-fg`), and a link's ink (`--ed-primary`, because `.tiptap a`
  // sets it) for a `<code>` inside a link. Neither pair was in this table while
  // the rule shipped, which is the shape the file's own header records: a pair
  // can only be wrong until somebody measures it.
  { fg: "--ed-fg", bg: "--ed-muted-bg", min: 4.5, why: "inline code ink" },
  { fg: "--ed-link", bg: "--ed-muted-bg", min: 4.5, why: "inline code inside a link" },
  { fg: "--ed-link", bg: "--ed-popover-bg", min: 4.5, why: "link text" },
  { fg: "--ed-ctl-border", bg: "--ed-popover-bg", min: 3, why: "control boundary (1.4.11)" },
  { fg: "--ed-ctl-border", bg: "--ed-muted-bg", min: 3, why: "control boundary on a wash" },
  { fg: "--ed-ring", bg: "--ed-popover-bg", min: 3, why: "focus indicator (1.4.11)" },
  { fg: "--ed-fg", bg: "--color-field-raised", min: 4.5, why: "typed text in a panel field" },
  { fg: "--ed-ctl-border", bg: "--color-field-raised", min: 3, why: "panel field boundary" },
  // The syntax palette, measured on the `pre` background it is painted on. It
  // is in this table because it was NOT before: the colours lived as literals
  // in `editor-prose.css`'s two theme blocks, and this file reads tokens.css —
  // so the light comment could sit at 4.17:1 (GitHub's `#6e7781`) with nothing
  // able to say so. Every family is listed rather than the comment alone,
  // because the next drift will not choose the same one.
  { fg: "--ed-code-comment", bg: "--ed-muted-bg", min: 4.5, why: "syntax comment" },
  { fg: "--ed-code-keyword", bg: "--ed-muted-bg", min: 4.5, why: "syntax keyword" },
  { fg: "--ed-code-string", bg: "--ed-muted-bg", min: 4.5, why: "syntax string" },
  { fg: "--ed-code-number", bg: "--ed-muted-bg", min: 4.5, why: "syntax number" },
  { fg: "--ed-code-title", bg: "--ed-muted-bg", min: 4.5, why: "syntax function title" },
  { fg: "--ed-code-attr", bg: "--ed-muted-bg", min: 4.5, why: "syntax attribute" },
  { fg: "--ed-code-builtin", bg: "--ed-muted-bg", min: 4.5, why: "syntax built-in/type" },
  { fg: "--ed-code-deletion", bg: "--ed-muted-bg", min: 4.5, why: "syntax deletion" },
];

describe.each(["light", "dark"] as const)("%s tokens", (theme) => {
  for (const pair of PAIRS) {
    it(`${pair.fg} on ${pair.bg} meets ${pair.min}:1 — ${pair.why}`, () => {
      const fgValue = token(theme, pair.fg);
      const bgValue = token(theme, pair.bg);
      // Named, not skipped: a renamed token would otherwise turn this fence
      // into a no-op that reports green for a colour nobody measures.
      expect(fgValue, `${pair.fg} is not declared in tokens.css`).toBeDefined();
      expect(bgValue, `${pair.bg} is not declared in tokens.css`).toBeDefined();
      const raw = toRgba(bgValue as string);
      // A translucent fill is measured as it paints, over the panel it sits on.
      const surface = toRgba(token(theme, "--ed-popover-bg") as string);
      const bg = raw && surface && over(raw, surface);
      const fg = toRgba(fgValue as string);
      expect(bg, `${pair.bg} (${bgValue}) is not a measurable colour`).not.toBeNull();
      expect(fg, `${pair.fg} (${fgValue}) is not a measurable colour`).not.toBeNull();
      const measured = contrast(over(fg as Rgba, bg as Rgba), bg as Rgba);
      expect(
        measured,
        `${theme}: ${pair.fg} (${fgValue}) on ${pair.bg} (${bgValue}) measures ${measured.toFixed(2)}:1`,
      ).toBeGreaterThanOrEqual(pair.min);
    });
  }
});

/**
 * `--ed-ctl-border` is DERIVED BY HAND, and this is the half of that contract a
 * test can hold.
 *
 * `tokens.css` states the token as a wash of `--ed-muted-fg` toward the surface,
 * flattened to an opaque value because a translucent boundary is a different
 * colour on every surface it lands on. It cannot be a `color-mix` (a custom
 * property's value is not validated for function support, so the opaque
 * fallback would be silently overridden rather than used), which means nothing
 * re-derives it — retuning `--ed-muted-fg` leaves it behind unless somebody
 * re-reads the comment.
 *
 * The property that survives a retune is the ORDERING: the boundary's luminance
 * lies strictly between the ink it is a wash of and the surface it sits on. A
 * value that drifts past either end is no longer a wash — it is a different
 * colour wearing the name — and that is the failure the prose cannot prevent.
 *
 * The ratio itself is deliberately not pinned: the shipped values land at 75%
 * of muted-fg in the light branch and 80% in the dark one, because each was
 * tuned to clear 3:1 against BOTH surfaces it borders (the pair table above
 * measures that), and those two goals do not solve to one round number.
 */
describe.each(["light", "dark"] as const)("%s derived tokens", (theme) => {
  it("--ed-ctl-border stays a wash between --ed-muted-fg and the surface", () => {
    const border = toRgba(token(theme, "--ed-ctl-border") as string);
    const ink = toRgba(token(theme, "--ed-muted-fg") as string);
    const surface = toRgba(token(theme, "--ed-popover-bg") as string);
    expect(border, `--ed-ctl-border (${theme}) is not a measurable colour`).not.toBeNull();
    expect(ink, `--ed-muted-fg (${theme}) is not a measurable colour`).not.toBeNull();
    expect(surface, `--ed-popover-bg (${theme}) is not a measurable colour`).not.toBeNull();
    const inkL = luminance(ink as Rgba);
    const surfaceL = luminance(surface as Rgba);
    const low = Math.min(inkL, surfaceL);
    const high = Math.max(inkL, surfaceL);
    const measured = luminance(border as Rgba);
    // Named message: the bare inequality would read as a math error rather
    // than as "the boundary stopped being a wash of that ink".
    expect(
      measured,
      `${theme}: --ed-ctl-border luminance ${measured.toFixed(4)} is not between --ed-muted-fg (${low === inkL ? inkL : surfaceL}) and the surface`,
    ).toBeGreaterThan(low);
    expect(measured).toBeLessThan(high);
  });
});

// A fill one step off the bar's colour is invisible as a state (1.00:1 in dark),
// so the pressed buttons carry a ring in the control-boundary token measured above.
describe("link card", () => {
  // The fill hue is the same in both themes: as text it read at 3.99:1 on the dark card.
  it("writes the URL in the link colour", () => {
    const css = readSource(resolve(import.meta.dirname, "editor-floating-bubble.css"));
    expect(css).toMatch(/\.ed-linkcard-url a \{[^}]*color: var\(--ed-link\);/);
  });
});

describe("pressed state", () => {
  it("rings every pressed toolbar and bubble button", () => {
    const chrome = readSource(resolve(import.meta.dirname, "editor-chrome.css"));
    expect(chrome).toMatch(
      /\.ed-tbb\.is-on,\s*\.ed-trig\.is-on,\s*\.ed-cmb\.is-on,\s*button\.ed-linkcard-act\.is-on\s*\{\s*box-shadow:\s*inset 0 0 0 1px var\(--ed-ctl-border\);/,
    );
  });
});

// The kit's dark `--color-field` is the panel's own colour.
describe("panel fields", () => {
  it("take the raised field colour", () => {
    expect(KIT_CSS).toMatch(
      /\.ui-raised-fields\s*\{\s*--color-field:\s*var\(--color-field-raised\);/,
    );
    for (const [shell, own] of [
      ["PanelShell", "ed-panel"],
      ["BubbleShell", "ed-bubble"],
    ])
      expect(readSource(resolve(import.meta.dirname, `components/${shell}.svelte`))).toMatch(
        new RegExp(`class=\\{\\[\\s*'${own} ui-raised-fields'`),
      );
  });
});

// A selected image has no caret, so without this a keyboard user cannot see it.
describe("selected image", () => {
  it("wears the module's focus ring", () => {
    const prose = readSource(resolve(import.meta.dirname, "editor-prose.css"));
    expect(prose).toMatch(
      /img\.ProseMirror-selectednode\s*\{\s*outline:\s*var\(--ed-ring-outline\);/,
    );
  });
});

// The arrows move this selection and Enter runs it, so it has to be seen.
describe("slash menu selection", () => {
  it("rings the selected row", () => {
    const list = readSource(resolve(import.meta.dirname, "components/SlashCommandList.svelte"));
    expect(list).toMatch(
      /\.sc-item\.is-on\s*\{[^}]*box-shadow:\s*inset 0 0 0 1px var\(--ed-ctl-border\);/,
    );
  });
});

/** CSS `oklch(from <color> clamp(min, l, max) c h)`, out-of-gamut channels clipped as Chromium does. */
function clampLightness({ r, g, b }: Rgba, min: number, max: number): Rgba {
  const linear = (v: number) =>
    v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4;
  const [lr, lg, lb] = [linear(r), linear(g), linear(b)];
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  const L = Math.min(max, Math.max(min, 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s));
  const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  const l3 = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3;
  const m3 = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3;
  const s3 = (L - 0.0894841775 * A - 1.291485548 * B) ** 3;
  const encode = (v: number) => {
    const c = Math.min(1, Math.max(0, v));
    return 255 * (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);
  };
  return {
    r: encode(4.0767416621 * l3 - 3.3077115913 * m3 + 0.2309699292 * s3),
    g: encode(-1.2684380046 * l3 + 2.6097574011 * m3 - 0.3413193965 * s3),
    b: encode(-0.0041960863 * l3 - 0.7034186147 * m3 + 1.707614701 * s3),
    a: 1,
  };
}

/** The lowest answer over an sRGB grid: what a pasted colour can be. */
function worstOfAnyColour(ratio: (colour: Rgba) => number): number {
  const steps = Array.from({ length: 18 }, (_, i) => i * 15);
  let worst = Infinity;
  for (const r of steps)
    for (const g of steps) for (const b of steps) worst = Math.min(worst, ratio({ r, g, b, a: 1 }));
  return worst;
}

describe("authored text colour on a light theme", () => {
  const prose = readSource(resolve(import.meta.dirname, "editor-prose.css"));
  const cap = Number(
    /color:\s*oklch\(from var\(--ed-authored-color\) min\(l, ([\d.]+)\) c h\);/.exec(prose)?.[1],
  );
  // The darkest light surface text sits on (table headers, `--ed-muted-bg`).
  const surface = toRgba(token("light", "--ed-muted-bg")!)!;
  const ratio = (colour: Rgba) => contrast(clampLightness(colour, 0, cap), surface);

  it("reads at 4.5:1 for every swatch", () => {
    for (const hex of TEXT_COLORS) expect(ratio(toRgba(hex)!), hex).toBeGreaterThanOrEqual(4.5);
  });

  it("reads at 4.5:1 for any colour, pasted ones included", () => {
    expect(worstOfAnyColour(ratio)).toBeGreaterThanOrEqual(4.5);
  });
});

describe("authored text colour on a dark theme", () => {
  const prose = readSource(resolve(import.meta.dirname, "editor-prose.css"));
  const [, percent, floor] =
    /oklch\(from color-mix\(in srgb, var\(--ed-authored-color\) (\d+)%, #fff\) max\(l, ([\d.]+)\) c h\)/.exec(
      prose,
    ) ?? [];
  const share = Number(percent) / 100;
  const mixed = ({ r, g, b }: Rgba): Rgba => {
    const channel = (v: number) => v * share + 255 * (1 - share);
    return { r: channel(r), g: channel(g), b: channel(b), a: 1 };
  };
  const painted = (colour: Rgba) => clampLightness(mixed(colour), Number(floor), 1);
  // The lightest dark surface text sits on.
  const surface = toRgba(token("dark", "--ed-muted-bg")!)!;

  // Explicit black arrives with pasted text and was 2:1 under the mix alone.
  it("reads at 4.5:1 for any colour, pasted ones included", () => {
    expect(worstOfAnyColour((c) => contrast(painted(c), surface))).toBeGreaterThanOrEqual(4.5);
  });

  it("leaves every swatch as the mix painted it", () => {
    for (const hex of TEXT_COLORS) {
      const colour = toRgba(hex)!;
      const [after, before] = [painted(colour), mixed(colour)];
      for (const key of ["r", "g", "b"] as const)
        expect(after[key], hex).toBeCloseTo(before[key], 0);
    }
  });
});
