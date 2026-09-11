/**
 * Friendly labels + groups for the code-block language selector.
 *
 * highlight.js ids are technical (`cpp`, `csharp`, `objectivec`, `tex`),
 * so the selector labels them with proper names and groups related
 * languages under "General", "Web", "Data", and "Ops" headers instead of
 * listing everything in registration order. Anything not catalogued
 * (custom-registered grammars, unknown languages persisted by documents)
 * falls into a trailing "Other" group so nothing ever disappears.
 */

type LangGroup = 'General' | 'Web' | 'Data' | 'Ops';

/** Grammar id → display label. Ids not listed here keep their raw id. */
const LABELS: Record<string, string> = {
	plaintext: 'Plain text',
	c: 'C',
	'c-like': 'C-like',
	cpp: 'C++',
	csharp: 'C#',
	java: 'Java',
	kotlin: 'Kotlin',
	objectivec: 'Objective-C',
	swift: 'Swift',
	go: 'Go',
	rust: 'Rust',
	php: 'PHP',
	perl: 'Perl',
	lua: 'Lua',
	ruby: 'Ruby',
	r: 'R',
	vbnet: 'VB.NET',
	dart: 'Dart',
	javascript: 'JavaScript',
	typescript: 'TypeScript',
	coffeescript: 'CoffeeScript',
	scala: 'Scala',
	shell: 'Shell',
	powershell: 'PowerShell',
	python: 'Python',
	clojure: 'Clojure',
	elixir: 'Elixir',
	haskell: 'Haskell',
	latex: 'LaTeX',
	tex: 'TeX',
	css: 'CSS',
	less: 'Less',
	scss: 'SCSS',
	xml: 'HTML/XML',
	markdown: 'Markdown',
	graphql: 'GraphQL',
	ini: 'TOML/INI',
	diff: 'Diff',
	makefile: 'Makefile',
	dockerfile: 'Dockerfile',
	nginx: 'Nginx',
	wasm: 'WebAssembly',
	brainfuck: 'Brainfuck',
	delphi: 'Delphi',
	fsharp: 'F#',
	csp: 'CSP',
	armasm: 'ARM Assembly',
	avrasm: 'AVR Assembly',
	gherkin: 'Gherkin',
	nim: 'Nim',
	nix: 'Nix',
	zig: 'Zig',
	glsl: 'GLSL',
	protobuf: 'Protobuf',
	'php-template': 'PHP (template)'
};

/**
 * Group membership per grammar id. Ids absent here land in "Other".
 * Only ids that actually exist in the loaded grammars produce options —
 * the selector filters by `lowlight.listLanguages()`, so this map can
 * safely over-specify.
 */
const GROUPS: Partial<Record<LangGroup, readonly string[]>> = {
	General: [
		'plaintext',
		'diff',
		'markdown',
		'makefile',
		'ini',
		'c',
		'c-like',
		'cpp',
		'csharp',
		'java',
		'kotlin',
		'scala',
		'objectivec',
		'swift',
		'dart',
		'go',
		'rust',
		'php',
		'php-template',
		'perl',
		'lua',
		'ruby',
		'r',
		'vbnet',
		'powershell',
		'shell',
		'python',
		'clojure',
		'elixir',
		'haskell',
		'latex',
		'tex',
		'delphi',
		'fsharp',
		'gherkin',
		'nim',
		'nix',
		'zig',
		'glsl',
		'armasm',
		'avrasm',
		'brainfuck'
	],
	Web: [
		'javascript',
		'typescript',
		'coffeescript',
		'css',
		'less',
		'scss',
		'xml',
		'graphql',
		'wasm'
	],
	Data: ['json', 'yaml', 'graphql', 'protobuf', 'sql'],
	Ops: ['bash', 'powershell', 'shell', 'dockerfile', 'nginx', 'diff', 'makefile', 'ini', 'csp']
};

export interface LanguageOption {
	/** Value written to the node attribute (the grammar id). */
	value: string;
	/** Human label shown in the selector. */
	label: string;
	/** Header this option is listed under. */
	group: LangGroup | 'Other';
}

/**
 * Build the selector's option list from the actually-loaded grammars:
 * catalogued ids in curated group order (group order preserved, ids in
 * catalog order within a group), everything else in "Other" sorted
 * alphabetically. `auto` (empty value) is prepended by the caller.
 */
export function buildLanguageOptions(loaded: readonly string[]): LanguageOption[] {
	const available = new Set(loaded);
	const options: LanguageOption[] = [];
	const seen = new Set<string>();

	const push = (value: string) => {
		if (seen.has(value) || !available.has(value)) return;
		seen.add(value);
		options.push({ value, label: LABELS[value] ?? value, group: 'Other' });
	};

	for (const group of Object.keys(GROUPS) as LangGroup[]) {
		for (const id of GROUPS[group] ?? []) {
			if (!available.has(id) || seen.has(id)) continue;
			seen.add(id);
			options.push({
				value: id,
				label: LABELS[id] ?? id,
				group
			});
		}
	}

	// Loaded grammars not mentioned in the catalog (or future additions)
	// stay visible under "Other" instead of silently vanishing.
	const rest = [...available].filter((id) => !seen.has(id)).sort();
	for (const id of rest) push(id);

	return options;
}
