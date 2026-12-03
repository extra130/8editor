// 檢視器（PDF、Word、Excel、表格、預覽）共用的 Ctrl+F 搜尋列
import { useEffect, useRef, useState } from "react";

declare global {
  interface Window {
    find(text: string, caseSensitive?: boolean, backwards?: boolean, wrap?: boolean,
      wholeWord?: boolean, searchInFrames?: boolean, showDialog?: boolean): boolean;
  }
}

/** 由 App 在非文字分頁按下 Ctrl+F 時觸發 */
export const FIND_EVENT = "viewer-find";

export function useFindBar(active: boolean) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!active) return;
    const h = () => setOpen(true);
    window.addEventListener(FIND_EVENT, h);
    return () => window.removeEventListener(FIND_EVENT, h);
  }, [active]);
  return { open, close: () => setOpen(false) };
}

export function FindBar({ onClose, scope }: { onClose: () => void; scope: React.RefObject<HTMLElement | null> }) {
  const [q, setQ] = useState("");
  const [cs, setCs] = useState(false);
  const [notFound, setNotFound] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, []);

  const go = (backwards: boolean) => {
    if (!q) return;
    // 讓搜尋從檢視區開始，不要找到搜尋列自己。檢視區可能在預覽框架內，改用它所在的視窗搜尋
    const root = scope.current;
    const win = (root?.ownerDocument.defaultView ?? window) as Window;
    const sel = win.getSelection();
    if (root && sel && (!sel.anchorNode || !root.contains(sel.anchorNode))) {
      const r = root.ownerDocument.createRange();
      r.setStart(root, 0);
      r.collapse(true);
      sel.removeAllRanges();
      sel.addRange(r);
    }
    let ok = win.find(q, cs, backwards, true, false, false, false);
    // 找到的位置不在檢視區內（例如搜尋列），再找一次
    let guard = 0;
    while (ok && root && guard++ < 5) {
      const node = win.getSelection()?.anchorNode;
      if (node && root.contains(node)) break;
      ok = win.find(q, cs, backwards, true, false, false, false);
    }
    setNotFound(!ok);
  };

  return (
    <div className="findbar" onKeyDown={(e) => {
      if (e.key === "Escape") { e.preventDefault(); onClose(); }
    }}>
      <input ref={input} value={q} placeholder="尋找" className={notFound ? "notfound" : ""}
        onChange={(e) => { setQ(e.target.value); setNotFound(false); }}
        onKeyDown={(e) => {
          if (e.key === "Enter") { e.preventDefault(); go(e.shiftKey); }
        }} />
      <label className="chk"><input type="checkbox" checked={cs} onChange={(e) => setCs(e.target.checked)} />大小寫</label>
      <button className="btn sm" onClick={() => go(true)} title="上一個 (Shift+Enter)">↑</button>
      <button className="btn sm" onClick={() => go(false)} title="下一個 (Enter)">↓</button>
      {notFound && <span className="dim">找不到</span>}
      <button className="btn sm ghost" onClick={onClose} title="關閉 (Esc)">✕</button>
    </div>
  );
}
