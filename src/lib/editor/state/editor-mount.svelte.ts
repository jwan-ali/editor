// The async mount: one attempt at a time, and Retry after a failed one.

import type { EditorInstance } from "../mount-editor";
import { reportDegradation } from "./defer";

export function createEditorMount(opts: {
  /** Start one attempt. `isAlive` turns false once a retry or a teardown supersedes it. */
  wire: (isAlive: () => boolean) => Promise<EditorInstance | null>;
  /** The live instance has just been set. */
  onMounted: (instance: EditorInstance) => void;
}) {
  // Raw: a deep proxy would recurse into ProseMirror's circular document/view graph.
  let instance = $state.raw<EditorInstance | null>(null);
  // One value, so "failed" cannot lack its detail; `""` is a failure without a message.
  let failure = $state.raw<{ detail: string } | null>(null);
  // `instance` first: a stale failure can never claim failure over a live editor.
  const state = $derived<"loading" | "ready" | "failed">(
    instance ? "ready" : failure ? "failed" : "loading",
  );
  // Liveness, not state: nothing renders from it. Every attempt and the teardown bump it,
  // so a continuation of a superseded attempt sees it move and drops.
  let epoch = 0;
  let destroyed = false;

  function drop() {
    instance?.teardown();
    instance = null;
  }

  async function start(): Promise<void> {
    if (destroyed) return;
    const mine = ++epoch;
    const isAlive = () => mine === epoch;
    failure = null;
    drop();
    try {
      const next = await opts.wire(isAlive);
      if (!isAlive()) {
        next?.teardown();
        return;
      }
      if (!next) failure = { detail: "" };
      instance = next;
      if (next) opts.onMounted(next);
    } catch (error) {
      // The tiptap chunk failed to load (offline, a stale deploy). Reported through the
      // seam, so a host's `onEditorError` hears of it.
      if (!isAlive()) return;
      failure = { detail: error instanceof Error ? error.message : String(error) };
      reportDegradation("failed to load the editor bundle.", error);
    }
  }

  return {
    get instance() {
      return instance;
    },
    get state() {
      return state;
    },
    /** What went wrong, for the Retry row's title and description. */
    get failureDetail() {
      return failure?.detail ?? "";
    },
    get epoch() {
      return epoch;
    },
    /** The first attempt, or a retry: a previous instance is dropped first. */
    start,
    destroy() {
      destroyed = true;
      epoch++;
      drop();
    },
  };
}

export type EditorMount = ReturnType<typeof createEditorMount>;
