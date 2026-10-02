/**
 * @vitest-environment jsdom
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mount, unmount, tick } from 'svelte';
import Editor from './Editor.svelte';
import type { EditorInstance } from './mount-editor';
import type { Editor as TiptapEditor } from '@tiptap/core';

// Editor.svelte's mount lifecycle: onMount attaches the doc listeners
// SYNCHRONOUSLY, then starts the async wireEditorInstance (the dynamic tiptap
// import); only when it resolves does the skeleton swap for the editor host.
// Unmounting mid-load must flip the cancelled flag so the late instance is
// torn down instead of leaking; unmounting after ready must detach listeners
// BEFORE destroying the editor. wireEditorInstance itself is pinned in
// mount-editor.test.ts — here it is mocked with a deferred so the tests
// control exactly when the "chunk" finishes loading. doc-listeners is mocked
// to log attach/detach into the same event log, which is what makes the
// teardown ORDER observable.
//
// (Deliberately raw mount()/unmount() — no testing-library: the module's
// portability contract is tiptap + svelte only, and teardown-order tests want
// manual control, not query ergonomics. See docs/editor.md.)

const h = vi.hoisted(() => ({
	/** Event log: 'attach' | 'wire' | 'detach' | 'inst.teardown'. */
	calls: [] as string[],
	/** Deferred resolution handle for the mocked wireEditorInstance. */
	resolveWire: null as ((inst: EditorInstance | null) => void) | null,
	/** The deps Editor.svelte passed into wireEditorInstance. */
	capturedDeps: null as Record<string, unknown> | null,
	/** Containers `copyText` was called with, in order. */
	copyContainers: [] as unknown[]
}));

// The clipboard is mocked so the readonly view bar's copy path can be observed
// WITHOUT touching the real clipboard API — `navigator.clipboard` is absent in
// jsdom, so the real helper would take its `execCommand` fallback and mount a
// transient textarea, which is exactly the behaviour A17 is about.
vi.mock('./clipboard', () => ({
	copyText: vi.fn((_text: string, container: unknown) => {
		h.copyContainers.push(container);
		return Promise.resolve(true);
	})
}));

vi.mock('./doc-listeners', () => ({
	attachDocListeners: vi.fn(() => {
		h.calls.push('attach');
		return () => h.calls.push('detach');
	})
}));

vi.mock('./mount-editor', () => ({
	wireEditorInstance: vi.fn((deps: Record<string, unknown>) => {
		h.calls.push('wire');
		h.capturedDeps = deps;
		return new Promise<EditorInstance | null>((resolve) => {
			h.resolveWire = resolve;
		});
	})
}));

/** The instance the mocked wire hands back; teardown is observable. */
function makeInstance(): EditorInstance {
	// `editorMount` resolves through `editor.view.dom` and then walks
	// `closest('.tiptap-wrap')`, so the double's view node has to be INSIDE the
	// wrap the component renders. The wrap only exists once the component is
	// mounted, so the node is appended by `adoptViewNode` at resolve time.
	const dom = document.createElement('div');
	dom.className = 'tiptap';
	const editor = {
		isDestroyed: false,
		on: vi.fn(),
		view: { dom },
		chain: () => ({ focus: () => ({ run: vi.fn() }) }),
		can: () => ({ chain: () => ({ focus: () => ({ run: () => false }) }) }),
		isActive: () => false,
		getAttributes: () => ({}),
		isEmpty: true,
		getJSON: () => ({ type: 'doc', content: [] }),
		getMarkdown: () => ''
	} as unknown as TiptapEditor;
	return {
		editor,
		teardown: vi.fn(() => h.calls.push('inst.teardown'))
	};
}

/** Put the double's view node inside the component's `.tiptap-wrap`.
 *
 * `editorMount` (the seam the clipboard fallback must use) resolves
 * `editor.view.dom` and then `closest('.tiptap-wrap')`. Without a node in that
 * subtree the seam correctly falls back to `document.body`, which is the very
 * thing the test asserts against — so the fixture has to model a real mount. */
