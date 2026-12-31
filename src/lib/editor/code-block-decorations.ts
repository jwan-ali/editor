// Syntax highlighting that costs what the edit touched, not what the document holds.
// See docs/details/editor-code-blocks.md §Highlighting.

import { Plugin, PluginKey, type Transaction } from "@tiptap/pm/state";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";
import type { Node as ProseNode } from "@tiptap/pm/model";
import type { createLowlight } from "lowlight";
import { createTimeout } from "./state/defer.js";

/** The pause in editing after which an auto-detected block is detected again. */
export const CODE_REDETECT_DELAY_MS = 500;

type Lowlight = ReturnType<typeof createLowlight>;
type Tree = ReturnType<Lowlight["highlight"]>;
/** `stale`: the language was carried over from before an edit. */
type Painted = { language: string | null; nodes: Tree["children"]; stale?: boolean };
type State = { decorations: DecorationSet; stale: ReadonlySet<number> };

const key = new PluginKey<State>("edCodeHighlight");
const REDETECT = "redetect";
const REPAINT = "repaint";

/**
 * Highlight every block afresh: for a grammar that arrived late. It changes no document, so it also
 * reaches a readonly editor, fires no `onchange` and costs no undo step.
 */
export function repaintCodeBlocks(tr: Transaction): Transaction {
  return tr.setMeta(key, REPAINT).setMeta("addToHistory", false);
}

function spans(nodes: Tree["children"], from: number, classes: string, out: Decoration[]): number {
  for (const node of nodes) {
    if (node.type === "element") {
      const own = [classes, ...((node.properties.className as string[] | undefined) ?? [])];
      from = spans(node.children, from, own.filter(Boolean).join(" "), out);
    } else if (node.type === "text") {
      const to = from + node.value.length;
      if (classes) out.push(Decoration.inline(from, to, { class: classes }));
      from = to;
    }
  }
  return from;
}

/** The ranges of the NEW document that `tr` touched, one position wider on each side. */
function changedRanges(tr: Transaction): [number, number][] {
  const out: [number, number][] = [];
  const size = tr.doc.content.size;
  tr.mapping.maps.forEach((map, i) => {
    const rest = tr.mapping.slice(i + 1);
    const add = (from: number, to: number) =>
      out.push([
        Math.max(0, rest.map(from, -1) - 1),
        Math.min(tr.doc.content.size, rest.map(to, 1) + 1),
      ]);
    let moved = false;
    map.forEach((_oldFrom, _oldTo, from, to) => {
      moved = true;
      add(from, to);
    });
    if (moved) return;
    // An attribute or mark step moves nothing, so its map is empty.
    const step = tr.steps[i] as { pos?: number; from?: number; to?: number };
    if (typeof step.pos === "number") add(step.pos, Math.min(size, step.pos + 1));
    else if (typeof step.from === "number") add(step.from, step.to ?? step.from);
  });
  return out;
}

