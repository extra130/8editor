// Markdown 預覽：內容改變後稍等一下再重畫，打字時不卡
//
// 預覽內容放在獨立的框架（preview-frame.html）裡，框架有自己的安全設定（見 src/previewFrame.ts）：
// - 未按「載入網路圖片」前，框架內只准顯示本機圖片與內嵌圖片，網路圖片不論怎麼寫都不會下載，
//   流程圖也在框架內繪製，同樣受管制。
// - 文件內容的樣式只影響框架內部，蓋不到程式其他畫面。
// - 文件內嵌的程式碼已在 renderMarkdown 清除，框架也只准執行本程式自己的程式檔。
import { useCallback, useEffect, useRef, useState } from "react";
import { isMermaidDark, renderMarkdown, resolveLocal } from "../lib/markdown";
import { openPath } from "../lib/docs";
import { api } from "../lib/api";
import { dirname } from "../lib/path";
import { FindBar, useFindBar } from "./FindBar";
import { useStore } from "../store";

// 已按「載入網路圖片」的分頁（只在這次執行期間有效）
const remoteAllowedTabs = new Set<string>();

const FRAME_PAGE = "/preview-frame.html";

/** 把程式的樣式表與主題設定（深色／亮色）複製到框架內 */
function syncLook(doc: Document) {
  doc.documentElement.dataset.theme = document.documentElement.dataset.theme ?? "";
  doc.documentElement.setAttribute("style", document.documentElement.getAttribute("style") ?? "");
  let css = "";
  for (const sheet of Array.from(document.styleSheets)) {
    try {
      css += Array.from(sheet.cssRules).map((r) => r.cssText).join("\n") + "\n";
    } catch {
      /* 讀不到的樣式表略過 */
    }
  }
  let el = doc.getElementById("e8-app-css") as HTMLStyleElement | null;
  if (!el) {
    el = doc.createElement("style");
    el.id = "e8-app-css";
    doc.head.prepend(el);
  }
  el.textContent = css;
}

