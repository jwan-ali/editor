import { describe, expect, it, vi } from "vitest";
import { mount, tick, unmount } from "svelte";
import { createImageAltFormState } from "../state/image-alt-form.svelte";
import ImageForm from "./ImageForm.svelte";

function setup(result: boolean | undefined = true, active = true) {
  const updateAttributes = vi.fn(() => result ?? true);
  const onclose = vi.fn();
  const editor = { isActive: vi.fn(() => active), commands: { updateAttributes } } as never;
  const imageAlt = createImageAltFormState({ getReadonly: () => false });
  imageAlt.alt = "Before";
  const instance = mount(ImageForm, {
    target: document.body,
    props: {
      imageAlt,
      withEditor: ((fn: (value: unknown) => unknown) => fn(editor)) as never,
      onclose,
    },
  });
  return { instance, onclose, updateAttributes };
}

describe("ImageForm", () => {
  it("saves trimmed alt text and closes", async () => {
    const state = setup();
    const input = document.querySelector<HTMLInputElement>("input");
    expect(input).not.toBeNull();
    input!.value = "  Network diagram  ";
    input!.dispatchEvent(new Event("input", { bubbles: true }));
    await tick();
    document
      .querySelector<HTMLFormElement>("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await tick();
    expect(state.updateAttributes).toHaveBeenCalledWith("image", { alt: "Network diagram" });
    expect(state.onclose).toHaveBeenCalledOnce();
    await unmount(state.instance);
    document.body.replaceChildren();
  });

  it("keeps the form open when the selection no longer holds an image", async () => {
    // If the selection moved, `updateAttributes('image')` would report success having written
    // nothing, or write to another image, so the form refuses and keeps the draft.
    const state = setup(true, false);
    document
      .querySelector<HTMLFormElement>("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await tick();
    expect(state.updateAttributes).not.toHaveBeenCalled();
    expect(state.onclose).not.toHaveBeenCalled();
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("could not be saved");
    await unmount(state.instance);
    document.body.replaceChildren();
  });

  it("keeps the form open when the command fails", async () => {
    const state = setup(false);
    document
      .querySelector<HTMLFormElement>("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await tick();
    expect(state.onclose).not.toHaveBeenCalled();
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("could not be saved");
    await unmount(state.instance);
    document.body.replaceChildren();
  });

  // The alt-text hint, pinned in both directions.

  it("hints at missing alt text, and describes the field with it", async () => {
    const state = setup();
    const input = document.querySelector<HTMLInputElement>("input")!;
    // The shipped `alt` is 'Before', so the hint is ABSENT while alt is present.
    expect(document.querySelector(".ed-form-hint")).toBeNull();
    input.value = "   ";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await tick();
    const hint = document.querySelector(".ed-form-hint");
    expect(hint?.textContent).toContain("screen reader");
    // The hint is associated, not only visible. One `aria-describedby` carries the hint and any
    // error id.
    const describedBy = input.getAttribute("aria-describedby");
    expect(describedBy).toBe(hint?.id);
    expect(describedBy?.split(" ")).toContain(hint?.id);
    await unmount(state.instance);
    document.body.replaceChildren();
  });

  it("drops the hint once alt text is typed, and restores only the error id", async () => {
    const state = setup();
    const input = document.querySelector<HTMLInputElement>("input")!;
    input.value = "Network diagram";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await tick();
    expect(document.querySelector(".ed-form-hint")).toBeNull();
    expect(input.getAttribute("aria-describedby")).toBeNull();
    await unmount(state.instance);
    document.body.replaceChildren();
  });

  it("keeps the error described while the hint is also present", async () => {
    // With an empty alt and a failed write, `aria-describedby` has to name both.
    const state = setup(false);
    const input = document.querySelector<HTMLInputElement>("input")!;
    input.value = "";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await tick();
    document
      .querySelector<HTMLFormElement>("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await tick();
    const err = document.querySelector('[role="alert"]')!;
    const hint = document.querySelector(".ed-form-hint")!;
    const ids = (input.getAttribute("aria-describedby") ?? "").split(" ").filter(Boolean);
    expect(ids).toContain(err.id);
    expect(ids).toContain(hint.id);
    await unmount(state.instance);
    document.body.replaceChildren();
  });
});
