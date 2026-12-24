// CodeMirror editors for the automation playground. Colours come from the site's CSS variables,
// so the editors follow the light and dark themes and the theme toggle without any script.
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { json } from '@codemirror/lang-json';
import { yaml } from '@codemirror/lang-yaml';
import { HighlightStyle, StreamLanguage, bracketMatching, indentOnInput, syntaxHighlighting } from '@codemirror/language';
import { jinja2 } from '@codemirror/legacy-modes/mode/jinja2';
import { Compartment, EditorState, type Extension, StateEffect, StateField } from '@codemirror/state';
import {
	Decoration,
	type DecorationSet,
	EditorView,
	drawSelection,
	highlightActiveLine,
	highlightActiveLineGutter,
	keymap,
	lineNumbers,
	placeholder,
} from '@codemirror/view';
import { tags as t } from '@lezer/highlight';

export type Language = 'jinja' | 'yaml' | 'json' | 'text';

const LANGUAGES: Record<Language, () => Extension> = {
	jinja: () => StreamLanguage.define(jinja2),
	yaml: () => yaml(),
	json: () => json(),
	text: () => [],
};

// Strings and numbers are mixed toward the text colour, so they stay readable on either background.
const highlight = HighlightStyle.define([
	{ tag: [t.keyword, t.controlKeyword, t.operatorKeyword, t.definitionKeyword], color: 'var(--accent)', fontWeight: '500' },
	{ tag: [t.propertyName, t.definition(t.propertyName)], color: 'var(--accent)' },
	{ tag: [t.string, t.special(t.string)], color: 'color-mix(in srgb, #c2410c 72%, var(--text))' },
	{ tag: [t.number, t.bool, t.atom, t.null], color: 'color-mix(in srgb, #2563eb 70%, var(--text))' },
	{ tag: [t.comment, t.lineComment, t.blockComment], color: 'var(--faint)', fontStyle: 'italic' },
	{ tag: [t.tagName, t.bracket, t.meta, t.processingInstruction], color: 'var(--muted)' },
	{ tag: [t.variableName], color: 'var(--text)' },
	{ tag: t.invalid, color: '#c4472b' },
]);

const theme = EditorView.theme({
	'&': {
		height: '100%',
		color: 'var(--text)',
		backgroundColor: 'var(--bg)',
		fontSize: '0.86rem',
	},
	'&.cm-focused': { outline: 'none' },
	'.cm-scroller': { fontFamily: 'var(--font-mono)', lineHeight: '1.55', overflow: 'auto' },
	'.cm-content': { caretColor: 'var(--text)', padding: '0.5rem 0' },
	'.cm-gutters': { backgroundColor: 'var(--bg)', color: 'var(--faint)', borderRight: '1px solid var(--rule)' },
	'.cm-lineNumbers .cm-gutterElement': { padding: '0 0.6rem 0 0.75rem', minWidth: '2.2rem' },
	// The current line and bracket matches show only in the editor being typed in.
	'.cm-activeLine': { backgroundColor: 'transparent' },
	'&.cm-focused .cm-activeLine': { backgroundColor: 'color-mix(in srgb, var(--code-bg) 70%, transparent)' },
	'.cm-activeLineGutter': { backgroundColor: 'transparent' },
	'&.cm-focused .cm-activeLineGutter': { color: 'var(--text)' },
	'.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--text)' },
	'&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, ::selection': {
		backgroundColor: 'color-mix(in srgb, var(--led) 28%, transparent) !important',
	},
	'.cm-placeholder': { color: 'var(--faint)' },
	'.cm-matchingBracket, .cm-nonmatchingBracket': { backgroundColor: 'transparent', outline: 'none' },
	'&.cm-focused .cm-matchingBracket': { backgroundColor: 'color-mix(in srgb, var(--accent) 18%, transparent)' },
	'.cm-error-line': { backgroundColor: 'color-mix(in srgb, #c4472b 14%, transparent)' },
	'.cm-error-line.cm-activeLine': { backgroundColor: 'color-mix(in srgb, #c4472b 20%, transparent)' },
});

// The line an error points at, shaded until the next render.
const setErrorLine = StateEffect.define<number | null>();
const errorLine = StateField.define<DecorationSet>({
	create: () => Decoration.none,
	update(marks, tr) {
		marks = marks.map(tr.changes);
		for (const effect of tr.effects) {
			if (!effect.is(setErrorLine)) continue;
			const line = effect.value;
			marks =
				line && line <= tr.state.doc.lines
					? Decoration.set([Decoration.line({ class: 'cm-error-line' }).range(tr.state.doc.line(line).from)])
					: Decoration.none;
		}
		return marks;
	},
	provide: (field) => EditorView.decorations.from(field),
});

export interface EditorOptions {
	doc?: string;
	language: Language;
	label: string;
	readOnly?: boolean;
	placeholder?: string;
	onChange?: (text: string) => void;
}

export interface Editor {
	view: EditorView;
	get(): string;
	set(text: string): void;
	setLanguage(language: Language): void;
	markLine(line: number | null): void;
	goTo(line: number, column?: number): void;
}

export function createEditor(parent: HTMLElement, options: EditorOptions): Editor {
	const language = new Compartment();
	const extensions: Extension[] = [
		lineNumbers(),
		highlightActiveLineGutter(),
		highlightActiveLine(),
		drawSelection(),
		history(),
		indentOnInput(),
		bracketMatching(),
		// Tab indents, which YAML needs. Escape then Tab leaves the editor, as CodeMirror documents.
		keymap.of([...defaultKeymap, ...historyKeymap, indentWithTab]),
		syntaxHighlighting(highlight),
		theme,
		errorLine,
		language.of(LANGUAGES[options.language]()),
		EditorState.tabSize.of(2),
		EditorView.contentAttributes.of({
			'aria-label': options.label,
			spellcheck: 'false',
			autocapitalize: 'off',
			autocorrect: 'off',
		}),
	];
	if (options.placeholder) extensions.push(placeholder(options.placeholder));
	if (options.readOnly) extensions.push(EditorState.readOnly.of(true));
	if (options.onChange) {
		const onChange = options.onChange;
		extensions.push(EditorView.updateListener.of((update) => update.docChanged && onChange(update.state.doc.toString())));
	}

	const view = new EditorView({ parent, state: EditorState.create({ doc: options.doc ?? '', extensions }) });

	return {
		view,
		get: () => view.state.doc.toString(),
		set(text) {
			view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text }, effects: setErrorLine.of(null) });
		},
		setLanguage: (next) => view.dispatch({ effects: language.reconfigure(LANGUAGES[next]()) }),
		markLine: (line) => view.dispatch({ effects: setErrorLine.of(line) }),
		goTo(line, column = 1) {
			const target = view.state.doc.line(Math.min(Math.max(line, 1), view.state.doc.lines));
			const pos = Math.min(target.from + column - 1, target.to);
			view.dispatch({ selection: { anchor: pos }, effects: EditorView.scrollIntoView(pos, { y: 'center' }) });
			view.focus();
		},
	};
}
