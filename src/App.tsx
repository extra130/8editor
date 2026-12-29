import { useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { useStore, DEFAULT_SETTINGS, type AppConfig, type Tab } from "./store";
import { api } from "./lib/api";
import {
  newFile, openFileDialog, openPath, saveTab, saveTabAs, saveAll, closeTab, confirmQuit,
  checkExternalChanges, reloadFromDisk, keepMine, offerRecovery, startRecoveryTimer, setWrapAll,
} from "./lib/docs";
import { addFolder, watchAll, onFsChange, reloadAllLoaded } from "./lib/folders";
import { setMermaidTheme } from "./lib/markdown";
import { isMarkdown, isCsv, isJson } from "./lib/fileTypes";
import { extname, basename, isInside } from "./lib/path";
import { useDocText } from "./lib/useDocText";
import { formatJson } from "./lib/convert";
import { Sidebar } from "./components/Sidebar";
import { SearchPanel } from "./components/SearchPanel";
import { TabBar } from "./components/TabBar";
import { StatusBar } from "./components/StatusBar";
import { MenuBar } from "./components/MenuBar";
import { EditorPane } from "./components/EditorPane";
import { MarkdownPreview } from "./components/MarkdownPreview";
import { PdfView } from "./components/viewers/PdfView";
import { DocxView, ImageView, XlsxView, CsvTable, BinaryView } from "./components/viewers/OtherViews";
import { DialogHost } from "./components/Dialogs";
import { ContextMenuHost } from "./components/ContextMenu";
import { SettingsDialog } from "./components/SettingsDialog";
import { FIND_EVENT } from "./components/FindBar";
import { EmojiPanel, EmojiPopupHost, EMOJI_POPUP_EVENT } from "./components/EmojiPicker";
import { AiPanel } from "./components/AiPanel";
import { AI_OPEN_EVENT } from "./lib/ai";

export default function App() {
  const loaded = useStore((s) => s.loaded);
  const settings = useStore((s) => s.config.settings);
  const sidebarWidth = useStore((s) => s.config.sidebarWidth);
  const tabs = useStore((s) => s.tabs);
  const activeId = useStore((s) => s.activeId);
  const active = tabs.find((t) => t.id === activeId);
  const [panel, setPanel] = useState<"files" | "search" | "emoji" | "ai" | "none">("files");
  // AI 面板第一次開啟後保留（切到其他面板時回答不中斷）
  const [aiMounted, setAiMounted] = useState(false);
  const [aiRequest, setAiRequest] = useState<{ catId: string; n: number; keepConv?: boolean } | null>(null);
  // AI 面板最後選的分類（下拉選單或右鍵）；關掉面板再打開時沿用
  const aiLastCat = useRef<string | null>(null);
  const openAi = () => {
    // 目前開的檔案在某個分類資料夾裡，就切到那個分類；分類資料夾有包含關係時，選最貼近檔案的那個
    const st = useStore.getState();
    const file = st.tabs.find((t) => t.id === st.activeId)?.path;
    const hit = file
      ? st.config.folders.filter((f) => isInside(file, f.path)).sort((a, b) => b.path.length - a.path.length)[0]
      : undefined;
    const catId = hit?.id ?? aiLastCat.current;
    if (catId) setAiRequest((r) => ({ catId, n: (r?.n ?? 0) + 1, keepConv: true }));
    setAiMounted(true);
    setPanel("ai");
  };

  // 分類右鍵「詢問這個知識庫」
  useEffect(() => {
    const h = (e: Event) => {
      const catId = (e as CustomEvent<string>).detail;
      setAiRequest((r) => ({ catId, n: (r?.n ?? 0) + 1 }));
      setAiMounted(true);
      setPanel("ai");
    };
    window.addEventListener(AI_OPEN_EVENT, h);
    return () => window.removeEventListener(AI_OPEN_EVENT, h);
  }, []);
  const [searchScope, setSearchScope] = useState<string | null>(null);
  const [searchFocus, setSearchFocus] = useState(0);

  // ───── 啟動 ─────
  useEffect(() => {
    void startup();
  }, []);

  // 主題、字體
  useEffect(() => {
    document.documentElement.dataset.theme = settings.theme;
    document.documentElement.style.setProperty("--ed-font-size", settings.fontSize + "px");
    setMermaidTheme(settings.theme === "dark");
    // 視窗標題列跟著程式主題變色（Windows 預設是白色）
    void getCurrentWindow().setTheme(settings.theme).catch(() => {});
    // 視窗底色（拉大視窗時新露出的區域）也跟著主題，與 tauri.conf.json、啟動時的設定相同
    void getCurrentWindow()
      .setBackgroundColor(settings.theme === "dark" ? [0x16, 0x16, 0x16, 0xff] : [0xf3, 0xf3, 0xf3, 0xff])
      .catch(() => {});
  }, [settings.theme, settings.fontSize]);

  // 切換顯示隱藏資料夾後重讀清單
  const firstHidden = useRef(true);
  useEffect(() => {
    void api.setWatchShowHidden(settings.showHidden).catch(() => {});
    if (firstHidden.current) { firstHidden.current = false; return; }
    reloadAllLoaded();
  }, [settings.showHidden]);

  // 視窗標題
  useEffect(() => {
    const t = active ? `${active.dirty ? "● " : ""}${active.title} - 8editor` : "8editor";
    document.title = t;
    void getCurrentWindow().setTitle(t).catch(() => {});
  }, [active?.title, active?.dirty]);

  const openSearch = (scope?: string) => {
    setPanel("search");
    if (scope) setSearchScope(scope);
    setSearchFocus((n) => n + 1);
  };

  // ───── 全域快捷鍵 ─────
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const ctrl = e.ctrlKey || e.metaKey;
      const k = e.key.toLowerCase();
      const st = useStore.getState();
      const cur = st.tabs.find((t) => t.id === st.activeId);
      // 防止 WebView 重新整理頁面、列印
      if (e.key === "F5" || (ctrl && (k === "r" || k === "p" || k === "j" || k === "u"))) { e.preventDefault(); return; }
      if (!ctrl && !(e.altKey && k === "z")) return;
      let handled = true;
      if (ctrl && e.shiftKey && k === "s") void (cur && saveTabAs(cur.id));
      else if (ctrl && e.altKey && k === "s") void saveAll();
      else if (ctrl && k === "s") void (cur && saveTab(cur.id));
      else if (ctrl && e.shiftKey && k === "o") void addFolder();
      else if (ctrl && k === "o") void openFileDialog();
      else if (ctrl && k === "n") newFile();
      else if (ctrl && k === "w") void (cur && closeTab(cur.id));
      else if (ctrl && e.shiftKey && k === "f") openSearch();
      else if (ctrl && k === "f" && cur && cur.kind !== "text") window.dispatchEvent(new Event(FIND_EVENT));
      else if (ctrl && k === "f" && cur?.kind === "text" && (cur.mdMode === "preview" && isMarkdown(cur.path) || cur.csvTable && isCsv(cur.path))) window.dispatchEvent(new Event(FIND_EVENT));
      else if (ctrl && k === "tab") {
        const i = st.tabs.findIndex((t) => t.id === st.activeId);
        const n = st.tabs.length;
        if (n > 1) st.setActive(st.tabs[(i + (e.shiftKey ? n - 1 : 1)) % n].id);
      } else if (ctrl && (k === "=" || k === "+")) st.setSettings({ fontSize: Math.min(32, st.config.settings.fontSize + 1) });
      else if (ctrl && k === "-") st.setSettings({ fontSize: Math.max(9, st.config.settings.fontSize - 1) });
      else if (ctrl && k === "0") st.setSettings({ fontSize: 14 });
      else if (ctrl && k === ",") st.setSettingsOpen(true);
      else if (ctrl && k === ";") window.dispatchEvent(new Event(EMOJI_POPUP_EVENT));
      else if (ctrl && k === "b") setPanel((p) => (p === "none" ? "files" : "none"));
      else if (e.altKey && k === "z") {
        const w = !st.config.settings.wordWrap;
        st.setSettings({ wordWrap: w });
        setWrapAll(w);
      } else handled = false;
      if (handled) { e.preventDefault(); e.stopPropagation(); }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  // 編輯器以外的地方不顯示瀏覽器預設右鍵選單
  useEffect(() => {
    const h = (e: MouseEvent) => {
      const t = e.target as HTMLElement;
      if (t.closest(".cm-editor, input, textarea, .md-preview, .viewer-scroll")) return;
      e.preventDefault();
    };
    window.addEventListener("contextmenu", h);
    return () => window.removeEventListener("contextmenu", h);
  }, []);

  if (!loaded) return <div className="boot">8editor</div>;

  return (
    <div className="app">
      <div className="topbar">
        <MenuBar onToggleSearch={() => openSearch()} />
      </div>
      <div className="main">
        <div className="activitybar">
          <button className={"act" + (panel === "files" ? " on" : "")} title="資料夾 (Ctrl+B)"
            onClick={() => setPanel(panel === "files" ? "none" : "files")}>
            <svg viewBox="0 0 24 24"><path d="M3 6.5A1.5 1.5 0 0 1 4.5 5H9l2 2h8.5A1.5 1.5 0 0 1 21 8.5v9A1.5 1.5 0 0 1 19.5 19h-15A1.5 1.5 0 0 1 3 17.5z" /></svg>
          </button>
          <button className={"act" + (panel === "search" ? " on" : "")} title="在資料夾中搜尋 (Ctrl+Shift+F)"
            onClick={() => (panel === "search" ? setPanel("none") : openSearch())}>
            <svg viewBox="0 0 24 24"><circle cx="10.5" cy="10.5" r="6" /><path d="M15 15l5.5 5.5" /></svg>
          </button>
          <button className={"act" + (panel === "emoji" ? " on" : "")} title="Emoji（Ctrl+; 跳出小視窗）"
            onClick={() => setPanel(panel === "emoji" ? "none" : "emoji")}>
            <svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8.5" /><path d="M8.5 14.5a4.5 4.5 0 0 0 7 0" /><path d="M9.5 10h.01M14.5 10h.01" /></svg>
          </button>
          <button className={"act" + (panel === "ai" ? " on" : "")} title="AI 知識庫"
            onClick={() => (panel === "ai" ? setPanel("none") : openAi())}>
            <svg viewBox="0 0 24 24"><path d="M4 5.5A1.5 1.5 0 0 1 5.5 4h13A1.5 1.5 0 0 1 20 5.5v9a1.5 1.5 0 0 1-1.5 1.5H10l-4.5 4v-4h0A1.5 1.5 0 0 1 4 14.5z" /><path d="M12 7l1 2.2 2.2 1-2.2 1L12 13.4l-1-2.2-2.2-1 2.2-1z" /></svg>
          </button>
          <span className="spacer" />
          <button className="act" title="設定 (Ctrl+,)" onClick={() => useStore.getState().setSettingsOpen(true)}>
            <svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="3" /><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M4.9 19.1L7 17M17 7l2.1-2.1" /></svg>
          </button>
        </div>
        {/* 側欄關掉時只隱藏不拿掉：AI 面板要留著，回答到一半關掉也能收完回答並存檔，選的分類也不會被重設；
            資料夾、搜尋、Emoji 面板照舊在關掉時拿掉 */}
        {(panel !== "none" || aiMounted) && (
          <div className="side-wrap" style={{ width: sidebarWidth, display: panel === "none" ? "none" : undefined }}>
            {panel !== "none" && (
              <>
                <div style={{ display: panel === "files" ? "contents" : "none" }}><Sidebar onSearchIn={openSearch} /></div>
                <div style={{ display: panel === "search" ? "contents" : "none" }}><SearchPanel scopeHint={searchScope} focusKey={searchFocus} /></div>
                {panel === "emoji" && <EmojiPanel onClose={() => setPanel("none")} />}
              </>
            )}
            {aiMounted && (
              <div style={{ display: panel === "ai" ? "contents" : "none" }}>
                <AiPanel request={aiRequest} shown={panel === "ai"} onCatChange={(id) => (aiLastCat.current = id)} onClose={() => setPanel("none")} />
              </div>
            )}
          </div>
        )}
        {panel !== "none" && <Resizer />}
        <div className="workspace">
          <TabBar />
          <ContentArea active={active} tabs={tabs} />
        </div>
      </div>
      <StatusBar />
      <DialogHost />
      <ContextMenuHost />
      <SettingsDialog />
      <EmojiPopupHost />
    </div>
  );
}

function Resizer() {
  const onDown = (e: React.MouseEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = useStore.getState().config.sidebarWidth;
    const move = (ev: MouseEvent) => {
      const w = Math.min(600, Math.max(180, startW + ev.clientX - startX));
      useStore.getState().setConfig((c) => ({ ...c, sidebarWidth: w }));
    };
    const up = () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      document.body.classList.remove("e8-resizing");
    };
    document.body.classList.add("e8-resizing");
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  };
  return <div className="e8-resizer" onMouseDown={onDown} />;
}