export function MarkdownPreview({ tabId, text, path }: { tabId: string; text: string; path: string | null }) {
  const frame = useRef<HTMLIFrameElement>(null);
  // 框架內的 .md-preview（搜尋列以此為範圍）
  const ref = useRef<HTMLElement | null>(null);
  const [frameDoc, setFrameDoc] = useState<Document | null>(null);
  // 預覽只會顯示在目前分頁，Ctrl+F 由 App 在「預覽」模式送出
  const find = useFindBar(true);
  // 網路圖片預設不載入，使用者按「載入網路圖片」後才載入（依分頁記錄，切換分頁或模式不會遺失）
  const [, setAllowTick] = useState(0);
  // 切換深色／亮色時重畫，流程圖才會換成對應配色
  const theme = useStore((s) => s.config.settings.theme);
  const allowRemote = remoteAllowedTabs.has(tabId);
  // 記下被擋的是哪個分頁，切換分頁時不會短暫顯示上一個分頁的提示列
  const [blockedTab, setBlockedTab] = useState<string | null>(null);
  const tabRef = useRef(tabId);
  tabRef.current = tabId;
  const pathRef = useRef(path);
  pathRef.current = path;
  // 連續導回預覽頁的次數；預覽頁本身載入失敗時不會無限重載
  const reloadTries = useRef(0);

  // 連結：網址用預設瀏覽器開，本機檔案在本程式開
  const onClick = useCallback((e: MouseEvent) => {
    // 一般連結與圖片熱區（<area>）；SVG 連結可能用舊式的 xlink:href。沒有連結網址的錨點（例如 <a name="top">）不處理
    const a = (e.target as Element | null)?.closest?.("a, area");
    const href = a?.getAttribute("href") ?? a?.getAttributeNS("http://www.w3.org/1999/xlink", "href") ?? null;
    if (!a || href === null) return;
    e.preventDefault();
    if (href.startsWith("#")) {
      const id = decodeURIComponent(href.slice(1));
      ref.current?.querySelector(`[id="${CSS.escape(id)}"]`)?.scrollIntoView();
      return;
    }
    if (/^(https?:|mailto:)/i.test(href)) {
      void api.openDefault(href);
      return;
    }
    const p = pathRef.current;
    const local = resolveLocal(href.split("#")[0], p ? dirname(p) : null);
    if (!local) return;
    // 指向資料夾的連結不做任何事（空連結 [文字]() 也會解析成文件所在資料夾）
    void api.stat(local).then(
      (s) => { if (!s.isDir) void openPath(local); },
      () => void openPath(local),
    );
  }, []);

  // 框架載入完成：套樣式、接上點擊、快捷鍵、被擋下網路圖片的通知
  const onLoad = () => {
    const f = frame.current;
    const win = f?.contentWindow;
    if (!f || !win) return;
    // 框架只能顯示預覽頁；若被任何方式帶到別的網址（離開了預覽的安全設定），立刻導回。
    // 跳到其他網站時讀不到網址（會丟出例外）；被安全設定擋下時網址看似正常但預覽程式沒有執行，都要重新載入
    let ready = false;
    try {
      ready = win.location.pathname === FRAME_PAGE && !!win.e8Preview;
    } catch {
      ready = false;
    }
    if (!ready) {
      if (reloadTries.current++ < 3) f.src = `${FRAME_PAGE}?remote=${remoteAllowedTabs.has(tabRef.current) ? 1 : 0}`;
      return;
    }
    reloadTries.current = 0;
    const doc = f.contentDocument;
    if (!doc || !win.e8Preview) return;
    syncLook(doc);
    ref.current = doc.querySelector<HTMLElement>(".md-preview");
    doc.addEventListener("click", onClick);
    // 框架內按的快捷鍵（Ctrl+S、Ctrl+F、Ctrl+W 等）轉給程式處理
    doc.addEventListener("keydown", (e) => {
      const ev = new KeyboardEvent("keydown", {
        key: e.key, code: e.code, ctrlKey: e.ctrlKey, shiftKey: e.shiftKey, altKey: e.altKey, metaKey: e.metaKey,
        repeat: e.repeat, bubbles: true, cancelable: true,
      });
      window.dispatchEvent(ev);
      if (ev.defaultPrevented) e.preventDefault();
    }, true);
    // 從其他程式切回來時若直接點在預覽上，主畫面收不到 focus，這裡補送讓外部修改檢查照常執行
    frame.current?.contentWindow?.addEventListener("focus", () => window.dispatchEvent(new Event("focus")));
    doc.addEventListener("securitypolicyviolation", (e) => {
      if (e.effectiveDirective === "img-src") setBlockedTab(tabRef.current);
    });
    setFrameDoc(doc);
  };

  // 主題、字體設定改變時同步到框架
  useEffect(() => {
    if (!frameDoc) return;
    const ob = new MutationObserver(() => syncLook(frameDoc));
    ob.observe(document.documentElement, { attributes: true });
    return () => ob.disconnect();
  }, [frameDoc]);

  // 允許載入後要重建框架（安全設定建立後不能更改），等新框架載入再畫
  useEffect(() => setFrameDoc(null), [allowRemote]);

  useEffect(() => {
    if (!frameDoc) return;
    const h = setTimeout(() => {
      const fw = frameDoc.defaultView;
      if (!fw?.e8Preview || ref.current?.ownerDocument !== frameDoc) return;
      setBlockedTab(null);
      void fw.e8Preview.render(renderMarkdown(text, path ? dirname(path) : null), isMermaidDark());
    }, 150);
    return () => clearTimeout(h);
  }, [text, path, allowRemote, frameDoc, theme]);

  return (
    <div className="viewer">
      {find.open && <FindBar onClose={find.close} scope={ref} />}
      {blockedTab === tabId && !allowRemote && (
        <div className="banner">
          <span>這份文件含有網路圖片，為避免對方得知你開啟了檔案，尚未載入。</span>
          <span className="spacer" />
          <button className="btn sm" onClick={() => {
              remoteAllowedTabs.add(tabId);
              setAllowTick((n) => n + 1);
            }}>載入網路圖片</button>
        </div>
      )}
      <iframe
        key={allowRemote ? "remote" : "local"}
        ref={frame}
        className="md-frame"
        title="預覽"
        src={`${FRAME_PAGE}?remote=${allowRemote ? 1 : 0}`}
        onLoad={onLoad}
      />
    </div>
  );
}
