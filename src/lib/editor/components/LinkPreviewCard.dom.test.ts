/**
 *
 * `href` and `safe` had to agree and nothing checked that they did: the card
 * renders `<a href>` only when `safe` is true, so a caller that computed `safe`
 * from a frame earlier than the `href` it rendered beside it renders
 * `<a href="javascript:…">` with no error and a green suite. `safe` is therefore
 * DERIVED from `href` inside the card, which makes the unsafe combination
 * unrepresentable rather than merely forbidden.
 *
 * The test pins the OUTPUT — an anchor or a span — because the claim is about
 * what the DOM contains. See docs/details/editor-urls-and-content.md.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { flushSync, mount, unmount } from "svelte";
import type { ComponentProps } from "svelte";
import type { BubbleRow } from "../state/bubble-view.svelte";
import LinkPreviewCard from "./LinkPreviewCard.svelte";

type Props = ComponentProps<typeof LinkPreviewCard>;

function row(id: string, label: string, state: Partial<BubbleRow> = {}): BubbleRow {
  return {
    action: { id, label },
    label,
    pressed: undefined,
    disabled: false,
    reason: null,
    copied: false,
    ...state,
  };
}

// Each render gets its own target, so a case that mounts two cards cannot read
// the first one's anchor out of the second's subtree.
const mounted: { instance: ReturnType<typeof mount>; target: HTMLElement }[] = [];
afterEach(async () => {
  while (mounted.length) {
    const { instance, target } = mounted.pop()!;
    await unmount(instance);
    target.remove();
  }
});

function render(overrides: Partial<Props> = {}) {
  const props: Props = {
    href: "https://example.com/page",
    // One action, so the row is not vacuously empty: the card renders the URL
    // whether or not a menu lists anything.
    rows: [row("open", "Open")],
    onaction: vi.fn(),
    ...overrides,
  };
  const target = document.createElement("div");
  document.body.appendChild(target);
  mounted.push({ instance: mount(LinkPreviewCard, { target, props }), target });
  flushSync();
  return { target, props };
}

describe("LinkPreviewCard", () => {
  it("renders an anchor for a safe href", () => {
    const { target } = render();
    const anchor = target.querySelector("a");
    expect(anchor, "the safe href is a link").toBeTruthy();
    expect(anchor!.getAttribute("href")).toBe("https://example.com/page");
    expect(anchor!.getAttribute("rel")).toBe("noopener noreferrer");
  });

  it("renders NO anchor for an unsafe href — and still shows the URL", () => {
    // The positive half matters: "no anchor" is also what a card that rendered
    // nothing would satisfy. The href stays legible as text — the user must be
    // able to read what they are about to follow even when they must not follow it.
    const { target } = render({ href: "javascript:alert(1)" });
    expect(target.querySelector("a"), "no anchor with an arbitrary scheme").toBe(null);
    expect(target.textContent).toContain("javascript:alert(1)");
    expect(target.querySelector("span")?.getAttribute("title")).toBe("javascript:alert(1)");
  });

  it("decides from `href` alone, over the shapes the module distinguishes", () => {
    // The invariant in one sweep: the card's output IS `isSafeHref(href)`, with no
    // second input that could answer differently. A relative path and a fragment
    // are SAFE (they are what a KB link usually is); an unknown scheme and
    // `javascript:` are not — and a `safe` prop would agree with all of them today.
    const cases: [string, boolean][] = [
      ["https://example.com/page", true],
      ["/docs/a-page", true],
      ["#section", true],
      ["intranet:3000", false],
      ["javascript:alert(1)", false],
      ["", false],
    ];
    for (const [href, safe] of cases) {
      const { target } = render({ href });
      expect(!!target.querySelector("a"), JSON.stringify(href)).toBe(safe);
      target.remove();
    }
  });

  it("renders one action button per action, honouring the per-action state", () => {
    // Non-vacuity for the rows: the card is not only a URL, and `disabled` is per
    // action — one unsafe href must not disable every action. See
    // docs/details/editor-audit-lessons.md §3.
    const { target } = render({
      rows: [
        row("open", "Open", { disabled: true, reason: "Unsafe link" }),
        row("editLink", "Edit"),
      ],
    });
    const buttons = [...target.querySelectorAll<HTMLButtonElement>(".ed-linkcard-act")];
    expect(buttons.map((b) => b.getAttribute("aria-label"))).toEqual(["Open", "Edit"]);
    expect(buttons[0]!.disabled, "the refused one is disabled").toBe(true);
    expect(buttons[1]!.disabled, "its neighbour is not").toBe(false);
    // The reason describes the control and never renames it (WCAG 2.5.3).
    const proxy = target.querySelector(".ed-tbc[aria-disabled]")!;
    expect(proxy.getAttribute("aria-label")).toBe("Open");
    expect(proxy.getAttribute("aria-description")).toBe("Unsafe link");
  });

  it("shows the copy check without renaming the button", () => {
    const { target } = render({ rows: [row("copy", "Copy URL", { copied: true })] });
    const button = target.querySelector("button.ed-linkcard-act")!;
    expect(button.querySelector(".ed-copy-check")).toBeTruthy();
    expect(button.getAttribute("aria-label")).toBe("Copy URL");
  });

  it("shows a toggle's state, and none for a plain button", () => {
    const button = (on: boolean | undefined) =>
      render({ rows: [row("bold", "Bold", { pressed: on })] }).target.querySelector(
        "button.ed-linkcard-act",
      )!;
    expect(button(true).getAttribute("aria-pressed")).toBe("true");
    expect(button(true).classList.contains("is-on")).toBe(true);
    expect(button(undefined).hasAttribute("aria-pressed")).toBe(false);
  });
});
