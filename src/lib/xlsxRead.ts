// 讀取 Excel 檔。
// 讀取套件（SheetJS）只認得英數字與底線的標籤前綴；有些程式產生的檔案前綴含「-」「.」等字元
//（例如 <my-ns:worksheet>），套件會開啟失敗或讀成空白。遇到這種檔案時，先在記憶體裡把前綴改名再讀，不動原檔。
import * as XLSX from "xlsx";

type Files = Record<string, { content?: Uint8Array }>;

/** 標籤前綴含有套件不認得的字元 */
const isOdd = (prefix: string) => !/^\w+$/.test(prefix);

/** 檔案第一個標籤的前綴是不是套件不認得的寫法（只看開頭一小段） */
function oddRoot(content: Uint8Array | undefined): boolean {
  if (!content) return false;
  const name = /<(?![?!])([^\s<>/]+)/.exec(new TextDecoder().decode(content.subarray(0, 4096)))?.[1] ?? "";
  const i = name.indexOf(":");
  return i > 0 && isOdd(name.slice(0, i));
}

/** 把一份 XML 裡套件不認得的前綴改成英數字；只改標籤名稱與屬性名稱，不動內容文字與屬性值 */
function renamePrefixes(xml: string): string {
  const names = new Map<string, string>();
  const rename = (prefix: string) => {
    if (!isOdd(prefix)) return prefix;
    let to = names.get(prefix);
    if (!to) {
      let n = names.size;
      do to = `e8ns${n++}`; while (xml.includes(to));
      names.set(prefix, to);
    }
    return to;
  };
  // 註解、CDATA、處理指令原樣保留
  return xml.replace(/<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\?[\s\S]*?\?>|<[^\s<>!?](?:[^<>"']|"[^"]*"|'[^']*')*>/g, (tag) => {
    if (/^<[!?]/.test(tag)) return tag;
    return tag
      .replace(/^(<\/?)([^\s<>/:="']+):/, (_, open: string, p: string) => open + rename(p) + ":")
      // 屬性：xmlns:前綴="…" 改宣告的名稱，前綴:名稱="…" 改前綴
      .replace(/(\s)([^\s<>/:="']+):([^\s<>/:="']+)(\s*=\s*(?:"[^"]*"|'[^']*'))/g, (_, sp: string, p: string, name: string, rest: string) =>
        p === "xmlns" ? `${sp}xmlns:${rename(name)}${rest}` : `${sp}${rename(p)}:${name}${rest}`);
  });
}

/** 改好前綴的檔案內容；不是 .xlsx 類的檔案或沒有需要改的前綴時回傳 null */
function fixPrefixes(buf: ArrayBuffer): Uint8Array | null {
  const zip = XLSX.CFB.read(new Uint8Array(buf), { type: "array" });
  const names: string[] = zip.FullPaths;
  if (!names.some((n) => /(^|\/)xl\/workbook\.xml$/i.test(n))) return null;
  let changed = false;
  names.forEach((name, i) => {
    const file = zip.FileIndex[i];
    if (!/\.(xml|rels)$/i.test(name) || !file.content) return;
    const xml = new TextDecoder().decode(new Uint8Array(file.content));
    const next = renamePrefixes(xml);
    if (next === xml) return;
    file.content = new TextEncoder().encode(next);
    file.size = file.content.length;
    changed = true;
  });
  return changed ? new Uint8Array(XLSX.CFB.write(zip, { fileType: "zip", type: "array" })) : null;
}

/** 讀取 Excel 檔（附上檔內的原始檔案 files，用來讀凍結窗格） */
export function readWorkbook(buf: ArrayBuffer, opts: XLSX.ParsingOptions = {}): XLSX.WorkBook {
  const read = (data: ArrayBuffer | Uint8Array) => XLSX.read(data, { ...opts, type: "array", bookFiles: true });
  let book: XLSX.WorkBook;
  try {
    book = read(buf);
  } catch (e) {
    let fixed: Uint8Array | null = null;
    try {
      fixed = fixPrefixes(buf);
    } catch {
      /* 不是壓縮檔或檔案損壞：回報原本的錯誤 */
    }
    if (!fixed) throw e;
    return read(fixed);
  }
  // 只有工作表等部分檔案用了這種前綴時，套件不會報錯，但會讀成空白
  const files = (book as unknown as { files?: Files }).files ?? {};
  if (Object.keys(files).some((n) => /^\/?xl\/.*\.xml$/i.test(n) && oddRoot(files[n]?.content))) {
    const fixed = fixPrefixes(buf);
    if (fixed) return read(fixed);
  }
  return book;
}
