import { minimalSetup } from 'codemirror'
import { EditorState } from '@codemirror/state'
import { EditorView, keymap, lineNumbers } from '@codemirror/view'
import { indentWithTab } from '@codemirror/commands'
import { HighlightStyle, StreamLanguage, indentUnit, syntaxHighlighting } from '@codemirror/language'
import { tags } from '@lezer/highlight'
import { css } from '@codemirror/lang-css'
import { html } from '@codemirror/lang-html'
import { javascript } from '@codemirror/lang-javascript'
import { json } from '@codemirror/lang-json'
import { markdown } from '@codemirror/lang-markdown'
import { python } from '@codemirror/lang-python'
import { xml } from '@codemirror/lang-xml'
import { yaml } from '@codemirror/lang-yaml'
import { shell } from '@codemirror/legacy-modes/mode/shell'

const shellLanguage = StreamLanguage.define(shell)
const modes = {
  md: markdown, yaml, yml: yaml, py: python, sh: () => shellLanguage, bash: () => shellLanguage,
  js: javascript, mjs: javascript, ts: () => javascript({ typescript: true }), json, xml, svg: xml, css, html,
}
const colors = HighlightStyle.define([
  { tag: [tags.keyword, tags.atom, tags.bool, tags.null, tags.tagName,
    tags.definition(tags.variableName), tags.meta], class: 'cm-package-accent' },
  { tag: [tags.string, tags.number, tags.attributeName], class: 'cm-package-value' },
  { tag: tags.comment, class: 'cm-package-comment' },
  { tag: tags.heading, color: 'var(--link)', fontWeight: 'bold' },
  { tag: tags.strong, fontWeight: 'bold' },
  { tag: tags.emphasis, fontStyle: 'italic' },
  { tag: tags.link, color: 'var(--link)', textDecoration: 'underline' },
])
const preventDrop = event => { event.preventDefault(); return true }
const extensions = [
  minimalSetup, lineNumbers(), EditorView.lineWrapping,
  EditorState.tabSize.of(2), indentUnit.of('  '), syntaxHighlighting(colors),
  EditorView.domEventHandlers({ dragstart: preventDrop, dragover: preventDrop, drop: preventDrop }),
]

window.UtaruPackageEditor = ({ parent, path, text, readOnly, onChange }) => {
  const suffix = path.split('/').at(-1).split('.').at(-1).toLowerCase()
  return new EditorView({
    parent, doc: text,
    extensions: [
      extensions,
      Object.hasOwn(modes, suffix) ? modes[suffix]() : [],
      EditorView.contentAttributes.of({ 'aria-label': path, tabindex: '0' }),
      readOnly ? [EditorState.readOnly.of(true), EditorView.editable.of(false)] : [
        keymap.of([indentWithTab]),
        EditorView.updateListener.of(update => { if (update.docChanged) onChange() }),
      ],
    ],
  })
}
