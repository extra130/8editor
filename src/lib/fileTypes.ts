import { extname } from "./path";

export type ViewKind = "text" | "pdf" | "docx" | "image" | "xlsx" | "binary";

const PDF = new Set(["pdf"]);
const DOCX = new Set(["docx"]);
const IMAGE = new Set(["png", "jpg", "jpeg", "gif", "svg", "webp", "bmp", "ico", "avif"]);
const XLSX = new Set(["xlsx", "xlsm", "xls", "ods"]);
// 確定是二進位、不嘗試用文字開啟的副檔名
const BINARY = new Set([
  "exe", "dll", "zip", "7z", "rar", "gz", "tar", "msi", "iso", "doc", "ppt", "pptx",
  "mp3", "mp4", "wav", "avi", "mkv", "mov", "flac", "ttf", "otf", "woff", "woff2",
  "pdb", "obj", "lib", "class", "jar", "pyc", "db", "sqlite",
]);

export function viewKindOf(path: string): ViewKind {
  const e = extname(path);
  if (PDF.has(e)) return "pdf";
  if (DOCX.has(e)) return "docx";
  if (IMAGE.has(e)) return "image";
  if (XLSX.has(e)) return "xlsx";
  if (BINARY.has(e)) return "binary";
  return "text"; // 其餘先當文字開，後端判斷是二進位時會改成檔案資訊畫面
}

export function isMarkdown(path: string | null): boolean {
  if (!path) return false;
  const e = extname(path);
  return e === "md" || e === "markdown" || e === "mdx";
}

export function isCsv(path: string | null): boolean {
  if (!path) return false;
  const e = extname(path);
  return e === "csv" || e === "tsv";
}

export function isJson(path: string | null): boolean {
  return !!path && ["json", "jsonc", "json5"].includes(extname(path));
}

export function isYaml(path: string | null): boolean {
  return !!path && ["yaml", "yml"].includes(extname(path));
}

/** 左側清單用的圖示（文字符號，免圖檔） */
export function iconOf(name: string, isDir: boolean): { glyph: string; cls: string } {
  if (isDir) return { glyph: "▸", cls: "ic-dir" };
  const e = extname(name);
  if (e === "md" || e === "markdown") return { glyph: "M", cls: "ic-md" };
  if (e === "txt" || e === "log") return { glyph: "T", cls: "ic-txt" };
  if (e === "json" || e === "jsonc") return { glyph: "{}", cls: "ic-json" };
  if (["js", "mjs", "cjs", "jsx"].includes(e)) return { glyph: "JS", cls: "ic-js" };
  if (["ts", "tsx"].includes(e)) return { glyph: "TS", cls: "ic-ts" };
  if (["css", "scss", "less"].includes(e)) return { glyph: "#", cls: "ic-css" };
  if (["html", "htm", "vue", "xml", "svg"].includes(e)) return { glyph: "<>", cls: "ic-html" };
  if (e === "pdf") return { glyph: "P", cls: "ic-pdf" };
  if (e === "docx" || e === "doc") return { glyph: "W", cls: "ic-docx" };
  if (XLSX.has(e) || e === "csv" || e === "tsv") return { glyph: "X", cls: "ic-xlsx" };
  if (IMAGE.has(e)) return { glyph: "◩", cls: "ic-img" };
  if (["yaml", "yml", "ini", "cfg", "conf", "env", "toml"].includes(e)) return { glyph: "≡", cls: "ic-cfg" };
  if (["py", "php", "sql", "sh", "bat", "cmd", "ps1", "rs", "go", "java", "cs", "c", "cpp", "h"].includes(e))
    return { glyph: "λ", cls: "ic-code" };
  return { glyph: "·", cls: "ic-other" };
}

/** 狀態列與選單用的編碼清單（值為 encoding_rs 名稱） */
export const ENCODINGS: { value: string; label: string }[] = [
  { value: "UTF-8", label: "UTF-8" },
  { value: "UTF-16LE", label: "UTF-16 LE" },
  { value: "UTF-16BE", label: "UTF-16 BE" },
  { value: "Big5", label: "繁體中文 (Big5)" },
  { value: "GBK", label: "簡體中文 (GBK)" },
  { value: "gb18030", label: "簡體中文 (GB18030)" },
  { value: "Shift_JIS", label: "日文 (Shift_JIS)" },
  { value: "EUC-JP", label: "日文 (EUC-JP)" },
  { value: "EUC-KR", label: "韓文 (EUC-KR)" },
  { value: "windows-1252", label: "西歐 (Windows-1252)" },
  { value: "windows-1251", label: "斯拉夫文 (Windows-1251)" },
];

export function encodingLabel(enc: string, bom: boolean): string {
  const found = ENCODINGS.find((e) => e.value.toLowerCase() === enc.toLowerCase());
  const base = found ? found.label : enc;
  return bom && enc.toUpperCase().startsWith("UTF-8") ? base + " (BOM)" : base;
}