// ───── 內容區 ─────

function ContentArea({ active, tabs }: { active: Tab | undefined; tabs: Tab[] }) {
  const isText = active?.kind === "text";
  const md = isText && isMarkdown(active!.path);
  const csv = isText && isCsv(active!.path);
  const json = isText && isJson(active!.path);
  const mode = md ? active!.mdMode : "edit";
  const tableMode = csv && active!.csvTable;
  const showEditor = isText && mode !== "preview" && !tableMode;
  const text = useDocText(active?.id ?? "", !!active && isText && (md && mode !== "edit" || tableMode));
  const updateTab = useStore((s) => s.updateTab);

  return (
    <div className="content">
      {active?.external && <ExternalBanner tab={active} />}
      {isText && (md || csv || json) && (
        <div className="doc-toolbar">
          {md && (
            <div className="seg">
              {(["edit", "split", "preview"] as const).map((m) => (
                <button key={m} className={mode === m ? "on" : ""} onClick={() => updateTab(active!.id, { mdMode: m })}>
                  {m === "edit" ? "編輯" : m === "split" ? "編輯＋預覽" : "預覽"}
                </button>
              ))}
            </div>
          )}
          {csv && (
            <div className="seg">
              <button className={!tableMode ? "on" : ""} onClick={() => updateTab(active!.id, { csvTable: false })}>文字</button>
              <button className={tableMode ? "on" : ""} onClick={() => updateTab(active!.id, { csvTable: true })}>表格（唯讀）</button>
            </div>
          )}
          {json && <button className="btn sm" onClick={formatJson}>檢查格式並排版</button>}
        </div>
      )}
      <div className={"content-main" + (md && mode === "split" ? " split" : "")}>
        <div className="pane" style={{ display: showEditor ? "block" : "none" }}>
          <EditorPane tabId={isText ? active!.id : null} visible={showEditor} />
        </div>
        {md && mode !== "edit" && (
          <div className="pane preview-pane">
            <MarkdownPreview tabId={active!.id} text={text} path={active!.path} />
          </div>
        )}
        {tableMode && (
          <div className="pane"><CsvTable text={text} tsv={extname(active!.path ?? "") === "tsv"} active /></div>
        )}
        {tabs.filter((t) => t.kind !== "text" && t.path).map((t) => (
          <div key={t.id} className="pane" style={{ display: t.id === active?.id ? "block" : "none" }}>
            {t.kind === "pdf" && <PdfView path={t.path!} active={t.id === active?.id} reloadKey={t.reloadKey} />}
            {t.kind === "docx" && <DocxView path={t.path!} active={t.id === active?.id} reloadKey={t.reloadKey} />}
            {t.kind === "image" && <ImageView path={t.path!} reloadKey={t.reloadKey} />}
            {t.kind === "xlsx" && <XlsxView path={t.path!} active={t.id === active?.id} reloadKey={t.reloadKey} />}
            {t.kind === "binary" && <BinaryView path={t.path!} note={t.note} />}
          </div>
        ))}
        {!active && <Welcome />}
      </div>
    </div>
  );
}

