/**
 */
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { mount, unmount, tick } from "svelte";
import SlashCommandList from "./SlashCommandList.svelte";
import { UPLOADING_IMAGE_MESSAGE, UPLOADING_IMAGE_ROW_LABEL } from "../constants";
import { slashCommands } from "../slash-command.svelte";
import type { SlashCommandPopupState } from "../slash-command.svelte";
import { blankSourceComments } from "../testing/fence-blank";
import { readSource } from "../testing/read-source";

function mountList(items: SlashCommandPopupState["items"]) {
  // Plain object (not $state — runes don't transform in .test.ts): the
  // component only reads on initial render, which is all these tests need.
  const state: SlashCommandPopupState = {
    items,
    selectedIndex: 0,
    onSelect: vi.fn(),
  };
  const instance = mount(SlashCommandList, { target: document.body, props: { popup: state } });
  return { instance, state };
}

const ITEMS = [
  { title: "Paragraph", description: "Plain text block", command: () => {} },
  { title: "Image", description: "Insert an image", command: () => {} },
];

describe("SlashCommandList", () => {
  // No `scrollIntoView` stub: the component deliberately does NOT use it (its
  // `$effect` does container scroll math, because `scrollIntoView` can scroll the
  // page, which the editor never does for floating surfaces). jsdom reports every
  // offset as 0, which is why these cases assert selection + live-region
  // behaviour rather than scroll geometry.
  it("exposes menu semantics with the active option highlighted, live region outside the menu", async () => {
    const { instance, state } = mountList(ITEMS);
    try {
      await tick();
      const pop = document.body.querySelector(".sc-pop");
      expect(pop?.getAttribute("role")).toBe("menu");
      const options = [...document.body.querySelectorAll('[role="menuitem"]')];
      expect(options).toHaveLength(2);
      // Active state is visual only (announced via the live region):
      // aria-current means current-page, not highlighted-option.
      expect(options[0]!.classList.contains("is-on")).toBe(true);
      expect(options[1]!.classList.contains("is-on")).toBe(false);
      expect(options[0]!.getAttribute("aria-current")).toBeNull();
      // Stable keys across keystrokes (object identity, not title).
      expect((options[0] as HTMLElement).textContent).toContain("Paragraph");
      // The live region sits beside the menu (a menu may only contain
      // menuitems) and announces the active row + position.
      const live = document.body.querySelector(".sc-live");
      expect(pop?.contains(live)).toBe(false);
      expect(live?.getAttribute("aria-live")).toBe("polite");
      expect(live?.textContent).toContain("Paragraph");
      expect(live?.textContent).toContain(`1 of ${state.items.length}`);
    } finally {
      await unmount(instance);
      document.body.replaceChildren();
    }
  });

  it("live region follows the keyboard selection, not hover highlight", async () => {
    // Hover moves selectedIndex (visual) only; the live region reads
    // announcedIndex so mouse browsing never spams announcements.
    const state: SlashCommandPopupState = {
      items: ITEMS,
      selectedIndex: 1,
      announcedIndex: 0,
      onSelect: vi.fn(),
    };
    const instance = mount(SlashCommandList, { target: document.body, props: { popup: state } });
    try {
      await tick();
      const options = [...document.body.querySelectorAll('[role="menuitem"]')];
      expect(options[1]!.classList.contains("is-on")).toBe(true);
      const live = document.body.querySelector(".sc-live");
      expect(live?.textContent).toContain("Paragraph");
      expect(live?.textContent).toContain(`1 of ${ITEMS.length}`);
    } finally {
      await unmount(instance);
      document.body.replaceChildren();
    }
  });

  it("renders an empty state that is announced by the always-mounted live region", async () => {
    const { instance } = mountList([]);
    try {
      await tick();
      const empty = document.body.querySelector(".sc-empty");
      expect(empty?.textContent).toContain("No matching commands");
      expect(empty?.textContent).toContain("Esc");
      // The visible empty div is `aria-hidden`: it is NOT its own live
      // region. A `role="status"` inside an `{#if}` mounted and unmounted
      // once per keystroke of the slash query, and a region that
      // re-mounts is announced unreliably — the exact failure the
      // always-mounted `.sc-live` below exists to avoid.
      expect(empty?.getAttribute("aria-hidden")).toBe("true");
      expect(empty?.getAttribute("role")).toBeNull();
      const live = document.body.querySelector(".sc-live");
      expect(live?.getAttribute("aria-live")).toBe("polite");
      expect(live?.getAttribute("aria-atomic")).toBe("true");
      // Blank at mount, written one task later: a region inserted WITH its text
      // is not announced, and the visible copy is `aria-hidden`.
      expect(live?.textContent).toBe("");
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(live?.textContent).toContain("No matching commands");
      // The empty status also lives outside the menu element.
      expect(document.body.querySelector('.sc-pop [role="menuitem"]')).toBeNull();
      expect(document.body.querySelectorAll(".sc-item")).toHaveLength(0);
    } finally {
      await unmount(instance);
      document.body.replaceChildren();
    }
  });

  it("hover skips the uploading Image row (Enter/Tab skip it too)", async () => {
    // The REAL catalog item, not a hand-built stand-in. The predicate matches on
    // the row's `id`, so a locally-constructed `{title: 'Image'}` is correctly
    // NOT the shipped entry — which is the whole point (see the host-collision
    // case below).
    const realImage = slashCommands.find((item) => item.title === "Image");
    expect(realImage, "shipped catalog must still have an Image row").toBeDefined();
    const state: SlashCommandPopupState = {
      items: [
        { title: "Paragraph", description: "Plain text block", command: () => {} },
        realImage!,
      ],
      selectedIndex: 0,
      uploading: true,
      onSelect: vi.fn(),
    };
    const instance = mount(SlashCommandList, { target: document.body, props: { popup: state } });
    try {
      await tick();
      const options = [...document.body.querySelectorAll('[role="menuitem"]')] as HTMLElement[];
      expect(options[1]!.getAttribute("aria-disabled")).toBe("true");
      options[1]!.dispatchEvent(new MouseEvent("mouseenter", { bubbles: true }));
      expect(state.selectedIndex).toBe(0);
      options[0]!.dispatchEvent(new MouseEvent("mouseenter", { bubbles: true }));
      expect(state.selectedIndex).toBe(0);
    } finally {
      await unmount(instance);
      document.body.replaceChildren();
    }
  });

  it("a HOST row that merely shares the Image title is NOT disabled by an upload", async () => {
    // The catalog is a documented extension point (`addOptions`, and `internals`
    // re-exports `slashCommands` for exactly that), so a host adding a second
    // command titled `Image` is not an unusual thing to do. The sentinel is an
    // `id` the host must opt into, which is what separates the two.
    //
    // `slash-command.proxy.svelte.dom.test.ts` is the fence for the predicate itself
    // THROUGH a `$state` proxy; this one is the rendered consequence.
    const realImage = slashCommands.find((item) => item.title === "Image");
    const hostLookalike = {
      title: "Image",
      description: "Insert an image from a URL",
      command: vi.fn(),
    };
    const state: SlashCommandPopupState = {
      items: [hostLookalike, realImage!],
      selectedIndex: 0,
      uploading: true,
      onSelect: vi.fn(),
    };
    const instance = mount(SlashCommandList, { target: document.body, props: { popup: state } });
    try {
      await tick();
      const options = [...document.body.querySelectorAll('[role="menuitem"]')] as HTMLElement[];
      expect(options[0]!.getAttribute("aria-disabled"), "host row stays enabled").toBeNull();
      expect(options[1]!.getAttribute("aria-disabled"), "the real Image row is locked").toBe(
        "true",
      );
      // And hovering it is honoured, rather than swallowed.
      options[0]!.dispatchEvent(new MouseEvent("mouseenter", { bubbles: true }));
      expect(state.selectedIndex).toBe(0);
    } finally {
      await unmount(instance);
      document.body.replaceChildren();
    }
  });

  it("renders two commands that share a title, instead of throwing", async () => {
    // The row key is OBJECT IDENTITY, and this is why: only one catalog entry
    // carries an `id`, so a `item.id ?? item.title` key put two host commands
    // labelled the same on ONE key, and Svelte throws `each_key_duplicate` in
    // production as well as in dev — unmounting the whole popup over two rows
    // it could happily have drawn. `filterCommands` keeps such twins apart by
    // design (`slash-command.dom.test.ts`), so the template has to as well.
    const twinA = { title: "Table", description: "Insert a table", command: vi.fn() };
    const twinB = { title: "Table", description: "Insert a table from CSV", command: vi.fn() };
    const { instance, state } = mountList([twinA, twinB]);
    try {
      await tick();
      const options = [...document.body.querySelectorAll('[role="menuitem"]')];
      expect(options).toHaveLength(2);
      expect(options[0]!.textContent).toContain("Insert a table");
      expect(options[1]!.textContent).toContain("from CSV");
      expect(state.selectedIndex).toBe(0);
    } finally {
      await unmount(instance);
      document.body.replaceChildren();
    }
  });

  it("carries the uploading message on the row that owns it, via aria-describedby", async () => {
    // The popup's live region is `aria-atomic` and popup-GLOBAL, so putting
    // the upload message there meant every arrow press re-announced it
    // alongside whichever row the selection was on — "Uploading image…
    // Divider, 1 of 13", telling a screen-reader user the Divider row was
    // uploading. The message lives on the row instead, and a visually
    // present span is not part of a button's accessible description unless
    // `aria-describedby` resolves it.
    const realImage = slashCommands.find((item) => item.title === "Image");
    const state: SlashCommandPopupState = {
      items: [
        { title: "Paragraph", description: "Plain text block", command: () => {} },
        realImage!,
      ],
      selectedIndex: 0,
      uploading: true,
      onSelect: vi.fn(),
    };
    const instance = mount(SlashCommandList, { target: document.body, props: { popup: state } });
    try {
      await tick();
      const doc = document;
      const live = doc.querySelector(".sc-live");
      // The live region carries the selection, and NOT the upload state.
      expect(live?.textContent).not.toContain("Uploading");
      const row = doc.querySelectorAll('[role="menuitem"]')[1] as HTMLElement;
      const describedBy = row.getAttribute("aria-describedby");
      expect(describedBy, "the row must resolve a description").toBeTruthy();
      expect(doc.getElementById(describedBy!)?.textContent).toContain("Uploading");
      // Two rows, two ids: two editors on one page can both mount this.
      const first = doc.querySelectorAll('[role="menuitem"]')[0] as HTMLElement;
      expect(first.getAttribute("aria-describedby")).not.toBe(describedBy);
    } finally {
      await unmount(instance);
      document.body.replaceChildren();
    }
  });
});

