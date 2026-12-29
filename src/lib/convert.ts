// 轉檔功能：結果一律另存新檔，不覆蓋原檔
import { save as saveDialog } from "@tauri-apps/plugin-dialog";
import mammoth from "mammoth";
import TurndownService from "turndown";
import { gfm } from "turndown-plugin-gfm";
import * as XLSX from "xlsx";
import { readWorkbook } from "./xlsxRead";
import { load as yamlLoad, dump as yamlDump } from "js-yaml";
import { api, asAppError, type Eol } from "./api";
import { getText, openPath, replaceDocText } from "./docs";
import { renderMarkdownForExport, EXPORT_CSS } from "./markdown";
import { markdownToDocxBase64 } from "./mdToDocx";
import { dirname, join, norm, stem, extname } from "./path";
import { ENCODINGS, encodingLabel } from "./fileTypes";
import { useStore, type Tab } from "../store";
import { alertDialog, confirmDialog, showDialog, toast } from "../components/Dialogs";

function activeTab(): Tab | undefined {
  const s = useStore.getState();
  return s.tabs.find((t) => t.id === s.activeId);
}

/** 選擇輸出位置；與來源相同時拒絕，避免覆蓋原檔 */
async function pickOutput(src: string | null, ext: string, label: string, suffix = ""): Promise<string | null> {
  const base = src ? join(dirname(src), stem(src) + suffix + "." + ext) : "未命名" + suffix + "." + ext;
  const p = await saveDialog({ title: `另存為 ${label}`, defaultPath: base, filters: [{ name: label, extensions: [ext] }] });
  if (!p) return null;
  if (src && norm(p) === norm(src)) {
    await alertDialog("無法轉檔", "輸出檔案不能和原檔相同，請換一個檔名。");
    return null;
  }
  return p;
}