export function codeBlockHighlightPlugin(name: string, lowlight: Lowlight): Plugin<State> {
  let cache = new WeakMap<ProseNode, Painted>();

  function highlight(node: ProseNode, language: string | null): Painted {
    const nodes = language ? lowlight.highlight(language, node.textContent).children : [];
    return { language, nodes };
  }

  function detect(node: ProseNode): Painted {
    const tree = lowlight.highlightAuto(node.textContent);
    return { language: tree.data?.language ?? null, nodes: tree.children };
  }

  /** `previous` is this block before the edit, when it is the same block. */
  function read(node: ProseNode, previous: ProseNode | null): Painted {
    const own = node.attrs.language as string | null;
    if (own && lowlight.registered(own)) return highlight(node, own);
    const carried = previous?.attrs.language === own ? cache.get(previous!) : undefined;
    return carried ? { ...highlight(node, carried.language), stale: true } : detect(node);
  }

  function paint(
    node: ProseNode,
    pos: number,
    previous: ProseNode | null,
    stale: Set<number>,
    out: Decoration[],
  ) {
    const painted = cache.get(node) ?? read(node, previous);
    cache.set(node, painted);
    if (painted.stale) stale.add(pos);
    else stale.delete(pos);
    spans(painted.nodes, pos + 1, "", out);
  }

  function init(doc: ProseNode): State {
    const found: Decoration[] = [];
    doc.descendants((node, pos) => {
      if (node.type.name === name) paint(node, pos, null, new Set(), found);
      return !node.isTextblock;
    });
    return { decorations: DecorationSet.create(doc, found), stale: new Set() };
  }

  function update(tr: Transaction, value: State, before: ProseNode): State {
    const doc = tr.doc;
    const stale = new Set<number>();
    for (const pos of value.stale) {
      const moved = tr.mapping.mapResult(pos, 1);
      if (!moved.deletedAfter) stale.add(moved.pos);
    }
    // Every textblock touched, not only code: one that stopped being a code block
    // still carries its colours.
    const touched = new Map<number, ProseNode>();
    for (const [from, to] of changedRanges(tr)) {
      doc.nodesBetween(from, to, (node, pos) => {
        if (node.isTextblock) touched.set(pos, node);
        return !node.isTextblock;
      });
    }
    const back = tr.mapping.invert();
    let decorations = value.decorations.map(tr.mapping, doc);
    const old: Decoration[] = [];
    const fresh: Decoration[] = [];
    for (const [pos, node] of touched) {
      const end = pos + node.nodeSize;
      for (const found of decorations.find(pos, end)) {
        if (found.from >= pos && found.to <= end) old.push(found);
      }
      if (node.type.name !== name) {
        stale.delete(pos);
        continue;
      }
      // Its opening token survived, so this is an edit inside the same block.
      const source = back.mapResult(pos, 1);
      const previous = source.deletedAfter ? null : before.nodeAt(source.pos);
      paint(node, pos, previous, stale, fresh);
    }
    if (old.length) decorations = decorations.remove(old);
    if (fresh.length) decorations = decorations.add(doc, fresh);
    return { decorations, stale };
  }

  function redetect(doc: ProseNode, value: State): State {
    let decorations = value.decorations;
    const old: Decoration[] = [];
    const fresh: Decoration[] = [];
    for (const pos of value.stale) {
      const node = doc.nodeAt(pos);
      if (node?.type.name !== name) continue;
      old.push(...decorations.find(pos + 1, pos + node.nodeSize - 1));
      const painted = detect(node);
      cache.set(node, painted);
      spans(painted.nodes, pos + 1, "", fresh);
    }
    if (old.length) decorations = decorations.remove(old);
    if (fresh.length) decorations = decorations.add(doc, fresh);
    return { decorations, stale: new Set() };
  }

  return new Plugin<State>({
    key,
    state: {
      init: (_config, { doc }) => init(doc),
      apply(tr, value, oldState) {
        if (tr.docChanged) return update(tr, value, oldState.doc);
        const asked = tr.getMeta(key);
        if (asked === REDETECT) return redetect(tr.doc, value);
        if (asked !== REPAINT) return value;
        cache = new WeakMap();
        return init(tr.doc);
      },
    },
    props: {
      decorations: (state) => key.getState(state)?.decorations,
    },
    view() {
      const pause = createTimeout();
      const arm = (view: EditorView) =>
        pause.set(() => {
          if (view.isDestroyed) return;
          // A redraw under an IME composition can break it.
          if (view.composing) return arm(view);
          view.dispatch(view.state.tr.setMeta(key, REDETECT).setMeta("addToHistory", false));
        }, CODE_REDETECT_DELAY_MS);
      return {
        update(view, prevState) {
          if (view.state.doc === prevState.doc) return;
          if (key.getState(view.state)?.stale.size) arm(view);
          else pause.clear();
        },
        destroy: () => pause.destroy(),
      };
    },
  });
}
