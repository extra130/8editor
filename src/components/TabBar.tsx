// 上方分頁列：未存檔標「●」、可拖曳排序、中鍵關閉
import { useState } from "react";
import { useStore } from "../store";
import { closeTab, closeOthers, closeAll } from "../lib/docs";
import { iconOf } from "../lib/fileTypes";
import { api } from "../lib/api";
import { openContextMenu } from "./ContextMenu";
import { toast } from "./Dialogs";

export function TabBar() {
  const tabs = useStore((s) => s.tabs);
  const activeId = useStore((s) => s.activeId);
  const setActive = useStore((s) => s.setActive);
  const moveTab = useStore((s) => s.moveTab);
  const [drag, setDrag] = useState<number | null>(null);

  if (tabs.length === 0) return <div className="tabbar empty" />;
  return (
    <div className="tabbar" onWheel={(e) => { e.currentTarget.scrollLeft += e.deltaY; }}>
      {tabs.map((t, i) => {
        const icon = iconOf(t.title, false);
        return (
          <div key={t.id} className={"tab" + (t.id === activeId ? " active" : "") + (t.dirty ? " dirty" : "")}
            title={t.path ?? "尚未存檔"} draggable
            onDragStart={() => setDrag(i)}
            onDragOver={(e) => { if (drag !== null) e.preventDefault(); }}
            onDrop={() => { if (drag !== null && drag !== i) moveTab(drag, i); setDrag(null); }}
            onDragEnd={() => setDrag(null)}
            onMouseDown={(e) => { if (e.button === 1) { e.preventDefault(); void closeTab(t.id); } }}
            onClick={() => setActive(t.id)}
            onContextMenu={(e) => openContextMenu(e, [
              { label: "關閉", hint: "Ctrl+W", onClick: () => closeTab(t.id) },
              { label: "關閉其他分頁", onClick: () => closeOthers(t.id) },
              { label: "全部關閉", onClick: () => closeAll() },
              { separator: true },
              { label: "複製路徑", disabled: !t.path, onClick: () => t.path && navigator.clipboard.writeText(t.path).then(() => toast("已複製路徑")) },
              { label: "在檔案總管中顯示", disabled: !t.path, onClick: () => t.path && api.reveal(t.path) },
            ])}>
            <span className={"file-ic " + icon.cls}>{icon.glyph}</span>
            <span className="tab-title">{t.title}</span>
            <button className="tab-close" title="關閉"
              onClick={(e) => { e.stopPropagation(); void closeTab(t.id); }}>
              <span className="dot">●</span><span className="x">✕</span>
            </button>
          </div>
        );
      })}
    </div>
  );
}
