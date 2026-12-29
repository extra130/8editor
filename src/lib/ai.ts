// AI 知識庫：問答紀錄檔的讀寫、模型選擇、組出要送給 DeepSeek 的內容
import { api, type AiKnowledge, type AiMessage } from "./api";
import { useStore } from "../store";
import { join, basename } from "./path";

/** 每個分類資料夾底下放問答紀錄的子資料夾（與後端 ai.rs 的 LOG_DIR 相同） */
export const AI_LOG_DIR = "AI問答紀錄";

/** 分類右鍵「詢問這個知識庫」：detail 為分類 id */
export const AI_OPEN_EVENT = "ai-open";

export interface AiSource {
  path: string;
  fromLog: boolean; // 問答紀錄（否則是原始文件）
}

export interface AiTurn {
  q: string;
  a: string;
  sources: AiSource[];
}

export interface AiConversation {
  path: string | null; // null = 還沒存檔（第一個問題還沒問完）
  title: string;
  created: string;
  include: boolean; // 是否納入知識庫
  turns: AiTurn[];
}

export function logDir(root: string): string {
  return join(root, AI_LOG_DIR);
}

// ───── 檔案格式 ─────
// 開頭設定區記錄是否納入知識庫；每個問與答前面有標記行，讀回來續問時用來切開

const Q_MARK = "<!-- ai:q -->";
const A_MARK = "<!-- ai:a -->";
const SRC_MARK = "<!-- ai:sources -->";
const SRC_LABEL = { doc: "原始文件", log: "問答紀錄" };

// 問題或回答裡剛好有一整行和標記相同時，前面加「\」存檔，讀回來再去掉，避免被當成分段標記
const MARK_LINE = /^(\s*)(\\*<!-- ai:(?:q|a|sources) -->\s*)$/;
const ESCAPED_MARK_LINE = /^(\s*)\\(\\*<!-- ai:(?:q|a|sources) -->\s*)$/;

function escapeMarks(text: string): string {
  return text.split(/\r?\n/).map((l) => l.replace(MARK_LINE, "$1\\$2")).join("\n");
}

function unescapeMarks(text: string): string {
  return text.split("\n").map((l) => l.replace(ESCAPED_MARK_LINE, "$1$2")).join("\n");
}

export function serializeConversation(c: AiConversation): string {
  const out = ["---", "8editor-ai: 1", `include: ${c.include}`, `created: ${c.created}`, "---", "", `# ${c.title}`, ""];
  for (const t of c.turns) {
    out.push(Q_MARK, "## 問", "", escapeMarks(t.q.trim()), "", A_MARK, "## 答", "", escapeMarks(t.a.trim()), "");
    if (t.sources.length) {
      out.push(SRC_MARK, "參考來源：", "");
      for (const s of t.sources) out.push(`- ${s.fromLog ? SRC_LABEL.log : SRC_LABEL.doc}：${s.path}`);
      out.push("");
    }
  }
  return out.join("\n");
}

