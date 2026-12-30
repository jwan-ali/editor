import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fadeOnClose } from "./fade-on-close";

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("fadeOnClose", () => {
  let finish: () => void;
  const original = Object.getOwnPropertyDescriptor(Element.prototype, "getAnimations");

  beforeEach(() => {
    const finished = new Promise<void>((resolve) => (finish = resolve));
    Object.defineProperty(Element.prototype, "getAnimations", {
      configurable: true,
      value: () => [{ finished }],
    });
  });
  afterEach(() => {
    if (original) Object.defineProperty(Element.prototype, "getAnimations", original);
    else delete (Element.prototype as Partial<Element>).getAnimations;
    document.body.replaceChildren();
  });

  function open(className = "ed-panel", html = "") {
    const node = document.createElement("div");
    node.className = className;
    node.id = "surface";
    node.innerHTML = html;
    document.body.append(node);
    const cleanup = fadeOnClose(node);
    // The order Svelte tears down in: the DOM first, then the cleanup.
    const close = () => (node.remove(), cleanup());
    return { node, close };
  }
  const copies = () => [...document.querySelectorAll<HTMLElement>(".ed-leaving")];

  it("fades an inert copy, and removes it when the fade ends", async () => {
    const { close } = open("ed-panel", '<input id="field" name="url" />');
    close();
    await settle();
    const [copy] = copies();
    expect(copies()).toHaveLength(1);
    expect(copy!.inert).toBe(true);
    expect(copy!.getAttribute("aria-hidden")).toBe("true");
    // Neither a second element with the id nor a field in the host's form data.
    expect(copy!.outerHTML).not.toMatch(/\s(id|name)=/);
    finish();
    await settle();
    expect(copies()).toHaveLength(0);
  });

  it("does not fade a surface another of its kind replaced", async () => {
    const first = open("ed-bubble");
    first.close();
    open("ed-bubble ed-bubble--card");
    await settle();
    expect(copies()).toHaveLength(0);
  });

  it("fades a panel that closes beside an open bubble", async () => {
    open("ed-bubble");
    open("ed-panel").close();
    await settle();
    expect(copies()).toHaveLength(1);
  });

  it("one that opens during the fade ends it", async () => {
    open().close();
    await settle();
    expect(copies()).toHaveLength(1);
    open();
    expect(copies()).toHaveLength(0);
  });

  it("keeps the scroll offset of a list", async () => {
    const { node, close } = open("ed-panel", "<ul></ul>");
    const list = node.querySelector("ul")!;
    list.scrollTop = 40;
    list.dispatchEvent(new Event("scroll"));
    close();
    await settle();
    expect(copies()[0]!.querySelector("ul")!.scrollTop).toBe(40);
  });

  it("leaves nothing behind when nothing animates, or when the editor went too", async () => {
    vi.spyOn(Element.prototype, "getAnimations").mockReturnValue([]);
    open().close();
    await settle();
    expect(copies()).toHaveLength(0);
    vi.restoreAllMocks();

    const host = document.body.appendChild(document.createElement("div"));
    const node = host.appendChild(document.createElement("div"));
    node.className = "ed-panel";
    const cleanup = fadeOnClose(node);
    host.remove();
    cleanup();
    await settle();
    expect(host.children).toHaveLength(1);
  });
});
