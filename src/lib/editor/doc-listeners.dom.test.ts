/**
 * @vitest-environment jsdom
 */
import { createCaretTick } from "./state/caret-tick.svelte";
import { editorMenus } from "./menu-config";
import { readdirSync } from "node:fs";
import { blankSourceComments, moduleSources as walkModule } from "./testing/fence-blank";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { attachDocListeners } from "./doc-listeners";
import { createPanelState } from "./state/panel.svelte";
import { createBubbleState } from "./state/bubble.svelte";
import { createTooltipState } from "./state/tooltip.svelte";
import { readSource } from "./testing/read-source";

// These tests pin that what was attached is what gets removed: fire → detach →
// fire again → no reaction.

function makeDeps() {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const panel = createPanelState({ getReadonly: () => false });
  const bubble = createBubbleState({
    getEditor: () => null,
    getContainerEl: () => container,
    getReadonly: () => false,
    getOpenMenu: () => panel.openMenu,
    getMenus: () => editorMenus,
    caretTick: createCaretTick(),
    closeOrphanPalettes: () => {},
  });
  const tooltip = createTooltipState();
  return { panel, bubble, tooltip, container };
}

function pointerEvent(type: string, target: Element): PointerEvent {
  const e = new Event(type, { bubbles: true }) as PointerEvent;
  Object.defineProperty(e, "target", { value: target });
  // Real PointerEvents default buttons to 0 (no drag); the hover handler
  // requires it.
  Object.defineProperty(e, "buttons", { value: 0 });
  return e;
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("attachDocListeners", () => {
  it("routes pointerdown into the bubble state (outside press suppresses selection menu)", () => {
    const deps = makeDeps();
    const detach = attachDocListeners(deps);
    const outside = document.createElement("div");
    document.body.appendChild(outside);
    document.dispatchEvent(pointerEvent("pointerdown", outside));
    expect(deps.bubble.selectionBlocked).toBe("outside");
    detach();
  });

  it("routes pointerup into the bubble state so selection menus wait for release", () => {
    const deps = makeDeps();
    const onPointerUp = vi.spyOn(deps.bubble, "onDocPointerUp");
    const detach = attachDocListeners(deps);
    document.dispatchEvent(pointerEvent("pointerup", document.body));
    expect(onPointerUp).toHaveBeenCalledOnce();
    detach();
    document.dispatchEvent(pointerEvent("pointerup", document.body));
    expect(onPointerUp).toHaveBeenCalledOnce();
  });

  it("routes pointermove hover into the bubble state (opens the link bubble after the delay)", () => {
    vi.useFakeTimers();
    const deps = makeDeps();
    const detach = attachDocListeners(deps);
    const link = document.createElement("a");
    link.setAttribute("href", "https://example.com");
    deps.container.appendChild(link);
    window.dispatchEvent(pointerEvent("pointermove", link));
    vi.advanceTimersByTime(350); // editorMenus.showDelay
    expect(deps.bubble.current?.type).toBe("link");
    detach();
    vi.useRealTimers();
  });

  it("shows the tooltip on pointerover and hides it on pointerdown", () => {
    vi.useFakeTimers();
    const deps = makeDeps();
    const detach = attachDocListeners(deps);
    const target = document.createElement("button");
    target.dataset.tip = "Hello";
    document.body.appendChild(target);
    document.dispatchEvent(pointerEvent("pointerover", target));
    vi.advanceTimersByTime(450);
    expect(deps.tooltip.tip?.label).toBe("Hello");
    document.dispatchEvent(pointerEvent("pointerdown", target));
    expect(deps.tooltip.tip).toBeNull();
    detach();
    vi.useRealTimers();
  });

  it("detach removes every handler: the same events do nothing afterwards", () => {
    vi.useFakeTimers();
    const deps = makeDeps();
    const detach = attachDocListeners(deps);
    detach();
    const outside = document.createElement("div");
    document.body.appendChild(outside);
    document.dispatchEvent(pointerEvent("pointerdown", outside));
    expect(deps.bubble.selectionBlocked).not.toBe("outside");
    const link = document.createElement("a");
    link.setAttribute("href", "https://example.com");
    deps.container.appendChild(link);
    window.dispatchEvent(pointerEvent("pointermove", link));
    vi.advanceTimersByTime(1000);
    expect(deps.bubble.current).toBeNull();
    vi.useRealTimers();
  });

  it("detach releases all TEN, not the two the other test fires", () => {
    // One `AbortController` tears the bundle down, so the risk is a listener registered without its
    // signal. Checked on the mechanism, because some handlers do nothing on a fixture. jsdom's
    // `window` has its own `addEventListener`, so the prototype and `window` are both spied on.
    const addWindow = vi.spyOn(window, "addEventListener");
    const addDocument = vi.spyOn(document, "addEventListener");
    const deps = makeDeps();
    // The bundle makes its own controller, so read the signal off the
    // registrations rather than trying to reach the controller.
    const detach = attachDocListeners(deps);
    const optionsOf = (calls: unknown[][]) =>
      calls
        .map((c) => c[2] as { signal?: AbortSignal; capture?: boolean } | undefined)
        .filter((o): o is { signal?: AbortSignal; capture?: boolean } => !!o?.signal);
    const registered = [...optionsOf(addWindow.mock.calls), ...optionsOf(addDocument.mock.calls)];
    addWindow.mockRestore();
    addDocument.mockRestore();
    // window×3 + document×7; jsdom has no `window.visualViewport`.
    expect(registered.length).toBe(10);
    // Two controllers, not ten: this bundle's, and `followAnchor`'s for the scroll and the resize.
    const signals = [...new Set(registered.map((o) => o.signal!))];
    expect(signals.length).toBe(2);
    // Four still capture: window scroll, document pointerup and pointercancel, and keydown, where
    // the tooltip claims Escape ahead of a kit dialog.
    expect(registered.filter((o) => o.capture).length).toBe(4);
    expect(signals.map((signal) => signal.aborted)).toEqual([false, false]);
    detach();
    expect(signals.map((signal) => signal.aborted)).toEqual([true, true]);
  });

  it("hides the tooltip on Escape, and stops after detach", () => {
    vi.useFakeTimers();
    const deps = makeDeps();
    const detach = attachDocListeners(deps);
    const target = document.createElement("button");
    target.dataset.tip = "Hello";
    document.body.appendChild(target);

    document.dispatchEvent(pointerEvent("pointerover", target));
    vi.advanceTimersByTime(450);
    expect(deps.tooltip.tip?.label).toBe("Hello");
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(deps.tooltip.tip).toBeNull();

    // Re-show before detaching, so the inert half has a tip to lose.
    document.dispatchEvent(pointerEvent("pointerover", target));
    vi.advanceTimersByTime(450);
    expect(deps.tooltip.tip?.label).toBe("Hello");
    detach();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(deps.tooltip.tip?.label).toBe("Hello");
    vi.useRealTimers();
  });

  it("detach makes the seven OBSERVABLE handlers inert, with a baseline first", () => {
    // The handlers a fixture can drive, with a baseline so that a bundle registering nothing cannot
    // pass.
    vi.useFakeTimers();
    const deps = makeDeps();
    const detach = attachDocListeners(deps);
    const outside = document.createElement("div");
    document.body.appendChild(outside);
    const link = document.createElement("a");
    link.setAttribute("href", "https://example.com");
    link.dataset.tip = "Hello";
    deps.container.appendChild(link);

    // Baseline: attached, the events do reach the handlers.
    document.dispatchEvent(pointerEvent("pointerover", link));
    vi.advanceTimersByTime(450);
    expect(deps.tooltip.tip?.label).toBe("Hello");
    document.dispatchEvent(pointerEvent("pointerdown", outside));
    expect(deps.bubble.selectionBlocked).toBe("outside");
    window.dispatchEvent(pointerEvent("pointermove", link));
    vi.advanceTimersByTime(1000);
    expect(deps.bubble.current).not.toBeNull();

    detach();
    document.dispatchEvent(pointerEvent("pointerover", link));
    vi.advanceTimersByTime(450);
    expect(deps.tooltip.tip).toBeNull();
    document.dispatchEvent(pointerEvent("pointerdown", link));
    document.dispatchEvent(pointerEvent("pointerup", outside));
    document.dispatchEvent(pointerEvent("pointercancel", outside));
    window.dispatchEvent(pointerEvent("pointermove", outside));
    window.dispatchEvent(new Event("scroll"));
    window.dispatchEvent(new Event("resize"));
    document.dispatchEvent(new FocusEvent("focusin"));
    document.dispatchEvent(new FocusEvent("focusout"));
    vi.advanceTimersByTime(1000);
    expect(deps.bubble.selectionBlocked).toBe("outside");
    vi.useRealTimers();
  });
});

describe("no hand-mirrored listener pairs outside the abort-signal shape", () => {
  // Listeners are removed only through `AbortController`, so the rule is an absence: a
  // hand-mirrored `removeEventListener` is easy to get half right (`capture` must be repeated,
  // `passive` must not).
  it("has no removeEventListener but the ones on a caller's signal", () => {
    /** The one exemption, a listener on the CALLER's abort signal, spelled as the whole shape. */
    const CALLER_SIGNAL = /^\s*caller\?\.removeEventListener\(/;
    const root = resolve(process.cwd(), "src/lib/editor");
    const offenders: string[] = [];
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(full);
          continue;
        }
        if (!/\.(ts|svelte)$/.test(entry.name) || entry.name.endsWith(".test.ts")) continue;
        const rel = full.slice(root.length + 1);
        // Comments blanked IN PLACE: `doc-listeners.ts` names both halves in
        // prose, and a comment that describes the banned shape is not one.
        blankSourceComments(readSource(full))
          .split("\n")
          .forEach((raw, i) => {
            const line = raw.replace(/^[^\S\n]*\/\/.*$/, "");
            if (!/\bremoveEventListener\s*\(/.test(line)) return;
            if (CALLER_SIGNAL.test(line)) return;
            offenders.push(`${rel}:${i + 1}  ${line.trim()}`);
          });
      }
    };
    walk(root);
    expect(offenders).toEqual([]);
  });

  it("still has the twelve controllers, so the fence is not passing by absence", () => {
    // "No removeEventListener" also passes on a module that registers nothing, so the controllers
    // are counted: nine listener bundles, and three controllers that are not listeners (the upload
    // attempt, the store's attempt and the signal of a host's `run`).
    let controllers = 0;
    for (const { rel, source } of walkModule([".ts", ".svelte"], { includeServer: true })) {
      if (rel === "doc-listeners.dom.test.ts") continue;
      controllers += (blankSourceComments(source).match(/new AbortController\(\)/g) ?? []).length;
    }
    expect(controllers).toBe(12);
  });
});
