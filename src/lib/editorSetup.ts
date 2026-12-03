// CodeMirror 編輯器的共同設定
import { Compartment, EditorState, Facet, type Extension } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { basicSetup } from "codemirror";
import { indentWithTab } from "@codemirror/commands";
import { openSearchPanel, gotoLine } from "@codemirror/search";
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { tags as t } from "@lezer/highlight";
import { languageFor } from "./cmLanguages";

export const tabIdFacet = Facet.define<string, string>({ combine: (v) => v[0] ?? "" });
export const languageComp = new Compartment();
export const wrapComp = new Compartment();

// 搜尋面板等內建文字中文化
const zhPhrases = EditorState.phrases.of({
  Find: "尋找",
  Replace: "取代",
  next: "下一個",
  previous: "上一個",
  all: "全部",
  "match case": "大小寫須相符",
  regexp: "規則運算式",
  "by word": "全字比對",
  replace: "取代",
  "replace all": "全部取代",
  close: "關閉",
  "current match": "目前符合",
  "replaced $ matches": "已取代 $ 處",
  "replaced match on line $": "已取代第 $ 行",
  "on line": "於第",
  "Go to line": "跳到行",
  go: "前往",
  "Folded lines": "已摺疊",
  "Unfolded lines": "已展開",
  "Fold line": "摺疊",
  "Unfold line": "展開",
  "Control character": "控制字元",
});

// 顏色全部使用 CSS 變數，深色／淺色主題切換時不需重建編輯器
const theme = EditorView.theme({
  "&": { height: "100%", backgroundColor: "var(--ed-bg)", color: "var(--ed-fg)" },
  ".cm-scroller": { fontFamily: "var(--mono)", lineHeight: "1.6" },
  ".cm-content": { caretColor: "var(--accent)" },
  ".cm-cursor, .cm-dropCursor": { borderLeftColor: "var(--accent)", borderLeftWidth: "2px" },
  "&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection": {
    backgroundColor: "var(--ed-sel) !important",
  },
  ".cm-gutters": { backgroundColor: "var(--ed-bg)", color: "var(--ed-gutter)", border: "none" },
  ".cm-activeLine": { backgroundColor: "var(--ed-line)" },
  ".cm-activeLineGutter": { backgroundColor: "var(--ed-line)", color: "var(--fg)" },
  ".cm-searchMatch": { backgroundColor: "var(--ed-match)", outline: "1px solid var(--ed-match-border)" },
  ".cm-searchMatch.cm-searchMatch-selected": { backgroundColor: "var(--ed-match-sel)" },
  ".cm-selectionMatch": { backgroundColor: "var(--ed-sel-match)" },
  ".cm-matchingBracket": { backgroundColor: "var(--ed-bracket)", outline: "1px solid var(--border-strong)" },
  ".cm-panels": { backgroundColor: "var(--panel)", color: "var(--fg)" },
  ".cm-panels.cm-panels-top": { borderBottom: "1px solid var(--border)" },
  ".cm-panels.cm-panels-bottom": { borderTop: "1px solid var(--border)" },
  ".cm-tooltip": { backgroundColor: "var(--panel)", border: "1px solid var(--border)", color: "var(--fg)" },
  ".cm-foldPlaceholder": { backgroundColor: "var(--panel-2)", border: "none", color: "var(--fg-dim)" },
});

const highlight = HighlightStyle.define([
  { tag: [t.keyword, t.operatorKeyword, t.modifier], color: "var(--syn-keyword)" },
  { tag: [t.string, t.special(t.string), t.regexp], color: "var(--syn-string)" },
  { tag: [t.number, t.bool, t.null, t.atom], color: "var(--syn-number)" },
  { tag: [t.comment, t.lineComment, t.blockComment], color: "var(--syn-comment)", fontStyle: "italic" },
  { tag: [t.function(t.variableName), t.function(t.propertyName)], color: "var(--syn-func)" },
  { tag: [t.typeName, t.className, t.namespace], color: "var(--syn-type)" },
  { tag: [t.propertyName, t.attributeName], color: "var(--syn-prop)" },
  { tag: [t.tagName, t.angleBracket], color: "var(--syn-tag)" },
  { tag: [t.variableName, t.labelName], color: "var(--ed-fg)" },
  { tag: [t.heading], color: "var(--syn-heading)", fontWeight: "bold" },
  { tag: t.heading1, color: "var(--syn-heading)", fontWeight: "bold", fontSize: "1.25em" },
  { tag: t.heading2, color: "var(--syn-heading)", fontWeight: "bold", fontSize: "1.12em" },
  { tag: [t.strong], fontWeight: "bold" },
  { tag: [t.emphasis], fontStyle: "italic" },
  { tag: [t.strikethrough], textDecoration: "line-through" },
  { tag: [t.link, t.url], color: "var(--syn-link)", textDecoration: "underline" },
  { tag: [t.quote], color: "var(--syn-comment)" },
  { tag: [t.monospace], color: "var(--syn-string)" },
  { tag: [t.meta, t.processingInstruction], color: "var(--syn-meta)" },
  { tag: [t.invalid], color: "var(--danger)" },
]);

const extraKeys = keymap.of([
  indentWithTab,
  { key: "Mod-h", run: openSearchPanel, preventDefault: true },
  { key: "Mod-g", run: gotoLine, preventDefault: true },
]);

export type DocChangeHandler = (tabId: string, state: EditorState) => void;
let onChange: DocChangeHandler = () => {};
export function setDocChangeHandler(fn: DocChangeHandler) {
  onChange = fn;
}

const changeListener = EditorView.updateListener.of((u) => {
  if (u.docChanged) onChange(u.state.facet(tabIdFacet), u.state);
});

export function createState(tabId: string, content: string, path: string | null, wrap: boolean): EditorState {
  const exts: Extension[] = [
    tabIdFacet.of(tabId),
    basicSetup,
    extraKeys,
    zhPhrases,
    theme,
    syntaxHighlighting(highlight),
    languageComp.of(languageFor(path)),
    wrapComp.of(wrap ? EditorView.lineWrapping : []),
    changeListener,
  ];
  return EditorState.create({ doc: content, extensions: exts });
}
