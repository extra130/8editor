// 右鍵選單
import { useEffect, useRef } from "react";
import { create } from "zustand";

export interface MenuItem {
  label?: string;
  hint?: string;
  danger?: boolean;
  disabled?: boolean;
  separator?: boolean;
  onClick?: () => void;
}

const useMenu = create<{ x: number; y: number; items: MenuItem[] | null }>(() => ({ x: 0, y: 0, items: null }));

export function openContextMenu(e: { clientX: number; clientY: number; preventDefault?: () => void }, items: MenuItem[]) {
  e.preventDefault?.();
  useMenu.setState({ x: e.clientX, y: e.clientY, items });
}

export function closeContextMenu() {
  useMenu.setState({ items: null });
}

export function ContextMenuHost() {
  const { x, y, items } = useMenu();
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!items) return;
    const close = (e: Event) => {
      if (ref.current && e.target instanceof Node && ref.current.contains(e.target)) return;
      closeContextMenu();
    };
    const key = (e: KeyboardEvent) => e.key === "Escape" && closeContextMenu();
    window.addEventListener("mousedown", close, true);
    window.addEventListener("blur", closeContextMenu);
    window.addEventListener("keydown", key, true);
    return () => {
      window.removeEventListener("mousedown", close, true);
      window.removeEventListener("blur", closeContextMenu);
      window.removeEventListener("keydown", key, true);
    };
  }, [items]);

  // 超出視窗時往內推
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    if (r.right > window.innerWidth) el.style.left = Math.max(4, window.innerWidth - r.width - 4) + "px";
    if (r.bottom > window.innerHeight) el.style.top = Math.max(4, window.innerHeight - r.height - 4) + "px";
  }, [items, x, y]);

  if (!items) return null;
  return (
    <div ref={ref} className="ctx-menu" style={{ left: x, top: y }}>
      {items.map((it, i) =>
        it.separator ? <div key={i} className="ctx-sep" /> : (
          <button key={i} className={"ctx-item" + (it.danger ? " danger" : "")} disabled={it.disabled}
            onClick={() => { closeContextMenu(); it.onClick?.(); }}>
            <span>{it.label}</span>
            {it.hint && <span className="ctx-hint">{it.hint}</span>}
          </button>
        ),
      )}
    </div>
  );
}
