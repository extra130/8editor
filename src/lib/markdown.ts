// Markdown 轉 HTML：預覽與匯出共用同一套規則，匯出結果與預覽一致
import MarkdownIt from "markdown-it";
import taskLists from "markdown-it-task-lists";
import mermaid from "mermaid";
import DOMPurify from "dompurify";
import { convertFileSrc } from "@tauri-apps/api/core";
import { join, normalizePath } from "./path";

let mermaidTheme: "dark" | "default" = "dark";
let mermaidSeq = 0;

export function setMermaidTheme(dark: boolean) {
  mermaidTheme = dark ? "dark" : "default";
  mermaid.initialize({ startOnLoad: false, theme: mermaidTheme, securityLevel: "strict" });
}
setMermaidTheme(true);

export function isMermaidDark() {
  return mermaidTheme === "dark";
}

function isExternal(src: string) {
  return /^(https?:|data:|blob:|mailto:|#)/i.test(src);
}

export function resolveLocal(src: string, baseDir: string | null): string | null {
  if (isExternal(src)) return null;
  let s = src;
  try {
    s = decodeURIComponent(src);
  } catch {
    /* 保持原樣 */
  }
  s = s.replace(/^file:\/\/\/?/i, "");
  // 消去「..」：WebView 的本機檔案網址不接受含「..」的路徑；點連結開檔時也能對到已開啟的同一個分頁
  if (/^[A-Za-z]:[\\/]/.test(s) || s.startsWith("\\\\")) return normalizePath(s);
  if (!baseDir) return null;
  return normalizePath(join(baseDir, s.replace(/\//g, "\\")));
}

function createMd(mode: "preview" | "export", baseDir: string | null) {
  const md = new MarkdownIt({ html: true, linkify: true, typographer: false });
  md.use(taskLists, { enabled: false });

  // 預覽時把本機圖片轉成 WebView 可讀的網址；匯出時保留原本路徑
  const defaultImage = md.renderer.rules.image!;
  md.renderer.rules.image = (tokens, idx, options, env, self) => {
    const token = tokens[idx];
    const src = String(token.attrGet("src") ?? "");
    if (mode === "preview") {
      const local = resolveLocal(src, baseDir);
      if (local) token.attrSet("src", convertFileSrc(local));
    }
    return defaultImage(tokens, idx, options, env, self);
  };

  // mermaid 區塊先輸出成佔位，再非同步畫成 SVG
  const defaultFence = md.renderer.rules.fence!;
  md.renderer.rules.fence = (tokens, idx, options, env, self) => {
    const token = tokens[idx];
    if (token.info.trim().toLowerCase() === "mermaid") {
      return `<div class="mermaid-block" data-code="${encodeURIComponent(token.content)}"></div>`;
    }
    return defaultFence(tokens, idx, options, env, self);
  };
  return md;
}

/**
 * 清除檔案內嵌 HTML 中會執行的部分（script、onerror 等事件、javascript: 連結、iframe 等），
 * 保留一般排版標籤。開啟別人提供的 Markdown 時，避免其中的程式碼在本程式內執行。
 * 預覽時 <style> 標籤也移除，匯出時保留。
 */
function sanitize(html: string, keepStyleTags = false): string {
  const forbid = ["iframe", "frame", "object", "embed", "form"];
  if (!keepStyleTags) forbid.push("style");
  return DOMPurify.sanitize(html, { FORBID_TAGS: forbid });
}

export function renderMarkdown(text: string, baseDir: string | null): string {
  const html = sanitize(createMd("preview", baseDir).render(text));
  // 文件中直接寫的 HTML 圖片、影音（例如 <img src="a.png" width="100">）也把本機路徑轉成可顯示的網址；
  // Markdown 圖片語法已在上面轉過，網址開頭是 http:，不會重複轉換
  if (!/<(img|video|audio|source|track)\b/i.test(html)) return html;
  const t = document.createElement("template");
  t.innerHTML = html;
  t.content.querySelectorAll("img, video, audio, source, track").forEach((el) => {
    for (const a of ["src", "poster"]) {
      const v = el.getAttribute(a);
      const local = v ? resolveLocal(v, baseDir) : null;
      if (local) el.setAttribute(a, convertFileSrc(local));
    }
  });
  return t.innerHTML;
}

/**
 * 把容器內的 mermaid 佔位畫成圖。
 * blockedCount：預覽框架提供的「被安全設定擋下的圖片數」。畫圖失敗且期間有圖片被擋時，
 * 代表是流程圖裡的網路圖片尚未允許載入，改顯示說明而非語法錯誤。
 */
export async function renderMermaidIn(container: HTMLElement, blockedCount?: () => number) {
  const blocks = Array.from(container.querySelectorAll<HTMLElement>(".mermaid-block"));
  // 文件中一般圖片被擋的通知會稍後才送達；先等它們送完，才不會被算成流程圖的圖片
  if (blockedCount && blocks.length > 0) await new Promise((r) => setTimeout(r, 50));
  for (const el of blocks) {
    const code = decodeURIComponent(el.dataset.code ?? "");
    const before = blockedCount?.() ?? 0;
    const id = `mmd-${++mermaidSeq}`;
    try {
      const { svg } = await mermaid.render(id, code);
      el.innerHTML = svg;
    } catch (e) {
      // 失敗時 mermaid 會把錯誤圖留在頁面最後，移除
      el.ownerDocument.getElementById(`d${id}`)?.remove();
      // 擋下圖片的通知稍後才送達，等一下再判斷
      if (blockedCount) await new Promise((r) => setTimeout(r, 0));
      el.innerHTML = blockedCount && blockedCount() > before
        ? `<pre class="mermaid-error">這個流程圖含有網路圖片，按「載入網路圖片」後才會顯示。</pre>`
        : `<pre class="mermaid-error">流程圖語法錯誤：${escapeHtml(String(e))}</pre>`;
    }
  }
}

function escapeHtml(s: string) {
  return s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
}

export const EXPORT_CSS = `
body{font-family:"Microsoft JhengHei","Segoe UI",sans-serif;line-height:1.7;color:#1f1f1f;max-width:900px;margin:32px auto;padding:0 24px;}
h1,h2{border-bottom:1px solid #ddd;padding-bottom:.3em}
code{font-family:Consolas,"Cascadia Mono",monospace;background:#f2f2f2;padding:.1em .35em;border-radius:3px}
pre{background:#f5f5f5;padding:12px 14px;border-radius:6px;overflow:auto}
pre code{background:none;padding:0}
table{border-collapse:collapse;margin:12px 0}
th,td{border:1px solid #ccc;padding:6px 10px}
th{background:#f0f0f0}
blockquote{margin:0;padding:0 1em;color:#555;border-left:4px solid #ddd}
img{max-width:100%}
ul.contains-task-list{list-style:none;padding-left:1.2em}
@media print{body{margin:0;max-width:none}}
`;

/** 匯出用完整 HTML（流程圖已畫成 SVG，圖片保留相對路徑） */
export async function renderMarkdownForExport(text: string, title: string): Promise<string> {
  // 匯出檔保留文件自己寫的 <style>（只在匯出的 HTML／PDF 內生效）
  const body = sanitize(createMd("export", null).render(text), true);
  // 放在不顯示的獨立文件裡處理：不會套用到程式畫面、不會蓋住程式，也不會在這時下載網路圖片。
  // 流程圖由 mermaid 在自己的暫存元素量尺寸，畫好的 SVG 再填回這裡
  const holder = document.implementation.createHTMLDocument("").body;
  holder.innerHTML = body;
  const prev = mermaidTheme;
  setMermaidTheme(false);
  try {
    await renderMermaidIn(holder);
  } finally {
    setMermaidTheme(prev === "dark");
  }
  return `<!DOCTYPE html>
<html lang="zh-Hant"><head><meta charset="UTF-8"><title>${escapeHtml(title)}</title>
<style>${EXPORT_CSS}</style></head><body>
${holder.innerHTML}
</body></html>`;
}