export function parseConversation(path: string, text: string): AiConversation {
  const lines = text.replace(/^﻿/, "").split(/\r?\n/);
  let include = false;
  let created = "";
  let i = 0;
  if (lines[0]?.trim() === "---") {
    for (i = 1; i < lines.length && lines[i].trim() !== "---"; i++) {
      const m = /^(\w[\w-]*):\s*(.*)$/.exec(lines[i].trim());
      if (m?.[1] === "include") include = m[2] === "true";
      if (m?.[1] === "created") created = m[2];
    }
    i++;
  }
  let title = "";
  const turns: AiTurn[] = [];
  let part: "none" | "q" | "a" | "src" = "none";
  let buf: string[] = [];
  const flush = () => {
    const t = turns[turns.length - 1];
    // 去掉標記後面的「## 問」「## 答」標題
    const body = unescapeMarks(buf.join("\n").replace(/^\s*## (問|答)\s*\n?/, "").trim());
    if (part === "q") turns.push({ q: body, a: "", sources: [] });
    else if (part === "a" && t) t.a = body;
    else if (part === "src" && t) {
      for (const l of buf) {
        const m = /^- (原始文件|問答紀錄)：(.+)$/.exec(l.trim());
        if (m) t.sources.push({ path: m[2].trim(), fromLog: m[1] === SRC_LABEL.log });
      }
    }
    buf = [];
  };
  for (; i < lines.length; i++) {
    const l = lines[i];
    const mark = l.trim();
    if (mark === Q_MARK || mark === A_MARK || mark === SRC_MARK) {
      flush();
      part = mark === Q_MARK ? "q" : mark === A_MARK ? "a" : "src";
      continue;
    }
    if (part === "none") {
      if (!title && l.startsWith("# ")) title = l.slice(2).trim();
      continue;
    }
    buf.push(l);
  }
  flush();
  return { path, title: title || basename(path).replace(/\.md$/i, ""), created, include, turns };
}

export interface AiConvSummary {
  path: string;
  title: string;
  created: string;
  include: boolean;
  turns: number;
}

/** 列出分類底下的問答紀錄（新的在前） */
export async function listConversations(root: string): Promise<AiConvSummary[]> {
  const dir = logDir(root);
  const st = await api.stat(dir);
  if (!st.exists || !st.isDir) return [];
  const entries = await api.listDir(dir, false);
  const out: AiConvSummary[] = [];
  for (const e of entries) {
    if (e.isDir || !/\.md$/i.test(e.name)) continue;
    try {
      const text = (await api.readText(e.path)).content;
      if (!isOwnLog(text)) continue; // 不是 8editor 建立的檔案（例如自己放進來的 md），不列出、不處理
      const c = parseConversation(e.path, text);
      out.push({ path: e.path, title: c.title, created: c.created, include: c.include, turns: c.turns.length });
    } catch {
      /* 讀不到的檔案略過 */
    }
  }
  out.sort((a, b) => basename(b.path).localeCompare(basename(a.path)));
  return out;
}

/** 檔案開頭設定區有「8editor-ai: 1」才是 8editor 建立的問答紀錄 */
export function isOwnLog(text: string): boolean {
  const m = /^﻿?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text);
  return !!m && m[1].split(/\r?\n/).some((l) => l.trim() === "8editor-ai: 1");
}

const NOT_OWN = "這個檔案不是 8editor 建立的問答紀錄，為了保護你的檔案，不會讀取、修改或刪除。";

/** 讀出檔案並確認是 8editor 建立的問答紀錄，不是就停止 */
async function readOwnLog(path: string) {
  const f = await api.readText(path);
  if (!isOwnLog(f.content)) throw { code: "AI_NOT_OWN", message: NOT_OWN };
  return f;
}

export async function loadConversation(path: string): Promise<AiConversation> {
  return parseConversation(path, (await readOwnLog(path)).content);
}

/** 刪除對話（移到資源回收筒）：刪除前再確認一次是 8editor 建立的檔案 */
export async function deleteConversation(path: string): Promise<void> {
  await readOwnLog(path);
  await api.trash(path);
}

function pad(n: number) {
  return String(n).padStart(2, "0");
}

export function nowText(d = new Date()): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** 對話存檔：新的對話第一次存檔時，用「日期 時間 第一句問題.md」建立檔案 */
export async function saveConversation(root: string, c: AiConversation): Promise<AiConversation> {
  const s = useStore.getState().config.settings;
  let path = c.path;
  if (!path) {
    const dir = logDir(root);
    const st = await api.stat(dir);
    if (!st.exists) await api.createDir(dir);
    const name = c.created.replace(/:/g, "") + " " + safeName(c.title);
    path = join(dir, name + ".md");
    for (let n = 2; (await api.stat(path)).exists; n++) path = join(dir, `${name} (${n}).md`);
  } else {
    // 續問時整份重寫：寫入前再確認這個檔案仍是 8editor 建立的（期間可能被換成別的檔案）
    await readOwnLog(path);
  }
  await api.writeText(path, serializeConversation(c), "UTF-8", s.newFileBom, s.newFileEol);
  return { ...c, path };
}

function safeName(t: string): string {
  const s = t.replace(/[\\/:*?"<>|\r\n\t]/g, " ").replace(/\s+/g, " ").trim().replace(/[. ]+$/, "");
  return [...s].slice(0, 30).join("") || "問答";
}

export function titleOf(q: string): string {
  const first = q.trim().split(/\r?\n/)[0] ?? "";
  return [...first].slice(0, 40).join("") || "問答";
}

/** 切換「納入知識庫」：只改檔案開頭設定區的 include 那一行 */
export async function setInclude(path: string, include: boolean): Promise<void> {
  const f = await readOwnLog(path);
  // 只在開頭設定區裡改；設定區沒有 include 這行就補在最後
  const m = /^(﻿?---\r?\n)([\s\S]*?)(\r?\n---(?:\r?\n|$))/.exec(f.content);
  if (!m) return;
  const nl = f.content.includes("\r\n") ? "\r\n" : "\n";
  const lines = m[2].split(/\r?\n/);
  const i = lines.findIndex((l) => /^include:/.test(l.trim()));
  if (i >= 0) lines[i] = `include: ${include}`;
  else lines.push(`include: ${include}`);
  const next = m[1] + lines.join(nl) + m[3] + f.content.slice(m[0].length);
  if (next === f.content) return;
  await api.writeText(path, next, f.encoding, f.bom, f.eol === "NONE" ? "CRLF" : f.eol);
}

// ───── 模型 ─────

let modelCache: { key: string; models: string[] } | null = null;

export async function fetchModels(apiKey: string, refresh = false): Promise<string[]> {
  if (!refresh && modelCache?.key === apiKey) return modelCache.models;
  const models = await api.aiListModels(apiKey);
  modelCache = { key: apiKey, models };
  return models;
}

/**
 * 「自動」時用的模型：名稱含 flash 的模型中排序最後（版本號最大）的一個。
 * 實作假設：沒有 flash 模型時改用 deepseek-chat，清單裡也沒有就用清單第一個。
 */
export function pickDefaultModel(models: string[]): string {
  const flash = models.filter((m) => m.toLowerCase().includes("flash"));
  if (flash.length) return [...flash].sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).pop()!;
  if (models.includes("deepseek-chat") || models.length === 0) return "deepseek-chat";
  return models[0];
}

export async function resolveModel(): Promise<string> {
  const s = useStore.getState().config.settings;
  if (s.aiModel) return s.aiModel;
  return pickDefaultModel(await fetchModels(s.aiApiKey));
}

// ───── 組出送給 AI 的內容 ─────

const SYSTEM_PROMPT = `你是使用者的知識庫助理。請優先根據下面提供的「資料」回答問題。
- 資料沒有提到的內容，請先明白說明「資料中沒有」，需要時再補充一般知識並註明是一般知識。
- 引用資料時，在句子後面標註資料編號，例如 [1]、[2]。
- 請使用繁體中文回答。`;

/**
 * 續問時最多送出的歷史問答字數（實作假設，非已確認業務規則）：
 * 知識庫資料最多 8 萬字，加上歷史 3 萬字，避免超過模型一次能收的長度
 */
const HISTORY_LIMIT = 30_000;

/** 組出送給 AI 的訊息；dropped 是因為對話太長而沒有送出的最早幾輪問答數 */
export function buildMessages(
  k: AiKnowledge, root: string, history: AiTurn[], question: string,
): { messages: AiMessage[]; dropped: number } {
  const rel = (p: string) => (p.toLowerCase().startsWith(root.toLowerCase()) ? p.slice(root.length).replace(/^[\\/]/, "") : p);
  let ctx = "";
  if (k.pieces.length === 0) {
    ctx = "（這個分類沒有找到與問題相關的資料）";
  } else {
    ctx = k.pieces
      .map((p, i) => `=== 資料 [${i + 1}]（${p.fromLog ? SRC_LABEL.log : SRC_LABEL.doc}）${rel(p.path)} ===\n${p.text.trim()}`)
      .join("\n\n");
  }
  const how = k.usedMode === "full" ? "以下是分類資料夾中的全部資料" : "以下是依問題從分類資料夾搜尋到的相關段落";
  const msgs: AiMessage[] = [{ role: "system", content: `${SYSTEM_PROMPT}\n\n${how}：\n\n${ctx}` }];
  // 從最新的一輪往前算，超過上限的較早問答不送
  let start = history.length;
  let used = 0;
  for (let i = history.length - 1; i >= 0; i--) {
    const n = history[i].q.length + history[i].a.length;
    if (used + n > HISTORY_LIMIT) break;
    used += n;
    start = i;
  }
  for (const t of history.slice(start)) {
    msgs.push({ role: "user", content: t.q }, { role: "assistant", content: t.a });
  }
  msgs.push({ role: "user", content: question });
  return { messages: msgs, dropped: start };
}

/** 回答中有標註 [n] 就列出那些資料；都沒標註就列出這次提供的全部資料 */
export function sourcesOf(k: AiKnowledge, answer: string): AiSource[] {
  const cited = new Set<number>();
  for (const m of answer.matchAll(/\[(\d{1,3})\]/g)) {
    const n = Number(m[1]);
    if (n >= 1 && n <= k.pieces.length) cited.add(n - 1);
  }
  const idx = cited.size ? [...cited].sort((a, b) => a - b) : k.pieces.map((_, i) => i);
  const seen = new Set<string>();
  const out: AiSource[] = [];
  for (const i of idx) {
    const p = k.pieces[i];
    if (seen.has(p.path.toLowerCase())) continue;
    seen.add(p.path.toLowerCase());
    out.push({ path: p.path, fromLog: p.fromLog });
  }
  return out;
}