function bytesToBase64(buf: ArrayBuffer | Uint8Array): string {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

async function writeUtf8(path: string, text: string, bom = false, eol: Eol = "CRLF") {
  await api.writeText(path, text, "UTF-8", bom, eol);
}

async function done(path: string, openAfter = true) {
  toast(`已轉檔：${path}`);
  if (openAfter) await openPath(path);
}

async function run(fn: () => Promise<void>) {
  try {
    await fn();
  } catch (e) {
    await alertDialog("轉檔失敗", asAppError(e).message);
  }
}

// ───────── Word ─────────

export const docxToMarkdown = () => run(async () => {
  const tab = activeTab();
  if (!tab?.path) return;
  const ok = await confirmDialog("Word 轉 Markdown",
    "標題、清單、表格、粗體、斜體、連結、圖片會保留。\n字型、顏色、字級、頁首頁尾、註解、追蹤修訂等 Markdown 沒有的格式不會保留。\n圖片會另存到「檔名_images」資料夾。",
    "繼續");
  if (!ok) return;
  const out = await pickOutput(tab.path, "md", "Markdown");
  if (!out) return;
  const buf = await api.readBinary(tab.path);
  const imgDirName = stem(out) + "_images";
  const imgDir = join(dirname(out), imgDirName);
  let n = 0;
  let dirMade = false;
  // 圖片逐張依序寫入；資料夾裡已有同名檔案時跳到下一個編號，不覆蓋既有圖片。
  // 同名檔案內容完全相同（例如同一份 Word 再轉一次）時直接沿用，不重複多存一份
  let chain: Promise<unknown> = Promise.resolve();
  const saveImage = async (image: { read(enc: "base64"): Promise<string>; contentType: string }) => {
    const b64 = await image.read("base64");
    const ext = (image.contentType.split("/")[1] ?? "png").replace("jpeg", "jpg").replace("x-emf", "emf").replace("x-wmf", "wmf");
    if (!dirMade) {
      await api.createDir(imgDir).catch(() => {});
      dirMade = true;
    }
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    for (;;) {
      const name = `image${++n}.${ext}`;
      const s = await api.stat(join(imgDir, name));
      if (!s.exists) {
        await api.writeBinaryBase64(join(imgDir, name), b64);
        return { src: `${imgDirName}/${name}` };
      }
      if (!s.isDir && s.size === bytes.length && sameBytes(new Uint8Array(await api.readBinary(join(imgDir, name))), bytes))
        return { src: `${imgDirName}/${name}` };
    }
  };
  const result = await mammoth.convertToHtml({ arrayBuffer: buf }, {
    convertImage: mammoth.images.imgElement((image) => {
      const p = chain.then(() => saveImage(image));
      chain = p.catch(() => {});
      return p;
    }),
  });
  const md = docxHtmlToMarkdown(result.value);
  await writeUtf8(out, md, false, "CRLF");
  if (result.messages.length > 0)
    toast(`轉檔完成，有 ${result.messages.length} 個無法對應的格式已略過`);
  await done(out);
});

function sameBytes(a: Uint8Array, b: Uint8Array) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** Word 轉出的 HTML 再轉 Markdown。Word 表格的儲存格裡包著段落，需另外處理才不會跑版 */
export function docxHtmlToMarkdown(html: string): string {
  const opts = { headingStyle: "atx", codeBlockStyle: "fenced", bulletListMarker: "-", emDelimiter: "*" } as const;
  const cellTd = new TurndownService(opts);
  cellTd.addRule("strike", { filter: ["del", "s"], replacement: (c) => `~~${c}~~` });
  const td = new TurndownService(opts);
  // 後加入的規則優先，所以先套用 gfm，再用自己的表格規則蓋過去
  td.use(gfm);
  td.addRule("e8table", {
    filter: "table",
    replacement: (_content, node) => {
      const rows = Array.from((node as HTMLTableElement).rows);
      if (rows.length === 0) return "";
      const cellText = (cell: HTMLTableCellElement) =>
        cellTd.turndown(cell.innerHTML).trim().replace(/\n+/g, "<br>").replace(/\|/g, "\\|") || " ";
      const grid = rows.map((r) => Array.from(r.cells).map(cellText));
      const cols = Math.max(...grid.map((r) => r.length));
      const line = (cells: string[]) => "| " + Array.from({ length: cols }, (_, i) => cells[i] ?? " ").join(" | ") + " |";
      const out = [line(grid[0]), "| " + Array(cols).fill("---").join(" | ") + " |", ...grid.slice(1).map(line)];
      return "\n\n" + out.join("\n") + "\n\n";
    },
  });
  td.addRule("strike", { filter: ["del", "s"], replacement: (c) => `~~${c}~~` });
  return td.turndown(html);
}

export const docxToHtml = () => run(async () => {
  const tab = activeTab();
  if (!tab?.path) return;
  const out = await pickOutput(tab.path, "html", "HTML");
  if (!out) return;
  const buf = await api.readBinary(tab.path);
  // 圖片直接內嵌在 HTML 裡，單一檔案就能看
  const result = await mammoth.convertToHtml({ arrayBuffer: buf });
  const html = `<!DOCTYPE html>
<html lang="zh-Hant"><head><meta charset="UTF-8"><title>${escapeHtml(stem(tab.path))}</title>
<style>${EXPORT_CSS}</style></head><body>
${result.value}
</body></html>`;
  await writeUtf8(out, html);
  await done(out, false);
});

export const docxToPdf = () => run(async () => {
  const tab = activeTab();
  if (!tab?.path) return;
  if (!(await api.wordAvailable())) {
    await alertDialog("無法轉成 PDF", "這台電腦沒有安裝 Microsoft Word。為了保證不跑版，Word 轉 PDF 只透過 Word 本身輸出。");
    return;
  }
  const out = await pickOutput(tab.path, "pdf", "PDF");
  if (!out) return;
  toast("正在透過 Word 輸出 PDF，請稍候…");
  await api.docxToPdfViaWord(tab.path, out);
  await done(out);
});

// ───────── Markdown ─────────

export const mdToHtml = () => run(async () => {
  const tab = activeTab();
  if (!tab) return;
  const out = await pickOutput(tab.path, "html", "HTML");
  if (!out) return;
  const html = await renderMarkdownForExport(getText(tab.id), stem(out));
  await writeUtf8(out, html);
  if (tab.path && norm(dirname(out)) !== norm(dirname(tab.path)))
    toast("HTML 存在不同資料夾，用相對路徑的圖片可能找不到", "error");
  await done(out, false);
});

export const mdToPdf = () => run(async () => {
  const tab = activeTab();
  if (!tab) return;
  const out = await pickOutput(tab.path, "pdf", "PDF");
  if (!out) return;
  toast("正在輸出 PDF，請稍候…");
  const html = await renderMarkdownForExport(getText(tab.id), stem(out));
  await api.htmlToPdf(html, tab.path ? dirname(tab.path) : dirname(out), out);
  await done(out);
});

export const mdToDocx = () => run(async () => {
  const tab = activeTab();
  if (!tab) return;
  const out = await pickOutput(tab.path, "docx", "Word 文件");
  if (!out) return;
  const { base64, warnings } = await markdownToDocxBase64(getText(tab.id), tab.path ? dirname(tab.path) : null);
  await api.writeBinaryBase64(out, base64);
  if (warnings.skippedImages.length > 0)
    toast(`有 ${warnings.skippedImages.length} 張圖片無法放入（網路圖片或找不到檔案），已用文字標示`, "error");
  await done(out);
});

// ───────── JSON／YAML ─────────

export const jsonToYaml = () => run(async () => {
  const tab = activeTab();
  if (!tab) return;
  let data: unknown;
  try {
    data = JSON.parse(getText(tab.id));
  } catch (e) {
    await alertDialog("JSON 格式錯誤", "無法轉換：" + String((e as Error).message));
    return;
  }
  const out = await pickOutput(tab.path, "yaml", "YAML");
  if (!out) return;
  await writeUtf8(out, yamlDump(data, { lineWidth: -1, noRefs: true }), false, tab.eol);
  await done(out);
});

export const yamlToJson = () => run(async () => {
  const tab = activeTab();
  if (!tab) return;
  let data: unknown;
  try {
    data = yamlLoad(getText(tab.id));
  } catch (e) {
    await alertDialog("YAML 格式錯誤", "無法轉換：" + String((e as Error).message));
    return;
  }
  if (/^\s*#/m.test(getText(tab.id)) &&
    !(await confirmDialog("YAML 轉 JSON", "JSON 沒有註解，YAML 裡的註解（# 開頭）不會保留。", "繼續"))) return;
  const out = await pickOutput(tab.path, "json", "JSON");
  if (!out) return;
  await writeUtf8(out, JSON.stringify(data, null, 2) + "\n", false, tab.eol);
  await done(out);
});

/** 在編輯器內把 JSON 排版（可用 Ctrl+Z 復原） */
export const formatJson = () => run(async () => {
  const tab = activeTab();
  if (!tab) return;
  const text = getText(tab.id);
  try {
    const formatted = JSON.stringify(JSON.parse(text), null, 2);
    if (formatted !== text) replaceDocText(tab.id, formatted);
    toast("JSON 格式正確，已重新排版");
  } catch (e) {
    const msg = String((e as Error).message);
    const m = /position (\d+)/.exec(msg);
    let where = "";
    if (m) {
      const pos = Number(m[1]);
      const before = text.slice(0, pos);
      where = `（第 ${before.split("\n").length} 行）`;
    }
    await alertDialog("JSON 格式錯誤", `${msg}${where}`);
  }
});

// ───────── CSV／Excel ─────────

export const csvToXlsx = () => run(async () => {
  const tab = activeTab();
  if (!tab) return;
  const out = await pickOutput(tab.path, "xlsx", "Excel");
  if (!out) return;
  const tsv = extname(tab.path ?? "") === "tsv";
  // raw：所有儲存格保留原文字，避免 001 變成 1、日期被改格式
  const wb = XLSX.read(getText(tab.id), { type: "string", raw: true, FS: tsv ? "\t" : undefined });
  const b64 = XLSX.write(wb, { type: "base64", bookType: "xlsx" }) as string;
  await api.writeBinaryBase64(out, b64);
  await done(out);
});

export const xlsxToCsv = () => run(async () => {
  const tab = activeTab();
  if (!tab?.path) return;
  const buf = await api.readBinary(tab.path);
  const wb = readWorkbook(buf);
  let sheetName = wb.SheetNames[0];
  if (wb.SheetNames.length > 1) {
    const r = await showDialog({
      title: "Excel 轉 CSV",
      message: "CSV 只能存一張工作表，請選擇要轉換的工作表：",
      select: { options: wb.SheetNames.map((n) => ({ value: n, label: n })), value: sheetName },
      buttons: [{ label: "取消", value: "cancel" }, { label: "確定", value: "ok", primary: true }],
    });
    if (r.value !== "ok" || !r.select) return;
    sheetName = r.select;
  }
  const ok = await confirmDialog("Excel 轉 CSV", "CSV 只有文字，儲存格的顏色、字型、公式、合併儲存格不會保留（公式會存成計算結果）。", "繼續");
  if (!ok) return;
  const out = await pickOutput(tab.path, "csv", "CSV");
  if (!out) return;
  const csv = XLSX.utils.sheet_to_csv(wb.Sheets[sheetName], { blankrows: true });
  // 加 BOM 讓 Excel 直接開啟時不會變亂碼
  await writeUtf8(out, csv, true, "CRLF");
  await done(out);
});

// ───────── 編碼 ─────────

export const convertEncodingSaveAs = () => run(async () => {
  const tab = activeTab();
  if (!tab || tab.kind !== "text") return;
  const options = ENCODINGS.flatMap((e) =>
    e.value === "UTF-8"
      ? [{ value: "UTF-8|0", label: "UTF-8" }, { value: "UTF-8|1", label: "UTF-8（含 BOM）" }]
      : [{ value: e.value + (e.value.startsWith("UTF-16") ? "|1" : "|0"), label: e.label }],
  );
  const r = await showDialog({
    title: "轉換編碼另存新檔",
    message: `目前編碼：${encodingLabel(tab.encoding, tab.bom)}。原檔不會變動。`,
    select: { options, value: "UTF-8|0" },
    buttons: [{ label: "取消", value: "cancel" }, { label: "下一步", value: "ok", primary: true }],
  });
  if (r.value !== "ok" || !r.select) return;
  const [enc, bom] = r.select.split("|");
  const bad = await api.checkEncodable(getText(tab.id), enc);
  if (bad.length > 0) {
    await alertDialog("無法轉換", `${encodingLabel(enc, bom === "1")} 存不下以下字元，轉換會產生亂碼，所以停止：`, bad.join(" "));
    return;
  }
  const ext = tab.path ? extname(tab.path) || "txt" : "txt";
  const out = await pickOutput(tab.path, ext, "文字檔", "-" + enc.toLowerCase() + (bom === "1" ? "-bom" : ""));
  if (!out) return;
  await api.writeText(out, getText(tab.id), enc, bom === "1", tab.eol);
  await done(out);
});

function escapeHtml(s: string) {
  return s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
}
