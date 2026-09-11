import { createLowlight, common } from 'lowlight';
import { CodeBlockLowlight } from '@tiptap/extension-code-block-lowlight';
import { buildLanguageOptions } from './code-languages';
import { roveFocus, handleEscape } from './roving';
import powershell from 'highlight.js/lib/languages/powershell';
import dockerfile from 'highlight.js/lib/languages/dockerfile';
import nginx from 'highlight.js/lib/languages/nginx';

// highlight.js grammars, loaded with the code-block chunk (client-side only).
// `common` covers bash, c, cpp, csharp, css, diff, go, graphql, ini, java,
// javascript, json, kotlin, less, lua, makefile, markdown, objectivec, perl,
// php, plaintext, python, r, ruby, rust, scss, shell, sql, swift, typescript,
// vbnet, wasm, xml, yaml — enough for a KB. `all` would add ~190 grammars
// (>1 MB) to the bundle, so the few ops-y languages missing from `common`
// are registered individually below. Unknown languages fall back to
// auto-detection, then to plaintext. The grammars' own aliases (pwsh/ps/ps1,
// docker, nginxconf) resolve automatically through highlight.js.
const lowlight = createLowlight(common);
lowlight.register({
	powershell,
	dockerfile,
	nginx
});

const CHEVRON_SVG =
	'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>';
const CHECK_SVG =
	'<svg class="code-lang-ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>';

