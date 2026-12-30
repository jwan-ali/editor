// A host's `run` that is still waiting when its document is replaced or locked.
import type { Editor as TiptapEditor } from "@tiptap/core";
import { flushSync, mount, unmount } from "svelte";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_MESSAGES } from "./messages";
import type { ContextMenuAction } from "./menu-actions";
import ModeHost from "./testing/ModeHost.svelte";
import type { EditorHandle, EditorProps, SlashCommandAction } from "./types";

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0)) await close();
  vi.restoreAllMocks();
});

const docOf = (text: string) =>
  JSON.stringify({
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  });

async function open(initial: EditorProps) {
  let handle: EditorHandle | undefined;
  const target = document.body.appendChild(document.createElement("div"));
  const host = mount(ModeHost, {
    target,
    props: {
      initial: {
        initialValue: docOf("record A"),
        ...initial,
        onready: (value) => (handle = value),
      },
    },
  });
  await vi.waitFor(() => expect(handle).toBeDefined(), { timeout: 20_000 });
  flushSync();
  let mounted = true;
  const close = async () => {
    if (!mounted) return;
    mounted = false;
    await unmount(host);
    target.remove();
  };
  closers.push(close);
  const editor = (target.querySelector(".tiptap") as HTMLElement & { editor: TiptapEditor }).editor;
  return {
    editor,
    handle: handle!,
    close,
    set(patch: EditorProps) {
      host.set(patch);
      flushSync();
    },
  };
}

type Mounted = Awaited<ReturnType<typeof open>>;

const button = () =>
  document.querySelector<HTMLButtonElement>('.ed-bubble button[aria-label="Translate"]');

/** Selects "record" and waits for the text bubble. */
async function select(m: Mounted) {
  m.editor.commands.focus();
  m.editor.commands.setTextSelection({ from: 1, to: 7 });
  flushSync();
  await vi.waitFor(() => expect(button()).not.toBeNull());
}

/** A `run` that waits to be let go, as one that calls a service does. */
function waitingRun() {
  let started: { editor: TiptapEditor; signal: AbortSignal } | undefined;
  let release!: () => void;
  let fail!: (error: unknown) => void;
  const waiting = new Promise<void>((resolve, reject) => {
    release = resolve;
    fail = reject;
  });
  return {
    run: (ctx: { editor: TiptapEditor; signal: AbortSignal }) => {
      started = ctx;
      return waiting;
    },
    ctx: () => started!,
    release,
    fail,
  };
}

const translate = (
  run: ContextMenuAction["run"],
  over: Partial<ContextMenuAction> = {},
): ContextMenuAction => ({ id: "translate", label: "Translate", menu: "text", run, ...over });

/** Writes without looking at the signal, which the editor has to survive. */
const writeAnyway = (editor: TiptapEditor) => editor.chain().insertContent("[late]").run();

const interruptions: [string, (m: Mounted) => void][] = [
  ["setValue", (m) => m.handle.setValue(docOf("record B"))],
  ["readonly", (m) => m.set({ readonly: true })],
  ["disabled", (m) => m.set({ disabled: true })],
];

describe("the signal an action gets", () => {
  it.each(interruptions)("is aborted by %s", async (_name, interrupt) => {
    const work = waitingRun();
    const m = await open({ actions: [translate(work.run)] });
    await select(m);
    button()!.click();
    expect(work.ctx().signal.aborted).toBe(false);
    interrupt(m);
    expect(work.ctx().signal.aborted).toBe(true);
  });

  it("is aborted by unmount", async () => {
    const work = waitingRun();
    const m = await open({ actions: [translate(work.run)] });
    await select(m);
    button()!.click();
    await m.close();
    expect(work.ctx().signal.aborted).toBe(true);
  });

  it("is a fresh one for a run started afterwards, readonly included", async () => {
    const run = vi.fn<ContextMenuAction["run"]>(() => false);
    const m = await open({ actions: [translate(run, { showInReadonly: true })] });
    await select(m);
    button()!.click();
    m.set({ readonly: true });
    await select(m);
    button()!.click();
    expect(run.mock.calls[0]![0].signal.aborted).toBe(true);
    expect(run.mock.calls[1]![0].signal.aborted).toBe(false);
  });

  it("reaches `pressed` too", async () => {
    const pressed = vi.fn<NonNullable<ContextMenuAction["pressed"]>>(() => false);
    const m = await open({ actions: [translate(() => true, { pressed })] });
    await select(m);
    expect(pressed.mock.calls[0]![0].signal).toBeInstanceOf(AbortSignal);
  });

  it("stays quiet about a run that ends because it was aborted", async () => {
    const work = waitingRun();
    const error = vi.spyOn(console, "error");
    const warn = vi.spyOn(console, "warn");
    const m = await open({ actions: [translate(work.run)] });
    await select(m);
    button()!.click();
    m.set({ readonly: true });
    await select(m).catch(() => {});
    work.fail(work.ctx().signal.reason);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(document.body.textContent).not.toContain(DEFAULT_MESSAGES.actionFailed);
    expect([...error.mock.calls, ...warn.mock.calls]).toEqual([]);
  });
});

describe("a change that arrives late", () => {
  it("is applied when nothing happened meanwhile", async () => {
    const work = waitingRun();
    const m = await open({ actions: [translate(work.run)] });
    await select(m);
    button()!.click();
    writeAnyway(work.ctx().editor);
    expect(m.handle.getValue()).toContain("[late]");
  });

  it.each([interruptions[1]!, interruptions[2]!])("is refused in %s", async (_name, interrupt) => {
    const work = waitingRun();
    const m = await open({ actions: [translate(work.run)] });
    await select(m);
    button()!.click();
    interrupt(m);
    const before = m.handle.getValue();
    writeAnyway(work.ctx().editor);
    work.ctx().editor.commands.clearContent();
    expect(m.handle.getValue()).toBe(before);
  });

  it("does not stop `setValue` in readonly or disabled", async () => {
    const m = await open({ readonly: true });
    m.handle.setValue(docOf("record B"));
    expect(m.handle.getValue()).toContain("record B");
    m.set({ readonly: false, disabled: true });
    m.handle.setValue(docOf("record C"));
    expect(m.handle.getValue()).toContain("record C");
  });
});

describe("the signal a slash command gets", () => {
  async function start(command: Partial<SlashCommandAction>) {
    const m = await open({
      initialValue: "",
      slashCommands: [{ id: "stamp", label: "Stamp", run: () => true, ...command }],
    });
    m.editor.commands.focus();
    m.editor.view.dispatch(m.editor.state.tr.insertText("/stamp"));
    const row = () => document.querySelector<HTMLButtonElement>('.sc-item[aria-label="Stamp"]');
    await vi.waitFor(() => expect(row()).not.toBeNull());
    row()!.click();
    return m;
  }

  it.each(interruptions)("is aborted by %s", async (_name, interrupt) => {
    const work = waitingRun();
    const m = await start({ run: work.run });
    expect(work.ctx().signal.aborted).toBe(false);
    interrupt(m);
    expect(work.ctx().signal.aborted).toBe(true);
  });

  it("says nothing about a command that gives up because it was aborted", async () => {
    let release!: () => void;
    let signal!: AbortSignal;
    const run: SlashCommandAction["run"] = async (ctx) => {
      signal = ctx.signal;
      await new Promise<void>((resolve) => (release = resolve));
      return !signal.aborted;
    };
    const m = await start({ run });
    m.handle.setValue(docOf("record B"));
    release();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(document.body.textContent).not.toContain(DEFAULT_MESSAGES.actionFailed);
  });
});