function ExternalBanner({ tab }: { tab: Tab }) {
  if (tab.external === "deleted") {
    return (
      <div className="banner warn">
        <span>這個檔案已被刪除或移到別的地方。</span>
        <span className="spacer" />
        {tab.kind === "text" && <button className="btn sm" onClick={() => keepMine(tab.id)}>保留我的版本（存檔時重新建立）</button>}
        <button className="btn sm" onClick={() => closeTab(tab.id)}>關閉分頁</button>
      </div>
    );
  }
  return (
    <div className="banner">
      <span>這個檔案已被其他程式修改。</span>
      <span className="spacer" />
      <button className="btn sm primary" onClick={() => reloadFromDisk(tab.id)}>重新載入</button>
      {tab.kind === "text" && <button className="btn sm" onClick={() => keepMine(tab.id)}>保留我的版本</button>}
    </div>
  );
}

function Welcome() {
  const recent = useStore((s) => s.config.recent);
  return (
    <div className="welcome">
      <div className="welcome-inner">
        <div className="welcome-logo">8editor</div>
        <div className="dim">Markdown 與萬用編輯器</div>
        <div className="welcome-actions">
          <button className="btn primary" onClick={() => addFolder()}>開啟資料夾</button>
          <button className="btn" onClick={() => openFileDialog()}>開啟檔案</button>
          <button className="btn" onClick={() => newFile()}>新增檔案</button>
        </div>
        {recent.length > 0 && (
          <div className="welcome-recent">
            <div className="dim small">最近開啟</div>
            {recent.slice(0, 10).map((p) => (
              <button key={p} className="recent-item" title={p} onClick={() => openPath(p)}>
                <span>{basename(p)}</span>
                <span className="dim small">{p}</span>
              </button>
            ))}
          </div>
        )}
        <div className="dim small welcome-tip">可以把檔案或資料夾直接拖曳到視窗裡</div>
      </div>
    </div>
  );
}

