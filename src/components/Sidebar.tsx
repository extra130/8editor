// 左側欄：使用者開啟的資料夾（分類）與底下所有子資料夾、檔案
import { useEffect, useState } from "react";
import { useStore, type FolderCategory } from "../store";
import { useTree, loadDir, addFolder, removeFolder, renameFolderCategory, setFolderColor, moveFolder, toggleExpanded, expandTo, renameExpanded } from "../lib/folders";
import { api, asAppError, type DirEntry } from "../lib/api";
import { iconOf } from "../lib/fileTypes";
import { norm, join, dirname, basename, isInside } from "../lib/path";
import { openPath, pathRenamed, closeTab } from "../lib/docs";
import { openContextMenu, type MenuItem } from "./ContextMenu";
import { AI_OPEN_EVENT } from "../lib/ai";
import { promptDialog, confirmDialog, alertDialog, toast, showDialog } from "./Dialogs";

/** 分類顏色的預設選項（暗色、亮色主題下都看得清楚的中等亮度） */
const CAT_COLORS = ["#e5534b", "#e8873a", "#d4b13f", "#57ab5a", "#39a7a0", "#4aa3ff", "#8d7cf0", "#d36fb5", "#9a9a9a"];

export function Sidebar({ onSearchIn }: { onSearchIn: (folder: string) => void }) {
  const folders = useStore((s) => s.config.folders);
  const [dragIdx, setDragIdx] = useState<number | null>(null);

  return (
    <div className="e8-side">
      <div className="sidebar-head">
        <span>資料夾</span>
        <button className="icon-btn" title="開啟資料夾" onClick={() => addFolder()}>＋</button>
      </div>
      <div className="sidebar-body">
        {folders.length === 0 && (
          <div className="sidebar-empty">
            <p>還沒有開啟資料夾</p>
            <button className="btn primary" onClick={() => addFolder()}>開啟資料夾</button>
            <p className="dim small">也可以把資料夾拖曳到視窗裡</p>
          </div>
        )}
        {folders.map((f, i) => (
          <div key={f.id}
            className={"cat" + (dragIdx !== null && dragIdx !== i ? " drop-target" : "")}
            onDragOver={(e) => { if (dragIdx !== null) e.preventDefault(); }}
            onDrop={(e) => {
              if (dragIdx === null) return;
              e.preventDefault();
              moveFolder(dragIdx, i);
              setDragIdx(null);
            }}>
            <CategoryView cat={f} onDragStart={() => setDragIdx(i)} onDragEnd={() => setDragIdx(null)} onSearchIn={onSearchIn} />
          </div>
        ))}
      </div>
    </div>
  );
}

