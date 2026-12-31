/**
 */
import { createCaretTick } from "../state/caret-tick.svelte";
import { editorMenus } from "../menu-config";
import { afterEach, describe, expect, it, vi, type Mock } from "vitest";
import { mount, unmount, tick } from "svelte";
import type { ComponentProps } from "svelte";
import LinkForm from "./LinkForm.svelte";
import { createBubbleState } from "../state/bubble.svelte";
import { createPanelState } from "../state/panel.svelte";
import type { WithEditor } from "../actions";

describe("LinkForm", () => {
  // Every case queries `document.body`, so a leaked mount would make the next case read the
  // previous form.
  const mounted: Record<string, unknown>[] = [];
  const unsubscribes: (() => void)[] = [];
  afterEach(async () => {
    while (mounted.length) await unmount(mounted.pop() as never);
    while (unsubscribes.length) unsubscribes.pop()?.();
    document.body.replaceChildren();
  });

  it("accepts relative URLs and submits them to the editor seam", async () => {
    const withEditor = vi.fn(() => true);
    const close = vi.fn();
    mountTracked(LinkForm, {
      target: document.body,
      props: {
        link: makeBubble("/kb/page").link,
        href: "",
        withEditor,
        variant: "panel",
        onclose: close,
      },
    });
    await tick();
    const form = document.body.querySelector("form") as HTMLFormElement;
    const input = document.body.querySelector('input[placeholder^="Link URL"]') as HTMLInputElement;
    expect(input.type).toBe("text");
    expect(form.checkValidity()).toBe(true);
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    expect(withEditor).toHaveBeenCalled();
    expect(close).toHaveBeenCalled();
  });

  it("keeps the form open when the editor is unavailable", async () => {
    const close = vi.fn();
    mountTracked(LinkForm, {
      target: document.body,
      props: {
        link: makeBubble("/kb/page").link,
        href: "",
        withEditor: () => false,
        variant: "panel",
        onclose: close,
      },
    });
    await tick();
    (document.body.querySelector("form") as HTMLFormElement).dispatchEvent(
      new Event("submit", { bubbles: true, cancelable: true }),
    );
    expect(close).not.toHaveBeenCalled();
  });

  it("refuses a blocked scheme, keeps the form open, and announces the reason", async () => {
    const { withEditor, close } = await mountForm("javascript:alert(1)", () => true);
    await submit();
    // Not closed-as-if-applied: `applyLink` would have REMOVED the link, so
    // the user silently loses their selection with no message.
    expect(close).not.toHaveBeenCalled();
    expect(withEditor).not.toHaveBeenCalled();
    const alert = document.body.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain("scheme is blocked");
    // The URL field specifically — it is the second input (the first is the
    // display-text field), and it is the one that carries `aria-invalid` +
    // `aria-describedby` pointing at the error row.
    const urlInput = document.body.querySelector(
      'input[placeholder^="Link URL"]',
    ) as HTMLInputElement;
    expect(urlInput.getAttribute("aria-invalid")).toBe("true");
    expect(urlInput.getAttribute("aria-describedby")).toBe(alert?.id);
  });

  it("a failed REMOVE is not announced as an invalid URL", async () => {
    // A failed Remove is not a URL error: the URL field must not be marked `aria-invalid`,
    // described by the removal message or focused.
    const { withEditor } = await mountForm("https://example.com/", () => false, {
      hasLink: true,
    });
    const remove = document.body.querySelector(
      'button[aria-label="Remove link"]',
    ) as HTMLButtonElement;
    expect(remove, "the remove control is on screen").toBeTruthy();
    remove.click();
    await tick();

    // The message is on screen, and it is a LIVE REGION so it is announced.
    const alert = document.body.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain("could not be removed");
    const urlInput = document.body.querySelector(
      'input[placeholder^="Link URL"]',
    ) as HTMLInputElement;
    expect(urlInput.getAttribute("aria-invalid"), "the URL is not what failed").toBeNull();
    expect(urlInput.getAttribute("aria-describedby")).toBeNull();
    expect(withEditor, "the removal was attempted").toHaveBeenCalled();
  });

  it("a failed Remove retires a standing FIELD error instead of stacking two", async () => {
    // A failed Remove after a blocked scheme shows one paragraph, not both, and leaves the URL
    // field unmarked.
    const { withEditor } = await mountForm("javascript:alert(1)", () => false, {
      hasLink: true,
    });
    await submit();
    expect(document.body.querySelector('[role="alert"]')?.textContent).toContain(
      "scheme is blocked",
    );

    const remove = document.body.querySelector(
      'button[aria-label="Remove link"]',
    ) as HTMLButtonElement;
    remove.click();
    await tick();

    // ONE alert, and it is the action's — not the field's, not both.
    const alerts = [...document.body.querySelectorAll('[role="alert"]')];
    expect(alerts).toHaveLength(1);
    expect(alerts[0]?.textContent).toContain("could not be removed");
    const urlInput = document.body.querySelector(
      'input[placeholder^="Link URL"]',
    ) as HTMLInputElement;
    expect(urlInput.getAttribute("aria-invalid")).toBeNull();
    expect(urlInput.getAttribute("aria-describedby")).toBeNull();
    expect(withEditor, "the removal was attempted").toHaveBeenCalled();
  });

  it("treats an empty URL with no existing link as a missing input, not a remove", async () => {
    const { withEditor, close } = await mountForm("", () => true, { hasLink: false });
    await submit();
    expect(close).not.toHaveBeenCalled();
    expect(withEditor).not.toHaveBeenCalled();
    expect(document.body.querySelector('[role="alert"]')?.textContent).toContain("Enter a URL");
  });

  it("clears the inline error as soon as the field is edited again", async () => {
    await mountForm("javascript:alert(1)", () => true);
    await submit();
    expect(document.body.querySelector('[role="alert"]')).not.toBeNull();
    // The error is only cleared from the field's own `oninput`, so a stale
    // row would survive a correction and block the submit.
    const input = document.body.querySelector('input[placeholder^="Link URL"]') as HTMLInputElement;
    input.value = "https://example.com/";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await tick();
    expect(document.body.querySelector('[role="alert"]')).toBeNull();
  });

  it("a failed APPLY is announced as an action error, not as an invalid URL", async () => {
    // `withEditor` refuses a readonly editor, a torn-down chain and a throw, none of which the URL
    // field can fix, so it is not reported as a URL error.
    const { withEditor } = await mountForm("https://example.com/", () => false);
    await submit();

    const alerts = [...document.body.querySelectorAll('[role="alert"]')];
    expect(alerts).toHaveLength(1);
    expect(alerts[0]?.textContent).toContain("could not be applied");
    const urlInput = document.body.querySelector(
      'input[placeholder^="Link URL"]',
    ) as HTMLInputElement;
    expect(urlInput.getAttribute("aria-invalid"), "the URL is not what failed").toBeNull();
    expect(urlInput.getAttribute("aria-describedby")).toBeNull();
    expect(withEditor, "the apply was attempted").toHaveBeenCalled();
  });

  it("editing the display text does not retire a URL field error", async () => {
    // Display text cannot make a blocked URL valid, so typing there must not clear the URL's error.
    await mountForm("javascript:alert(1)", () => true);
    await submit();
    expect(document.body.querySelector('[role="alert"]')?.textContent).toContain(
      "scheme is blocked",
    );

    const textInput = document.body.querySelector(
      'input[placeholder^="Display text"]',
    ) as HTMLInputElement;
    textInput.value = "Changed";
    textInput.dispatchEvent(new Event("input", { bubbles: true }));
    await tick();

    expect(document.body.querySelector('[role="alert"]')?.textContent).toContain(
      "scheme is blocked",
    );
    const urlInput = document.body.querySelector(
      'input[placeholder^="Link URL"]',
    ) as HTMLInputElement;
    expect(urlInput.getAttribute("aria-invalid")).toBe("true");
  });

  it("closes the form on Escape without letting the panel keydown also close the panel", async () => {
    // Without the input's `stopPropagation`, one Escape would also close the whole toolbar panel.
    const panel = createPanelState({ getReadonly: () => false });
    const close = vi.fn();
    const panelClosed = vi.fn();
    unsubscribes.push(panel.setPanelHooks({ onClose: panelClosed }));
    mountTracked(LinkForm, {
      target: document.body,
      props: {
        link: makeBubble("/kb/page").link,
        href: "",
        withEditor: () => true,
        variant: "panel",
        onclose: close,
      },
    });
    await tick();
    const input = document.body.querySelector('input[placeholder^="Link URL"]') as HTMLInputElement;
    // Bubbles, so a missing `stopPropagation` would reach a panel-level
    // listener bound further up — which is what `panelClosed` stands in for.
    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
    expect(close).toHaveBeenCalled();
    expect(panelClosed).not.toHaveBeenCalled();
  });

  it("gives co-mounted forms disjoint DOM ids, so labels cannot cross-wire", async () => {
    // Two editors on one page must not emit the same input id, or every `<label for>` of the second
    // one breaks.
    await mountForm("/kb/one", () => true);
    await mountForm("/kb/two", () => true);
    const inputs = [...document.body.querySelectorAll("input")];
    expect(inputs.length).toBeGreaterThanOrEqual(4);
    const urlIds = inputs.map((el) => el.id).filter((id) => id.includes("-url"));
    expect(urlIds).toHaveLength(2);
    expect(urlIds[0]).not.toBe(urlIds[1]);
    // And the ids are non-empty: two `undefined`s would also be disjoint.
    expect(urlIds.every((id) => id.length > 0)).toBe(true);
  });

  /** The REAL store the form edits, seeded the way `openForm` leaves it. */
  function makeBubble(url: string, hasLink = false) {
    const bubble = createBubbleState({
      getEditor: () => null,
      getContainerEl: () => null,
      getReadonly: () => false,
      getOpenMenu: () => null,
      getMenus: () => editorMenus,
      caretTick: createCaretTick(),
      closeOrphanPalettes: () => {},
    });
    unsubscribes.push(() => bubble.destroy());
    bubble.link.setMirrorHref(url);
    vi.spyOn(bubble.link, "hasLink", "get").mockReturnValue(hasLink);
    bubble.link.url = url;
    bubble.link.text = "Page";
    return bubble;
  }

  function mountTracked(
    component: typeof LinkForm,
    options: { target: Element; props: ComponentProps<typeof LinkForm> },
  ) {
    const instance = mount(component, options);
    mounted.push(instance as unknown as Record<string, unknown>);
    return instance;
  }

  async function mountForm(
    linkUrl: string,
    withEditor: WithEditor,
    extra: { hasLink?: boolean } = {},
  ) {
    const panel = createPanelState({ getReadonly: () => false });
    // `WithEditor` is generic (`<T>(fn) => T | boolean`), which `vi.fn`
    // cannot preserve — it erases the signature to `unknown`. One cast here
    // rather than a looser prop type at every call site.
    const withEditorSpy = vi.fn(withEditor) as unknown as WithEditor & Mock;
    const close = vi.fn();
    mountTracked(LinkForm, {
      target: document.body,
      props: {
        link: makeBubble(linkUrl, extra.hasLink).link,
        href: "",
        withEditor: withEditorSpy,
        variant: "panel",
        onclose: close,
      },
    });
    await tick();
    return { panel, withEditor: withEditorSpy, close };
  }

  // The inline error is `$state`, so the row renders on the next flush —
  // without the `tick()` the assertion reads a DOM that has not caught up.
  async function submit() {
    (document.body.querySelector("form") as HTMLFormElement).dispatchEvent(
      new Event("submit", { bubbles: true, cancelable: true }),
    );
    await tick();
  }
});
