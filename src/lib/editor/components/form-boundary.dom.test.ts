/**
 *
 * **The module's own `<form>`s must not leak a submit into the host's form.**
 *
 * The editor is rendered inside the host's form (`KbPageForm` wraps `<Editor>`
 * in `<form method="POST" use:enhance>`), so every form this module renders is
 * a NESTED form — invalid HTML, and `submit` bubbles. Two consumers break:
 * `use:enhance`'s handler runs for the host form and calls
 * `new FormData(hostForm, event.submitter)`, which throws a `DOMException`
 * because the submitter belongs to the inner form; a hand-written host handler
 * simply runs, saving the page on a dialog press.
 *
 * The behaviour is asserted here rather than on the markup, because the fix is
 * an event-propagation statement: a reader of the markup cannot see it, and a
 * fence that only checked for `onsubmit` would pass on both broken and fixed
 * code. The control case at the bottom runs the same experiment on a plain
 * nested form, so the instrument is seen to report the defect it forbids.
 *
 * See docs/details/editor-shell.md §"The form boundary".
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { createRawSnippet, flushSync, mount, tick, unmount } from "svelte";
import type { ComponentProps } from "svelte";
import FormShell from "./FormShell.svelte";
import TableGrid from "./TableGrid.svelte";
import { createPanelState } from "../state/panel.svelte";
import { createTableGridState } from "../state/table-grid.svelte";

const mounted: unknown[] = [];
afterEach(async () => {
  while (mounted.length) await unmount(mounted.pop() as never);
  document.body.replaceChildren();
});

/**
 * The host's form, with the one listener every browser fires on a nested
 * submit. It does NOT preventDefault: whether the page would navigate is
 * irrelevant to the claim, and leaving it out is what keeps the control case
 * honest.
 */
function hostForm() {
  const host = document.createElement("form");
  const submits = vi.fn();
  host.addEventListener("submit", submits);
  document.body.appendChild(host);
  return { host, submits };
}

const button = (host: HTMLElement): HTMLButtonElement =>
  host.querySelector<HTMLButtonElement>('button[type="submit"]')!;

describe("the module’s forms are a boundary", () => {
  it("FormShell’s submit does not reach the host form", async () => {
    const { host, submits } = hostForm();
    const onsubmit = vi.fn();
    const children = createRawSnippet(() => ({ render: () => '<input name="url" />' }));
    const actions = createRawSnippet(() => ({
      render: () => '<button type="submit">Apply</button>',
    }));
    mounted.push(
      mount(FormShell, {
        target: host,
        props: {
          errId: "err",
          cancelLabel: "Cancel",
          onclose: vi.fn(),
          onsubmit,
          children,
          actions,
        } as never,
      }),
    );
    flushSync();

    button(host).click();
    await new Promise((resolve) => setTimeout(resolve, 20));

    // Non-vacuity: the form's OWN handler still ran, so the assertion below
    // is not "nothing happened".
    expect(onsubmit).toHaveBeenCalledTimes(1);
    expect(submits).not.toHaveBeenCalled();
  });

  it("the table size form’s submit does not reach the host form", async () => {
    const { host, submits } = hostForm();
    const insertTable = vi.fn(() => ({ run: vi.fn() }));
    const editor = {
      isDestroyed: false,
      chain: () => ({ focus: () => ({ insertTable }) }),
    } as unknown as import("@tiptap/core").Editor;
    const panel = createPanelState({ getReadonly: () => false });
    const grid = createTableGridState(
      () => editor,
      () => {},
      () => null,
    );
    mounted.push(
      mount(TableGrid, {
        target: host,
        props: { panel, grid } as unknown as ComponentProps<typeof TableGrid>,
      }),
    );
    await tick();

    button(host).click();
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(insertTable).toHaveBeenCalledTimes(1);
    expect(submits).not.toHaveBeenCalled();
  });

  it("CONTROL: a plain nested form leaks, which is what the two cases above forbid", async () => {
    const { host, submits } = hostForm();
    const inner = document.createElement("form");
    const submit = document.createElement("button");
    submit.type = "submit";
    inner.appendChild(submit);
    host.appendChild(inner);
    inner.addEventListener("submit", (e) => e.preventDefault());

    submit.click();
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(submits).toHaveBeenCalledTimes(1);
  });
});