function CategoryView({ cat, onDragStart, onDragEnd, onSearchIn }: {
  cat: FolderCategory; onDragStart: () => void; onDragEnd: () => void; onSearchIn: (folder: string) => void;
}) {
  const open = cat.expanded.some((e) => norm(e) === norm(cat.path));
  const error = useTree((s) => s.errors[norm(cat.path)]);

  useEffect(() => {
    if (open) void loadDir(cat.path);
  }, [open, cat.path]);

  const menu: MenuItem[] = [
    { label: "重新命名分類", onClick: async () => {
      const name = await promptDialog("重新命名分類", "只改左側顯示的名稱，不會改實際的資料夾名稱。", cat.name);
      if (name) renameFolderCategory(cat.id, name);
    } },
    { label: "設定顏色…", onClick: async () => {
      const r = await showDialog({
        title: "分類顏色",
        message: `「${cat.name}」在左側顯示的顏色。`,
        color: { options: CAT_COLORS, value: cat.color ?? "" },
        buttons: [
          { label: "取消", value: "cancel" },
          { label: "清除顏色", value: "clear" },
          { label: "確定", value: "ok", primary: true },
        ],
      });
      if (r.value === "clear") setFolderColor(cat.id, undefined);
      else if (r.value === "ok" && r.color) setFolderColor(cat.id, r.color);
    } },
    { label: "重新整理", onClick: () => reloadTree(cat) },
    { separator: true },
    ...createItems(cat.id, cat.path),
    { separator: true },
    { label: "在此資料夾中搜尋", hint: "Ctrl+Shift+F", onClick: () => onSearchIn(cat.path) },
    { label: "詢問這個知識庫", onClick: () => window.dispatchEvent(new CustomEvent(AI_OPEN_EVENT, { detail: cat.id })) },
    { label: "在檔案總管中顯示", onClick: () => api.reveal(cat.path) },
    { label: "複製路徑", onClick: () => copyText(cat.path) },
    { separator: true },
    { label: "從左側移除", danger: true, onClick: async () => {
      if (await confirmDialog("從左側移除", `只從左側清單移除「${cat.name}」，不會刪除任何檔案。`, "移除")) removeFolder(cat.id);
    } },
  ];

  return (
    <>
      <div className={"cat-head" + (cat.color ? " colored" : "")} draggable onDragStart={onDragStart} onDragEnd={onDragEnd}
        style={cat.color ? ({ "--cat-color": cat.color } as React.CSSProperties) : undefined}
        onClick={() => toggleExpanded(cat.id, cat.path)}
        onContextMenu={(e) => openContextMenu(e, menu)} title={cat.path}>
        <span className={"twisty" + (open ? " open" : "")}>▸</span>
        <span className="cat-name">{cat.name}</span>
        <button className="icon-btn cat-more" onClick={(e) => { e.stopPropagation(); openContextMenu(e, menu); }}>⋯</button>
      </div>
      {open && (error
        ? <div className="tree-error" title={cat.path}>無法讀取：{error}</div>
        : <DirChildren cat={cat} dir={cat.path} depth={1} />)}
    </>
  );
}

function reloadTree(cat: FolderCategory) {
  const loaded = useTree.getState().children;
  for (const p of [cat.path, ...cat.expanded]) if (loaded[norm(p)] || norm(p) === norm(cat.path)) void loadDir(p, true);
}

function DirChildren({ cat, dir, depth }: { cat: FolderCategory; dir: string; depth: number }) {
  const list = useTree((s) => s.children[norm(dir)]);
  if (!list) return <div className="tree-loading" style={{ paddingLeft: depth * 14 + 8 }}>讀取中…</div>;
  if (list.length === 0) return <div className="tree-empty" style={{ paddingLeft: depth * 14 + 22 }}>（空的）</div>;
  return <>{list.map((e) => <TreeNode key={e.path} cat={cat} entry={e} depth={depth} />)}</>;
}

function TreeNode({ cat, entry, depth }: { cat: FolderCategory; entry: DirEntry; depth: number }) {
  const open = entry.isDir && cat.expanded.some((e) => norm(e) === norm(entry.path));
  const activePath = useStore((s) => s.tabs.find((t) => t.id === s.activeId)?.path ?? null);
  const isActive = !!activePath && norm(activePath) === norm(entry.path);
  const icon = iconOf(entry.name, entry.isDir);
  const error = useTree((s) => (entry.isDir ? s.errors[norm(entry.path)] : undefined));

  useEffect(() => {
    if (open) void loadDir(entry.path);
  }, [open, entry.path]);

  const menu: MenuItem[] = entry.isDir
    ? [
        ...createItems(cat.id, entry.path),
        { separator: true },
        { label: "重新命名", hint: "F2", onClick: () => renameEntry(entry) },
        { label: "刪除（移到資源回收筒）", danger: true, onClick: () => deleteEntry(entry) },
        { separator: true },
        { label: "在檔案總管中顯示", onClick: () => api.reveal(entry.path) },
        { label: "複製路徑", onClick: () => copyText(entry.path) },
      ]
    : [
        { label: "開啟", onClick: () => openPath(entry.path) },
        { label: "用系統預設程式開啟", onClick: () => api.openDefault(entry.path) },
        { separator: true },
        { label: "重新命名", hint: "F2", onClick: () => renameEntry(entry) },
        { label: "刪除（移到資源回收筒）", danger: true, onClick: () => deleteEntry(entry) },
        { separator: true },
        { label: "在檔案總管中顯示", onClick: () => api.reveal(entry.path) },
        { label: "複製路徑", onClick: () => copyText(entry.path) },
      ];

  return (
    <>
      <div className={"tree-row" + (isActive ? " active" : "")} style={{ paddingLeft: depth * 14 + 8 }}
        title={entry.path} tabIndex={0}
        onClick={() => (entry.isDir ? toggleExpanded(cat.id, entry.path) : void openPath(entry.path))}
        onKeyDown={(e) => {
          if (e.key === "F2") { e.preventDefault(); void renameEntry(entry); }
          if (e.key === "Delete") { e.preventDefault(); void deleteEntry(entry); }
          if (e.key === "Enter") { e.preventDefault(); entry.isDir ? toggleExpanded(cat.id, entry.path) : void openPath(entry.path); }
        }}
        onContextMenu={(e) => openContextMenu(e, menu)}>
        {entry.isDir
          ? <span className={"twisty" + (open ? " open" : "")}>▸</span>
          : <span className={"file-ic " + icon.cls}>{icon.glyph}</span>}
        <span className="tree-name">{entry.name}</span>
      </div>
      {open && (error
        ? <div className="tree-error" style={{ paddingLeft: (depth + 1) * 14 + 8 }}>無法讀取：{error}</div>
        : <DirChildren cat={cat} dir={entry.path} depth={depth + 1} />)}
    </>
  );
}

