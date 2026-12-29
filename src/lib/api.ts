// 與 Rust 後端溝通的介面。所有讀寫檔案都經過這裡。
import { invoke } from "@tauri-apps/api/core";

export type Eol = "CRLF" | "LF" | "CR";

export interface TextFile {
  content: string;
  encoding: string; // encoding_rs 的名稱，例如 UTF-8、Big5、UTF-16LE
  bom: boolean;
  eol: Eol | "NONE"; // NONE = 檔案沒有換行，改用設定的預設值
  mixedEol: boolean; // 檔案裡混用多種換行
  lossy: boolean; // 有無法用此編碼解讀的位元組
  mtime: number;
  size: number;
}

export interface DirEntry {
  name: string;
  path: string;
  isDir: boolean;
}

export interface FileStat {
  exists: boolean;
  isDir: boolean;
  mtime: number;
  size: number;
}

export interface SearchHit {
  path: string;
  line: number; // 從 1 開始；Word／PDF 為 0
  col: number; // 從 0 開始（以字元計）
  len: number;
  text: string;
  snipCol: number; // 符合處在 text 片段中的位置
}

export interface SearchResult {
  hits: SearchHit[];
  truncated: boolean;
  filesScanned: number;
}

export interface SearchOptions {
  query: string;
  caseSensitive: boolean;
  wholeWord: boolean;
  regex: boolean;
  includeDocs: boolean;
  showHidden: boolean;
}

export interface AiMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface AiPiece {
  path: string;
  fromLog: boolean; // 來自問答紀錄（否則是原始文件）
  text: string;
}

export interface AiKnowledge {
  pieces: AiPiece[];
  usedMode: "full" | "search";
  files: number;
  totalChars: number;
  truncated: boolean;
  /** 看起來是放帳號密碼、金鑰而沒有讀取的檔案與資料夾（資料夾路徑以「\」結尾） */
  skipped: string[];
}

/** 後端錯誤：code 用來判斷種類，message 給使用者看 */
export interface AppError {
  code: string;
  message: string;
  chars?: string[];
}

export function asAppError(e: unknown): AppError {
  if (e && typeof e === "object" && "code" in e) return e as AppError;
  return { code: "UNKNOWN", message: String(e) };
}

export const api = {
  readText: (path: string, encoding?: string) =>
    invoke<TextFile>("read_text_file", { path, encoding: encoding ?? null }),
  writeText: (path: string, content: string, encoding: string, bom: boolean, eol: Eol) =>
    invoke<FileStat>("write_text_file", { path, content, encoding, bom, eol }),
  readBinary: async (path: string): Promise<ArrayBuffer> => {
    const r = await invoke<ArrayBuffer | number[]>("read_binary_file", { path });
    return r instanceof ArrayBuffer ? r : new Uint8Array(r).buffer;
  },
  writeBinaryBase64: (path: string, base64: string) =>
    invoke<FileStat>("write_binary_file", { path, base64 }),
  stat: (path: string) => invoke<FileStat>("stat_path", { path }),
  listDir: (path: string, showHidden: boolean) =>
    invoke<DirEntry[]>("list_dir", { path, showHidden }),
  watch: (path: string) => invoke<void>("watch_folder", { path }),
  unwatch: (path: string) => invoke<void>("unwatch_folder", { path }),
  setWatchShowHidden: (show: boolean) => invoke<void>("set_watch_show_hidden", { show }),
  search: (roots: string[], opts: SearchOptions) =>
    invoke<SearchResult>("search_in_folders", { roots, opts }),
  createFile: (path: string) => invoke<void>("create_file", { path }),
  createDir: (path: string) => invoke<void>("create_dir", { path }),
  rename: (from: string, to: string) => invoke<void>("rename_path", { from, to }),
  trash: (path: string) => invoke<void>("trash_path", { path }),
  reveal: (path: string) => invoke<void>("reveal_in_explorer", { path }),
  openDefault: (path: string) => invoke<void>("open_with_default", { path }),
  loadConfig: () => invoke<string | null>("load_config"),
  saveConfig: (json: string) => invoke<void>("save_config", { json }),
  recoveryWrite: (id: string, json: string) => invoke<void>("recovery_write", { id, json }),
  recoveryList: () => invoke<string[]>("recovery_list"),
  recoveryRemove: (id: string) => invoke<void>("recovery_remove", { id }),
  launchArgs: () => invoke<string[]>("launch_args"),
  wordAvailable: () => invoke<boolean>("word_available"),
  docxToPdfViaWord: (src: string, dst: string) =>
    invoke<void>("docx_to_pdf_via_word", { src, dst }),
  htmlToPdf: (html: string, baseDir: string, dst: string) =>
    invoke<void>("html_to_pdf", { html, baseDir, dst }),
  checkEncodable: (content: string, encoding: string) =>
    invoke<string[]>("check_encodable", { content, encoding }),
  aiListModels: (apiKey: string) => invoke<string[]>("ai_list_models", { apiKey }),
  aiChat: (id: string, apiKey: string, model: string, messages: AiMessage[]) =>
    invoke<string>("ai_chat", { id, apiKey, model, messages }),
  aiCancel: (id: string) => invoke<void>("ai_cancel", { id }),
  aiKnowledge: (req: { id: string; root: string; query: string; mode: string; exclude: string | null }) =>
    invoke<AiKnowledge>("ai_knowledge", { req }),
};
