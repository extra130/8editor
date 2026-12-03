// Markdown 預覽框架（preview-frame.html）內執行的程式。
// 預覽內容與流程圖都在這個框架裡顯示與繪製，受框架自己的安全設定管制：
// 未允許載入網路圖片時（網址帶 remote=0），框架只准顯示本機與內嵌圖片，任何寫法的網路圖片都不會下載。
import { renderMermaidIn, setMermaidTheme } from "./lib/markdown";

const allowRemote = new URLSearchParams(location.search).get("remote") === "1";
const LOCAL_IMG = "'self' asset: http://asset.localhost data: blob:";
const meta = document.createElement("meta");
meta.httpEquiv = "Content-Security-Policy";
meta.content = [
  `img-src ${LOCAL_IMG}${allowRemote ? " https: http:" : ""}`,
  "media-src 'self' asset: http://asset.localhost blob: data:",
  "font-src 'self' data: blob:",
  "object-src 'none'",
  "frame-src 'none'",
  "form-action 'none'",
].join("; ");
document.head.prepend(meta);

let blockedCount = 0;
document.addEventListener("securitypolicyviolation", (e) => {
  if (e.effectiveDirective === "img-src") blockedCount++;
});

declare global {
  interface Window {
    e8Preview?: { render(html: string, dark: boolean): Promise<void> };
  }
}

window.e8Preview = {
  /** 顯示已清洗過的 HTML，並把其中的流程圖畫出來 */
  async render(html: string, dark: boolean) {
    const el = document.querySelector<HTMLElement>(".md-preview")!;
    el.innerHTML = html;
    setMermaidTheme(dark);
    await renderMermaidIn(el, () => blockedCount);
  },
};
