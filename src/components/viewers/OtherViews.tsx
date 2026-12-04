// Word、圖片、Excel、二進位檔的檢視畫面
import { useEffect, useRef, useState } from "react";
import { renderAsync } from "docx-preview";
import * as XLSX from "xlsx";
import { convertFileSrc } from "@tauri-apps/api/core";
import { api, type FileStat } from "../../lib/api";
import { FindBar, useFindBar } from "../FindBar";

// ───────── 表格篩選（Excel 檢視、CSV 表格模式共用） ─────────
/** 只顯示有儲存格含有篩選文字的列（不分大小寫，逐格比對，不會跨格誤判）；第一列當標題一律保留。只改畫面，不改檔案 */
function applyRowFilter(container: HTMLElement | null, q: string) {
  if (!container) return;
  const needle = q.trim().toLowerCase();
  container.querySelectorAll<HTMLTableRowElement>("tr").forEach((tr, i) => {
    const match = Array.from(tr.cells).some((c) => (c.textContent ?? "").toLowerCase().includes(needle));
    tr.style.display = i === 0 || !needle || match ? "" : "none";
  });
}

function FilterInput({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <input className="filter-input" value={value} placeholder="篩選：只顯示含有這段文字的列"
      onChange={(e) => onChange(e.target.value)}
      // 輸入法選字中按 Esc 只取消選字，不清空篩選
      onKeyDown={(e) => { if (e.key === "Escape" && !e.nativeEvent.isComposing) onChange(""); }} />
  );
}

