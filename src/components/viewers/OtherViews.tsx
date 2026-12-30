// Word、圖片、Excel、二進位檔的檢視畫面
import { useEffect, useRef, useState } from "react";
import { renderAsync } from "docx-preview";
import * as XLSX from "xlsx";
import { convertFileSrc } from "@tauri-apps/api/core";
import { api, type FileStat } from "../../lib/api";
import { readWorkbook } from "../../lib/xlsxRead";
import { useStore } from "../../store";
import { FindBar, useFindBar } from "../FindBar";
import { CellPopup } from "../CellPopup";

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

// ───────── Excel 檢視的閱讀輔助（只改畫面，不改檔案） ─────────
/** 隔行底色：依「目前看得到的列」交替，篩選後也不會亂；第一列標題不算 */
function stripeRows(container: HTMLElement | null) {
  if (!container) return;
  let n = 0;
  container.querySelectorAll<HTMLTableRowElement>("tr").forEach((tr, i) => {
    const alt = i > 0 && tr.style.display !== "none" && n++ % 2 === 1;
    tr.classList.toggle("alt", alt);
  });
}

/** 儲存格內容只有 TRUE／FALSE、V／X（不分大小寫）時，顯示成綠圈／紅圈；原文字保留在格內（隱藏），篩選、尋找仍找得到。第一列是標題，不轉 */
function markBoolCells(container: HTMLElement | null) {
  if (!container) return;
  container.querySelectorAll<HTMLTableCellElement>("tr:not(:first-child) > td").forEach((td) => {
    const t = (td.textContent ?? "").trim().toLowerCase();
    const ok = t === "true" || t === "v";
    if (!ok && t !== "false" && t !== "x") return;
    const text = td.textContent ?? "";
    td.textContent = "";
    td.classList.add("bool-cell");
    td.title = text.trim();
    const dot = document.createElement("span");
    dot.className = "bool-dot " + (ok ? "yes" : "no");
    const hidden = document.createElement("span");
    hidden.className = "bool-text";
    hidden.textContent = text;
    td.append(dot, hidden);
  });
}

/**
 * 工作表在 Excel 裡的檢視設定：凍結的欄數、列數；origin 是凍結區左上角的儲存格（在 Excel 捲動後才凍結時不是 A1），
 * topLeft 是打開時捲動區左上角的儲存格（例 MC6）
 */
interface SheetView {
  xSplit: number;
  ySplit: number;
  origin: string;
  topLeft: string | null;
}

