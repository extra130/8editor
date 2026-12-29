// 全域狀態：設定、資料夾分類、分頁
import { create } from "zustand";
import type { Eol } from "./lib/api";
import type { ViewKind } from "./lib/fileTypes";

export interface FolderCategory {
  id: string;
  name: string; // 顯示名稱，可自行修改
  path: string; // 實際綁定的資料夾
  expanded: string[]; // 已展開的子資料夾路徑
  color?: string; // 分類顏色（#rrggbb），未設定時用預設樣式
  aiMode?: AiMode; // AI 知識庫送資料的方式，未設定時為自動
}

/** auto：資料不多就整個送，太多改先搜尋；search：先搜尋再送；full：整個送 */
export type AiMode = "auto" | "search" | "full";

export interface Settings {
  theme: "dark" | "light";
  fontSize: number;
  showHidden: boolean; // 是否顯示 .git、node_modules
  newFileBom: boolean; // 新檔案 UTF-8 是否加 BOM
  newFileEol: Eol;
  wordWrap: boolean;
  aiApiKey: string; // DeepSeek API 金鑰（明碼存在設定檔）
  aiModel: string; // 空字串 = 自動選最新版 flash
}

export interface AppConfig {
  folders: FolderCategory[];
  recent: string[];
  settings: Settings;
  sidebarWidth: number;
  emojiRecent: string[]; // 最近使用的 emoji（新的在前）
}

export const DEFAULT_SETTINGS: Settings = {
  theme: "dark",
  fontSize: 14,
  showHidden: false,
  newFileBom: false,
  newFileEol: "CRLF",
  wordWrap: false,
  aiApiKey: "",
  aiModel: "",
};

export type MdMode = "edit" | "split" | "preview";

export interface Tab {
  id: string;
  path: string | null; // null = 尚未存檔的新檔案
  title: string;
  kind: ViewKind;
  // 以下為文字檔才有
  encoding: string;
  bom: boolean;
  eol: Eol;
  mixedEol: boolean;
  lossy: boolean;
  dirty: boolean;
  mtime: number;
  mdMode: MdMode;
  csvTable: boolean;
  external: null | "changed" | "deleted";
  /** 二進位檔的提示原因 */
  note?: string;
  /** 使用者改了存檔編碼或換行，尚未存檔 */
  encodingPending?: boolean;
  /** 檢視器重新讀檔用 */
  reloadKey?: number;
  /** 外部修改時選了「保留我的版本」 */
  keptMine?: boolean;
}

interface State {
  config: AppConfig;
  loaded: boolean;
  tabs: Tab[];
  activeId: string | null;
  searchOpen: boolean;
  settingsOpen: boolean;
  setConfig: (fn: (c: AppConfig) => AppConfig) => void;
  setSettings: (patch: Partial<Settings>) => void;
  addTab: (tab: Tab) => void;
  updateTab: (id: string, patch: Partial<Tab>) => void;
  removeTab: (id: string) => void;
  setActive: (id: string | null) => void;
  moveTab: (from: number, to: number) => void;
  setSearchOpen: (v: boolean) => void;
  setSettingsOpen: (v: boolean) => void;
}

export const useStore = create<State>((set) => ({
  config: { folders: [], recent: [], settings: DEFAULT_SETTINGS, sidebarWidth: 280, emojiRecent: [] },
  loaded: false,
  tabs: [],
  activeId: null,
  searchOpen: false,
  settingsOpen: false,
  setConfig: (fn) => set((s) => ({ config: fn(s.config) })),
  setSettings: (patch) =>
    set((s) => ({ config: { ...s.config, settings: { ...s.config.settings, ...patch } } })),
  addTab: (tab) => set((s) => ({ tabs: [...s.tabs, tab], activeId: tab.id })),
  updateTab: (id, patch) =>
    set((s) => ({ tabs: s.tabs.map((t) => (t.id === id ? { ...t, ...patch } : t)) })),
  removeTab: (id) =>
    set((s) => {
      const idx = s.tabs.findIndex((t) => t.id === id);
      const tabs = s.tabs.filter((t) => t.id !== id);
      let activeId = s.activeId;
      if (activeId === id) activeId = tabs[Math.min(idx, tabs.length - 1)]?.id ?? null;
      return { tabs, activeId };
    }),
  setActive: (id) => set({ activeId: id }),
  moveTab: (from, to) =>
    set((s) => {
      const tabs = [...s.tabs];
      const [t] = tabs.splice(from, 1);
      tabs.splice(to, 0, t);
      return { tabs };
    }),
  setSearchOpen: (v) => set({ searchOpen: v }),
  setSettingsOpen: (v) => set({ settingsOpen: v }),
}));

export function newId(): string {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}
