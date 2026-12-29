// AI 回答裡的流程圖。
// AI 回答不自動連到外部網址，而流程圖語法可以夾帶網路圖片，所以不直接在主畫面畫：
// 放到預覽框架（preview-frame.html?remote=0，安全設定只准本機與內嵌圖片）裡畫，
// 畫好再轉成圖片放回面板（圖片裡的 SVG 不會載入外部資源，也不會執行程式）。

const FRAME_PAGE = "/preview-frame.html?remote=0";
let frame: Promise<HTMLIFrameElement> | null = null;
// 框架一次只能畫一張，依序處理
let queue: Promise<unknown> = Promise.resolve();

function openFrame(): Promise<HTMLIFrameElement> {
  return (frame ??= new Promise<HTMLIFrameElement>((resolve, reject) => {
    const f = document.createElement("iframe");
    f.title = "流程圖繪製";
    f.tabIndex = -1;
    f.setAttribute("aria-hidden", "true");
    // 不能用 display: none，否則量不到文字大小
    f.style.cssText = "position:fixed;left:-10000px;top:0;width:1200px;height:800px;border:0;visibility:hidden;pointer-events:none";
    const fail = () => {
      clearTimeout(timer);
      f.remove();
      frame = null; // 下次再重新載入
      reject(new Error("流程圖框架載入失敗"));
    };
    const timer = window.setTimeout(fail, 15000);
    f.onload = () => {
      if (!f.contentWindow?.e8Preview) return fail();
      clearTimeout(timer);
      resolve(f);
    };
    f.src = FRAME_PAGE;
    document.body.append(f);
  }));
}

/** 畫一張流程圖，回傳圖片元素；語法錯誤或含有網路圖片而畫不出來時回傳 null */
async function draw(code: string, dark: boolean): Promise<HTMLImageElement | null> {
  const win = (await openFrame()).contentWindow!;
  const holder = document.createElement("div");
  holder.className = "mermaid-block";
  holder.dataset.code = encodeURIComponent(code);
  await win.e8Preview!.render(holder.outerHTML, dark);
  const svg = win.document.querySelector<SVGSVGElement>(".md-preview .mermaid-block > svg");
  if (!svg) return null;
  // 寫入實際寬高（原本是 100%），圖片才有正確的大小與比例
  const vb = (svg.getAttribute("viewBox") ?? "").trim().split(/[\s,]+/).map(Number);
  if (vb.length === 4 && vb[2] > 0 && vb[3] > 0) {
    svg.setAttribute("width", String(vb[2]));
    svg.setAttribute("height", String(vb[3]));
  }
  const img = document.createElement("img");
  img.alt = "流程圖";
  img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(new XMLSerializer().serializeToString(svg));
  await img.decode();
  return img;
}

/** 把容器內的流程圖佔位換成圖；畫不出來時保留原始內容並說明 */
export async function drawMermaidIn(container: HTMLElement, dark: boolean, cancelled: () => boolean): Promise<void> {
  for (const el of Array.from(container.querySelectorAll<HTMLElement>(".mermaid-block"))) {
    const job = queue.then(() => (cancelled() ? null : draw(decodeURIComponent(el.dataset.code ?? ""), dark)));
    queue = job.catch(() => {});
    const img = await job.catch(() => null);
    if (cancelled()) return;
    if (img) el.replaceChildren(img);
    else {
      const note = document.createElement("div");
      note.className = "mermaid-error";
      note.textContent = "流程圖無法顯示，以下是原始內容：";
      el.prepend(note);
    }
  }
}