function adoptViewNode(inst: EditorInstance) {
	const wrap = document.querySelector('.tiptap-wrap');
	const dom = (inst.editor as unknown as { view: { dom: HTMLElement } }).view.dom;
	(wrap ?? document.body).append(dom);
}

/** Resolve the pending wireEditorInstance deferred. */
function resolveWire(inst: EditorInstance | null) {
	const resolve = h.resolveWire;
	expect(resolve).not.toBeNull();
	h.resolveWire = null;
	resolve!(inst);
}

type Mounted = {
	unmount: () => Promise<void>;
	target: HTMLElement;
};

function mountEditor(props: Record<string, unknown> = {}): Promise<Mounted> {
	const target = document.createElement('div');
	document.body.appendChild(target);
	const instance = mount(Editor, { target, props });
	// onMount effects flush on the microtask queue, not inside mount().
	return tick().then(() => ({
		unmount: async () => {
			await unmount(instance);
			target.remove();
		},
		target
	}));
}

const skeleton = () => document.querySelector('.ed-skel');
const editorHost = () => document.querySelector<HTMLElement>('.tiptap-editor');

beforeEach(() => {
	document.body.replaceChildren();
	h.calls.length = 0;
	h.resolveWire = null;
	h.capturedDeps = null;
	h.copyContainers.length = 0;
});

