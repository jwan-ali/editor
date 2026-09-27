/**
 * @vitest-environment jsdom
 */
import { describe, expect, it, vi } from 'vitest';
import {
	deleteImageAtElement,
	editorMount,
	composedActiveElement,
	elementFromPointFor,
	isDetached,
	mountFromElement,
	selectElement,
	selectImageElement
} from './menu-dom';

function chainStub() {
	const c: Record<string, unknown> = {};
	for (const n of ['focus', 'setTextSelection', 'setNodeSelection', 'deleteSelection'])
		(c[n] as unknown) = vi.fn(() => c);
	(c as Record<string, unknown>).run = vi.fn(() => true);
	return c;
}

function makeEditor(opts: { pos?: number | Error; nodeAt?: unknown; docNode?: unknown }) {
	const chain = chainStub();
	const editor = {
		view: {
			posAtDOM: vi.fn(() => {
				if (opts.pos instanceof Error) throw opts.pos;
				return opts.pos ?? 3;
			})
		},
		state: { doc: { nodeAt: vi.fn(() => opts.docNode ?? opts.nodeAt ?? null) } },
		chain: () => chain
	};
	return {
		chain,
		editor: editor as never,
		raw: editor
	};
}

describe('selectElement', () => {
	it('places the caret on the element', () => {
		const { editor, chain } = makeEditor({ pos: 3 });
		selectElement(editor, document.createElement('a'));
		expect(chain.setTextSelection).toHaveBeenCalledWith(3);
	});

	it('no-ops on detached anchors (any posAtDOM throw degrades to null)', () => {
		const detached = makeEditor({ pos: new RangeError('detached') });
		expect(() => selectElement(detached.editor, document.createElement('a'))).not.toThrow();
		// ProseMirror surfaces stale-anchor failures as RangeError today, but
		// other error types from a dead anchor take the same silent path
		// (DEV-warned) instead of crashing the click.
		const broken = makeEditor({ pos: new TypeError('bug') });
		expect(() => selectElement(broken.editor, document.createElement('a'))).not.toThrow();
		expect(broken.chain.setTextSelection).not.toHaveBeenCalled();
	});

	it('reports a failed selection command', () => {
		const { editor, chain } = makeEditor({ pos: 3 });
		(chain.run as ReturnType<typeof vi.fn>).mockReturnValue(false);
		expect(selectElement(editor, document.createElement('a'))).toBe(false);
	});
});

describe('selectImageElement', () => {
	it('places a node selection and propagates failure', () => {
		const { editor, chain } = makeEditor({ pos: 5, docNode: { type: { name: 'image' } } });
		expect(selectImageElement(editor, document.createElement('img'))).toBe(true);
		expect(chain.setNodeSelection).toHaveBeenCalledWith(5);
		(chain.run as ReturnType<typeof vi.fn>).mockReturnValue(false);
		expect(selectImageElement(editor, document.createElement('img'))).toBe(false);
	});
});

describe('deleteImageAtElement', () => {
	it('deletes the image at its position', () => {
		const { editor, chain } = makeEditor({
			pos: 5,
			docNode: { type: { name: 'image' } }
		});
		deleteImageAtElement(editor, document.createElement('img'));
		expect(chain.setNodeSelection).toHaveBeenCalledWith(5);
		expect(chain.deleteSelection).toHaveBeenCalled();
	});

	it('retries at +1 for leaf-node offsets', () => {
		const { editor, chain, raw } = makeEditor({ pos: 5, docNode: null });
		(raw.state.doc.nodeAt as ReturnType<typeof vi.fn>).mockImplementation((p: number) =>
			p === 6 ? { type: { name: 'image' } } : null
		);
		deleteImageAtElement(editor, document.createElement('img'));
		expect(chain.setNodeSelection).toHaveBeenCalledWith(6);
	});

	it('no-ops when no image is found or the anchor is detached', () => {
		const { editor, chain } = makeEditor({ pos: 5, docNode: null });
		deleteImageAtElement(editor, document.createElement('img'));
		expect(chain.setNodeSelection).not.toHaveBeenCalled();
		const detached = makeEditor({ pos: new RangeError('detached') });
		expect(() =>
			deleteImageAtElement(detached.editor, document.createElement('img'))
		).not.toThrow();
	});

	it('does not delete when selection or deletion fails', () => {
		const failed = makeEditor({ pos: 5, docNode: { type: { name: 'image' } } });
		(failed.chain.run as ReturnType<typeof vi.fn>).mockReturnValue(false);
		expect(deleteImageAtElement(failed.editor, document.createElement('img'))).toBe(false);
		const deletionFailed = makeEditor({ pos: 5, docNode: { type: { name: 'image' } } });
		(deletionFailed.chain.run as ReturnType<typeof vi.fn>)
			.mockReturnValueOnce(true)
			.mockReturnValueOnce(false);
		expect(deleteImageAtElement(deletionFailed.editor, document.createElement('img'))).toBe(false);
	});
});

