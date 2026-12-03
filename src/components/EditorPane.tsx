// 文字編輯區：整個程式只有一個 CodeMirror view，切換分頁時換上該分頁的狀態
import { useEffect, useRef } from "react";
import { EditorView } from "@codemirror/view";
import { EditorState } from "@codemirror/state";
import { attachView, showTabInView } from "../lib/docs";

export function EditorPane({ tabId, visible }: { tabId: string | null; visible: boolean }) {
  const host = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);

  useEffect(() => {
    const v = new EditorView({ state: EditorState.create({ doc: "" }), parent: host.current! });
    viewRef.current = v;
    attachView(v);
    return () => {
      attachView(null);
      v.destroy();
    };
  }, []);

  useEffect(() => {
    showTabInView(visible ? tabId : null);
    if (visible && tabId) requestAnimationFrame(() => viewRef.current?.focus());
  }, [tabId, visible]);

  return <div ref={host} className="editor-host" style={{ display: visible ? "block" : "none" }} />;
}
