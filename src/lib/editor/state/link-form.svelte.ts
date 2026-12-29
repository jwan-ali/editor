// The shared LINK FORM — the state behind the two surfaces that open it (the
// bubble's Edit link form and the toolbar's link panel) and behind the link
// mirror the bubble's preview card and its Open/Copy gate read.
//
// It was a half of `context-menu.svelte.ts`, and it is its own store because
// it is its own CONCERN: the bubble owns a floating surface and a geometry,
// and this owns a form, a pair of drafts, and the URL MIRROR. The bubble
// drives the form's lifecycle; it does not own the form's state.
//
// The two surfaces the form serves are NOT the same surface — the bubble's
// form is a `role="dialog"` inside a floating bubble, the toolbar's is a
// `role="dialog"` panel — but they share ONE set of drafts, and that is the
// point: a draft typed in one is the draft the other commits.
//
// The mirror, and the one thing worth reading before changing anything here:
// TWO SOURCES (the anchor element and the document's link mark, which can
// disagree) and THREE writers with three policies: `syncHrefFromAnchor` writes
// the anchor side and does not clear when it cannot read, `writeMirror` (via the
// guarded `adoptLinkMirror`) WANTS the mark's `''`, and `setMirrorHref` is the
// funnel's href-only clear. The lifecycle has an EPOCH, not a latch, so a
// close → reopen race cannot focus the new form. `docs/details/editor-bubbles.md`
// §linkHref has the reasoning.

import { tick } from "svelte";
import type { Editor } from "@tiptap/core";
import { isSameLiveEditor, liveEditor } from "../panel-focus";
import { createLatch, fireAndForget, reportDegradation } from "./defer";
import { FIND_SEED_MAX_CHARS, SEED_POSITIONS_PER_CHAR } from "../constants";

/** The minimum the form needs to know about the bubble it belongs to.
 *
 * A STRUCTURAL type rather than an import of `ContextMenuTarget`, and the
 * reason is the module's own: the link store is a child of the bubble store,
 * and a runtime import back would be a cycle. A type-only import would be
 * erased and harmless, but the structural shape is honest about what the form
 * actually asks for — "is the current bubble a LINK, and on which element". */
type LinkFormContextTarget = {
  type: "text" | "link" | "image";
  el: HTMLElement;
};

/** The draft target the form is bound to: the anchor it edits, or the range it
 * will replace. */
type LinkDraftTarget = { anchor: HTMLElement | null; from: number | null; to: number | null };

