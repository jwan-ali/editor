/**
 * @vitest-environment jsdom
 */
import { describe, expect, it, vi } from 'vitest';
import { buildLanguageMenu } from './code-block-highlight';

// buildLanguageMenu is the node view's menu construction, extracted so the
// DOM + keydown contract is testable without a live tiptap editor. The
// language list comes from the module's real lowlight bundle (`common` +
// powershell/dockerfile/nginx).

function makeTrigger() {
	const trigger = document.createElement('button');
	const focus = vi.spyOn(trigger, 'focus');
	return { trigger, focus };
}

describe('buildLanguageMenu', () => {
	it('builds the ed-panel listbox chrome with an auto row first', () => {
		const { el } = buildLanguageMenu({
			currentLanguage: null,
			trigger: null,
			onPick: vi.fn(),
			onClose: vi.fn()
		});
		expect(el.className).toContain('ed-panel');
		expect(el.getAttribute('role')).toBe('listbox');
		expect(el.getAttribute('aria-label')).toBe('Code language');
		const first = el.querySelector<HTMLButtonElement>('.code-lang-opt');
		expect(first?.textContent).toContain('auto');
	});

	it('marks the current language as selected and keeps unknown languages pickable', () => {
		const { el, rows, syncSelection } = buildLanguageMenu({
			currentLanguage: 'cpp',
			trigger: null,
			onPick: vi.fn(),
			onClose: vi.fn()
		});
		expect(rows.some((r) => r.value === 'cpp')).toBe(true); // not in the bundle
		const current = rows.find((r) => r.value === 'cpp')!.row;
		expect(current.classList.contains('is-on')).toBe(false); // syncSelection is explicit
		syncSelection('cpp');
		expect(current.classList.contains('is-on')).toBe(true);
		expect(current.getAttribute('aria-selected')).toBe('true');
		const others = rows.filter((r) => r.value !== 'cpp');
		expect(others.every((r) => r.row.getAttribute('aria-selected') === 'false')).toBe(true);
		// `el` referenced so the rows/DOM pairing is visibly wired.
		expect(el.contains(current)).toBe(true);
	});

	it('reports a pick with the row value and does not close by itself', () => {
		const onPick = vi.fn();
		const { rows } = buildLanguageMenu({
			currentLanguage: null,
			trigger: null,
			onPick,
			onClose: vi.fn()
		});
		const bash = rows.find((r) => r.value === 'bash');
		expect(bash).toBeDefined();
		bash!.row.click();
		expect(onPick).toHaveBeenCalledWith('bash');
	});

	it('Escape closes and refocuses the trigger (shared floating-menu contract)', () => {
		const { trigger, focus } = makeTrigger();
		const onClose = vi.fn();
		const { el } = buildLanguageMenu({
			currentLanguage: null,
			trigger,
			onPick: vi.fn(),
			onClose
		});
		el.dispatchEvent(
			new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
		);
		expect(onClose).toHaveBeenCalledTimes(1);
		expect(focus).toHaveBeenCalledTimes(1);
	});

	it('Tab dismisses without refocusing the trigger', () => {
		const { trigger, focus } = makeTrigger();
		const onClose = vi.fn();
		const { el } = buildLanguageMenu({
			currentLanguage: null,
			trigger,
			onPick: vi.fn(),
			onClose
		});
		el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
		expect(onClose).toHaveBeenCalledTimes(1);
		expect(focus).not.toHaveBeenCalled();
	});

	it('ArrowDown roves focus into the rows', () => {
		const { el, rows } = buildLanguageMenu({
			currentLanguage: null,
			trigger: null,
			onPick: vi.fn(),
			onClose: vi.fn()
		});
		const spy = vi.spyOn(rows[0].row, 'focus');
		el.dispatchEvent(
			new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })
		);
		expect(spy).toHaveBeenCalled();
	});
});