// ───────── Word ─────────
export function DocxView({ path, active, reloadKey }: { path: string; active: boolean; reloadKey?: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const [error, setError] = useState<string | null>(null);
  const find = useFindBar(active);

  useEffect(() => {
    let cancelled = false;
    setError(null);
    (async () => {
      try {
        const buf = await api.readBinary(path);
        if (cancelled || !ref.current) return;
        ref.current.innerHTML = "";
        await renderAsync(buf, ref.current, undefined, {
          className: "docx",
          inWrapper: true,
          ignoreLastRenderedPageBreak: true,
          experimental: true,
          renderHeaders: true,
          renderFooters: true,
          renderFootnotes: true,
        });
      } catch (e) {
        if (!cancelled) setError(String(e));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [path, reloadKey]);

  return (
    <div className="viewer">
      <div className="viewer-toolbar">
        <span className="dim">Word 文件（唯讀檢視）</span>
        <span className="spacer" />
        <button className="btn sm" onClick={() => api.openDefault(path)}>用 Word 開啟編輯</button>
      </div>
      {find.open && <FindBar onClose={find.close} scope={ref} />}
      {error && <div className="viewer-error">Word 文件開啟失敗：{error}</div>}
      <div className="viewer-scroll docx-scroll" onClick={onLinkClick}>
        <div ref={ref} />
      </div>
    </div>
  );
}

/** Word 內的連結不在本程式視窗內開啟：網址交給預設瀏覽器，其他（含 javascript:）一律不處理 */
function onLinkClick(e: React.MouseEvent) {
  const a = (e.target as HTMLElement).closest("a");
  if (!a) return;
  const href = a.getAttribute("href") ?? "";
  if (href.startsWith("#")) return; // 文件內的書籤跳轉照常
  e.preventDefault();
  if (/^(https?:|mailto:)/i.test(href)) void api.openDefault(href);
}

// ───────── 圖片 ─────────
export function ImageView({ path, reloadKey }: { path: string; reloadKey?: number }) {
  const [fit, setFit] = useState(true);
  const [zoom, setZoom] = useState(1);
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  const [error, setError] = useState(false);
  const src = convertFileSrc(path) + (reloadKey ? `?v=${reloadKey}` : "");

  return (
    <div className="viewer">
      <div className="viewer-toolbar">
        {size && <span>{size.w} × {size.h} 像素</span>}
        <span className="spacer" />
        <button className={"btn sm" + (fit ? " on" : "")} onClick={() => setFit(true)}>符合視窗</button>
        <button className="btn sm" onClick={() => { setFit(false); setZoom((z) => Math.max(0.1, z / 1.25)); }}>－</button>
        <span className="zoom">{fit ? "自動" : Math.round(zoom * 100) + "%"}</span>
        <button className="btn sm" onClick={() => { setFit(false); setZoom((z) => Math.min(16, z * 1.25)); }}>＋</button>
        <button className="btn sm" onClick={() => { setFit(false); setZoom(1); }}>100%</button>
      </div>
      <div className="viewer-scroll image-scroll checker"
        onWheel={(e) => {
          if (!e.ctrlKey) return;
          setFit(false);
          setZoom((z) => Math.min(16, Math.max(0.1, e.deltaY < 0 ? z * 1.1 : z / 1.1)));
        }}>
        {error ? <div className="viewer-error">圖片無法顯示</div> : (
          <img src={src} alt="" draggable={false}
            style={fit ? { maxWidth: "100%", maxHeight: "100%" } : size ? { width: size.w * zoom, height: size.h * zoom, maxWidth: "none" } : {}}
            onLoad={(e) => setSize({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })}
            onError={() => setError(true)} />
        )}
      </div>
    </div>
  );
}

// ───────── Excel ─────────
export function XlsxView({ path, active, reloadKey }: { path: string; active: boolean; reloadKey?: number }) {
  const [wb, setWb] = useState<XLSX.WorkBook | null>(null);
  const [sheet, setSheet] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const find = useFindBar(active);
  const [filter, setFilter] = useState("");
  const filterRef = useRef(filter);
  filterRef.current = filter;

  useEffect(() => {
    let cancelled = false;
    setError(null);
    api.readBinary(path).then(
      (buf) => {
        if (cancelled) return;
        try {
          setWb(XLSX.read(buf, { type: "array", cellDates: true }));
          setSheet(0);
        } catch (e) {
          setError(String(e));
        }
      },
      (e) => !cancelled && setError(String(e?.message ?? e)),
    );
    return () => {
      cancelled = true;
    };
  }, [path, reloadKey]);

  useEffect(() => {
    if (!wb || !ref.current) return;
    const ws = wb.Sheets[wb.SheetNames[sheet]];
    ref.current.innerHTML = ws ? XLSX.utils.sheet_to_html(ws, { header: "", footer: "" }) : "";
    // 換檔、換工作表後套用目前的篩選；篩選文字改變由下一個 effect 處理
    applyRowFilter(ref.current, filterRef.current);
  }, [wb, sheet]);

  useEffect(() => applyRowFilter(ref.current, filter), [filter]);

  return (
    <div className="viewer">
      <div className="viewer-toolbar">
        <span className="dim">Excel（唯讀檢視）</span>
        <FilterInput value={filter} onChange={setFilter} />
        <span className="spacer" />
        <button className="btn sm" onClick={() => api.openDefault(path)}>用預設程式開啟</button>
      </div>
      {find.open && <FindBar onClose={find.close} scope={ref} />}
      {error && <div className="viewer-error">Excel 開啟失敗：{error}</div>}
      <div className="viewer-scroll sheet-scroll"><div ref={ref} className="sheet-table" /></div>
      {wb && wb.SheetNames.length > 0 && (
        <div className="sheet-tabs">
          {wb.SheetNames.map((n, i) => (
            <button key={n} className={"sheet-tab" + (i === sheet ? " active" : "")} onClick={() => setSheet(i)}>{n}</button>
          ))}
        </div>
      )}
    </div>
  );
}

// ───────── CSV 表格模式 ─────────
export function CsvTable({ text, tsv, active }: { text: string; tsv: boolean; active: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const find = useFindBar(active);
  const [filter, setFilter] = useState("");
  const filterRef = useRef(filter);
  filterRef.current = filter;
  useEffect(() => {
    const h = setTimeout(() => {
      if (!ref.current) return;
      try {
        const wb = XLSX.read(text, { type: "string", raw: true, FS: tsv ? "\t" : undefined, dense: true });
        const ws = wb.Sheets[wb.SheetNames[0]];
        ref.current.innerHTML = ws ? XLSX.utils.sheet_to_html(ws, { header: "", footer: "" }) : "";
        applyRowFilter(ref.current, filterRef.current);
      } catch (e) {
        ref.current.textContent = "無法解析成表格：" + String(e);
      }
    }, 200);
    return () => clearTimeout(h);
  }, [text, tsv]);
  useEffect(() => applyRowFilter(ref.current, filter), [filter]);
  return (
    <div className="viewer">
      <div className="viewer-toolbar">
        <FilterInput value={filter} onChange={setFilter} />
      </div>
      {find.open && <FindBar onClose={find.close} scope={ref} />}
      <div className="viewer-scroll sheet-scroll"><div ref={ref} className="sheet-table" /></div>
    </div>
  );
}

// ───────── 無法顯示的檔案 ─────────
export function BinaryView({ path, note }: { path: string; note?: string }) {
  const [stat, setStat] = useState<FileStat | null>(null);
  useEffect(() => {
    api.stat(path).then(setStat, () => setStat(null));
  }, [path]);
  return (
    <div className="viewer binary-view">
      <div className="binary-card">
        <div className="binary-title">無法在此顯示這個檔案</div>
        {note && <div className="dim">{note}</div>}
        <div className="binary-path">{path}</div>
        {stat && (
          <div className="dim">
            大小 {formatSize(stat.size)}　·　修改時間 {new Date(stat.mtime).toLocaleString("zh-TW")}
          </div>
        )}
        <div className="row-buttons">
          <button className="btn primary" onClick={() => api.openDefault(path)}>用系統預設程式開啟</button>
          <button className="btn" onClick={() => api.reveal(path)}>在檔案總管中顯示</button>
        </div>
      </div>
    </div>
  );
}

export function formatSize(n: number): string {
  if (n < 1024) return n + " B";
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + " KB";
  if (n < 1024 * 1024 * 1024) return (n / 1024 / 1024).toFixed(1) + " MB";
  return (n / 1024 / 1024 / 1024).toFixed(2) + " GB";
}
