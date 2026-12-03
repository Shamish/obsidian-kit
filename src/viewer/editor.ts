import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { markdown } from "@codemirror/lang-markdown";
import { bracketMatching, HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { highlightSelectionMatches, searchKeymap } from "@codemirror/search";
import { Compartment, EditorState } from "@codemirror/state";
import { drawSelection, EditorView, highlightActiveLine, keymap, lineNumbers } from "@codemirror/view";
import { tags as t } from "@lezer/highlight";

export interface MarkdownEditorOptions {
  onChange?: (text: string) => void;
  onSaveShortcut?: () => void;
  readOnly?: boolean;
}

export interface MarkdownEditorHandle {
  getText(): string;
  setText(next: string): void;
  setReadOnly(readOnly: boolean): void;
  focus(): void;
  destroy(): void;
}

const adaptiveHighlightStyle = HighlightStyle.define([
  { tag: t.heading, color: "var(--ok-cm-heading)", fontWeight: "700" },
  { tag: [t.link, t.url], color: "var(--ok-cm-link)", textDecoration: "underline" },
  { tag: t.monospace, color: "var(--ok-cm-code)" },
  { tag: t.quote, color: "var(--ok-cm-quote)", fontStyle: "italic" },
  { tag: t.strong, color: "var(--ok-cm-strong)", fontWeight: "700" },
  { tag: t.emphasis, color: "var(--ok-cm-em)", fontStyle: "italic" },
  { tag: [t.meta, t.processingInstruction, t.punctuation], color: "var(--ok-cm-meta)" },
  { tag: [t.keyword, t.operator, t.bool], color: "var(--ok-cm-keyword)" },
  { tag: [t.string, t.attributeValue], color: "var(--ok-cm-string)" },
  { tag: [t.number, t.integer, t.float], color: "var(--ok-cm-number)" },
  { tag: t.comment, color: "var(--ok-cm-comment)", fontStyle: "italic" },
  { tag: [t.propertyName, t.attributeName], color: "var(--ok-accent)" },
]);

export function createMarkdownEditor(
  parent: HTMLElement,
  initialText: string,
  options: MarkdownEditorOptions = {},
): MarkdownEditorHandle {
  const readOnlyComp = new Compartment();
  let suppressChange = false;

  const theme = EditorView.theme({
    "&": {
      height: "100%",
      fontSize: "14px",
      backgroundColor: "transparent",
      color: "var(--ok-fg, #e6e8ee)",
    },
    ".cm-scroller": {
      fontFamily: "var(--ok-mono, ui-monospace, SFMono-Regular, Consolas, monospace)",
      lineHeight: "1.6",
    },
    ".cm-content": {
      padding: "16px 20px 64px",
    },
    ".cm-gutters": {
      backgroundColor: "transparent",
      color: "var(--ok-muted, #8b93a7)",
      border: "none",
    },
    ".cm-activeLine": {
      backgroundColor: "rgba(128, 140, 170, 0.08)",
    },
    ".cm-cursor": {
      borderLeftColor: "var(--ok-accent, #7c9cff)",
    },
  });

  const view = new EditorView({
    parent,
    state: EditorState.create({
      doc: initialText,
      extensions: [
        lineNumbers(),
        highlightActiveLine(),
        drawSelection(),
        history(),
        bracketMatching(),
        highlightSelectionMatches(),
        markdown(),
        syntaxHighlighting(adaptiveHighlightStyle),
        EditorView.lineWrapping,
        theme,
        readOnlyComp.of(EditorState.readOnly.of(Boolean(options.readOnly))),
        keymap.of([
          {
            key: "Mod-s",
            run: () => {
              options.onSaveShortcut?.();
              return true;
            },
          },
          indentWithTab,
          ...defaultKeymap,
          ...historyKeymap,
          ...searchKeymap,
        ]),
        EditorView.updateListener.of((update) => {
          if (update.docChanged && !suppressChange) {
            options.onChange?.(update.state.doc.toString());
          }
        }),
      ],
    }),
  });

  return {
    getText() {
      return view.state.doc.toString();
    },
    setText(next: string) {
      if (view.state.doc.toString() === next) return;
      suppressChange = true;
      try {
        view.dispatch({
          changes: { from: 0, to: view.state.doc.length, insert: next },
        });
      } finally {
        suppressChange = false;
      }
    },
    setReadOnly(readOnly: boolean) {
      view.dispatch({
        effects: readOnlyComp.reconfigure(EditorState.readOnly.of(readOnly)),
      });
    },
    focus() {
      view.focus();
    },
    destroy() {
      view.destroy();
    },
  };
}
