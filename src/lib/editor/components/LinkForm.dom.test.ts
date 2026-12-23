/**
 */
import { afterEach, describe, expect, it, vi, type Mock } from "vitest";
import { mount, unmount, tick } from "svelte";
import type { ComponentProps } from "svelte";
import { resolve } from "node:path";
import LinkForm from "./LinkForm.svelte";
import { createPanelState } from "../state/panel.svelte";
import type { WithEditor } from "../actions";
import { readSource } from "../testing/read-source";

describe("LinkForm", () => {
  // Every case mounts into `document.body` and queries it, so a leaked mount
  // makes the NEXT case read the previous case's form. Centralised so no case
  // can skip it by returning early on a failed assertion.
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
        linkUrl: "/kb/page",
        linkInput: null,
        linkText: "Page",
        linkTextInput: null,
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
        linkUrl: "/kb/page",
        linkInput: null,
        linkText: "Page",
        linkTextInput: null,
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

  // The protocol gate: these three cases are the mutations that pass silently
  // against a gate that is only covered in name.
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
    // One error field for two unrelated outcomes put the removal failure on
    // the URL field: it was announced `aria-invalid="true"`, its accessible
    // description became "The link could not be removed.", and the focus
    // moved to the URL input — telling the user the URL was what needed
    // fixing when nothing about the URL was wrong.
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
    // …and the URL field is NOT marked invalid, and does not carry the
    // removal message as its description.
    const urlInput = document.body.querySelector(
      'input[placeholder^="Link URL"]',
    ) as HTMLInputElement;
    expect(urlInput.getAttribute("aria-invalid"), "the URL is not what failed").toBeNull();
    expect(urlInput.getAttribute("aria-describedby")).toBeNull();
    expect(withEditor, "the removal was attempted").toHaveBeenCalled();
  });

  it("a failed Remove retires a standing FIELD error instead of stacking two", async () => {
    // Regression: `apply` cleared the action error but `removeLink` did not
    // clear the field error, so a blocked scheme followed by a failed Remove
    // rendered both paragraphs at once and left the URL announced as the
    // invalid field — the exact "two paragraphs about two different actions"
    // outcome the two-channel split exists to prevent.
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
    // `withEditor` refuses a readonly editor, a torn-down chain and a throw —
    // none of which the URL field can fix. Reporting one through `linkError`
    // marked the URL `aria-invalid` and described it with "The link could not
    // be applied.", the same defect the Remove channel was split out for.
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
    // Display text cannot make a blocked or missing URL valid, so its
    // keystrokes must not clear the URL's error and `aria-invalid` while the
    // URL is still refused — the form would look corrected and fail again.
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
    // The input's Escape `stopPropagation` keeps it from ALSO reaching
    // `PanelShell`'s panel keydown: without the stop, one Escape tore down the
    // whole toolbar dropdown.
    const panel = createPanelState({ getReadonly: () => false });
    const close = vi.fn();
    const panelClosed = vi.fn();
    unsubscribes.push(panel.setPanelHooks({ onClose: panelClosed }));
    mountTracked(LinkForm, {
      target: document.body,
      props: {
        linkUrl: "/kb/page",
        linkInput: null,
        linkText: "Page",
        linkTextInput: null,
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
    // The invariant `createFormIds` exists for, asserted where it matters
    // rather than on the helper in isolation: two editors on one page must not
    // emit the same input id, because duplicate ids break every `<label for>` /
    // `aria-describedby` pairing in the second one.
    await mountForm("/kb/one", () => true);
    await mountForm("/kb/two", () => true);
    const inputs = [...document.body.querySelectorAll("input")];
    expect(inputs.length).toBeGreaterThanOrEqual(4);
    const urlIds = inputs.map((el) => el.id).filter((id) => id.includes("-url"));
    expect(urlIds).toHaveLength(2);
    expect(urlIds[0]).not.toBe(urlIds[1]);
    // And the ids are non-empty, i.e. `onMount` has actually allocated —
    // two `undefined`s would also be "disjoint".
    expect(urlIds.every((id) => id.length > 0)).toBe(true);
  });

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
        linkUrl,
        linkInput: null,
        linkText: "Page",
        linkTextInput: null,
        withEditor: withEditorSpy,
        variant: "panel",
        onclose: close,
        ...extra,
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

// The `bind:` list is the fence's subject, and it has to be read from the
// SOURCE of both components: Svelte's `bind:` is resolved at runtime, so a
// wrapper that omits a target leaves that field's state at its default silently.
describe("LinkForm is rendered from exactly one place", () => {
  // Repo-relative, because the two components live at DIFFERENT depths
  // (`Editor.svelte` is a module root, the rest are in `components/`).
  const src = (name: string): string =>
    readSource(resolve(process.cwd(), "src/lib/editor", name))
      .replace(/<!--[\s\S]*?-->/g, "")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^[^\S\n]*\/\/.*$/gm, "");

  it("the wrapper binds every $bindable prop LinkForm declares", () => {
    // The teardown list is written from the COMPONENTS, so a bindable added
    // here and forgotten by the wrapper leaves the second surface's draft stale
    // forever.
    const form = src("components/LinkForm.svelte");
    const bindables = new Set(
      [...form.matchAll(/(\w+)\s*=\s*\$bindable/g)].map((m) => m[1] as string),
    );
    expect(bindables.size).toBeGreaterThanOrEqual(4);
    const wrapper = src("components/BubbleLinkForm.svelte");
    for (const name of bindables) {
      expect(wrapper, `BubbleLinkForm must bind ${name}`).toContain(`bind:${name}=`);
    }
  });

  it("no second component renders LinkForm directly", () => {
    // A new caller rendering `<LinkForm>` has to re-inline the four
    // two-way binds by hand, which is the duplication this wrapper exists
    // to remove — so it is an error, not a style note.
    const offenders: string[] = [];
    for (const name of [
      "components/ContextBubble.svelte",
      "Editor.svelte",
      "components/FindPanel.svelte",
      "components/ImageForm.svelte",
    ]) {
      const body = src(name);
      if (/<LinkForm[\s>]/.test(body)) offenders.push(name);
    }
    expect(offenders).toEqual([]);
  });
});