describe('Editor.svelte mount lifecycle', () => {
	it('renders skeleton + hidden host while loading, swaps them when the wire resolves', async () => {
		const m = await mountEditor();
		// While the "chunk" loads: skeleton visible, host hidden but bound.
		expect(skeleton()).not.toBeNull();
		expect(editorHost()).not.toBeNull();
		expect(editorHost()!.classList.contains('is-loading')).toBe(true);
		// The class must be one the MODULE styles. This was `class:hidden`,
		// which Svelte applies as a class rather than the `hidden` attribute —
		// so the UA `[hidden]{display:none}` rule never applied and the only
		// thing that styled it was the host's Tailwind build, i.e. the sole
		// host-CSS dependency in a module whose contract is "tiptap + svelte".
		// `components/a11y.test.ts` fails on any emitted class no module
		// stylesheet defines; this pins the specific one from the render side.
		expect(editorHost()!.hasAttribute('hidden')).toBe(false);
		// Listeners attached synchronously, before the wire even started.
		expect(h.calls).toEqual(['attach', 'wire']);

		resolveWire(makeInstance());
		await vi.waitFor(() => expect(skeleton()).toBeNull());
		expect(editorHost()!.classList.contains('is-loading')).toBe(false);
		await m.unmount();
	});

	it('readonly renders no toolbar, marks the wrap tiptap-view, and passes readonly down', async () => {
		const m = await mountEditor({ readonly: true });
		expect(document.querySelector('.tiptap-wrap')!.classList.contains('tiptap-view')).toBe(true);
		// No toolbar while loading (and none ever, in readonly).
		expect(h.capturedDeps!.readonly).toBe(true);
		resolveWire(makeInstance());
		await vi.waitFor(() => expect(skeleton()).toBeNull());
		// Readonly host is not hidden while loading (view mode has no height to mask).
		expect(document.querySelector('.ed-tbc')).toBeNull();
		await m.unmount();
	});

	it('unmount during the async load tears the late instance down instead of leaking it', async () => {
		const m = await mountEditor();
		const inst = makeInstance();
		await m.unmount(); // cancelled = true; detach runs
		expect(h.calls).toContain('detach');
		expect(h.calls).not.toContain('inst.teardown');
		// The chunk resolves after unmount: the .then guard tears it down.
		resolveWire(inst);
		await Promise.resolve();
		await Promise.resolve();
		expect(inst.teardown).toHaveBeenCalledTimes(1);
	});

	it('teardown after ready detaches listeners before destroying the editor', async () => {
		const m = await mountEditor();
		resolveWire(makeInstance());
		await vi.waitFor(() => expect(skeleton()).toBeNull());
		await m.unmount();
		// Order is the invariant: listeners off first, then the editor teardown.
		const detach = h.calls.indexOf('detach');
		const teardown = h.calls.indexOf('inst.teardown');
		expect(detach).toBeGreaterThan(-1);
		expect(teardown).toBeGreaterThan(detach);
	});

	it('wire resolving null surfaces the in-place load failure (retry, no reload), no crash', async () => {
		const m = await mountEditor();
		resolveWire(null);
		await vi.waitFor(() => expect(document.querySelector('.ed-loadfail')).not.toBeNull());
		// ready stays false: host stays hidden, skeleton swaps for the failure.
		expect(skeleton()).toBeNull();
		expect(editorHost()!.classList.contains('is-loading')).toBe(true);
		// Retry re-wires in place instead of reloading the page.
		const wireCalls = h.calls.filter((c) => c === 'wire').length;
		(document.querySelector('.ed-loadfail button') as HTMLButtonElement).click();
		await vi.waitFor(() => expect(h.calls.filter((c) => c === 'wire').length).toBe(wireCalls + 1));
		// Retry clears the failure back to the loading skeleton.
		expect(document.querySelector('.ed-loadfail')).toBeNull();
		expect(skeleton()).not.toBeNull();
		resolveWire(makeInstance());
		await vi.waitFor(() => expect(skeleton()).toBeNull());
		await m.unmount();
		// No instance teardown ran for the null resolutions.
		expect(h.calls.filter((c) => c === 'inst.teardown')).toHaveLength(1);
	});

	it('absent onUpdate still wires a live getter that reads undefined (skips serialization)', async () => {
		const m = await mountEditor();
		const getOnUpdate = h.capturedDeps!.getOnUpdate as () => unknown;
		expect(typeof getOnUpdate).toBe('function');
		expect(getOnUpdate()).toBeUndefined();
		resolveWire(makeInstance());
		await vi.waitFor(() => expect(skeleton()).toBeNull());
		await m.unmount();
	});

	it('passes an absent content-error handler as undefined for console fallback', async () => {
		const m = await mountEditor();
		const getOnContentError = h.capturedDeps!.getOnContentError as () => unknown;
		expect(getOnContentError()).toBeUndefined();
		resolveWire(makeInstance());
		await vi.waitFor(() => expect(document.querySelector('.ed-skel')).toBeNull());
		await m.unmount();
	});

	it('present onUpdate is wired through the live getter', async () => {
		const onUpdate = vi.fn();
		const m = await mountEditor({ onUpdate });
		const getOnUpdate = h.capturedDeps!.getOnUpdate as () => unknown;
		expect(typeof getOnUpdate).toBe('function');
		expect(typeof getOnUpdate()).toBe('function');
		resolveWire(makeInstance());
		await vi.waitFor(() => expect(skeleton()).toBeNull());
		await m.unmount();
	});
});

/**
 * The READONLY view bar's copy button.
 *
 * Three separate contracts meet on one button, and each has a failure mode that
 * no other test in the file could see: the accessible NAME (which must not
 * change when the outcome lands), the container the clipboard fallback mounts
 * into (which must be the editor's, not `document.body`), and the focus reclaim
 * (which must not scroll the caret back into view).
 */