export function createLinkFormState(opts: {
  /** The live editor, read lazily — the instance only exists after the tiptap
   * chunk loads. */
  getEditor: () => Editor | null;
  /** The form is an EDIT operation: never in view mode. */
  getReadonly: () => boolean;
  /** The bubble's current target, for the draft-target question. */
  getContextTarget: () => LinkFormContextTarget | null;
  /**
   * The bubble must close BEFORE the panel's link form opens.
   *
   * There is one shared form behind two independent render gates — the
   * panel-slot one and the bubble's own — and both being true at once means
   * two visible "Edit link" dialogs editing one URL, with the same bind
   * targets bound twice.
   */
  onBeforeOpen?: () => void;
  /**
   * The bubble's focus reclaim, after the panel's link form closes.
   *
   * The bubble form keeps its own close path (it refocuses with the selection
   * it acts on still alive); the panel's close is a slot close, and the caret
   * goes back to the document.
   */
  onAfterClose?: () => void;
}) {
  const latch = createLatch();

  // The form's FLAGS. `contextLinkOpen` says the form is showing and
  // `contextLinkHasLink` says what it is editing.
  let contextLinkOpen = $state(false);
  let contextLinkHasLink = $state(false);
  // The two DRAFTS the form binds to, and the two elements it focuses.
  let contextLinkUrl = $state("");
  let contextLinkText = $state("");
  let contextLinkInput = $state<HTMLInputElement | null>(null);
  let contextLinkTextInput = $state<HTMLInputElement | null>(null);
  // The MIRROR: the URL the form will commit, mirrored for the bubble's
  // preview card and its Open/Copy gate. See the header.
  let linkHref = $state("");

  // Generation guard for the shared link form: open A → quickly open B must
  // not let A's tick reseed B.
  let linkFormEpoch = 0;
  let linkDraftTarget: LinkDraftTarget | null = null;

  /**
   * The ONE place both mirror fields are written together. A verb rather than
   * two setters, because they are one datum: a caller holding the href and the
   * "the mark is actually there" answer has to set both or it has answered half
   * a question.
   *
   * Deliberately not a `$derived` — the mirror is last-writer-wins ACROSS two
   * sources that can legitimately disagree (`syncHrefFromAnchor` deliberately
   * does not clear; this verb WANTS `markHref`'s `''` to land), which is the
   * opposite of what a derivation can express.
   */
  function writeMirror(href: string, hasLink: boolean): void {
    linkHref = href;
    contextLinkHasLink = hasLink;
  }

  /**
   * The mirror write, GUARDED — the verb the outside world calls.
   *
   * Two verbs and not one, because the guard is the difference between them:
   * the internal `writeMirror` runs inside the store's own teardown, where the
   * latch may already be closed and the write must STILL land, and the public
   * one refuses after the teardown. The original shape in the bubble store was
   * the same pair — a file-local unguarded function and a public guarded
   * wrapper — and the guard is what the surface fence reads.
   */
  function adoptLinkMirror(href: string, hasLink: boolean): void {
    if (!latch.guard()) return;
    writeMirror(href, hasLink);
  }

  /** The mark's `href` behind an anchor rendered without one, or `''`. */
  function storedHref(el: HTMLElement): string {
    try {
      const editor = liveEditor(opts.getEditor());
      const mark = editor?.state.doc
        .nodeAt(editor.view.posAtDOM(el, 0))
        ?.marks.find((m) => m.type.name === "link");
      return typeof mark?.attrs.href === "string" ? mark.attrs.href : "";
    } catch {
      // Named cause: `posAtDOM` throws for an element outside the view. `''` is what it shows.
      return "";
    }
  }

  /**
   * The ANCHOR side: read the element's own `href` and make it the field. The
   * element is authoritative, so the chain is element → `menuHref` (the menu's
   * own copy, which was itself seeded from the element) → the caller's tail.
   *
   * Returns the resolved value, because three of the four callers also need it
   * for `placeAtAnchor` or the dispatch context. Writes only when something was
   * resolved: "leave it alone" is a different instruction from "clear it", and
   * the two are spelled differently on purpose.
   */
  function syncHrefFromAnchor(
    el: HTMLElement | null | undefined,
    menuHref?: string | undefined,
  ): string | undefined {
    if (!latch.guard()) return undefined;
    const shown = el?.getAttribute("href");
    const next = shown === "" ? storedHref(el!) : (shown ?? menuHref);
    if (next !== undefined) linkHref = next;
    return next;
  }

  /**
   * The MARK side: the document's link mark, guarded.
   *
   * A READER, not a writer, and deliberately: the two mark-side call sites have
   * genuinely different write POLICIES, not different reads. `openLinkForm`
   * always writes (`markHref() || seedHref` — a fresh form takes the seed), and
   * the `editLink` reseed writes only on a non-empty mark, so a stale draft is
   * not clobbered by an empty read. Both are commented where they happen.
   *
   * Returns `''` on a throw rather than propagating: every caller is a form seed
   * or a teardown, and there is nowhere to report a read that failed during one.
   * See docs/details/editor-bubbles.md §linkHref.
   */
  function markHref(editor: Editor | null | undefined): string {
    try {
      return editor?.getAttributes("link").href || "";
    } catch (error) {
      // The editor was torn down between the liveness check and this read.
      // Recoverable by design — the seeds stay as they were opened and the
      // form still opens — but named, because the alternative is a form whose
      // URL silently differs from the mark it was seeded from.
      reportDegradation("link mark read failed — link form seeds unchanged.", error);
      return "";
    }
  }

  /**
   * The draft target the form is bound to.
   *
   * A LINK bubble edits the anchor it was opened on; anything else edits a
   * range in the document, and the range is what the commit replaces.
   */
  function currentLinkDraftTarget(editor: Editor | null): LinkDraftTarget {
    const target = opts.getContextTarget();
    if (target?.type === "link") return { anchor: target.el, from: null, to: null };
    try {
      // `liveEditor`, like every decision point in this file: a destroyed
      // editor's `state` is a teardown artefact, and the alternative is a
      // draft target built from positions that no longer exist.
      const selection = editor?.state.selection;
      return {
        anchor: null,
        from: typeof selection?.from === "number" ? selection.from : null,
        to: typeof selection?.to === "number" ? selection.to : null,
      };
    } catch {
      // Torn-down editor: there is no draft to keep, so the form opens empty
      // rather than pre-seeded from a stale range.
      return { anchor: null, from: null, to: null };
    }
  }

  function sameLinkDraftTarget(a: LinkDraftTarget | null, b: LinkDraftTarget): boolean {
    return Boolean(a && a.anchor === b.anchor && a.from === b.from && a.to === b.to);
  }

  /**
   * Opens the shared link form: sets the flag, seeds both inputs, focuses the
   * field the user acts on next (the form only renders after the state
   * change flushes). The one entry point for all three paths — bubbleLink
   * (text menu), editLink (hovered-link card), the toolbar-opened form
   * (panel hook) — and the preview card's Edit. Never in view mode.
   *
   * Seed modes: `replace` starts the form fresh at `seedHref` + the
   * selection's text; `accumulate` keeps drafts already typed into the form,
   * falling back to the selection's own href/text.
   *
   * **Which path uses which, and why.** `replace` is the ADD-LINK path
   * (`bubbleLink`, over a text selection): there is nothing to accumulate,
   * because the selection is not a link yet. `accumulate` is the EDIT path
   * (`editLink`, the hovered-link card's Edit, and the preview card's Edit)
   * and the toolbar path: the draft belongs to a link, so re-opening the form
   * on the SAME anchor keeps it (`sameLinkDraftTarget`) and re-opening it on a
   * DIFFERENT one does not.
   *
   * (An earlier version of this docstring claimed `replace` was "bubble
   * actions start fresh" — which is true of `bubbleLink` and false of
   * `editLink`, the other bubble action. The mode is chosen by what the
   * action DOES, not by which surface issued it.)
   *
   * **Resolves `true` only if THIS open won and the form is live.** The
   * supersede check is inside rather than left to a caller reading
   * `linkFormEpoch` back out; see the note at the closing guards.
   */
  async function openLinkForm(
    seedHref: string,
    mode: "replace" | "accumulate" = "replace",
  ): Promise<boolean> {
    // The form flags are written directly below rather than through the
    // bubble's funnel, so this opener needs its own teardown latch.
    if (!latch.guard()) return false;
    if (opts.getReadonly()) return false;
    const epoch = ++linkFormEpoch;
    // `liveEditor`, like every other read of the instance in this file. The
    // teardown latch above is the coarse guard; this is the one that catches a
    // destroy that lands between the latch and here, where the form would
    // otherwise seed itself from a destroyed editor's attributes.
    const editor = liveEditor(opts.getEditor());
    const target = currentLinkDraftTarget(editor);
    const keepDraft = mode === "accumulate" && sameLinkDraftTarget(linkDraftTarget, target);
    // The MARK reader, and this site's write policy is UNCONDITIONAL: a fresh
    // form takes `seedHref` when the mark is empty, which is why the two
    // mark-side writes differ while sharing one read.
    const editorHref = markHref(editor);
    let hasLink: boolean;
    try {
      hasLink = Boolean(
        editorHref ||
        seedHref ||
        (typeof editor?.isActive === "function" && editor.isActive("link")),
      );
    } catch {
      // Benign by design: the mark read raced a teardown between the
      // `liveEditor` above and this call, so `editor.isActive` threw on a
      // half-destroyed view. Recoverable — the seed is the fallback the form
      // uses for a selection that has no mark yet, which is exactly the state
      // a torn-down editor is indistinguishable from. No log: the panel it
      // would open against is the one being torn down.
      hasLink = Boolean(seedHref);
    }
    contextLinkOpen = true;
    // ONE resolver for both fields. They describe the same thing — "the URL
    // this link has" — so they must not use OPPOSITE precedence on the same
    // two inputs: whenever the document's link MARK and the anchor ELEMENT's
    // `href` disagreed, the mirror the bubble's preview card and `unsafeOpen`
    // gate read was a different string from the bound `<input>`, i.e. from
    // what the form commits.
    //
    // The mark wins for both. The form wraps or edits the document's link mark,
    // so the field must show what the document currently holds — which is also
    // what the next commit will write. The seed is the fallback for a
    // selection with no mark yet (the bubble's "add link" over plain text).
    const resolvedUrl = editorHref || seedHref;
    // `writeMirror(resolvedUrl, hasLink)`, not a bare field write: this is the
    // one site that knows BOTH halves at once, and it is what the verb exists
    // for. The RESOLVED url, so the mirrored pair and the bound `<input>` (and
    // the `contextLinkUrl` below) are one string by construction — writing the
    // pre-resolution `linkHref` here and overwriting it a line later is the
    // shape the verb exists to remove.
    writeMirror(resolvedUrl, hasLink);
    linkDraftTarget = target;
    // `accumulate` keeps what the user already typed, and only falls back to
    // the resolved URL when the draft is empty.
    contextLinkUrl = keepDraft ? contextLinkUrl || resolvedUrl : resolvedUrl;
    let selText = "";
    try {
      const sel = editor?.state.selection;
      // The pre-bound, and the same shape `find.svelte.ts#seedFromSelection`
      // uses: the cap has to bound the WORK `textBetween` does, not only the
      // string it returns, so the range is rejected before the read rather
      // than truncated after it. `Ctrl+A` then `Cmd+K` on a large document is
      // the shape — the read walks the whole doc, and the result is assigned
      // into a `$state` that a bound `<input>` holds. Four is generous enough
      // that no selection of `FIND_SEED_MAX_CHARS` is ever rejected, because
      // ProseMirror positions are not characters — which is what
      // `SEED_POSITIONS_PER_CHAR` is for, and it is imported rather than
      // re-derived here.
      const tooWide = sel && sel.to - sel.from > FIND_SEED_MAX_CHARS * SEED_POSITIONS_PER_CHAR;
      if (sel && !sel.empty && !tooWide && typeof editor.state.doc?.textBetween === "function")
        selText = editor.state.doc.textBetween(sel.from, sel.to, " ") ?? "";
    } catch {
      // Range read failed (detached doc): keep the empty seed, so the form
      // opens blank rather than with a stale selection's text.
    }
    contextLinkText = keepDraft ? contextLinkText || selText : selText;
    await tick();
    // The supersede check lives HERE, beside the `++linkFormEpoch` that took
    // the ticket — there are two early returns above it, so a caller reading
    // the mutable field back would otherwise inherit the PREVIOUS open's
    // ticket and its own guards would pass for the wrong open.
    //
    // Resolving a BOOLEAN moves the whole question inside: the returned value
    // is "this open won and the form is live", and `false` covers the declined,
    // superseded and closed-across-the-tick cases without the caller
    // re-deriving any of them.
    if (epoch !== linkFormEpoch) return false;
    if (!contextLinkOpen) return false;
    // The SAME re-check the `editLink` continuation carries, and for the
    // same stated reason: when the editor behind this form was replaced — the
    // load-failure Retry builds a new instance — the selection and the mark
    // read below belong to the OLD one. Without it the only protection is the
    // `catch`, which fires only because a replaced editor's `state` throws, and
    // focuses the URL field rather than the text field. Two continuations
    // reading the same state across the same tick should not differ on whether
    // the instance behind it is still the one this open seeded.
    if (!isSameLiveEditor(opts.getEditor, editor)) return false;
    try {
      const sel = editor?.state.selection;
      const empty = sel?.empty ?? true;
      const inLink =
        typeof editor?.isActive === "function" ? (editor.isActive("link") ?? false) : false;
      if (empty && !inLink && !contextLinkText) contextLinkTextInput?.focus();
      else contextLinkInput?.focus();
    } catch {
      // Benign by construction: the selection read raced a detach between the
      // check above and here. Recoverable — the URL field is a valid focus
      // target for every state this form can be in, so the user loses nothing
      // but the intended default.
      contextLinkInput?.focus();
    }
    return true;
  }

  /**
   * The link form's two flags, closed.
   *
   * ONE writer for the pair, because the pair is one thing:
   * `contextLinkOpen` says the form is showing and `contextLinkHasLink` says
   * what it is editing. Two places closed it — `closeSubordinateForms` and
   * the panel's close hook — and the hook wrote the fields directly, against
   * a store whose latch may already be closed (the shell's teardown runs the
   * bubble's destroy before the panel's, so the hook fires against a
   * destroyed store).
   *
   * `linkHref` is deliberately NOT touched: the toolbar form owns that
   * mirror, and the bubble closing says nothing about it.
   */
  function closeLinkForm(): void {
    contextLinkOpen = false;
    contextLinkHasLink = false;
  }

  /**
   * The form's flags AND the mirror, closed together — the bubble's
   * subordinate-reset verb.
   *
   * `contextLinkHasLink` is in here but the re-assertion in the bubble's
   * funnel re-clears the whole set: a replacement target must not inherit the
   * outgoing anchor's "has a link" answer, and `linkHref` is re-seeded by
   * every path that can open a link surface, so a stale one is unreachable
   * rather than merely unlikely.
   *
   * **The mirror is cleared by the bubble's FUNNEL, and this verb just goes with
   * it.** `setMenu` calls `setMirrorHref('')` for any target it installs that is
   * not a link — one site, in the store that owns `contextMenu` — so which arms
   * of the funnel reach this reset is no longer what the mirror's correctness
   * turns on. This is the shared form's reset, and the mirror moves with it
   * because the two fields are one datum.
   */
  function closeSubordinateForms(): void {
    closeLinkForm();
    writeMirror("", false);
  }

  /**
   * The href a LINK SURFACE should SHOW: the mirror, then the target's own copy,
   * then the empty string.
   *
   * A verb here rather than `bubble.linkHref || menu.href` at the rendering
   * component, because the precedence is part of the MIRROR's contract and the
   * store is where that contract lives. The two sources are the documented
   * pair (`syncHrefFromAnchor` writes the anchor side, `adoptLinkMirror` the
   * mark side); the second argument is the one the CALLER holds — the current
   * target's own `href`, which covers the frame between a target being
   * installed and the funnel seeding the mirror for it.
   *
   * The tail is `''`, not the second argument verbatim: a surface needs one
   * string for the preview card, the "open this link" gate and the bound
   * input, and `undefined` in one of those is the shape that renders
   * `href="undefined"`.
   */
  function resolveDisplayHref(menuHref: string | undefined): string {
    return linkHref || menuHref || "";
  }

  /** The HREF-ONLY mirror write: `setMenu`'s clear for a target carrying no
   * link, and the `editLink` reseed. A verb, not a field assignment, so the
   * policy is chosen here rather than at each call site; the pair write is
   * `writeMirror`. */
  function setMirrorHref(href: string): void {
    if (!latch.guard()) return;
    linkHref = href;
  }

  /**
   * Panel hooks for the toolbar-opened link form — same shape as
   * find.panelHooks so the shell can wire both uniformly via
   * panel.setPanelHooks(...). Open seeds the href and focuses the input
   * exactly like the bubble form; close hands focus back to the document
   * (the bubble form keeps its own closeEditForm path, which refocuses with
   * the selection it acts on still alive). Keeping choreography in hooks
   * (not $effects) is the load-bearing pattern in docs/editor.md.
   */
  const panelHooks: {
    onOpen: (id: string) => void;
    onClose: (id: string) => void;
  } = {
    onOpen: (id) => {
      if (id !== "link") return;
      // The bubble MUST close first, and the ORDER is load-bearing:
      // the bubble's funnel is what clears `contextLinkOpen`, so closing
      // afterwards would leave the flag set and put us straight back here.
      //
      // There is one shared `LinkForm` behind two independent render gates —
      // the panel-slot one and the bubble's own — and both being true at
      // once means two visible "Edit link" dialogs editing one URL, with
      // `LinkForm`'s two inputs bound to one pair of fields.
      //
      // Reachable without a document `pointerdown` (which would have closed
      // the bubble for us): Ctrl/Cmd+K over a selection, or a tap on a link
      // while the toolbar link panel is already open.
      opts.onBeforeOpen?.();
      // Fire-and-forget (focus lands after the tick); the catch keeps a
      // torn-down tick from rejecting unhandled.
      fireAndForget(openLinkForm("", "accumulate"));
    },
    onClose: (id) => {
      if (id !== "link") return;
      // **LATCH-guarded, and the guard is load-bearing.** This is the
      // panel's close HOOK — an entry point — not a continuation, so an
      // epoch would be the wrong instrument and the latch is the right one.
      //
      // `shell.destroy()` runs `bubble.destroy()` (which closes this latch)
      // BEFORE `panel.destroy()` (which dispatches the close hooks). So on
      // the teardown path this hook is reached with the latch already shut,
      // and without the guard `opts.onAfterClose?.()` would run
      // `refocusIfSlotFree` → `deferDocumentRefocus` against a LIVE editor —
      // yanking the caret into the document during teardown. `find`'s
      // `afterClosed` refuses at exactly that moment for exactly this
      // reason; this is the same instrument for the same hole.
      //
      // Nothing is lost by refusing: the teardown path clears the flag pair
      // through the funnel's own `closeSubordinateForms()` before this hook
      // runs, so the "the flag always clears" rule is satisfied by the
      // writer that owns it rather than by this close hook.
      if (!latch.guard()) return;
      // The flag always clears — a displacement (link → palette) must not
      // leak it and gate the bubble's refresh forever. Focus returns
      // only on explicit close (slot empty after closeHooks run during
      // displacement the slot already holds the new menu), and only
      // when focus didn't move to a host control meanwhile (outside
      // press) — see deferDocumentRefocus.
      // The verb that owns the PAIR — the same one `closeSubordinateForms`
      // uses, so the flag pair has one writer.
      closeLinkForm();
      opts.onAfterClose?.();
    },
  };

  /** A draft belongs to one document: the next open starts from the new one. */
  function forgetDraft(): void {
    linkDraftTarget = null;
  }

  /**
   * The teardown, in the ORDER the bubble's own teardown needs.
   *
   * The order is a CONTRACT and not an implementation detail: the epoch must
   * be bumped BEFORE anything observable, so an open still awaiting its
   * `tick()` resolves `false` instead of reaching its focus call on a form
   * that is going away. That is why this is one verb rather than a set of
   * field writes the caller sequences.
   */
  function beginTeardown(): void {
    // The epoch is the gate that says what it means; the flag is state.
    linkFormEpoch++;
    linkDraftTarget = null;
    // The bound elements and the drafts, released. The drafts are what the
    // user TYPED, and no close clears them on purpose — `accumulate` depends
    // on a draft surviving a re-open, so a close must keep it. That is a
    // correct answer for a close and the wrong one for a TEARDOWN: there is
    // nothing left to re-open into, and the handlers stay reachable on the
    // `internals` seam, so the drafts would hold a URL and a label the user
    // had typed into a component that no longer exists.
    contextLinkInput = null;
    contextLinkTextInput = null;
    contextLinkUrl = "";
    contextLinkText = "";
  }

  return {
    get linkHref() {
      return linkHref;
    },
    get contextLinkHasLink() {
      return contextLinkHasLink;
    },
    get contextLinkOpen() {
      return contextLinkOpen;
    },
    set contextLinkOpen(v: boolean) {
      // Guarded, like every `bind:this` in this family: the teardown nulls
      // these nodes and THEN closes the latch, so a `bind:this` unmount write
      // landing between those two statements was accepted, leaving the store
      // believing it owns a node that is no longer in the document.
      if (!latch.guard()) return;
      contextLinkOpen = v;
    },
    get contextLinkUrl() {
      return contextLinkUrl;
    },
    set contextLinkUrl(v: string) {
      if (!latch.guard()) return;
      contextLinkUrl = v;
    },
    get contextLinkText() {
      return contextLinkText;
    },
    set contextLinkText(v: string) {
      if (!latch.guard()) return;
      contextLinkText = v;
    },
    get contextLinkInput() {
      return contextLinkInput;
    },
    set contextLinkInput(v: HTMLInputElement | null) {
      // The teardown guard `table-grid.svelte.ts`'s `set tableGridEl`
      // documents at length, applied to every `bind:this` in this family.
      if (!latch.guard()) return;
      contextLinkInput = v;
    },
    get contextLinkTextInput() {
      return contextLinkTextInput;
    },
    set contextLinkTextInput(v: HTMLInputElement | null) {
      // Guarded for the reason `contextLinkInput` above states, and this one
      // is the binding that reaches the store from TWO components
      // (`ContextBubble.svelte` and `Editor.svelte`) — so it has the most
      // unmount writes to refuse of the four.
      if (!latch.guard()) return;
      contextLinkTextInput = v;
    },
    adoptLinkMirror,
    markHref,
    syncHrefFromAnchor,
    setMirrorHref,
    resolveDisplayHref,
    openLinkForm,
    closeSubordinateForms,
    panelHooks,
    forgetDraft,
    beginTeardown,
    /** The teardown latch, closed LAST — after the bubble's funnel has run,
     * because the funnel clears the form's flags through the same verb the
     * live path uses, and a closed latch would refuse it. */
    destroy() {
      latch.close();
    },
  };
}