/** 從 .xlsx 檔裡讀出每個工作表的凍結窗格與打開位置（SheetJS 不提供，直接讀檔內的 XML）；讀不到的工作表為 null */
function readSheetViews(wb: XLSX.WorkBook): (SheetView | null)[] {
  const files = (wb as unknown as { files?: Record<string, { content?: Uint8Array }> }).files;
  const text = (name: string) => {
    const c = files?.[name]?.content;
    return c ? new TextDecoder().decode(c) : "";
  };
  // 有些程式產生的檔案標籤帶前綴（例如 <x:sheetView>），比對時前綴可有可無
  const NS = "[^\\s<>/:=\"']+:";
  const P = `(?:${NS})?`;
  // 標籤內的屬性：屬性值裡可以有「>」
  const A = "(?:[^>\"']|\"[^\"]*\"|'[^']*')*";
  // 工作表的檢視設定在檔案開頭、資料之前：只轉開頭一段，不把整份工作表內容都轉成文字
  const sheetHead = (name: string) => {
    const c = files?.[name]?.content;
    if (!c) return "";
    for (let n = 65536; ; n *= 2) {
      const t = new TextDecoder().decode(c.subarray(0, n));
      if (n >= c.length || new RegExp(`</${P}sheetViews\\s*>|<${P}sheetData\\b`).test(t)) return t;
    }
  };
  // 屬性值用雙引號或單引號都可以
  const attr = (tag: string, name: string) => {
    const m = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`).exec(tag);
    return m ? m[1] ?? m[2] : null;
  };
  const targets = new Map<string, string>();
  for (const m of text("xl/_rels/workbook.xml.rels").matchAll(new RegExp(`<${P}Relationship\\b${A}>`, "g"))) {
    const id = attr(m[0], "Id");
    const t = attr(m[0], "Target");
    if (id && t) targets.set(id, t.startsWith("/") ? t.slice(1) : "xl/" + t);
  }
  return [...text("xl/workbook.xml").matchAll(new RegExp(`<${P}sheet\\b${A}>`, "g"))].map((m) => {
    // 關聯編號通常寫成 r:id，前綴也可能是別的名稱
    const path = targets.get(attr(m[0], `${NS}id`) ?? "");
    const xml = path ? sheetHead(path) : "";
    const start = xml.search(new RegExp(`<${P}sheetView\\b`));
    if (start < 0) return null;
    const head = new RegExp(`<${P}sheetView\\b${A}>`).exec(xml.slice(start))![0];
    const close = xml.slice(start).search(new RegExp(`</${P}sheetView\\s*>`));
    const end = head.endsWith("/>") ? start + head.length : close < 0 ? -1 : start + close;
    const pane = new RegExp(`<${P}pane\\b${A}>`).exec(xml.slice(start, end < 0 ? undefined : end))?.[0];
    const frozen = !!pane && /^frozen(Split)?$/.test(attr(pane, "state") ?? "");
    const origin = attr(head, "topLeftCell") ?? "A1";
    return {
      xSplit: frozen ? Number(attr(pane!, "xSplit") ?? 0) || 0 : 0,
      ySplit: frozen ? Number(attr(pane!, "ySplit") ?? 0) || 0 : 0,
      origin,
      topLeft: (frozen ? attr(pane!, "topLeftCell") : null) ?? origin,
    };
  });
}

const FRZ = ["frz", "frz-top", "frz-left", "frz-edge-r", "frz-edge-b"];
/** 每個表格目前的捲動處理（跨過凍結邊界的合併格要跟著捲動裁切） */
const clipHandlers = new WeakMap<HTMLElement, () => void>();

/** 凍結欄的寬度調整：F 是凍結欄全寬，W 是目前看得到的寬度（拉窄後可左右捲動），S 是凍結欄內的捲動量 */
interface FrozenPane {
  F: number;
  W: number;
  S: number;
  /** visibleOnly：只暫時平移目前看得到的列（拖曳捲軸途中用），結束時要再完整套用一次 */
  set: (w: number, s: number, visibleOnly?: boolean) => void;
}
const panes = new WeakMap<HTMLElement, FrozenPane>();
/** 凍結欄最窄可拉到多寬（實作假設，非已確認業務規則） */
const PANE_MIN = 40;
/** 尋找列要捲動凍結欄內部時送出的事件（detail 為捲動量） */
export const FRZ_PANE_SCROLL = "frz-pane-scroll";

/**
 * 比照 Excel 的凍結窗格：凍結的列捲動時固定在上方、凍結的欄固定在左邊；第一列照舊一律固定。
 * scroll 為 true 時捲到檔案記錄的打開位置。畫面看不到（分頁沒顯示）時量不到位置，回傳 false 留待顯示後再套用
 */
function applyFreeze(root: HTMLElement | null, view: SheetView | null, range: XLSX.Range | null, scroll: boolean,
  keep: { W: number; S: number } | null): boolean {
  const scroller = root?.closest<HTMLElement>(".viewer-scroll");
  if (!root || !scroller) return true;
  // 先清掉上一次的捲動處理與凍結大小（換到空白工作表時也要清）
  const oldClip = clipHandlers.get(scroller);
  if (oldClip) scroller.removeEventListener("scroll", oldClip);
  clipHandlers.delete(scroller);
  panes.delete(scroller);
  delete scroller.dataset.frzTop;
  delete scroller.dataset.frzLeft;
  const table = root.querySelector("table");
  if (!table || !range) return true;
  if (!table.offsetParent) return false;
  // 凍結欄拉窄時表格會往左移，量位置前先還原
  table.style.marginLeft = "";
  table.querySelectorAll<HTMLTableCellElement>("td.frz").forEach((td) => {
    td.classList.remove(...FRZ);
    td.style.top = td.style.left = td.style.clipPath = td.style.transform = "";
  });
  const rows = Array.from(table.rows);
  if (!rows.length) return true;
  const shown = (i: number) => !!rows[i] && rows[i].style.display !== "none";
  const col = (td: HTMLTableCellElement) => (td.id.startsWith("sjs-") ? XLSX.utils.decode_cell(td.id.slice(4)).c : -1);
  // 表格在捲動區內的位置（捲動量換算用）
  const tb = table.getBoundingClientRect();
  const sb = scroller.getBoundingClientRect();
  const baseX = tb.left - sb.left + scroller.scrollLeft;
  const baseY = tb.top - sb.top + scroller.scrollTop;
  const top0 = rows[0].offsetTop;
  const origin = XLSX.utils.decode_cell(view?.origin ?? "A1");

  // 固定的列：第一列（原本就固定）＋ 凍結的列（從凍結區左上角往下 ySplit 列），由上往下疊放；被篩選藏起來的列不算
  const frozen = new Set<number>([0]);
  for (let k = 0; k < (view?.ySplit ?? 0); k++) {
    const i = origin.r + k - range.s.r;
    if (i >= 0 && i < rows.length) frozen.add(i);
  }
  const rowTop = new Map<number, number>();
  let frozenH = 0;
  for (const i of [...frozen].sort((a, b) => a - b)) {
    if (!shown(i)) continue;
    rowTop.set(i, frozenH);
    frozenH += rows[i].offsetHeight;
  }

  // 固定的欄：凍結區左上角往右 xSplit 欄；沒有凍結欄時只需要看固定的列（大表格篩選時少掃很多格）
  const c0 = origin.c;
  const c1 = c0 + (view?.xSplit ?? 0);
  const scanRows = c1 > c0 ? rows.map((_, i) => i) : [...rowTop.keys()];

  // 先量完位置再套用（套用後再讀位置，大表格會每格重排一次，畫面卡住）
  type Mark = { td: HTMLTableCellElement; top: number | null; left: number | null; x: number; w: number; h: number; ox: number; oy: number; y0: number; cr: number };
  const marks: Mark[] = [];
  const colLeft = new Map<number, number>();
  for (const i of scanRows) {
    if (!shown(i)) continue;
    const tr = rows[i];
    for (const td of Array.from(tr.cells)) {
      const c = c1 > c0 ? col(td) : -1;
      if (c >= c0 && c <= c1 && !colLeft.has(c)) colLeft.set(c, td.offsetLeft);
      const isTop = rowTop.has(i);
      // 不是固定的列：凍結欄右邊的格子都不用看（格子由左往右排）
      if (!isTop && c > c1) break;
      const isLeft = c >= c0 && c < c1;
      if (!isTop && !isLeft) continue;
      // 合併格往下跨出固定的列：算出超出的高度，捲動時再裁掉
      let oy = 0;
      if (isTop && td.rowSpan > 1) {
        let k = i;
        while (k + 1 < i + td.rowSpan && rowTop.has(k + 1)) k++;
        oy = Math.max(0, td.offsetHeight - (rows[k].offsetTop + rows[k].offsetHeight - tr.offsetTop));
      }
      marks.push({ td, top: isTop ? rowTop.get(i)! : null, left: isLeft ? td.offsetLeft : null, x: td.offsetLeft, w: td.offsetWidth, h: td.offsetHeight, ox: 0, oy, y0: tr.offsetTop - top0, cr: 0 });
    }
  }
  // 凍結欄的起點與邊界（量不到就用固定格子的範圍）
  // 用迴圈找最小、最大值（展開成參數，幾萬列的大表格會超過瀏覽器上限而出錯）
  const lefts = marks.filter((m) => m.left !== null);
  let minLeft = Infinity;
  let maxRight = -Infinity;
  for (const m of lefts) {
    minLeft = Math.min(minLeft, m.left!);
    maxRight = Math.max(maxRight, m.left! + m.w);
  }
  const startLeft = colLeft.get(c0) ?? (lefts.length ? minLeft : 0);
  let endLeft = colLeft.get(c1) ?? Math.max(maxRight, startLeft);
  if (!lefts.length) endLeft = startLeft;
  const frozenW = endLeft - startLeft;
  for (const m of lefts) {
    m.left = m.left! - startLeft;
    m.ox = Math.max(0, m.left + m.w - frozenW); // 合併格往右跨出凍結欄
  }

  const clips: Mark[] = [];
  for (const m of marks) {
    const { td, top, left, w, h, ox, oy } = m;
    td.classList.add("frz");
    if (top !== null) {
      td.classList.add("frz-top");
      td.style.top = `${top}px`;
      td.classList.toggle("frz-edge-b", frozen.size > 1 && oy === 0 && top + h >= frozenH - 1);
    }
    if (left !== null) {
      td.classList.add("frz-left");
      td.style.left = `${left}px`;
      td.classList.toggle("frz-edge-r", ox === 0 && left + w >= frozenW - 1);
    }
    if (ox > 0 || oy > 0) clips.push(m);
  }

  // 凍結欄目前看得到的寬度與凍結欄內的捲動量（拉窄凍結欄時，表格往左移「全寬－可見寬度」，凍結欄右邊的內容從可見寬度處接著顯示）
  let W = frozenW;
  let S = 0;

  // 跨過凍結邊界的合併格：固定住後，超出凍結區的部分隨捲動量裁掉，對齊底下捲過來的內容，凍結區不會出現空洞
  const onScroll = () => {
    const sl = scroller.scrollLeft;
    const shift = frozenW - W;
    // 凍結欄目前的右緣（相對捲動區可見範圍的左邊）
    const frozenRight = Math.max(baseX - shift + startLeft - sl, 0) + W;
    for (const m of clips) {
      // 凍結欄拉窄時，凍結欄的格子一律裁到可見寬度
      const cx = m.left !== null && W < frozenW ? m.cr : m.ox > 0 ? Math.min(m.ox, Math.max(0, sl - baseX - startLeft)) : 0;
      const cy = m.oy > 0 ? Math.min(m.oy, Math.max(0, scroller.scrollTop - baseY - (m.y0 - (m.top ?? 0)))) : 0;
      // 往下跨出固定列、但不在凍結欄的合併格：左右捲到凍結欄底下時，裁掉被凍結欄擋住的部分，不蓋在凍結欄上
      const cl = m.oy > 0 && m.left === null && frozenW > 0 ? Math.min(m.w, Math.max(0, frozenRight - (baseX - shift + m.x - sl))) : 0;
      m.td.style.clipPath = cx || cy || cl ? `inset(0 ${cx}px ${cy}px ${cl}px)` : "";
    }
  };
  if (clips.length) {
    scroller.addEventListener("scroll", onScroll, { passive: true });
    clipHandlers.set(scroller, onScroll);
  }

  // 凍結欄可以拖曳調整寬度（凍結欄從表格最左邊開始時才提供；凍結區在表格後段的不提供，實作假設）
  if (frozenW > 0 && lefts.length && c0 <= range.s.c) {
    let baseS = 0; // 目前寫進每一格 left 的捲動量
    const moved = new Set<HTMLElement>(); // 拖曳途中暫時平移的格子
    const setPane = (w: number, s: number, visibleOnly = false) => {
      W = Math.round(Math.min(frozenW, Math.max(Math.min(PANE_MIN, frozenW), w)));
      S = Math.round(Math.min(Math.max(0, s), frozenW - W));
      table.style.marginLeft = W < frozenW ? `${W - frozenW}px` : "";
      const viewTop = scroller.scrollTop - baseY;
      const viewBottom = viewTop + scroller.clientHeight;
      for (const m of lefts) {
        if (visibleOnly) {
          if (m.top === null && (m.y0 + m.h < viewTop || m.y0 > viewBottom)) continue;
          // 只平移、不改 left：改 left 瀏覽器會重排整張表格
          m.td.style.transform = `translateX(${baseS - S}px)`;
          moved.add(m.td);
        } else m.td.style.left = `${m.left! - S}px`;
        m.cr = W < frozenW ? Math.max(0, m.left! - S + m.w - W) : 0;
        if (!(m.ox > 0 || m.oy > 0)) m.td.style.clipPath = m.cr ? `inset(0 ${m.cr}px 0 0)` : "";
      }
      if (!visibleOnly) {
        for (const td of moved) td.style.transform = "";
        moved.clear();
        baseS = S;
      }
      scroller.dataset.frzLeft = String(W);
      onScroll();
    };
    panes.set(scroller, {
      F: frozenW,
      get W() { return W; },
      get S() { return S; },
      set: setPane,
    });
    if (keep) setPane(keep.W, keep.S);
  }

  // 記下固定的列、欄大小，尋找（Ctrl+F）捲到找到的文字時避開，不要停在固定的列、欄底下
  // （不用捲動留白：瀏覽器的尋找會依留白自己捲動，找到固定區裡的文字時畫面反而跳走）
  scroller.dataset.frzTop = String(frozenH);
  scroller.dataset.frzLeft = String(W);

  const target = scroll && view?.topLeft ? XLSX.utils.decode_cell(view.topLeft) : null;
  if (target) {
    let x = 0;
    if (target.c >= c1 || target.c < c0) {
      // 跳過被篩選藏起來的列，藏起來的格子量不到位置
      let cell: HTMLTableCellElement | undefined;
      for (let i = 0; i < rows.length && !cell; i++) if (shown(i)) cell = Array.from(rows[i].cells).find((td) => col(td) === target.c);
      if (cell) x = baseX + cell.offsetLeft - (target.c >= c1 ? frozenW : 0);
    }
    let y = 0;
    const ti = target.r - range.s.r;
    if (shown(ti) && !rowTop.has(ti)) y = baseY + rows[ti].offsetTop - top0 - frozenH;
    scroller.scrollLeft = Math.max(0, x);
    scroller.scrollTop = Math.max(0, y);
  }
  clipHandlers.get(scroller)?.();
  return true;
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
  const sheetRef = useRef(sheet);
  sheetRef.current = sheet;
  // 每個工作表的凍結窗格與打開位置；needScroll：換檔、換工作表後還沒捲到打開位置；pending：分頁沒顯示，還沒套用
  const viewsRef = useRef<(SheetView | null)[]>([]);
  const needScroll = useRef(false);
  const pending = useRef(false);
  // 同一個分頁重新載入（檔案被外部修改、改名）：保留目前的捲動位置，不跳回檔案記錄的打開位置
  // （重新載入一律回到第 1 個工作表，所以只有原本就在第 1 個工作表時才保留）
  const loaded = useRef(false);
  const keepPos = useRef(false);
  // 篩選後延後重算凍結窗格的計時；換檔、換工作表時取消，避免延後的那次用舊工作表的設定蓋掉新的
  const filterTimer = useRef<number | undefined>(undefined);
  // 凍結欄被拉窄時的寬度與捲動量：篩選、調字級重算凍結時沿用；換檔、換工作表時回到原本寬度
  const [pane, setPane] = useState<{ W: number; F: number; S: number; sbH: number; vw: number } | null>(null);
  // 拖曳分隔線時的預覽位置；放開才套用寬度（大表格每移動一下都重新排版會卡）
  const [dragX, setDragX] = useState<number | null>(null);
  const paneKeep = useRef<{ W: number; S: number } | null>(null);
  const scrollerOf = () => ref.current?.closest<HTMLElement>(".viewer-scroll") ?? null;
  const syncPane = () => {
    const sc = scrollerOf();
    const c = sc ? panes.get(sc) : undefined;
    setPane(sc && c ? { W: c.W, F: c.F, S: c.S, sbH: sc.offsetHeight - sc.clientHeight, vw: sc.clientWidth } : null);
    paneKeep.current = c && c.W < c.F ? { W: c.W, S: c.S } : null;
  };
  const fontSize = useStore((s) => s.config.settings.fontSize);
  const freeze = () => {
    const ws = wb?.Sheets[wb.SheetNames[sheet]];
    const range = ws?.["!ref"] ? XLSX.utils.decode_range(ws["!ref"]) : null;
    // 檔案還沒載入（例如剛開啟時字級那段先執行）：不動「待套用」的記號
    if (!wb) return;
    pending.current = !applyFreeze(ref.current, viewsRef.current[sheet] ?? null, range, needScroll.current, paneKeep.current);
    if (!pending.current) {
      needScroll.current = false;
      syncPane();
    }
  };

  // 拖曳凍結欄右緣的分隔線調整凍結欄寬度：拖曳時只移動分隔線，放開才套用
  const dragSplit = (e: React.PointerEvent<HTMLDivElement>) => {
    const sc = scrollerOf();
    const c0 = sc ? panes.get(sc) : undefined;
    if (!sc || !c0 || e.button !== 0) return;
    e.preventDefault();
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    const x0 = e.clientX;
    // 凍結欄比可見範圍寬時，分隔線停在可見範圍右緣，從那裡開始算
    const w0 = Math.min(c0.W, sc.clientWidth);
    const widthAt = (ev: PointerEvent) => {
      const d = ev.clientX - x0;
      if (d === 0 || (d > 0 && c0.W > w0)) return c0.W;
      return Math.min(c0.F, Math.max(Math.min(PANE_MIN, c0.F), w0 + d));
    };
    const move = (ev: PointerEvent) => setDragX(widthAt(ev));
    const end = () => {
      setDragX(null);
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", end);
    };
    const up = (ev: PointerEvent) => {
      end();
      const w = widthAt(ev);
      // 拖曳期間凍結窗格重算過（例如檔案重新載入）就不套用
      if (panes.get(sc) !== c0 || w === c0.W) return;
      c0.set(w, c0.S);
      syncPane();
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", end);
  };

  // 視窗、側欄大小改變或左右捲軸出現、消失時，更新分隔線與凍結欄捲軸的位置
  useEffect(() => {
    const sc = scrollerOf();
    if (!sc) return;
    const ro = new ResizeObserver(() => {
      if (!sc.offsetParent) return; // 分頁沒顯示時量不到
      const sbH = sc.offsetHeight - sc.clientHeight;
      const vw = sc.clientWidth;
      setPane((p) => (p && (p.sbH !== sbH || p.vw !== vw) ? { ...p, sbH, vw } : p));
    });
    ro.observe(sc);
    return () => ro.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 凍結欄的捲軸：拖曳捲軸滑塊，或按捲軸空白處一次捲一個可見寬度
  // 捲軸長度不超過可見範圍
  const barW = pane ? Math.min(pane.W, pane.vw) : 0;
  const thumbW = pane ? Math.max(24, (barW * pane.W) / pane.F) : 0;
  const scrollPane = (s: number, visibleOnly = false) => {
    const sc = scrollerOf();
    const c = sc ? panes.get(sc) : undefined;
    if (!c) return;
    c.set(c.W, s, visibleOnly);
    syncPane();
  };
  const dragThumb = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!pane || e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    const x0 = e.clientX;
    const s0 = pane.S;
    const ratio = (pane.F - pane.W) / Math.max(1, barW - thumbW);
    // 拖曳途中只更新看得到的列（大表格每次都更新全部的列會卡），放開後再套用到全部的列
    let s = s0;
    const move = (ev: PointerEvent) => {
      s = s0 + (ev.clientX - x0) * ratio;
      scrollPane(s, true);
    };
    // 拖曳途中用滾輪上下捲動：新露出來的列也要跟上
    const sc = scrollerOf();
    const onScroll = () => scrollPane(s, true);
    sc?.addEventListener("scroll", onScroll, { passive: true });
    const up = () => {
      sc?.removeEventListener("scroll", onScroll);
      if (s !== s0) scrollPane(s);
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
  };
  const clickTrack = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!pane || e.button !== 0) return;
    e.preventDefault();
    const thumbLeft = pane.F > pane.W ? (pane.S / (pane.F - pane.W)) * (barW - thumbW) : 0;
    const x = e.clientX - e.currentTarget.getBoundingClientRect().left;
    scrollPane(pane.S + (x < thumbLeft ? -pane.W : pane.W));
  };

  // 尋找（Ctrl+F）找到凍結欄裡被拉窄藏起來的格子：捲動凍結欄本身
  useEffect(() => {
    const sc = scrollerOf();
    if (!sc) return;
    const h = (e: Event) => {
      const c = panes.get(sc);
      if (!c || c.W >= c.F) return;
      c.set(c.W, c.S + Number((e as CustomEvent).detail || 0));
      syncPane();
    };
    sc.addEventListener(FRZ_PANE_SCROLL, h);
    return () => sc.removeEventListener(FRZ_PANE_SCROLL, h);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    let cancelled = false;
    setError(null);
    api.readBinary(path).then(
      (buf) => {
        if (cancelled) return;
        try {
          const book = readWorkbook(buf, { cellDates: true });
          // 讀凍結窗格失敗不影響開檔，當作沒有凍結
          try {
            viewsRef.current = readSheetViews(book);
          } catch {
            viewsRef.current = [];
          }
          // 檔內原始檔案只用來讀凍結窗格，讀完就丟掉，不跟著活頁簿佔記憶體
          delete (book as { files?: unknown }).files;
          delete (book as { keys?: unknown }).keys;
          keepPos.current = loaded.current && sheetRef.current === 0;
          loaded.current = true;
          setWb(book);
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
    clearTimeout(filterTimer.current);
    if (!wb || !ref.current) return;
    const ws = wb.Sheets[wb.SheetNames[sheet]];
    ref.current.innerHTML = ws ? XLSX.utils.sheet_to_html(ws, { header: "", footer: "" }) : "";
    markBoolCells(ref.current);
    // 換檔、換工作表後套用目前的篩選；篩選文字改變由下一個 effect 處理
    applyRowFilter(ref.current, filterRef.current);
    stripeRows(ref.current);
    needScroll.current = !keepPos.current;
    keepPos.current = false;
    paneKeep.current = null;
    freeze();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wb, sheet]);

  // 調整字級後格子大小改變，重新量凍結窗格的位置（字級寫進畫面後再量）
  useEffect(() => {
    const id = requestAnimationFrame(() => freeze());
    return () => cancelAnimationFrame(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fontSize]);

  // 篩選會改變列的位置，重新套用凍結窗格
  // 篩選停止輸入一下子再重算，連續打字不會每個字都重量一次（大表格會卡）
  useEffect(() => {
    applyRowFilter(ref.current, filter);
    stripeRows(ref.current);
    filterTimer.current = window.setTimeout(() => freeze(), 150);
    return () => clearTimeout(filterTimer.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filter]);

  // 分頁沒顯示時量不到位置，切回這個分頁再套用
  useEffect(() => {
    if (active && pending.current) freeze();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);

  // 尋找（Ctrl+F）找到綠圈／紅圈格子裡隱藏的原文字時，看不到反白，改在那一格加外框提示
  useEffect(() => {
    // 記住加框的格子，下次直接移除（不用每次選取變動都掃整張表）
    let hit: Element | null = null;
    const onSel = () => {
      hit?.classList.remove("find-hit");
      hit = null;
      const root = ref.current;
      if (!root) return;
      const n = document.getSelection()?.anchorNode;
      if (!n || !root.contains(n)) return;
      const el = n.nodeType === Node.ELEMENT_NODE ? (n as Element) : n.parentElement;
      const cell = el?.closest(".bool-text") ? el.closest(".bool-cell") : null;
      if (cell) {
        cell.classList.add("find-hit");
        hit = cell;
      }
    };
    document.addEventListener("selectionchange", onSel);
    return () => document.removeEventListener("selectionchange", onSel);
  }, []);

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
      <div className="sheet-pane">
        <div className="viewer-scroll sheet-scroll"><div ref={ref} className="sheet-table" /></div>
        <CellPopup root={ref} />
        {pane && (
          <div className={"frz-split" + (dragX !== null ? " dragging" : "")}
            style={{ left: Math.min(dragX ?? pane.W, pane.vw - 3) - 3, bottom: pane.sbH }} title="拖曳調整凍結欄的寬度" onPointerDown={dragSplit} />
        )}
        {pane && pane.W < pane.F && (
          <div className="frz-hbar" style={{ width: barW, bottom: pane.sbH }} onPointerDown={clickTrack}>
            <div className="frz-thumb" onPointerDown={dragThumb}
              style={{ width: thumbW, left: (pane.S / (pane.F - pane.W)) * (barW - thumbW) }} />
          </div>
        )}
      </div>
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
      <CellPopup root={ref} />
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
