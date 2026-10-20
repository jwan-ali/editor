import type { AnyExtension, JSONContent, MarkdownRendererHelpers } from '@tiptap/core';
import { safeCodeLanguage } from './safe-content';

/**
 * Upstream's own attribute merge, as an INJECTED value.
 *
 * The same type `extensions.ts` declares for its own injected reads
 * (`CoreMergeAttributes`), duplicated here because the two files must not import
 * each other: `extensions.ts` imports THIS one, so a type import the other way
 * would be a cycle.
 *
 * `mergeAttributes` is upstream's merge — re-implementing it here would be a
 * second spelling of how an extension's `HTMLAttributes` combine with its
 * declared ones, which is exactly the drift `extensions.ts`'s other re-gates
 * have to be careful about. So it is PASSED IN rather than re-spelled, and the
 * caller is the one that already resolves `@tiptap/core` (dynamically, through
 * `loadCore()`).
 */
export type MergeAttributes = (...objects: Record<string, unknown>[]) => Record<string, unknown>;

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
 * anything but `safe-content.ts` — and `mergeAttributes` is INJECTED, because
 * a static value import of it is what put this file in the eager host barrel.
 *
 * **That import was a bundle regression, and it is the reason the parameter
 * exists.** `@tiptap/core`'s `mergeAttributes` was imported here as a VALUE,
 * which made this file one of `surface.test.ts`'s allow-listed static value
 * importers — and an allow-list is a FILE-scoped check, so it could not see
 * that this file is transitively reachable from the public barrel:
 * `index.ts` re-exports `createClientExtensions` from `extensions.ts`, which
 * imports this file statically. The built client therefore carried a 6 kB
 * barrel chunk statically importing a 305 kB `@tiptap/core` chunk — 91.6 kB
 * gzip on every editor page, fetched before the editor's own chrome could
 * paint, which is precisely what `mount-editor.ts`'s deferred loader exists to
 * prevent.
 *
 * The fix is the pattern `extensions.ts` already uses for `safeImage` and
 * `safeTableCell`: the caller resolves `@tiptap/core` (dynamically, through
 * `loadCore()`) and hands the merge in. This file is now `import type`-only
 * against `@tiptap/core`, so it is off the eager graph entirely.
 *
 * ## The degradation
 *
 * A rejected value becomes `''`, which is what "no language" already means to
 * all three sinks — so a hostile value costs the code block its grammar label
 * and nothing else. It never becomes a mangled one, and never a sanitised guess.
 */
export function withGatedCodeLanguage<T extends AnyExtension>(
	extension: T,
	mergeAttributes: MergeAttributes
): T {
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
