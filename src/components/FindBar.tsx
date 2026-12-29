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
    // Excel／CSV 表格：瀏覽器的尋找不一定會把找到的格子捲進畫面，自己捲過去（會避開凍結的列、欄）
    if (ok && root?.classList.contains("sheet-table")) {
      const node = win.getSelection()?.anchorNode;
      const el = node && root.contains(node) ? (node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement) : null;
      const td = el?.closest("td");
      const sc = td?.closest<HTMLElement>(".viewer-scroll");
      if (td && sc) {
        const t = td.getBoundingClientRect();
        const s = sc.getBoundingClientRect();
        const vTop = s.top + sc.clientTop;
        const vLeft = s.left + sc.clientLeft;
        const bottom = vTop + sc.clientHeight;
        const right = vLeft + sc.clientWidth;
        // 格子目前是否已經固定在上方或左邊（凍結區在表格後段、還沒捲到時，格子仍在原位，不算固定）
        const stuck = (pos: number, edge: number, offset: string) => pos - edge <= (parseFloat(offset) || 0) + 1;
        // 可見範圍扣掉目前真的固定在邊上的列、欄（Excel 檢視記有凍結大小；沒記錄時扣掉固定的第一列，例如 CSV）
        let top = vTop;
        let left = vLeft;
        if (sc.dataset.frzTop === undefined) top += root.querySelector("tr")?.offsetHeight ?? 0;
        else {
          const fh = Number(sc.dataset.frzTop) || 0;
          const fw = Number(sc.dataset.frzLeft) || 0;
          // 被篩選藏起來的列不算（篩選後凍結窗格要稍後才重算，這段時間藏起來的列還帶著凍結記號）
          const hidden = (c: HTMLTableCellElement) => (c.parentElement as HTMLElement).style.display === "none";
          // 上緣：固定的列每列量一格就好
          const seen = new Set<Element>();
          for (const c of Array.from(root.querySelectorAll<HTMLTableCellElement>("td.frz-top"))) {
            const tr = c.parentElement as HTMLElement;
            if (seen.has(tr) || hidden(c)) continue;
            seen.add(tr);
            if (stuck(c.getBoundingClientRect().top, vTop, c.style.top))
              top = Math.max(top, vTop + Math.min((parseFloat(c.style.top) || 0) + tr.offsetHeight, fh));
          }
          // 左緣：凍結的欄每列位置都一樣，只量第一個看得到的列裡的凍結欄格子
          const first = Array.from(root.querySelectorAll<HTMLTableCellElement>("td.frz-left")).find((c) => !hidden(c));
          for (const c of first ? Array.from(first.parentElement!.querySelectorAll<HTMLTableCellElement>(":scope > td.frz-left")) : []) {
            if (stuck(c.getBoundingClientRect().left, vLeft, c.style.left))
              left = Math.max(left, vLeft + Math.min((parseFloat(c.style.left) || 0) + c.offsetWidth, fw));
          }
        }
        // 已經固定的格子一直看得到，那個方向不捲，否則畫面會跳走
        const fixedTop = (td.classList.contains("frz-top") || (td.parentElement as HTMLTableRowElement | null)?.rowIndex === 0)
          && stuck(t.top, vTop, td.style.top);
        const fixedLeft = td.classList.contains("frz-left") && stuck(t.left, vLeft, td.style.left);
        if (!fixedTop) {
          if (t.top < top) sc.scrollTop += t.top - top;
          else if (t.bottom > bottom) sc.scrollTop += Math.min(t.bottom - bottom, t.top - top);
        }
        // 凍結欄被拉窄時，找到的格子可能在凍結欄看不到的部分：請 Excel 檢視捲動凍結欄本身
        if (fixedLeft && sc.dataset.frzLeft !== undefined) {
          const paneRight = vLeft + (Number(sc.dataset.frzLeft) || 0);
          const d = t.left < vLeft ? t.left - vLeft : t.right > paneRight ? Math.min(t.right - paneRight, t.left - vLeft) : 0;
          if (d) sc.dispatchEvent(new CustomEvent("frz-pane-scroll", { detail: d }));
        }
        if (!fixedLeft) {
          if (t.left < left) sc.scrollLeft += t.left - left;
          else if (t.right > right) sc.scrollLeft += Math.min(t.right - right, t.left - left);
        }
      }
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