function createItems(catId: string, dir: string): MenuItem[] {
  return [
    { label: "新增檔案", onClick: async () => {
      const name = await promptDialog("新增檔案", `在「${basename(dir)}」裡新增檔案：`, "新文件.md", true);
      if (!name) return;
      if (!validName(name)) return;
      const p = join(dir, name);
      try {
        await api.createFile(p);
        expandTo(catId, dir);
        await loadDir(dir, true);
        await openPath(p);
      } catch (e) {
        await alertDialog("新增檔案失敗", asAppError(e).message, p);
      }
    } },
    { label: "新增資料夾", onClick: async () => {
      const name = await promptDialog("新增資料夾", `在「${basename(dir)}」裡新增資料夾：`, "新資料夾");
      if (!name) return;
      if (!validName(name)) return;
      const p = join(dir, name);
      try {
        await api.createDir(p);
        expandTo(catId, dir);
        await loadDir(dir, true);
      } catch (e) {
        await alertDialog("新增資料夾失敗", asAppError(e).message, p);
      }
    } },
  ];
}

function validName(name: string): boolean {
  if (/[\\/:*?"<>|]/.test(name) || /^\.+$/.test(name)) {
    void alertDialog("名稱不正確", '名稱不能包含 \\ / : * ? " < > | 這些字元。');
    return false;
  }
  return true;
}

async function renameEntry(entry: DirEntry) {
  const name = await promptDialog("重新命名", `把「${entry.name}」改名為：`, entry.name, !entry.isDir);
  if (!name || name === entry.name) return;
  if (!validName(name)) return;
  // 已開啟的分頁會跟著改成新路徑，未存檔的內容保留
  const to = join(dirname(entry.path), name);
  try {
    await api.rename(entry.path, to);
    pathRenamed(entry.path, to);
    if (entry.isDir) renameExpanded(entry.path, to);
    await loadDir(dirname(entry.path), true);
  } catch (e) {
    await alertDialog("重新命名失敗", asAppError(e).message);
  }
}

async function deleteEntry(entry: DirEntry) {
  const ok = await confirmDialog(
    "刪除",
    `確定要把「${entry.name}」${entry.isDir ? "（含裡面所有檔案）" : ""}移到資源回收筒嗎？`,
    "刪除",
    true,
  );
  if (!ok) return;
  // 先關掉相關分頁（有未存檔會詢問）
  for (const t of [...useStore.getState().tabs]) {
    if (t.path && isInside(t.path, entry.path)) if (!(await closeTab(t.id))) return;
  }
  try {
    await api.trash(entry.path);
    await loadDir(dirname(entry.path), true);
    toast(`已移到資源回收筒：${entry.name}`);
  } catch (e) {
    await alertDialog("刪除失敗", asAppError(e).message);
  }
}

function copyText(text: string) {
  void navigator.clipboard.writeText(text).then(() => toast("已複製路徑"));
}
