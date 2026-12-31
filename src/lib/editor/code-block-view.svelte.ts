// The code block's node view: the `pre > code` surface, and the button that opens the
// language menu. Built by hand because ProseMirror needs the DOM synchronously and owns what
// is inside `code`; the menu itself is `CodeLanguageMenu.svelte`.
// See docs/details/editor-code-blocks.md §The node view.

import type { Editor } from "@tiptap/core";
import type { Attrs, Mark, NodeType } from "@tiptap/pm/model";
import type { Transaction } from "@tiptap/pm/state";
import type { ViewMutationRecord } from "@tiptap/pm/view";
import { flushSync, mount, unmount } from "svelte";
import { codeLanguageClass } from "./code-block-language.js";
import { languageCatalog } from "./code-grammars.js";
import { languageName, type CodeBlockNames } from "./code-languages.js";
import CodeLanguageMenu from "./components/CodeLanguageMenu.svelte";
import { asNode } from "./dom.js";
import { mountFromElement } from "./editor-dom.js";
import { liveEditor } from "./panel-focus.js";
import { fireAndForget } from "./state/defer.js";

type CodeBlockNode = { type: { name: string }; attrs: Record<string, unknown> };

type CodeBlockViewProps = {
  /** The host's wording, read at each draw. */
  names?: () => CodeBlockNames | undefined;
  node: CodeBlockNode;
  /** The part of the instance used here, so a test can stand in for it. The member types are
   * ProseMirror's own: a wider parameter would refuse tiptap's props. */
  editor: {
    isDestroyed: boolean;
    isEditable: boolean;
    view: { dispatch: (tr: Transaction) => void; focus: () => void };
    state: {
      tr: {
        setNodeMarkup: (
          pos: number,
          type?: NodeType | null,
          attrs?: Attrs | null,
          marks?: readonly Mark[],
        ) => Transaction;
      };
    };
  };
  getPos: () => number | undefined | null;
};

type CodeBlockNodeView = {
  dom: HTMLDivElement;
  contentDOM: HTMLElement;
  update: (updatedNode: CodeBlockNode) => boolean;
  destroy: () => void;
  ignoreMutation: (mutation: ViewMutationRecord) => boolean;
  stopEvent: (event: Event) => boolean;
};

// DOM calls, not `innerHTML`, which a strict Trusted Types policy blocks.
function buildChevron(): SVGSVGElement {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", "m6 9 6 6 6-6");
  svg.append(path);
  return svg;
}

export function createCodeBlockNodeView(props: CodeBlockViewProps): CodeBlockNodeView {
  const { editor, getPos } = props;
  let node = props.node;
  // State, so an undo that changes the language moves an open menu's check mark.
  let language = $state("");

  const container = document.createElement("div");
  container.className = "code-block-node";
  const pre = document.createElement("pre");
  pre.tabIndex = 0;
  pre.setAttribute("role", "region");
  pre.setAttribute("aria-label", props.names?.()?.codeBlock || "Code block");
  const code = document.createElement("code");
  pre.append(code);
  container.append(pre);

  const picker = editor.isEditable ? createPicker() : null;
  if (picker) container.append(picker.trigger);
  draw();

  function draw() {
    language = (node.attrs.language as string | null) ?? "";
    code.className = codeLanguageClass(language);
    picker?.draw();
  }

  function setLanguage(next: string) {
    // `getPos` still answers with a number after an undo or a remote edit has put another
    // node there, so the instance has to be live as well.
    const live = liveEditor(editor as unknown as Editor);
    const pos = getPos();
    if (!live || typeof pos !== "number") return;
    live.view.dispatch(
      live.state.tr.setNodeMarkup(pos, undefined, { ...node.attrs, language: next || null }),
    );
    live.view.focus();
  }

  function createPicker() {
    const trigger = document.createElement("button");
    trigger.type = "button";
    trigger.className = "code-lang-btn";
    trigger.setAttribute("aria-haspopup", "listbox");
    trigger.setAttribute("aria-expanded", "false");
    const label = document.createElement("span");
    label.className = "code-lang-label";
    trigger.append(label, buildChevron());

    let menu: Record<string, unknown> | null = null;

    function setOpen(open: boolean) {
      trigger.classList.toggle("is-open", open);
      trigger.setAttribute("aria-expanded", String(open));
    }

    function open() {
      const target = mountFromElement(trigger);
      if (menu || !target) return;
      menu = mount(CodeLanguageMenu, {
        target: target as HTMLElement | ShadowRoot,
        props: {
          trigger,
          get language() {
            return language;
          },
          get names() {
            return props.names?.();
          },
          onPick: (value: string) => {
            close();
            setLanguage(value);
          },
          onClose: close,
        },
      });
      setOpen(true);
      // Places the menu and moves focus into it before the browser paints.
      flushSync();
    }

    function close() {
      if (!menu) return;
      const closing = menu;
      menu = null;
      setOpen(false);
      fireAndForget(unmount(closing));
    }

    trigger.addEventListener("click", () => {
      if (!menu) return open();
      close();
      trigger.focus();
    });
    trigger.addEventListener("keydown", (e) => {
      if (!["ArrowDown", "ArrowUp", "Enter", " "].includes(e.key)) return;
      // Enter and Space would also click, and close the menu again.
      e.preventDefault();
      open();
    });

    return {
      trigger,
      close,
      /** The button's text and its name. */
      draw() {
        const names = props.names?.();
        const shown =
          language &&
          languageName(language, languageCatalog().labels.get(language) ?? language, names);
        label.textContent = shown;
        trigger.setAttribute(
          "aria-label",
          `${names?.language || "Code language"}: ${shown || names?.auto || "auto"}`,
        );
      },
    };
  }

  return {
    dom: container,
    contentDOM: code,
    update: (updatedNode) => {
      if (updatedNode.type.name !== "codeBlock") return false;
      node = updatedNode;
      draw();
      return true;
    },
    destroy: () => picker?.close(),
    ignoreMutation: (mutation) => mutation.type === "attributes",
    stopEvent: (event) => {
      const target = asNode(event.target);
      return target !== null && (picker?.trigger.contains(target) ?? false);
    },
  };
}
