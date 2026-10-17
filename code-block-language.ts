import type { AnyExtension, JSONContent, MarkdownRendererHelpers } from '@tiptap/core';
// A VALUE import, so this file is one of the three `surface.test.ts`'s "eager
// tiptap graph" fence names as exceptions (`code-block-highlight.ts` and
// `safe-link.ts` are the others). `mergeAttributes` is upstream's own merge —
// re-implementing it here would be a second spelling of how an extension's
// `HTMLAttributes` combine with its declared ones, which is exactly the drift
// `extensions.ts`'s other re-gates have to be careful about.
import { mergeAttributes } from '@tiptap/core';
import { safeCodeLanguage } from './safe-content';

/**
 * The RENDER-side re-gate for `codeBlock.language`, wrapped around any code-block
 * extension.
 *
 * ## Why this is its own module rather than a function inside one caller
 *
 * `codeBlock.language` has THREE sinks, and they live in three files:
 *
 * | Sink                                        | Reached from                    |
 * | ------------------------------------------- | ------------------------------- |
 * | the node view's `code.className`             | `code-block-highlight.ts`       |
 * | `renderHTML`'s `class` attribute             | client extension + **DOCX export** |
 * | `renderMarkdown`'s ```` ``` ```` delimiter   | client extension (`.md` export) |
 *
 * The audit's `safe-content.ts` paragraph names two of the three, and the
 * render-side gate it referred to lived inside the node-view factory — so it
 * re-gated ONE sink. The other two were inherited, unwritten:
 * `@tiptap/extension-code-block` declares `language` with `default: null` and **no
 * `validate`**, so `computeAttrs` passes any string through, and both
 * `@tiptap/extension-code-block` and `-lowlight`'s `renderHTML` interpolate it
 * into a class attribute while `renderMarkdown` interpolates it into a fence
 * delimiter. Neither is overridable from the node view, because the node view is
 * not in that code path at all.
 *
 * Concretely: a stored `"x\n\n<script>…"` closes the markdown fence in
 * `getMarkdown()` (the read-only markdown tab and the `.md` download), and a
 * stored `"x ed-panel"` renders `<code class="language-x ed-panel">` on the DOCX
 * export — where `.ed-panel` is a bare, unscoped `position: fixed; z-index: 70`
 * selector, and `pageContentToDocx` never calls `hasSafeContentAttributes` so
 * nothing else on that path audits the attribute either.
 *
 * Reachable without a hostile host config: a `codeBlock` nested one level past
 * `MAX_CONTENT_WALK_DEPTH` (the audit returns `true` for it uninspected), an
 * `internals` host handing the editor hand-built JSON, or any document stored
 * before the audit arm existed.
 *
 * ## Why `extensions.ts` can import this without a bundle regression
 *
 * It is deliberately NOT in `code-block-highlight.ts`, which `extensions.ts`
 * would otherwise pull the whole `lowlight` grammar set and client node view into
 * the server/DOCX path for the sake of one predicate. Nothing here imports
 * anything but `@tiptap/core` and `safe-content.ts`, and `@tiptap/core` is
 * already a static dependency of `extensions.ts` via `loadCore()`.
 *
 * ## The degradation
 *
 * A rejected value becomes `''`, which is what "no language" already means to
 * all three sinks — so a hostile value costs the code block its grammar label
 * and nothing else. It never becomes a mangled one, and never a sanitised guess.
 */
export function withGatedCodeLanguage<T extends AnyExtension>(extension: T): T {
	return extension.extend({
		// Overriding `renderHTML` REPLACES upstream's whole implementation, so
		// the `pre > code` structure and the `mergeAttributes` call are reproduced
		// here rather than inherited. `extensions.test.ts` fences that no override
		// in this module returns a bare attrs object.
		renderHTML(
			this: { options: { HTMLAttributes?: Record<string, unknown> } },
			{ node, HTMLAttributes }: { node: JSONContent; HTMLAttributes: Record<string, unknown> }
		) {
			const language = safeCodeLanguage(node.attrs?.language);
			return [
				'pre',
				mergeAttributes(this.options.HTMLAttributes ?? {}, HTMLAttributes),
				['code', { class: language ? codeLanguageClass(language) : null }, 0]
			];
		},
		renderMarkdown(node: JSONContent, h: MarkdownRendererHelpers) {
			const language = safeCodeLanguage(node.attrs?.language);
			// Both shapes mirror upstream's with the language replaced. An EMPTY
			// block still emits an opening and a closing fence rather than nothing,
			// so the gate can never leave a fence unterminated.
			if (!node.content) return `\`\`\`${language}\n\n\`\`\``;
			return [`\`\`\`${language}`, h.renderChildren(node), '```'].join('\n');
		}
	}) as T;
}

/**
 * The `language-<id>` class a code block's node view paints, or `''`.
 *
 * The SECOND sink (`code-block-language.ts`'s table names three: this node view's
 * `className`, `renderHTML`'s class attribute, and the markdown fence delimiter)
 * built the string itself, from the same `safeCodeLanguage` the other two use.
 * Two constructions of one class name is two places to change when the prefix
 * moves — and a real decision is pending about whether the node view should also
 * carry the highlighting token class, which is exactly the kind of change that
 * lands in one of the two.
 */
export function codeLanguageClass(language: string): string {
	const safe = safeCodeLanguage(language);
	return safe ? `language-${safe}` : '';
}