export const CodeBlockHighlight = CodeBlockLowlight.configure({
	lowlight,
	enableTabIndentation: true,
	tabSize: 4
}).extend({
	// Node view wraps the block in a container so an edit-mode language
	// selector can sit on top of it. The `pre > code` structure is rebuilt
	// here, so the `language-*` class from renderHTML is reapplied manually.
	addNodeView() {
		return (props) => {
			let node = props.node;
			const editor = props.editor;
			const getPos = props.getPos;

			const container = document.createElement('div');
			container.className = 'code-block-node';

			const pre = document.createElement('pre');
			const code = document.createElement('code');
			pre.append(code);
			container.append(pre);

			// Edit-mode language picker. A custom dropdown instead of a native
			// <select>: native popups are OS-drawn and ignore page CSS, so the
			// options could not be styled. Reuses the editor's floating-panel
			// idiom (.ed-panel chrome, ed-item-style rows, group labels) and is
			// appended to document.body so the card's overflow clip cannot cut
			// it off — which is also why .code-lang-menu is a token scope in
			// tokens.css (like .sc-pop for the slash popup).
			let trigger: HTMLButtonElement | null = null;
			let labelEl: HTMLSpanElement | null = null;
			let menu: HTMLDivElement | null = null;
			let open = false;
			let rows: { value: string; label: string; row: HTMLButtonElement }[] = [];

			if (editor.isEditable) {
				trigger = document.createElement('button');
				trigger.type = 'button';
				trigger.className = 'code-lang-btn';
				trigger.setAttribute('aria-label', 'Code language');
				trigger.setAttribute('aria-haspopup', 'listbox');
				trigger.setAttribute('aria-expanded', 'false');
				labelEl = document.createElement('span');
				labelEl.className = 'code-lang-lbl';
				trigger.insertAdjacentHTML('beforeend', CHEVRON_SVG);
				trigger.prepend(labelEl);

				trigger.addEventListener('click', () => (open ? close(true) : openMenu()));
				trigger.addEventListener('keydown', (e) => {
					// stopEvent keeps these away from ProseMirror; without
					// preventDefault, Enter/Space would also fire a native click
					// and immediately toggle the menu back closed.
					if (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ') {
						e.preventDefault();
						openMenu();
					}
				});
				container.append(trigger);
			}

			function labelFor(language: string): string {
				if (!language) return 'auto';
				return rows.find((r) => r.value === language)?.label ?? language;
			}

			function setLanguage(language: string | null) {
				const pos = getPos();
				if (typeof pos !== 'number') return;
				editor.view.dispatch(
					editor.state.tr.setNodeMarkup(pos, undefined, {
						...node.attrs,
						language: language || null
					})
				);
				editor.view.focus();
			}

			function buildMenu() {
				const el = document.createElement('div');
				el.className = 'ed-panel ed-panel--menu code-lang-menu';
				el.setAttribute('role', 'listbox');
				el.setAttribute('aria-label', 'Code language');
				rows = [];
				// Flat list (no group headers) so the popup stays compact;
				// sorted alphabetically by display label.
				const addRow = (value: string, label: string) => {
					const row = document.createElement('button');
					row.type = 'button';
					row.className = 'code-lang-opt';
					row.setAttribute('role', 'option');
					row.setAttribute('tabindex', '-1');
					row.insertAdjacentHTML('beforeend', CHECK_SVG);
					const lbl = document.createElement('span');
					lbl.className = 'code-lang-opt-lbl';
					lbl.textContent = label;
					row.append(lbl);
					row.addEventListener('click', () => {
						setLanguage(value || null);
						close(false);
					});
					el.append(row);
					rows.push({ value, label, row });
				};
				addRow('', 'auto');
				const options = buildLanguageOptions(lowlight.listLanguages()).sort((a, b) =>
					a.label.localeCompare(b.label)
				);
				for (const { value, label } of options) {
					addRow(value, label);
				}
				// Keep the current language pickable even if no grammar matches
				// (e.g. a language removed from the bundle after it was saved).
				const current = node.attrs.language ?? '';
				if (current && !rows.some((r) => r.value === current)) {
					addRow(current, current);
				}
				el.addEventListener('keydown', (e) => {
					if (handleEscape(e, () => close(true), trigger)) return;
					if (e.key === 'Tab') {
						close(false);
						return;
					}
					if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
					e.preventDefault();
					roveFocus(el, '.code-lang-opt', document.activeElement, e.key === 'ArrowDown' ? 1 : -1);
				});
				return el;
			}

			function syncSelection() {
				if (!menu) return;
				const current = node.attrs.language ?? '';
				for (const { value, row } of rows) {
					const on = value === current;
					row.classList.toggle('is-on', on);
					row.setAttribute('aria-selected', on ? 'true' : 'false');
				}
			}

			function positionMenu() {
				if (!menu || !trigger) return;
				const rect = trigger.getBoundingClientRect();
				const width = menu.offsetWidth;
				const height = menu.offsetHeight;
				let top = rect.bottom + 4;
				if (top + height > window.innerHeight - 8) top = Math.max(8, rect.top - height - 4);
				let left = rect.right - width;
				left = Math.max(8, Math.min(left, window.innerWidth - width - 8));
				menu.style.left = `${left}px`;
				menu.style.top = `${top}px`;
			}

			function onDocPointerDown(e: PointerEvent) {
				if (
					menu &&
					!(e.target instanceof Node && menu.contains(e.target)) &&
					!(trigger && e.target instanceof Node && trigger.contains(e.target))
				) {
					close(false);
				}
			}
			function onWindowChange(e: Event) {
				// The menu's own internal scroll (its overflow-y list, e.g. from
				// focusing/arrowing to an out-of-view row) must not close it —
				// only scrolls of the page or other ancestors should.
				if (e.target === menu) return;
				close(false);
			}

			function openMenu() {
				if (open || !trigger) return;
				open = true;
				menu = buildMenu();
				syncSelection();
				document.body.append(menu);
				positionMenu();
				trigger.classList.add('is-open');
				trigger.setAttribute('aria-expanded', 'true');
				document.addEventListener('pointerdown', onDocPointerDown, true);
				window.addEventListener('scroll', onWindowChange, true);
				window.addEventListener('resize', onWindowChange);
				// Native selects reveal the selected option when opened. Focus
				// without scrolling (the scroll listener would otherwise see it),
				// then bring the row into view explicitly.
				const current = rows.find((r) => r.value === (node.attrs.language ?? ''));
				current?.row.focus({ preventScroll: true });
				current?.row.scrollIntoView({ block: 'nearest' });
			}

			function close(refocusTrigger: boolean) {
				if (!open) return;
				open = false;
				menu?.remove();
				menu = null;
				document.removeEventListener('pointerdown', onDocPointerDown, true);
				window.removeEventListener('scroll', onWindowChange, true);
				window.removeEventListener('resize', onWindowChange);
				trigger?.classList.remove('is-open');
				trigger?.setAttribute('aria-expanded', 'false');
				if (refocusTrigger) trigger?.focus();
			}

			return {
				dom: container,
				contentDOM: code,
				update: (updatedNode) => {
					if (updatedNode.type.name !== 'codeBlock') return false;
					node = updatedNode;
					const language = node.attrs.language ?? '';
					code.className = language ? `language-${language}` : '';
					if (labelEl) labelEl.textContent = labelFor(language);
					if (open) syncSelection();
					return true;
				},
				destroy: () => close(false),
				ignoreMutation: (mutation) => mutation.type === 'attributes',
				stopEvent: (event) =>
					event.target instanceof Node &&
					((trigger !== null && trigger.contains(event.target)) ||
						(menu !== null && menu.contains(event.target)))
			};
		};
	}
});
