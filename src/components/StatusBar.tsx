// 下方狀態列：游標位置、編碼、換行格式、語言
import { useEffect, useState } from "react";
import { useStore } from "../store";
import { getView, reopenWithEncoding, changeSaveEncoding, changeEol, subscribeDoc } from "../lib/docs";
import { ENCODINGS, encodingLabel } from "../lib/fileTypes";
import { extname } from "../lib/path";
import { openContextMenu, type MenuItem } from "./ContextMenu";
import { showDialog } from "./Dialogs";

export function StatusBar() {
  const tab = useStore((s) => s.tabs.find((t) => t.id === s.activeId));
  const [pos, setPos] = useState({ line: 1, col: 1, sel: 0, lines: 0 });

  useEffect(() => {
    if (!tab || tab.kind !== "text") return;
    const update = () => {
      const v = getView();
      if (!v) return;
      const s = v.state;
      const head = s.selection.main.head;
      const line = s.doc.lineAt(head);
      const sel = s.selection.ranges.reduce((n, r) => n + (r.to - r.from), 0);
      setPos({ line: line.number, col: head - line.from + 1, sel, lines: s.doc.lines });
    };
    update();
    const unsub = subscribeDoc(update);
    const h = () => update();
    document.addEventListener("selectionchange", h);
    document.addEventListener("keyup", h);
    document.addEventListener("mouseup", h);
    return () => {
      unsub();
      document.removeEventListener("selectionchange", h);
      document.removeEventListener("keyup", h);
      document.removeEventListener("mouseup", h);
    };
  }, [tab?.id, tab?.kind]);

  if (!tab) return <div className="statusbar"><span className="dim">8editor</span></div>;

  const encodingMenu = (e: React.MouseEvent) => {
    const items: MenuItem[] = [
      { label: "用其他編碼重新開啟…", disabled: !tab.path, onClick: () => pickEncoding("用其他編碼重新開啟", "檔案內容看起來是亂碼時，換一個編碼重新讀取：", tab.encoding, (v) => reopenWithEncoding(tab.id, v)) },
      { label: "改用其他編碼存檔…", onClick: () => pickEncoding("改用其他編碼存檔", "下次存檔時改用這個編碼（存不下的字會先擋下來）：", tab.encoding, (v) => {
        const [enc, bom] = v.split("|");
        return changeSaveEncoding(tab.id, enc, bom === "1");
      }, true) },
    ];
    openContextMenu({ clientX: e.clientX, clientY: e.clientY - 70 }, items);
  };

  const eolMenu = (e: React.MouseEvent) => {
    openContextMenu({ clientX: e.clientX, clientY: e.clientY - 100 }, [
      { label: "CRLF（Windows）", onClick: () => changeEol(tab.id, "CRLF") },
      { label: "LF（Linux／macOS）", onClick: () => changeEol(tab.id, "LF") },
      { label: "CR（舊版 Mac）", onClick: () => changeEol(tab.id, "CR") },
    ]);
  };

  return (
    <div className="statusbar">
      {tab.kind === "text" ? (
        <>
          <span>第 {pos.line} 行，第 {pos.col} 欄{pos.sel > 0 ? `（已選取 ${pos.sel} 字）` : ""}</span>
          <span className="dim">共 {pos.lines} 行</span>
          <span className="spacer" />
          {tab.lossy && <span className="warn" title="有部分內容無法用目前編碼解讀">⚠ 編碼可能不正確</span>}
          {tab.mixedEol && <span className="warn" title="存檔時會統一換行格式">混用換行</span>}
          <button className="sb-btn" onClick={encodingMenu} title="點選切換編碼">
            {encodingLabel(tab.encoding, tab.bom)}{tab.encodingPending ? " *" : ""}
          </button>
          <button className="sb-btn" onClick={eolMenu} title="點選切換換行格式">{tab.eol}</button>
          <span className="dim">{langName(tab.path)}</span>
        </>
      ) : (
        <>
          <span className="dim">{tab.path}</span>
          <span className="spacer" />
          <span className="dim">{kindName(tab.kind)}</span>
        </>
      )}
    </div>
  );
}

async function pickEncoding(title: string, message: string, current: string, apply: (v: string) => unknown, withBom = false) {
  const options = withBom
    ? ENCODINGS.flatMap((e) =>
        e.value === "UTF-8"
          ? [{ value: "UTF-8|0", label: "UTF-8" }, { value: "UTF-8|1", label: "UTF-8（含 BOM）" }]
          : e.value.startsWith("UTF-16")
            ? [{ value: e.value + "|1", label: e.label + "（含 BOM）" }]
            : [{ value: e.value + "|0", label: e.label }],
      )
    : ENCODINGS.map((e) => ({ value: e.value, label: e.label }));
  const cur = options.find((o) => o.value.split("|")[0].toLowerCase() === current.toLowerCase())?.value ?? options[0].value;
  const r = await showDialog({
    title,
    message,
    select: { options, value: cur },
    buttons: [
      { label: "取消", value: "cancel" },
      { label: "確定", value: "ok", primary: true },
    ],
  });
  if (r.value === "ok" && r.select) await apply(r.select);
}

function kindName(kind: string) {
  return ({ pdf: "PDF", docx: "Word 文件", image: "圖片", xlsx: "Excel", binary: "其他檔案" } as Record<string, string>)[kind] ?? kind;
}

function langName(path: string | null) {
  if (!path) return "純文字";
  const e = extname(path);
  const map: Record<string, string> = {
    md: "Markdown", markdown: "Markdown", txt: "純文字", log: "記錄檔", json: "JSON", js: "JavaScript",
    jsx: "JavaScript", ts: "TypeScript", tsx: "TypeScript", css: "CSS", scss: "SCSS", html: "HTML",
    htm: "HTML", vue: "Vue", xml: "XML", yaml: "YAML", yml: "YAML", sql: "SQL", py: "Python",
    php: "PHP", ini: "INI", csv: "CSV", tsv: "TSV", ps1: "PowerShell", sh: "Shell", bat: "批次檔",
    toml: "TOML", svg: "SVG",
  };
  return map[e] ?? (e ? e.toUpperCase() : "純文字");
}
