import { createLowlight, common } from 'lowlight';
import { CodeBlockLowlight } from '@tiptap/extension-code-block-lowlight';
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

export const CodeBlockHighlight = CodeBlockLowlight.configure({
	lowlight,
	enableTabIndentation: true,
	tabSize: 4
}).extend({
	// Node view wraps the block in a container so an edit-mode language
	// selector can sit on top of it. The `pre > code` structure is rebuilt
	// here, so the `language-*` class from renderHTML is reapplied manually.
	addNodeView() {
		return ({ node, editor, getPos }) => {
			const container = document.createElement('div');
			container.className = 'code-block-node';

			const pre = document.createElement('pre');
			const code = document.createElement('code');
			pre.append(code);
			container.append(pre);

			let select: HTMLSelectElement | null = null;
			if (editor.isEditable) {
				select = document.createElement('select');
				select.className = 'code-block-lang';
				select.setAttribute('aria-label', 'Code language');
				const langSelect = select;

				const auto = document.createElement('option');
				auto.value = '';
				auto.textContent = 'auto';
				langSelect.append(auto);
				for (const language of lowlight.listLanguages()) {
					const option = document.createElement('option');
					option.value = language;
					option.textContent = language;
					langSelect.append(option);
				}
				// Keep the current language visible even if no grammar matches.
				const current = node.attrs.language ?? '';
				if (current && ![...langSelect.options].some((o) => o.value === current)) {
					const option = document.createElement('option');
					option.value = current;
					option.textContent = current;
					langSelect.append(option);
				}
				langSelect.value = current;

				langSelect.addEventListener('change', () => {
					const pos = getPos();
					if (typeof pos !== 'number') return;
					editor.view.dispatch(
						editor.state.tr.setNodeMarkup(pos, undefined, {
							...node.attrs,
							language: langSelect.value || null
						})
					);
				});

				container.append(langSelect);
			}

			return {
				dom: container,
				contentDOM: code,
				update: (updatedNode) => {
					if (updatedNode.type.name !== 'codeBlock') return false;
					const language = updatedNode.attrs.language ?? '';
					code.className = language ? `language-${language}` : '';
					if (select) select.value = language;
					return true;
				},
				ignoreMutation: (mutation) => mutation.type === 'attributes',
				stopEvent: (event) =>
					select !== null && event.target instanceof Node && select.contains(event.target)
			};
		};
	}
});
