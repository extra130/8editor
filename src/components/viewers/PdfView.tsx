// PDF 檢視：文字層一次建好（可選取、可搜尋），頁面圖像捲到附近才畫
import { useEffect, useRef, useState } from "react";
import * as pdfjs from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import "pdfjs-dist/web/pdf_viewer.css";
import { api } from "../../lib/api";
import { FindBar, useFindBar } from "../FindBar";

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

export function PdfView({ path, active, reloadKey }: { path: string; active: boolean; reloadKey?: number }) {
  const scroller = useRef<HTMLDivElement>(null);
  const pagesRef = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1.25);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState({ pages: 0, current: 1 });
  const taskRef = useRef<pdfjs.PDFDocumentLoadingTask | null>(null);
  const find = useFindBar(active);

  useEffect(() => {
    let cancelled = false;
    let observer: IntersectionObserver | null = null;
    const container = pagesRef.current!;
    container.innerHTML = "";
    setError(null);

    (async () => {
      try {
        const data = await api.readBinary(path);
        const task = pdfjs.getDocument({ data: new Uint8Array(data) });
        taskRef.current = task;
        const doc = await task.promise;
        if (cancelled) return;
        setInfo({ pages: doc.numPages, current: 1 });
        const drawn = new Set<number>();

        observer = new IntersectionObserver(
          (entries) => {
            for (const en of entries) {
              if (!en.isIntersecting) continue;
              const n = Number((en.target as HTMLElement).dataset.page);
              if (drawn.has(n)) continue;
              drawn.add(n);
              // 切換檔案或縮放後文件已釋放，尚未畫完的頁面直接放棄，不當成錯誤；其他失敗在該頁顯示原因
              const pageDiv = en.target as HTMLElement;
              drawCanvas(doc, n, pageDiv, scale).catch((e) => {
                if (cancelled || !pageDiv.isConnected) return;
                const msg = document.createElement("div");
                msg.className = "viewer-error";
                msg.textContent = `第 ${n} 頁無法顯示：${String(e)}`;
                pageDiv.appendChild(msg);
              });
            }
          },
          { root: scroller.current, rootMargin: "800px 0px" },
        );

        for (let n = 1; n <= doc.numPages; n++) {
          if (cancelled) return;
          const page = await doc.getPage(n);
          const vp = page.getViewport({ scale });
          const div = document.createElement("div");
          div.className = "pdf-page";
          div.dataset.page = String(n);
          div.style.width = `${vp.width}px`;
          div.style.height = `${vp.height}px`;
          div.style.setProperty("--scale-factor", String(scale));
          div.style.setProperty("--total-scale-factor", String(scale));
          div.style.setProperty("--user-unit", "1");
          const text = document.createElement("div");
          text.className = "textLayer";
          div.appendChild(text);
          container.appendChild(div);
          observer.observe(div);
          const tl = new pdfjs.TextLayer({ textContentSource: page.streamTextContent(), container: text, viewport: vp });
          await tl.render();
        }
      } catch (e) {
        if (!cancelled) setError(String(e));
      }
    })();

    return () => {
      cancelled = true;
      observer?.disconnect();
      void taskRef.current?.destroy();
      taskRef.current = null;
    };
  }, [path, scale, reloadKey]);

  const onScroll = () => {
    const sc = scroller.current;
    if (!sc) return;
    const pages = pagesRef.current?.children;
    if (!pages) return;
    const mid = sc.scrollTop + sc.clientHeight / 3;
    for (const p of Array.from(pages) as HTMLElement[]) {
      if (p.offsetTop + p.offsetHeight > mid) {
        const n = Number(p.dataset.page);
        if (n !== info.current) setInfo((i) => ({ ...i, current: n }));
        break;
      }
    }
  };

  return (
    <div className="viewer">
      <div className="viewer-toolbar">
        <span>第 {info.current} / {info.pages} 頁</span>
        <span className="spacer" />
        <button className="btn sm" onClick={() => setScale((s) => Math.max(0.5, +(s - 0.25).toFixed(2)))}>－</button>
        <span className="zoom">{Math.round(scale * 100)}%</span>
        <button className="btn sm" onClick={() => setScale((s) => Math.min(4, +(s + 0.25).toFixed(2)))}>＋</button>
        <button className="btn sm" onClick={() => api.openDefault(path)}>用預設程式開啟</button>
      </div>
      {find.open && <FindBar onClose={find.close} scope={pagesRef} />}
      {error && <div className="viewer-error">PDF 開啟失敗：{error}</div>}
      <div className="viewer-scroll pdf-scroll" ref={scroller} onScroll={onScroll}>
        <div ref={pagesRef} className="pdf-pages" />
      </div>
    </div>
  );
}

async function drawCanvas(doc: pdfjs.PDFDocumentProxy, n: number, div: HTMLElement, scale: number) {
  const page = await doc.getPage(n);
  if (!div.isConnected) return;
  const vp = page.getViewport({ scale });
  const ratio = window.devicePixelRatio || 1;
  const canvas = document.createElement("canvas");
  canvas.width = Math.floor(vp.width * ratio);
  canvas.height = Math.floor(vp.height * ratio);
  canvas.style.width = `${vp.width}px`;
  canvas.style.height = `${vp.height}px`;
  const ctx = canvas.getContext("2d")!;
  div.insertBefore(canvas, div.firstChild);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await page.render({ canvas, canvasContext: ctx, viewport: vp, transform: ratio !== 1 ? [ratio, 0, 0, ratio, 0, 0] : undefined } as any).promise;
}
