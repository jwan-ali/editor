/**
 * @vitest-environment jsdom
 */
import { describe, expect, it, vi } from 'vitest';
import {
	ROVE_BUTTON_SELECTOR,
	wrapIndex,
	roveFocus,
	handleEscape,
	handleMenuKeys,
	isTypingTarget
} from './roving';

describe('wrapIndex', () => {
	it('wraps forward from last to first', () => expect(wrapIndex(4, 5, 1)).toBe(0));
	it('wraps backward from first to last', () => expect(wrapIndex(0, 5, -1)).toBe(4));
	it('steps within bounds', () => expect(wrapIndex(1, 5, 1)).toBe(2));
	it('handles large deltas via mod', () => expect(wrapIndex(0, 5, 6)).toBe(1));
	it('returns -1 for empty list (no valid index)', () => expect(wrapIndex(0, 0, 1)).toBe(-1));
	it('returns -1 for non-finite inputs', () => {
		expect(wrapIndex(NaN, 5, 1)).toBe(-1);
		expect(wrapIndex(0, NaN, 1)).toBe(-1);
		expect(wrapIndex(0, 5, NaN)).toBe(-1);
		expect(wrapIndex(0, -1, 1)).toBe(-1);
	});
	it('negative index wraps', () => expect(wrapIndex(-1, 5, 1)).toBe(0));
});

describe('roveFocus', () => {
	function row(count: number): HTMLElement {
		const container = document.createElement('div');
		for (let i = 0; i < count; i++) {
			const btn = document.createElement('button');
			btn.dataset.i = String(i);
			container.append(btn);
		}
		document.body.append(container);
		return container;
	}

	it('focuses the next matching element', () => {
		const container = row(3);
		const items = [...container.querySelectorAll('button')];
		roveFocus(container, 'button', items[0], 1);
		expect(document.activeElement).toBe(items[1]);
	});

	it('wraps backward from the first element', () => {
		const container = row(3);
		const items = [...container.querySelectorAll('button')];
		roveFocus(container, 'button', items[0], -1);
		expect(document.activeElement).toBe(items[2]);
	});

	it('treats an unfocused start as index -1 (wraps to last)', () => {
		const container = row(2);
		const items = [...container.querySelectorAll('button')];
		roveFocus(container, 'button', null, 1);
		expect(document.activeElement).toBe(items[0]);
	});

	it('lands on the last item when roving up from nowhere', () => {
		const container = row(3);
		const items = [...container.querySelectorAll('button')];
		roveFocus(container, 'button', null, -1);
		expect(document.activeElement).toBe(items[2]);
		container.remove();
	});

	it('does nothing with a null container', () => {
		expect(() => roveFocus(null, 'button', null, 1)).not.toThrow();
	});

	it('skips disabled and hidden items', () => {
		const container = row(4);
		const items = [...container.querySelectorAll('button')];
		items[1].setAttribute('disabled', '');
		items[2].setAttribute('hidden', '');
		roveFocus(container, 'button', items[0], 1);
		expect(document.activeElement).toBe(items[3]);
		container.remove();
	});

	it('skips aria-disabled items', () => {
		const container = row(3);
		const items = [...container.querySelectorAll('button')];
		items[1].setAttribute('aria-disabled', 'true');
		roveFocus(container, 'button', items[0], 1);
		expect(document.activeElement).toBe(items[2]);
		container.remove();
	});

	it('lands on TipWrap disabled proxies (focusable spans)', () => {
		const container = document.createElement('div');
		document.body.appendChild(container);
		const b0 = document.createElement('button');
		const proxy = document.createElement('span');
		proxy.className = 'ed-tbc';
		proxy.setAttribute('tabindex', '0');
		const inner = document.createElement('button');
		inner.setAttribute('disabled', '');
		proxy.appendChild(inner);
		const b2 = document.createElement('button');
		container.append(b0, proxy, b2);
		roveFocus(container, ROVE_BUTTON_SELECTOR, b0, 1);
		expect(document.activeElement).toBe(proxy);
		container.remove();
	});

	it('skips inert subtrees (measuring bubbles)', () => {
		const container = row(3);
		const items = [...container.querySelectorAll('button')];
		items[1].setAttribute('inert', '');
		roveFocus(container, 'button', items[0], 1);
		expect(document.activeElement).toBe(items[2]);
		container.remove();
	});
});

describe('handleEscape', () => {
	it('closes, refocuses the trigger and reports handled', () => {
		const trg = document.createElement('button');
		document.body.append(trg);
		const close = vi.fn();
		const e = new KeyboardEvent('keydown', { key: 'Escape' });
		expect(handleEscape(e, close, trg)).toBe(true);
		expect(close).toHaveBeenCalledOnce();
		expect(document.activeElement).toBe(trg);
		trg.remove();
	});

	it('closes without a trigger and still reports handled', () => {
		const close = vi.fn();
		const e = new KeyboardEvent('keydown', { key: 'Escape' });
		expect(handleEscape(e, close, null)).toBe(true);
		expect(close).toHaveBeenCalledOnce();
	});

	it('ignores other keys without closing', () => {
		const close = vi.fn();
		const e = new KeyboardEvent('keydown', { key: 'ArrowDown' });
		expect(handleEscape(e, close, null)).toBe(false);
		expect(close).not.toHaveBeenCalled();
	});
});

