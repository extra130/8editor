// 上方選單列
import { undo, redo, selectAll } from "@codemirror/commands";
import { openSearchPanel, gotoLine } from "@codemirror/search";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useStore, type Tab } from "../store";
import { newFile, openFileDialog, openPath, saveTab, saveTabAs, saveAll, closeTab, getView, setWrapAll } from "../lib/docs";
import { addFolder } from "../lib/folders";
import { isMarkdown, isCsv, isJson, isYaml } from "../lib/fileTypes";
import { basename } from "../lib/path";
import * as conv from "../lib/convert";
import { openContextMenu, type MenuItem } from "./ContextMenu";
import { alertDialog } from "./Dialogs";
import { EMOJI_POPUP_EVENT } from "./EmojiPicker";

export function MenuBar({ onToggleSearch }: { onToggleSearch: () => void }) {
  const tab = useStore((s) => s.tabs.find((t) => t.id === s.activeId));
  const recent = useStore((s) => s.config.recent);
  const settings = useStore((s) => s.config.settings);
  const setSettings = useStore((s) => s.setSettings);
  const updateTab = useStore((s) => s.updateTab);
  const isText = tab?.kind === "text";

  const show = (e: React.MouseEvent, items: MenuItem[]) => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    openContextMenu({ clientX: r.left, clientY: r.bottom }, items);
  };

  const editCmd = (fn: (v: NonNullable<ReturnType<typeof getView>>) => unknown) => () => {
    const v = getView();
    if (v) {
      fn(v);
      v.focus();
    }
  };

  const fileMenu: MenuItem[] = [
    { label: "新增檔案", hint: "Ctrl+N", onClick: newFile },
    { label: "開啟檔案…", hint: "Ctrl+O", onClick: openFileDialog },
    { label: "開啟資料夾…", hint: "Ctrl+Shift+O", onClick: () => addFolder() },
    { label: "最近開啟的檔案 ▸", disabled: recent.length === 0, onClick: () => setTimeout(() => openContextMenu(
      { clientX: 160, clientY: 40 },
      recent.map((p) => ({ label: basename(p), hint: p.length > 50 ? "…" + p.slice(-48) : p, onClick: () => openPath(p) })),
    ), 0) },
    { separator: true },
    { label: "存檔", hint: "Ctrl+S", disabled: !isText, onClick: () => tab && saveTab(tab.id) },
    { label: "另存新檔…", hint: "Ctrl+Shift+S", disabled: !isText, onClick: () => tab && saveTabAs(tab.id) },
    { label: "全部存檔", hint: "Ctrl+Alt+S", onClick: () => saveAll() },
    { separator: true },
    { label: "關閉分頁", hint: "Ctrl+W", disabled: !tab, onClick: () => tab && closeTab(tab.id) },
    { label: "結束", hint: "Alt+F4", onClick: () => getCurrentWindow().close() },
  ];

  const editMenu: MenuItem[] = [
    { label: "復原", hint: "Ctrl+Z", disabled: !isText, onClick: editCmd(undo) },
    { label: "重做", hint: "Ctrl+Y", disabled: !isText, onClick: editCmd(redo) },
    { separator: true },
    { label: "全選", hint: "Ctrl+A", disabled: !isText, onClick: editCmd(selectAll) },
    { label: "尋找", hint: "Ctrl+F", disabled: !tab, onClick: () => (isText ? editCmd(openSearchPanel)() : window.dispatchEvent(new Event("viewer-find"))) },
    { label: "取代", hint: "Ctrl+H", disabled: !isText, onClick: editCmd(openSearchPanel) },
    { label: "跳到行…", hint: "Ctrl+G", disabled: !isText, onClick: editCmd(gotoLine) },
    { label: "插入 Emoji…", hint: "Ctrl+;", disabled: !isText, onClick: () => window.dispatchEvent(new Event(EMOJI_POPUP_EVENT)) },
    { separator: true },
    { label: "在資料夾中搜尋", hint: "Ctrl+Shift+F", onClick: onToggleSearch },
  ];

  const mdMode = (m: Tab["mdMode"]) => () => tab && updateTab(tab.id, { mdMode: m });
  const viewMenu: MenuItem[] = [
    ...(isText && isMarkdown(tab!.path)
      ? [
          { label: (tab!.mdMode === "edit" ? "✓ " : "　") + "只顯示編輯", onClick: mdMode("edit") },
          { label: (tab!.mdMode === "split" ? "✓ " : "　") + "編輯＋預覽", onClick: mdMode("split") },
          { label: (tab!.mdMode === "preview" ? "✓ " : "　") + "只顯示預覽", onClick: mdMode("preview") },
          { separator: true },
        ]
      : []),
    ...(isText && isCsv(tab!.path)
      ? [{ label: (tab!.csvTable ? "✓ " : "　") + "表格模式", onClick: () => updateTab(tab!.id, { csvTable: !tab!.csvTable }) }, { separator: true }]
      : []),
    { label: (settings.wordWrap ? "✓ " : "　") + "自動換行", hint: "Alt+Z", onClick: () => { setSettings({ wordWrap: !settings.wordWrap }); setWrapAll(!settings.wordWrap); } },
    { label: "放大字體", hint: "Ctrl+=", onClick: () => setSettings({ fontSize: Math.min(32, settings.fontSize + 1) }) },
    { label: "縮小字體", hint: "Ctrl+-", onClick: () => setSettings({ fontSize: Math.max(9, settings.fontSize - 1) }) },
    { label: "還原字體大小", hint: "Ctrl+0", onClick: () => setSettings({ fontSize: 14 }) },
    { separator: true },
    { label: (settings.theme === "dark" ? "✓ " : "　") + "深色主題", onClick: () => setSettings({ theme: "dark" }) },
    { label: (settings.theme === "light" ? "✓ " : "　") + "淺色主題", onClick: () => setSettings({ theme: "light" }) },
    { separator: true },
    { label: (settings.showHidden ? "✓ " : "　") + "顯示 .git、node_modules 資料夾", onClick: () => setSettings({ showHidden: !settings.showHidden }) },
    { separator: true },
    { label: "設定…", hint: "Ctrl+,", onClick: () => useStore.getState().setSettingsOpen(true) },
  ];

  const p = tab?.path ?? null;
  const convertMenu: MenuItem[] = [];
  if (tab?.kind === "docx") {
    convertMenu.push(
      { label: "Word → Markdown 另存…", onClick: conv.docxToMarkdown },
      { label: "Word → HTML 另存…", onClick: conv.docxToHtml },
      { label: "Word → PDF 另存…（需已安裝 Word）", onClick: conv.docxToPdf },
    );
  }
  if (isText && (isMarkdown(p) || (!p && tab))) {
    convertMenu.push(
      { label: "Markdown → HTML 另存…", onClick: conv.mdToHtml },
      { label: "Markdown → PDF 另存…", onClick: conv.mdToPdf },
      { label: "Markdown → Word 另存…", onClick: conv.mdToDocx },
    );
  }
  if (isText && isJson(p)) {
    convertMenu.push(
      { label: "JSON 檢查格式並排版", onClick: conv.formatJson },
      { label: "JSON → YAML 另存…", onClick: conv.jsonToYaml },
    );
  }
  if (isText && isYaml(p)) convertMenu.push({ label: "YAML → JSON 另存…", onClick: conv.yamlToJson });
  if (isText && isCsv(p)) convertMenu.push({ label: "CSV → Excel 另存…", onClick: conv.csvToXlsx });
  if (tab?.kind === "xlsx") convertMenu.push({ label: "Excel → CSV 另存…", onClick: conv.xlsxToCsv });
  if (isText) {
    if (convertMenu.length) convertMenu.push({ separator: true });
    convertMenu.push({ label: "轉換編碼另存新檔…", onClick: conv.convertEncodingSaveAs });
  }
  if (convertMenu.length === 0) convertMenu.push({ label: "目前的檔案沒有可用的轉檔", disabled: true });

  const helpMenu: MenuItem[] = [
    { label: "快捷鍵一覽", onClick: () => alertDialog("快捷鍵一覽", "", SHORTCUTS) },
    { label: "關於 8editor", onClick: () => alertDialog("關於 8editor", "8editor 1.0.1\nMarkdown 與萬用編輯器") },
  ];

  return (
    <div className="menubar">
      <button className="menu-btn" onClick={(e) => show(e, fileMenu)}>檔案</button>
      <button className="menu-btn" onClick={(e) => show(e, editMenu)}>編輯</button>
      <button className="menu-btn" onClick={(e) => show(e, viewMenu)}>檢視</button>
      <button className="menu-btn" onClick={(e) => show(e, convertMenu)}>轉檔</button>
      <button className="menu-btn" onClick={(e) => show(e, helpMenu)}>說明</button>
    </div>
  );
}

const SHORTCUTS = `Ctrl+N　　　　新增檔案
Ctrl+O　　　　開啟檔案
Ctrl+Shift+O　開啟資料夾
Ctrl+S　　　　存檔
Ctrl+Shift+S　另存新檔
Ctrl+Alt+S　　全部存檔
Ctrl+W　　　　關閉分頁
Ctrl+Tab　　　下一個分頁
Ctrl+Z／Y　　 復原／重做
Ctrl+F　　　　尋找
Ctrl+H　　　　取代
Ctrl+G　　　　跳到行
Ctrl+Shift+F　在資料夾中搜尋
Ctrl+D　　　　選取下一個相同文字
Alt+Z　　　　 自動換行
Ctrl+＝／－　 放大／縮小字體
Ctrl+,　　　　設定
F2　　　　　　左側清單重新命名
Delete　　　　左側清單刪除（移到資源回收筒）`;
