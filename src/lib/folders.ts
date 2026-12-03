// 左側資料夾分類：開啟、移除、清單快取、監看
import { create } from "zustand";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { api, type DirEntry } from "./api";
import { basename, dirname, isInside, norm } from "./path";
import { useStore, newId, type FolderCategory } from "../store";
import { toast } from "../components/Dialogs";

interface TreeState {
  children: Record<string, DirEntry[]>; // key = norm(資料夾路徑)
  errors: Record<string, string>;
}

export const useTree = create<TreeState>(() => ({ children: {}, errors: {} }));

const loading = new Set<string>();

export async function loadDir(path: string, force = false) {
  const key = norm(path);
  if (loading.has(key)) return;
  if (!force && useTree.getState().children[key]) return;
  loading.add(key);
  try {
    const list = await api.listDir(path, useStore.getState().config.settings.showHidden);
    useTree.setState((s) => {
      const errors = { ...s.errors };
      delete errors[key];
      return { children: { ...s.children, [key]: list }, errors };
    });
  } catch (e) {
    const msg = (e as { message?: string })?.message ?? String(e);
    useTree.setState((s) => ({ errors: { ...s.errors, [key]: msg } }));
  } finally {
    loading.delete(key);
  }
}

/** 重新整理所有已載入的資料夾（例如切換顯示隱藏資料夾） */
export function reloadAllLoaded() {
  const keys = Object.keys(useTree.getState().children);
  useTree.setState({ children: {} });
  const st = useStore.getState();
  for (const f of st.config.folders) {
    for (const p of [f.path, ...f.expanded]) if (keys.includes(norm(p))) void loadDir(p, true);
  }
}

// 監看事件先累積一下再處理，避免大量變動時一直重讀
let pending = new Set<string>();
let timer: number | undefined;
export function onFsChange(paths: string[], onFiles: (paths: string[]) => void) {
  for (const p of paths) pending.add(p);
  clearTimeout(timer);
  timer = window.setTimeout(() => {
    const list = [...pending];
    pending = new Set();
    const loaded = useTree.getState().children;
    const dirs = new Set<string>();
    for (const p of list) {
      const parent = dirname(p);
      if (loaded[norm(parent)]) dirs.add(parent);
      if (loaded[norm(p)]) dirs.add(p);
    }
    for (const d of dirs) void loadDir(d, true);
    onFiles(list);
  }, 300);
}

export async function addFolder(path?: string) {
  let p: string | null | undefined = path;
  if (!p) {
    const r = await openDialog({ directory: true, multiple: false, title: "選擇要加入左側的資料夾" });
    p = typeof r === "string" ? r : null;
  }
  if (!p) return;
  const st = useStore.getState();
  const exists = st.config.folders.find((f) => norm(f.path) === norm(p!));
  if (exists) {
    toast(`「${exists.name}」已經在左側清單中`);
    return;
  }
  const cat: FolderCategory = { id: newId(), name: basename(p) || p, path: p, expanded: [p] };
  st.setConfig((c) => ({ ...c, folders: [...c.folders, cat] }));
  void api.watch(p).catch(() => toast("無法監看這個資料夾，檔案變動需手動重新整理", "error"));
  void loadDir(p);
}

export function removeFolder(id: string) {
  const st = useStore.getState();
  const f = st.config.folders.find((x) => x.id === id);
  if (!f) return;
  st.setConfig((c) => ({ ...c, folders: c.folders.filter((x) => x.id !== id) }));
  void api.unwatch(f.path).catch(() => {});
}

export function renameFolderCategory(id: string, name: string) {
  useStore.getState().setConfig((c) => ({
    ...c,
    folders: c.folders.map((f) => (f.id === id ? { ...f, name } : f)),
  }));
}

export function setFolderColor(id: string, color: string | undefined) {
  useStore.getState().setConfig((c) => ({
    ...c,
    folders: c.folders.map((f) => (f.id === id ? { ...f, color } : f)),
  }));
}

export function moveFolder(from: number, to: number) {
  useStore.getState().setConfig((c) => {
    const folders = [...c.folders];
    const [f] = folders.splice(from, 1);
    folders.splice(to, 0, f);
    return { ...c, folders };
  });
}

export function toggleExpanded(catId: string, dirPath: string) {
  useStore.getState().setConfig((c) => ({
    ...c,
    folders: c.folders.map((f) => {
      if (f.id !== catId) return f;
      const n = norm(dirPath);
      const has = f.expanded.some((e) => norm(e) === n);
      return { ...f, expanded: has ? f.expanded.filter((e) => norm(e) !== n) : [...f.expanded, dirPath] };
    }),
  }));
}

export function expandTo(catId: string, dirPath: string) {
  useStore.getState().setConfig((c) => ({
    ...c,
    folders: c.folders.map((f) => {
      if (f.id !== catId) return f;
      const n = norm(dirPath);
      if (f.expanded.some((e) => norm(e) === n)) return f;
      return { ...f, expanded: [...f.expanded, dirPath] };
    }),
  }));
}

/** 改名或移動後，把展開紀錄裡的舊路徑換成新路徑 */
export function renameExpanded(from: string, to: string) {
  useStore.getState().setConfig((c) => ({
    ...c,
    folders: c.folders.map((f) => ({
      ...f,
      expanded: f.expanded.map((e) => (isInside(e, from) ? to + e.slice(from.length) : e)),
    })),
  }));
}

/** 啟動時開始監看所有分類 */
export function watchAll() {
  for (const f of useStore.getState().config.folders) {
    void api.watch(f.path).catch(() => {});
    void loadDir(f.path);
  }
}