/**
 * The portalled slash popup must render in the HOST's typeface.
 *
 * `slash-command.svelte.ts` mounts the popup on `document.body` under
 * `.sc-portal` — deliberately, so the chrome does not have to cross the portal
 * boundary. That also puts it outside `.tiptap-wrap`, which is where the
 * module's button preflight reset lives
 * (`.tiptap-wrap :where(button) { font: inherit }`, `editor-chrome.css`), and
 * `tokens.css` sets no `font-family` on `.sc-pop` / `.sc-portal`.
 *
 * So without an explicit reset on the row itself, every command in the `/`
 * palette rendered in the UA default `<button>` typeface while the module's own
 * controls — and the host page — rendered in the host's.
 */
describe("the portalled rows carry their own font reset", () => {
  // Comments are BLANKED first: a prose comment that contains a brace silently
  // truncates any regex reading the stylesheet below it. See `fence-blank.ts`.
  const sheet = (name: string): string =>
    blankSourceComments(readSource(resolve(process.cwd(), "src/lib/editor", name)));

  it("the shared row rule in tokens.css inherits the host typeface", () => {
    const row = /\.sc-item,\s*\.code-lang-opt\s*\{([^}]*)\}/.exec(sheet("tokens.css"))?.[1];
    expect(row, "one rule for both portalled rows").toBeTruthy();
    expect(row).toMatch(/font:\s*inherit/);
    // The `font` SHORTHAND resets font-size, so the sizes are per-menu and come
    // from a later sheet. One declared here would be the first step back to a
    // second home for each menu's scale.
    expect(row).not.toMatch(/font-size:/);
  });

  it("each menu declares its font-size, and does not reset `font` after it", () => {
    for (const [name, selector] of [
      ["components/SlashCommandList.svelte", "sc-item"],
      ["editor-prose.css", "code-lang-opt"],
    ] as const) {
      const rules = [
        ...sheet(name).matchAll(new RegExp(`\\.${selector}\\s*\\{([^}]*)\\}`, "g")),
      ].map((m) => m[1]!);
      expect(
        rules.some((body) => /font-size:/.test(body)),
        `${name} sizes its rows`,
      ).toBe(true);
      expect(
        rules.some((body) => /(^|[\s;])font:/.test(body)),
        `${name} resets font in the later sheet`,
      ).toBe(false);
    }
  });

  it("the shared sheet loads before the one that sizes the rows", () => {
    // `.code-lang-opt` is (0,1,0) in both sheets, so ORDER is all that lets its
    // font-size survive the shared `font: inherit`. The popup's own sheet is
    // scoped and outranks the shared rule whatever the order.
    expect(sheet("editor.css")).toContain("editor-prose.css");
    const shell = sheet("Editor.svelte");
    const tokensAt = shell.indexOf("import './tokens.css'");
    expect(tokensAt).toBeGreaterThan(-1);
    expect(shell.indexOf("import './editor.css'")).toBeGreaterThan(tokensAt);
  });
});

