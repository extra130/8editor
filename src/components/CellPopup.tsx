// 表格（Excel 檢視、CSV 表格模式）裡太長而顯示成「…」的儲存格：點一下跳出全文
import { useEffect, useState } from "react";

/** 儲存格的文字是不是被截斷、結尾顯示成「…」 */
function isCut(td: HTMLTableCellElement): boolean {
  if (!td.textContent || td.classList.contains("bool-cell")) return false;
  if (td.scrollWidth > td.clientWidth) return true;
  // 只超出一點點時，超出的部分落在右側留白裡，上面量不出來，改量文字本身
  const range = document.createRange();
  range.selectNodeContents(td);
  const cs = getComputedStyle(td);
  return range.getBoundingClientRect().width > td.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) + 0.5;
}

interface Popup {
  td: HTMLTableCellElement;
  text: string;
  style: React.CSSProperties;
}

function open(td: HTMLTableCellElement): Popup {
  const r = td.getBoundingClientRect();
  const view = (td.closest(".viewer-scroll") ?? document.documentElement).getBoundingClientRect();
  const width = Math.min(560, window.innerWidth - 24);
  const left = Math.max(8, Math.min(Math.max(r.left, view.left), window.innerWidth - width - 16));
  const below = window.innerHeight - r.bottom - 12;
  const above = r.top - 12;
  // 顯示在儲存格下方；下方太窄而上方較寬時改放上方
  const up = below < 200 && above > below;
  return {
    td,
    // innerText 會保留儲存格裡的換行
    text: td.innerText,
    style: { left, maxWidth: width, maxHeight: Math.min(up ? above : below, 480), ...(up ? { bottom: window.innerHeight - r.top + 2 } : { top: r.bottom + 2 }) },
  };
}

export function CellPopup({ root }: { root: React.RefObject<HTMLElement | null> }) {
  const [popup, setPopup] = useState<Popup | null>(null);

  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const cellOf = (e: Event) => (e.target as Element).closest<HTMLTableCellElement>("td");
    // 用滑鼠拖曳選取文字時不跳出：比較按下與放開的位置
    let down = { x: 0, y: 0 };
    const onDown = (e: PointerEvent) => {
      down = { x: e.clientX, y: e.clientY };
    };
    const onClick = (e: MouseEvent) => {
      const td = cellOf(e);
      if (!td || !isCut(td)) return;
      if (Math.abs(e.clientX - down.x) > 4 || Math.abs(e.clientY - down.y) > 4) return;
      setPopup((p) => (p?.td === td ? p : open(td)));
    };
    // 可以點開的儲存格，滑鼠移上去時游標變成手指
    const onOver = (e: MouseEvent) => {
      const td = cellOf(e);
      if (td) td.style.cursor = isCut(td) ? "pointer" : "";
    };
    el.addEventListener("pointerdown", onDown);
    el.addEventListener("click", onClick);
    el.addEventListener("mouseover", onOver);
    return () => {
      el.removeEventListener("pointerdown", onDown);
      el.removeEventListener("click", onClick);
      el.removeEventListener("mouseover", onOver);
    };
  }, [root]);

  // 點其他地方、按 Esc、捲動表格或改變視窗大小時關閉
  useEffect(() => {
    if (!popup) return;
    const close = () => setPopup(null);
    const onDown = (e: PointerEvent) => {
      const t = e.target as Element;
      if (!t.closest(".cell-popup") && !popup.td.contains(t)) close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      close();
    };
    const sc = popup.td.closest(".viewer-scroll");
    window.addEventListener("pointerdown", onDown, true);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("resize", close);
    sc?.addEventListener("scroll", close);
    return () => {
      window.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("resize", close);
      sc?.removeEventListener("scroll", close);
    };
  }, [popup]);

  return popup && <div className="cell-popup" style={popup.style}>{popup.text}</div>;
}