describe('mountFromElement (shared transient-mount rule)', () => {
	it('prefers the editor wrap, then falls back to body', () => {
		const wrap = document.createElement('div');
		wrap.className = 'tiptap-wrap';
		const inner = document.createElement('input');
		wrap.appendChild(inner);
		document.body.appendChild(wrap);
		expect(mountFromElement(inner)).toBe(wrap);
		const orphan = document.createElement('input');
		document.body.appendChild(orphan);
		expect(mountFromElement(orphan)).toBe(document.body);
		expect(mountFromElement(null)).toBeNull();
		wrap.remove();
		orphan.remove();
	});

	it('editorMount resolves through the same rule (wrap wins)', () => {
		const wrap = document.createElement('div');
		wrap.className = 'tiptap-wrap';
		const viewDom = document.createElement('div');
		wrap.appendChild(viewDom);
		document.body.appendChild(wrap);
		expect(editorMount({ view: { dom: viewDom } } as never)).toBe(wrap);
		wrap.remove();
	});

	it('elementFromPointFor accepts a null container (ambient document)', () => {
		// The hover tracker has no container to scope the lookup to, and a
		// missing `elementFromPoint` (SSR/jsdom) must come back as `null`
		// rather than throwing — every caller has a null-tolerant branch.
		const probe = document.createElement('div');
		document.body.appendChild(probe);
		(document as unknown as { elementFromPoint: () => Element | null }).elementFromPoint = () =>
			probe;
		expect(elementFromPointFor(null, 1, 2)).toBe(probe);
		expect(elementFromPointFor(undefined, 1, 2)).toBe(probe);
		Reflect.deleteProperty(document, 'elementFromPoint');
		expect(elementFromPointFor(null, 1, 2)).toBe(null);
		probe.remove();
	});

	it('elementFromPointFor hits through the container shadow root, not the document', () => {
		// A link inside a shadow root must be hit-tested through THAT root: the
		// outer document's `elementFromPoint` cannot see into it, so using it
		// would report a miss and mis-arm the hover grace-close.
		const rootProbe = document.createElement('div');
		const docProbe = document.createElement('div');
		const host = document.createElement('div');
		document.body.appendChild(host);
		const root = host.attachShadow({ mode: 'open' });
		const inner = document.createElement('div');
		root.appendChild(inner);
		(document as unknown as { elementFromPoint: () => Element | null }).elementFromPoint = () =>
			docProbe;
		(root as unknown as { elementFromPoint: () => Element | null }).elementFromPoint = () =>
			rootProbe;
		expect(elementFromPointFor(inner, 0, 0)).toBe(rootProbe);
		// No container → the ambient document.
		expect(elementFromPointFor(null, 0, 0)).toBe(docProbe);
		host.remove();
	});
});

describe('composedActiveElement', () => {
	it('descends into an open shadow root instead of stopping at the host', () => {
		// `document.activeElement` is the shadow HOST once focus crosses the
		// boundary, so every `contains(activeElement)` test in the module was
		// false in this topology: `focusPanelOnOpen` never focused a
		// keyboard-opened panel, `deferDocumentRefocus` always early-returned,
		// and `roveFocus` treated every arrow press as "from nowhere".
		const host = document.createElement('div');
		document.body.appendChild(host);
		const root = host.attachShadow({ mode: 'open' });
		const inner = document.createElement('button');
		root.appendChild(inner);

		// Light DOM: the plain read is already correct.
		const light = document.createElement('button');
		document.body.appendChild(light);
		light.focus();
		expect(composedActiveElement()).toBe(light);
		expect(document.activeElement).toBe(light);

		// Shadow DOM: the ambient read is the HOST, the composed one is the button.
		inner.focus();
		expect(document.activeElement).toBe(host);
		expect(composedActiveElement()).toBe(inner);
		// The caller's predicate — the one that was silently false.
		expect(host.contains(document.activeElement)).toBe(true);
		expect(root.contains(composedActiveElement())).toBe(true);

		light.remove();
		host.remove();
	});

	it('terminates on the first hop for a light-DOM element', () => {
		// A focusable element with no `shadowRoot`: the loop must not spin.
		const el = document.createElement('button');
		document.body.appendChild(el);
		el.focus();
		expect(composedActiveElement()).toBe(el);
		el.remove();
	});
});

describe('isDetached', () => {
	it('reports attachment, and treats a missing property as attached', () => {
		const el = document.createElement('div');
		document.body.appendChild(el);
		expect(isDetached(el)).toBe(false);
		el.remove();
		expect(isDetached(el)).toBe(true);
		// Every caller uses this to SKIP work, so an unknown shape must read as
		// "attached" (do the work) rather than "detached".
		expect(isDetached({})).toBe(false);
		expect(isDetached(null)).toBe(false);
		expect(isDetached(undefined)).toBe(false);
	});
});
