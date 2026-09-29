/**
 * @vitest-environment jsdom
 */
import { describe, expect, it, vi } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import {
	deleteImageAtElement,
	editorMount,
	composedActiveElement,
	elementFromPointFor,
	eventInsideContainer,
	canHitTestFromPoint,
	clickTransientAnchor,
	captureVisualViewport,
	isDetached,
	listenOnVisualViewport,
	mountFromElement,
	resolveBubbleTarget,
	selectElement,
	setAriaControls,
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

	it('canHitTestFromPoint agrees with the root elementFromPointFor would use', () => {
		// The availability question and the lookup itself must resolve the same
		// root, or a caller falls back to a rect scan for a hit test that works.
		// The live case: a host polyfilling `ShadowRoot.prototype.elementFromPoint`
		// alone. `table-handles.pointerToCell` used to read
		// `document.elementFromPoint` directly and so missed it.
		const host = document.createElement('div');
		document.body.appendChild(host);
		const root = host.attachShadow({ mode: 'open' });
		const inner = document.createElement('div');
		root.appendChild(inner);

		// Neither root has the method (jsdom's shape): no hit test available.
		Reflect.deleteProperty(document, 'elementFromPoint');
		expect(canHitTestFromPoint(inner)).toBe(false);
		expect(canHitTestFromPoint(null)).toBe(false);

		// The shadow root has it, the document does not → available, and the
		// bare-document read would have said no.
		(root as unknown as { elementFromPoint: () => Element | null }).elementFromPoint = () => null;
		expect(canHitTestFromPoint(inner)).toBe(true);
		expect(elementFromPointFor(inner, 0, 0)).toBe(null);

		// Only the document has it → still available (the seam's fallback root).
		Reflect.deleteProperty(root, 'elementFromPoint');
		(document as unknown as { elementFromPoint: () => Element | null }).elementFromPoint = () =>
			null;
		expect(canHitTestFromPoint(inner)).toBe(true);
		expect(canHitTestFromPoint(null)).toBe(true);
		Reflect.deleteProperty(document, 'elementFromPoint');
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

describe('eventInsideContainer', () => {
	/** Build `<host><#shadow-root><container><link>>` and return the parts. */
	function shadowEditor() {
		const host = document.createElement('div');
		document.body.appendChild(host);
		const root = host.attachShadow({ mode: 'open' });
		const container = document.createElement('div');
		const link = document.createElement('a');
		container.appendChild(link);
		root.appendChild(container);
		return { host, root, container, link };
	}

	/**
	 * Dispatch a composed pointermove on `node` and report what a WINDOW
	 * listener sees, deciding DURING dispatch.
	 *
	 * Both halves matter. `target` is retargeted across the shadow boundary, and
	 * `composedPath()` is only populated while the event is in flight — so a
	 * helper that captured the event and read it afterwards would fail for a
	 * second, unrelated reason and hide the one under test.
	 */
	function atWindow(node: Node, container: Element): { target: Node | null; inside: boolean } {
		const seen: { target: Node | null; inside: boolean } = { target: null, inside: false };
		const capture = (e: Event) => {
			seen.target = e.target instanceof Node ? e.target : null;
			seen.inside = eventInsideContainer(container, e);
		};
		window.addEventListener('pointermove', capture, { once: true });
		node.dispatchEvent(new Event('pointermove', { bubbles: true, composed: true }));
		window.removeEventListener('pointermove', capture);
		return seen;
	}

	it('accepts an in-container light-DOM target without a composed read', () => {
		// The cheap half, and the reason the gate is worth having at all: this
		// must not allocate a `composedPath()` for every pointermove on the page.
		const container = document.createElement('div');
		const inner = document.createElement('span');
		container.appendChild(inner);
		document.body.appendChild(container);
		const e = new Event('pointermove', { bubbles: true });
		Object.defineProperty(e, 'target', { value: inner });
		// Proves the fast path is the one that ran, not just that it agreed.
		Object.defineProperty(e, 'composedPath', {
			value: () => {
				throw new Error('composed read on the fast path');
			}
		});
		expect(eventInsideContainer(container, e)).toBe(true);
		container.remove();
	});

	it('rejects a target outside the container', () => {
		const container = document.createElement('div');
		const outside = document.createElement('div');
		document.body.append(container, outside);
		const e = new Event('pointermove', { bubbles: true });
		Object.defineProperty(e, 'target', { value: outside });
		expect(eventInsideContainer(container, e)).toBe(false);
		container.remove();
		outside.remove();
	});

	it('accepts a retargeted shadow-DOM move, which the bare contains() rejects', () => {
		// The reason this seam exists. `e.target` at a window listener is the
		// shadow HOST; the container is inside that root; so `contains(e.target)`
		// is false for every in-editor move, and the two window-bound pointer
		// gates silently stopped tracking anything in this topology.
		const { host, container, link } = shadowEditor();
		const seen = atWindow(link, container);
		expect(seen.target).toBe(host);
		expect(container.contains(seen.target!)).toBe(false);
		expect(seen.inside).toBe(true);
		host.remove();
	});

	it('still rejects a move that genuinely left the container', () => {
		// The fix must not turn the gate into "always accept": the composed read
		// only resolves to something the container holds when the event really
		// originated inside it. `siblingOf` is in the same shadow root, so this
		// is the case a "just unwrap the retargeting" fix would get wrong.
		const { host, root, container } = shadowEditor();
		const outside = document.createElement('div');
		root.appendChild(outside);
		expect(atWindow(outside, container).inside).toBe(false);
		host.remove();
	});

	it('rejects a null target rather than throwing', () => {
		const container = document.createElement('div');
		document.body.appendChild(container);
		const e = new Event('pointermove', { bubbles: true });
		Object.defineProperty(e, 'target', { value: null });
		expect(eventInsideContainer(container, e)).toBe(false);
		container.remove();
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

describe('resolveBubbleTarget', () => {
	function build() {
		const container = document.createElement('div');
		document.body.appendChild(container);
		const link = document.createElement('a');
		link.setAttribute('href', 'https://example.com');
		container.appendChild(link);
		const img = document.createElement('img');
		img.setAttribute('src', '/a.png');
		container.appendChild(img);
		// A link MARK spanning an image — legal ProseMirror, and what
		// `applyLink` on an image selection produces.
		const nested = document.createElement('a');
		nested.setAttribute('href', 'https://example.com/nested');
		const inner = document.createElement('img');
		inner.setAttribute('src', '/b.png');
		nested.appendChild(inner);
		container.appendChild(nested);
		return { container, link, img, nested, inner };
	}

	it('prefers the LINK for a link that wraps an image', () => {
		// The regression: `closest('a, img')` returns the NEARER match, so a
		// tap on a linked image opened the IMAGE bubble while a mouse click on
		// the same pixels opened the LINK one. The link is what the press
		// activates, so it wins.
		const { inner, nested } = build();
		expect(resolveBubbleTarget(inner)).toEqual({ type: 'link', el: nested });
	});

	it('resolves a bare image and a bare link from the element itself', () => {
		const { link, img } = build();
		expect(resolveBubbleTarget(link)).toEqual({ type: 'link', el: link });
		expect(resolveBubbleTarget(img)).toEqual({ type: 'image', el: img });
		// A text node's parent, the shape `contextTargetAtSelection` passes.
		const holder = document.createElement('span');
		holder.appendChild(document.createTextNode('x'));
		link.appendChild(holder);
		expect(resolveBubbleTarget(holder)).toEqual({ type: 'link', el: link });
	});

	it('rejects a target outside the container, and accepts everything without one', () => {
		const { container, link } = build();
		const elsewhere = document.createElement('a');
		elsewhere.setAttribute('href', 'https://other.example');
		document.body.appendChild(elsewhere);
		// A press on page chrome must not open THIS editor's bubble for the
		// chrome's own links.
		expect(resolveBubbleTarget(elsewhere, container)).toBeNull();
		expect(resolveBubbleTarget(elsewhere, null)).toEqual({ type: 'link', el: elsewhere });
		expect(resolveBubbleTarget(link, container)).toEqual({ type: 'link', el: link });
		elsewhere.remove();
	});

	it('answers null for a target that is not a link or an image', () => {
		const container = document.createElement('div');
		document.body.appendChild(container);
		const para = document.createElement('p');
		container.appendChild(para);
		expect(resolveBubbleTarget(para, container)).toBeNull();
		expect(resolveBubbleTarget(null, container)).toBeNull();
		expect(resolveBubbleTarget(undefined)).toBeNull();
	});
});

describe('setAriaControls', () => {
	function trigger() {
		const el = document.createElement('button');
		document.body.appendChild(el);
		return el;
	}

	it('sets the pair and releases exactly what it set', () => {
		const t = trigger();
		const release = setAriaControls(t, 'ed-panel-1');
		expect(t.getAttribute('aria-controls')).toBe('ed-panel-1');
		release();
		expect(t.hasAttribute('aria-controls')).toBe(false);
	});

	it('does not strip a value a replacement surface has since written', () => {
		// The load-bearing property, and the one every hand-written copy risked:
		// a surface tearing down asynchronously must not remove the token its
		// replacement just claimed. In the table handles this stranded the row
		// handle's copy forever, pointing at an id no longer in the DOM.
		const t = trigger();
		const release = setAriaControls(t, 'ed-tblbubble-1');
		t.setAttribute('aria-controls', 'ed-tblbubble-2');
		release();
		expect(t.getAttribute('aria-controls')).toBe('ed-tblbubble-2');
	});

	it('is a no-op for a missing trigger or id, and safe to release twice', () => {
		expect(() => setAriaControls(null, 'x')()).not.toThrow();
		expect(() => setAriaControls(undefined, undefined)()).not.toThrow();
		const t = trigger();
		const release = setAriaControls(t, null);
		expect(t.hasAttribute('aria-controls')).toBe(false);
		expect(() => release()).not.toThrow();
		const real = setAriaControls(t, 'y');
		real();
		expect(() => real()).not.toThrow();
		expect(t.hasAttribute('aria-controls')).toBe(false);
	});

	it('survives a detached trigger instead of throwing', () => {
		const t = trigger();
		const release = setAriaControls(t, 'z');
		// jsdom's getAttribute does not throw on a detached node, so assert the
		// contract that matters: the release is callable and the DOM is untouched.
		t.remove();
		expect(() => release()).not.toThrow();
	});
});

describe('clickTransientAnchor', () => {
	function anchor(): HTMLAnchorElement {
		return document.createElement('a');
	}

	it('attaches, clicks, and removes — in that order', () => {
		const a = anchor();
		let connectedAtClick = false;
		a.click = () => {
			connectedAtClick = a.isConnected;
		};
		const container = document.createElement('div');
		document.body.append(container);
		expect(clickTransientAnchor(a, container)).toBe(true);
		// Attached for the click (older WebKit ignores clicks on detached nodes)…
		expect(connectedAtClick).toBe(true);
		// …and gone afterwards.
		expect(container.querySelector('a')).toBe(null);
		container.remove();
	});

	it('REMOVES the anchor even when the click throws, and rethrows', () => {
		// The reason this seam exists. Both call sites had written the triple out
		// by hand and only one of them released in a `finally`, so a throwing
		// click stranded a live `target="_blank"` / `download` anchor in the
		// caller's container with nothing left to clean it up. The throw must
		// still propagate — the caller owns the error policy.
		const a = anchor();
		a.click = () => {
			throw new Error('CSP blocked the navigation');
		};
		const container = document.createElement('div');
		document.body.append(container);
		expect(() => clickTransientAnchor(a, container)).toThrow('CSP blocked');
		expect(container.querySelector('a')).toBe(null);
		container.remove();
	});

	it('falls back to the body for a null/undefined container', () => {
		// The documented default: both call sites pass the host's container only
		// when the page runs in a shadow root, so null must mean "use the body",
		// not "do nothing".
		document.body.replaceChildren();
		const a = anchor();
		let connectedAtClick = false;
		a.click = () => {
			connectedAtClick = a.isConnected;
		};
		expect(clickTransientAnchor(a, null)).toBe(true);
		expect(connectedAtClick).toBe(true);
		// Removed again — the fallback must not leave one behind either.
		expect(document.body.querySelector('a')).toBe(null);
	});

	it('reports false and neither mounts nor clicks when there is no body at all', () => {
		// Head-phase SSR/hydration can hand out a null body. There is then
		// nothing to mount to, and the callers treat that as a no-op.
		const a = anchor();
		let clicked = false;
		a.click = () => {
			clicked = true;
		};
		const body = document.body;
		Object.defineProperty(document, 'body', { value: null, configurable: true });
		try {
			expect(clickTransientAnchor(a, undefined)).toBe(false);
			expect(clicked).toBe(false);
			expect(a.isConnected).toBe(false);
		} finally {
			Object.defineProperty(document, 'body', { value: body, configurable: true });
		}
	});
});

describe('captureVisualViewport', () => {
	it('returns the live object, and null when the engine has none', () => {
		const descriptor = Object.getOwnPropertyDescriptor(window, 'visualViewport');
		const vv = new EventTarget() as unknown as VisualViewport;
		try {
			Object.defineProperty(window, 'visualViewport', { value: vv, configurable: true });
			expect(captureVisualViewport()).toBe(vv);
			// jsdom ships none by default; a host engine may not either, and
			// "no visual viewport" is a real answer rather than a failure.
			Object.defineProperty(window, 'visualViewport', { value: undefined, configurable: true });
			expect(captureVisualViewport()).toBeNull();
		} finally {
			if (descriptor) Object.defineProperty(window, 'visualViewport', descriptor);
			else Reflect.deleteProperty(window, 'visualViewport');
		}
	});

	it('is the only place a listener pair may read window.visualViewport', () => {
		// Four sites attached a `visualViewport` listener pair — doc-listeners,
		// the code-language menu, ContextBubble, TableHandles — and the
		// discipline that makes the pair safe (capture once, remove from the
		// SAME object) was prose in two of them and absent from the other two.
		// A re-read at teardown leaks every handler, because mobile engines
		// REPLACE the object when the keyboard opens or the URL bar collapses.
		//
		// The capture alone was not enough to prevent it: all four sites kept
		// hand-writing the add and the remove as separate statements, which is
		// the half that actually leaks. `listenOnVisualViewport` now owns both,
		// so the fence below is the CAPTURE (which stays exported, and is
		// asserted above) plus the only-callers rule.
		//
		// `placement.ts` is the one allowed reader: `getViewport()` takes a
		// FRESH reading on every call by design (a stale width would clamp a
		// surface against a viewport that no longer exists), and it attaches
		// no listener.
		const root = __dirname;
		const offenders: string[] = [];
		const walk = (dir: string): void => {
			for (const entry of readdirSync(dir, { withFileTypes: true })) {
				const full = join(dir, entry.name);
				if (entry.isDirectory()) {
					walk(full);
					continue;
				}
				const rel = full.slice(root.length + 1);
				if (!/\.(ts|svelte)$/.test(entry.name) || entry.name.endsWith('.test.ts')) continue;
				if (rel === 'menu-dom.ts' || rel === 'placement.ts') continue;
				// Strip block comments wholesale and line comments, so a comment that
				// NAMES the property (several do, explaining the capture) is not an
				// offence while a real read still is.
				const src = readFileSync(full, 'utf8')
					.replace(/\/\*[\s\S]*?\*\//g, '')
					.replace(/^[^\S\n]*\/\/.*$/gm, '');
				if (/window\.visualViewport/.test(src)) offenders.push(rel);
				// The pairing has to come from the helper too. A site that
				// re-introduces a bare `captureVisualViewport()` and then writes
				// its own add/remove has reintroduced the leak while reading the
				// capture seam — so both spellings are fenced, not one.
				if (/\bcaptureVisualViewport\s*\(/.test(src)) offenders.push(rel);
			}
		};
		walk(root);
		expect(offenders).toEqual([]);
	});
});

describe('listenOnVisualViewport', () => {
	function setViewport(vv: unknown) {
		Object.defineProperty(window, 'visualViewport', { value: vv, configurable: true });
	}
	const restoreViewport = () => {
		const descriptor = Object.getOwnPropertyDescriptor(window, 'visualViewport');
		if (descriptor) Object.defineProperty(window, 'visualViewport', descriptor);
		else Reflect.deleteProperty(window, 'visualViewport');
	};
	/** A viewport plus a counting handler. Counting lives in the HANDLER, not
	 * in a probe listener of the viewport's own: a probe is never removed, so it
	 * would be counted too and the release assertion would be meaningless. */
	function countingViewport() {
		let calls = 0;
		const vv = new EventTarget();
		return {
			vv,
			handler: () => {
				calls++;
			},
			/** Dispatch and hand back the running count. */
			fire: (type: string) => {
				vv.dispatchEvent(new Event(type));
				return calls;
			}
		};
	}

	it('attaches the requested events and releases them from the captured object', () => {
		const v = countingViewport();
		setViewport(v.vv);
		try {
			const release = listenOnVisualViewport(v.handler, ['resize', 'scroll']);
			v.fire('resize');
			v.fire('scroll');
			expect(v.fire('resize')).toBe(3);
			release();
			// Nothing lands after the release.
			expect(v.fire('resize')).toBe(3);
			expect(v.fire('scroll')).toBe(3);
		} finally {
			restoreViewport();
		}
	});

	it('honours a per-surface event set', () => {
		// The event set is a real UX decision and stays the caller's; the
		// default is the two the module's surfaces want.
		const v = countingViewport();
		setViewport(v.vv);
		try {
			const release = listenOnVisualViewport(v.handler, ['resize']);
			expect(v.fire('scroll')).toBe(0);
			expect(v.fire('resize')).toBe(1);
			release();
			expect(v.fire('resize')).toBe(1);
		} finally {
			restoreViewport();
		}
	});

	it('releases from the CAPTURED object, not whatever window holds later', () => {
		// The whole reason the helper exists. Swap the object mid-life the way a
		// mobile engine does when the keyboard opens; the release must still
		// hit the one the listener went on, so neither object is left holding a
		// handler after teardown.
		const first = countingViewport();
		const second = countingViewport();
		setViewport(first.vv);
		try {
			const release = listenOnVisualViewport(first.handler, ['resize']);
			setViewport(second.vv);
			release();
			// The OLD object is quiet (released) and the new one was never
			// touched — no listener stranded on either.
			expect(first.fire('resize')).toBe(0);
			expect(second.fire('resize')).toBe(0);
		} finally {
			restoreViewport();
		}
	});

	it('is a no-op release when there is no visual viewport, and idempotent', () => {
		setViewport(undefined);
		try {
			const release = listenOnVisualViewport(() => {});
			expect(() => {
				release();
				release();
			}).not.toThrow();
		} finally {
			restoreViewport();
		}
	});

	it('releases exactly once even when the teardown path runs twice', () => {
		// The shapes that can double-tear-down: a component effect re-running,
		// and a menu closed by both its factory's onClose and its own teardown.
		// The assertion is that neither path throws and the handler is gone.
		const v = countingViewport();
		setViewport(v.vv);
		try {
			const release = listenOnVisualViewport(v.handler, ['resize', 'scroll']);
			expect(() => {
				release();
				release();
			}).not.toThrow();
			expect(v.fire('resize')).toBe(0);
			expect(v.fire('scroll')).toBe(0);
		} finally {
			restoreViewport();
		}
	});
});