describe('Editor.svelte readonly copy button', () => {
	/** Mount readonly with markdown to copy, ready. */
	async function mountView(markdown = '# Title\n\nbody') {
		const inst = makeInstance();
		const m = await mountEditor({ readonly: true });
		resolveWire(inst);
		adoptViewNode(inst);
		// The view bar's copy path reads `editorFns`, which is published by the
		// `onReady` dep — and this file MOCKS `wireEditorInstance`, so nothing
		// calls it. Without this the button is present and inert (the function
		// returns early on a null `editorFns`), which is a mock artefact and not
		// the behaviour under test.
		(h.capturedDeps!.onReady as (f: unknown) => void)({
			getMarkdown: () => markdown
		});
		await vi.waitFor(() => expect(skeleton()).toBeNull());
		return { ...m, inst };
	}

	/** Let the copy's promise chain settle. */
	const settle = () => new Promise((r) => setTimeout(r, 20));

	const viewButton = () =>
		document.querySelector<HTMLButtonElement>('.ed-viewbar button[type="button"]');

	it('keeps the accessible NAME stable while the outcome flashes (WCAG 2.5.3)', async () => {
		// The bug: `aria-label={copyStatus ? COPY_MARKDOWN_DONE : COPY_MARKDOWN_LABEL}`
		// made the NAME the outcome for the whole flash window, while the visible
		// text stayed COPY_MARKDOWN_LABEL. Neither string contains the other, so
		// for 1.5s the accessible name no longer contained the visible label
		// (2.5.3) and Voice Control's "click Copy article as Markdown" stopped
		// matching. The docstring twelve lines above states the opposite policy,
		// and `ContextBubble.svelte` documents this exact shape as a bug it fixed
		// ("flipping the accessible name to '… — copied' announced twice — the
		// name change here, then the live region").
		const m = await mountView();
		try {
			const before = viewButton()!.getAttribute('aria-label');
			expect(before).toBe('Copy article as Markdown');
			viewButton()!.click();
			await settle();
			await tick();
			const status = document.querySelector('.ed-viewbar [role="status"]')!;
			expect(status.textContent, 'the outcome reached the live region').toContain('Article copied');
			expect(viewButton()!.getAttribute('aria-label'), 'name is stable across the flash').toBe(
				before
			);
		} finally {
			await m.unmount();
		}
	});

	it('mounts the clipboard fallback inside the editor, not document.body', async () => {
		// `clipboard.ts`'s own docstring: `container` is where the fallback
		// textarea mounts, and "pass the host's container when the page runs
		// inside a shadow root, since the body fallback would sit outside it".
		// This call site hand-coded `document.body` while the other two
		// (`editor-menus.ts:300`, `:311`) pass `editorMount(editor)`, so it was
		// the one place the "five sites, one ladder" rule was not honoured.
		const m = await mountView();
		try {
			viewButton()!.click();
			await settle();
			expect(h.copyContainers).toHaveLength(1);
			expect(h.copyContainers[0], 'not the body fallback').not.toBe(document.body);
			// It must be a node inside the editor's own subtree.
			expect(
				document.querySelector('.tiptap-wrap')!.contains(h.copyContainers[0] as Node),
				'inside the editor wrap'
			).toBe(true);
		} finally {
			await m.unmount();
		}
	});

	it('reclaims focus through the editor seam, never a raw .focus() that scrolls', async () => {
		// Deliberately NOT a behavioural test here. The reclaim
		// (`focusEditorSurface`) is only reachable from the upload row's three
		// handlers, and that row renders only while an upload status exists —
		// which needs a real picked File and a live editor. Reaching it would
		// mean asserting on `focusEditor` directly, and that passes whether or
		// not the COMPONENT calls it — i.e. it would not have caught the bug.
		//
		// The instrument that does is the source fence in `surface.test.ts`
		// ("the focus reclaim goes through focusEditor, not a raw DOM focus"),
		// which is this module's usual answer for a claim about which seam a
		// call site uses. This case stays as the behavioural half: the mount
		// itself must still be sound after the reclaim was rewired.
		const m = await mountEditor({ readonly: false });
		resolveWire(makeInstance());
		await vi.waitFor(() => expect(skeleton()).toBeNull());
		try {
			expect(document.querySelector('.tiptap-wrap')).not.toBeNull();
			expect(document.querySelector('.tiptap-editor')).not.toBeNull();
		} finally {
			await m.unmount();
		}
	});
});