describe("a command description is announced once, as the description", () => {
  // `role="menuitem"` on a `<button>` takes its accessible NAME from its
  // contents — so the in-button `.sc-desc` span used to be inside the name, and
  // `aria-describedby` pointing at that same span announced it AGAIN.
  //
  // The one fix that keeps the description is the PAIRING: every row names
  // itself with `aria-label` (the title), and every row references its span.
  // Hiding the span instead took the description out of the accessible tree
  // entirely — no name and no description — which is what these tests now
  // fence: the span stays visible to AT, and the NAME never absorbs it.
  //
  // This reads the REAL rendered attributes rather than the source, so it also
  // covers `class={…}` and any later change of spelling.
  async function mountUploading(uploading: boolean) {
    const state = {
      items: [
        { id: "ed.text", title: "Paragraph", description: "Plain text block", command() {} },
        {
          id: "ed.image",
          title: "Image",
          description: "Insert an image",
          command() {},
        },
      ],
      selectedIndex: 0,
      uploading,
      onSelect: vi.fn(),
    } as unknown as SlashCommandPopupState;
    const instance = mount(SlashCommandList, { target: document.body, props: { popup: state } });
    // The rows' description ids come from `createFormIds`, which allocates in
    // `onMount` rather than at init so the server HTML and the first client
    // render agree (see `state/form-ids.svelte.ts`). One flush later they are
    // there, which is when every test below must look.
    await tick();
    return { instance, items: [...document.querySelectorAll<HTMLElement>(".sc-item")] };
  }

  it("names each row by its title and resolves its description span", async () => {
    const { instance, items } = await mountUploading(false);
    try {
      expect(items).toHaveLength(2);
      for (const item of items) {
        const desc = item.querySelector(".sc-desc");
        expect(desc, "every row renders a description span").not.toBeNull();
        const label = item.getAttribute("aria-label");
        // The NAME is the title, because an explicit `aria-label` REPLACES
        // name-from-content — so the description is not swallowed by it.
        expect(label, "every row names itself").toBe(item.querySelector(".sc-title")?.textContent);
        expect(label).not.toContain(desc!.textContent!);
        // …and the row still reaches the span: the description is announced
        // ONCE, as the row's description, rather than dropped.
        const describedBy = item.getAttribute("aria-describedby");
        expect(describedBy, "the row must resolve its description").toBeTruthy();
        expect(document.getElementById(describedBy!)?.textContent).toBe(desc!.textContent);
        expect(desc?.getAttribute("aria-hidden")).toBeNull();
      }
    } finally {
      unmount(instance);
    }
  });

  it("the uploading row names its state and describes it with the message", async () => {
    const { instance, items } = await mountUploading(true);
    try {
      const image = items.find((el) =>
        el.querySelector(".sc-desc")?.textContent?.includes("Uploading image"),
      );
      expect(image, "the Image row is the uploading one").toBeTruthy();
      expect(image?.getAttribute("aria-label"), "label replaces name-from-content").toBe(
        UPLOADING_IMAGE_ROW_LABEL,
      );
      expect(image?.querySelector(".sc-desc")?.getAttribute("aria-hidden")).toBeNull();
      expect(image?.querySelector(".sc-desc")?.textContent).toBe(UPLOADING_IMAGE_MESSAGE);
      // The other row is untouched by the upload state.
      const other = items.find((el) => el !== image);
      expect(other?.getAttribute("aria-label")).toBe("Paragraph");
    } finally {
      unmount(instance);
    }
  });
});