describe('handleMenuKeys (shared floating-menu contract)', () => {
	function row(count: number): HTMLElement {
		const container = document.createElement('div');
		for (let i = 0; i < count; i++) container.append(document.createElement('button'));
		document.body.append(container);
		return container;
	}

	it('Escape closes, refocuses the trigger, and reports consumed', () => {
		const trg = document.createElement('button');
		document.body.append(trg);
		const close = vi.fn();
		const e = new KeyboardEvent('keydown', { key: 'Escape' });
		expect(
			handleMenuKeys(e, { container: null, itemSelector: 'button', close, trigger: trg })
		).toBe(true);
		expect(close).toHaveBeenCalledOnce();
		expect(document.activeElement).toBe(trg);
		trg.remove();
	});

	it('Tab closes without refocusing the trigger', () => {
		const close = vi.fn();
		const e = new KeyboardEvent('keydown', { key: 'Tab' });
		expect(
			handleMenuKeys(e, { container: null, itemSelector: 'button', close, trigger: null })
		).toBe(true);
		expect(close).toHaveBeenCalledOnce();
	});

	it('ArrowDown roves the items and reports consumed', () => {
		const container = row(2);
		const items = [...container.querySelectorAll('button')];
		items[0].focus();
		const e = new KeyboardEvent('keydown', { key: 'ArrowDown', cancelable: true });
		expect(
			handleMenuKeys(e, {
				container,
				itemSelector: 'button',
				close: vi.fn(),
				trigger: null
			})
		).toBe(true);
		expect(e.defaultPrevented).toBe(true);
		expect(document.activeElement).toBe(items[1]);
		container.remove();
	});

	it('ArrowUp roves backward and reports consumed', () => {
		const container = row(2);
		const items = [...container.querySelectorAll('button')];
		items[1].focus();
		const e = new KeyboardEvent('keydown', { key: 'ArrowUp', cancelable: true });
		expect(
			handleMenuKeys(e, {
				container,
				itemSelector: 'button',
				close: vi.fn(),
				trigger: null
			})
		).toBe(true);
		expect(e.defaultPrevented).toBe(true);
		expect(document.activeElement).toBe(items[0]);
		container.remove();
	});

	it('Tab closes and reports consumed without preventing default', () => {
		const close = vi.fn();
		const e = new KeyboardEvent('keydown', { key: 'Tab', cancelable: true });
		expect(
			handleMenuKeys(e, { container: null, itemSelector: 'button', close, trigger: null })
		).toBe(true);
		expect(close).toHaveBeenCalledOnce();
		expect(e.defaultPrevented).toBe(false);
	});

	it('leaves modified navigation keys to the browser and assistive tech', () => {
		const container = row(2);
		const items = [...container.querySelectorAll('button')];
		items[0].focus();
		const e = new KeyboardEvent('keydown', {
			key: 'ArrowRight',
			ctrlKey: true,
			cancelable: true
		});
		expect(
			handleMenuKeys(e, {
				container,
				itemSelector: 'button',
				close: vi.fn(),
				trigger: null
			})
		).toBe(false);
		expect(e.defaultPrevented).toBe(false);
		expect(document.activeElement).toBe(items[0]);
		container.remove();
	});

	it('other keys are not consumed', () => {
		const close = vi.fn();
		const e = new KeyboardEvent('keydown', { key: 'x' });
		expect(
			handleMenuKeys(e, { container: null, itemSelector: 'button', close, trigger: null })
		).toBe(false);
		expect(close).not.toHaveBeenCalled();
	});
});

describe('isTypingTarget (shared skip-while-typing guard)', () => {
	function el(html: string): Element {
		const wrap = document.createElement('div');
		wrap.innerHTML = html;
		document.body.appendChild(wrap);
		return wrap.firstElementChild!;
	}
	it('matches inputs, textareas and every contenteditable flavor', () => {
		for (const target of [
			el('<input>'),
			el('<textarea></textarea>'),
			el('<div contenteditable="true"></div>'),
			el('<div contenteditable=""></div>'),
			el('<div contenteditable="plaintext-only"></div>')
		]) {
			expect(isTypingTarget(target)).toBe(true);
			target.parentElement!.remove();
		}
	});
	it('rejects plain elements and null', () => {
		const plain = el('<button>hi</button>');
		expect(isTypingTarget(plain)).toBe(false);
		expect(isTypingTarget(null)).toBe(false);
		plain.parentElement!.remove();
	});
});