// ───── 啟動流程 ─────

let saveTimer: number | undefined;

async function startup() {
  const st = useStore.getState();
  try {
    const raw = await api.loadConfig();
    if (raw) {
      const c = JSON.parse(raw) as Partial<AppConfig>;
      st.setConfig((d) => ({
        folders: c.folders ?? d.folders,
        recent: c.recent ?? d.recent,
        settings: { ...DEFAULT_SETTINGS, ...(c.settings ?? {}) },
        sidebarWidth: c.sidebarWidth ?? d.sidebarWidth,
        emojiRecent: Array.isArray(c.emojiRecent) ? c.emojiRecent : d.emojiRecent,
      }));
    }
  } catch {
    /* 設定檔壞掉就用預設值 */
  }
  useStore.setState({ loaded: true });

  // 設定變動時自動存檔
  useStore.subscribe((s, prev) => {
    if (s.config === prev.config) return;
    clearTimeout(saveTimer);
    saveTimer = window.setTimeout(() => void api.saveConfig(JSON.stringify(s.config)).catch(() => {}), 500);
  });

  watchAll();

  await listen<{ paths: string[] }>("fs-change", (e) => onFsChange(e.payload.paths, (paths) => void checkExternalChanges(paths)));
  await listen<{ paths: string[] }>("open-paths", (e) => void openPaths(e.payload.paths));

  // 回到視窗時檢查已開啟的檔案有沒有被其他程式改過（資料夾外的檔案沒有監看）
  window.addEventListener("focus", () => void checkExternalChanges());

  // 拖曳檔案或資料夾進來
  await getCurrentWebview().onDragDropEvent((e) => {
    if (e.payload.type === "drop") void openPaths(e.payload.paths);
  });

  // 關閉視窗前確認未存檔
  const win = getCurrentWindow();
  await win.onCloseRequested(async (event) => {
    event.preventDefault();
    if (await confirmQuit()) {
      clearTimeout(saveTimer);
      await api.saveConfig(JSON.stringify(useStore.getState().config)).catch(() => {});
      await win.destroy();
    }
  });

  const args = await api.launchArgs().catch(() => [] as string[]);
  await offerRecovery();
  await openPaths(args);
  startRecoveryTimer();
}

async function openPaths(paths: string[]) {
  for (const p of paths) {
    const s = await api.stat(p).catch(() => null);
    if (!s?.exists) continue;
    if (s.isDir) await addFolder(p);
    else await openPath(p);
  }
}
