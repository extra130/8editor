// Markdown 轉 Word：依 markdown-it 的結構逐一對應成 Word 段落、清單、表格、圖片
import MarkdownIt from "markdown-it";
import taskLists from "markdown-it-task-lists";
type Token = ReturnType<InstanceType<typeof MarkdownIt>["parse"]>[number];
import mermaid from "mermaid";
import {
  AlignmentType, BorderStyle, Document, ExternalHyperlink, HeadingLevel, ImageRun, LevelFormat,
  Packer, Paragraph, ShadingType, Table, TableCell, TableRow, TextRun, WidthType,
  type ParagraphChild,
} from "docx";
import { convertFileSrc } from "@tauri-apps/api/core";
import { api } from "./api";
import { resolveLocal, setMermaidTheme, isMermaidDark } from "./markdown";
import { extname } from "./path";

type Child = Paragraph | Table;
interface RunStyle { bold?: boolean; italics?: boolean; strike?: boolean; code?: boolean; link?: string }

const HEADINGS = [HeadingLevel.HEADING_1, HeadingLevel.HEADING_2, HeadingLevel.HEADING_3,
  HeadingLevel.HEADING_4, HeadingLevel.HEADING_5, HeadingLevel.HEADING_6];
const MAX_IMG_W = 600;

export interface DocxWarnings { skippedImages: string[] }

export async function markdownToDocxBase64(text: string, baseDir: string | null): Promise<{ base64: string; warnings: DocxWarnings }> {
  const md = new MarkdownIt({ html: true, linkify: true });
  md.use(taskLists, { enabled: false });
  const tokens = md.parse(text, {});
  const warnings: DocxWarnings = { skippedImages: [] };
  const children: Child[] = [];
  let olInstance = 0;

  // 清單堆疊：記錄每層是項目符號還是編號
  const listStack: { ordered: boolean; instance: number }[] = [];
  let quoteDepth = 0;

  const paraOpts = () => {
    const o: Record<string, unknown> = {};
    if (listStack.length > 0) {
      const top = listStack[listStack.length - 1];
      const level = Math.min(listStack.length - 1, 8);
      if (top.ordered) o.numbering = { reference: "ol", level, instance: top.instance };
      else o.bullet = { level };
    }
    if (quoteDepth > 0) {
      o.indent = { left: 360 * quoteDepth };
      o.border = { left: { style: BorderStyle.SINGLE, size: 12, color: "BBBBBB", space: 8 } };
    }
    return o;
  };

  let i = 0;
  let listItemFirstPara = false;
  while (i < tokens.length) {
    const t = tokens[i];
    switch (t.type) {
      case "heading_open": {
        const level = Number(t.tag.slice(1)) - 1;
        const runs = await inlineRuns(tokens[i + 1], baseDir, warnings);
        children.push(new Paragraph({ heading: HEADINGS[level], children: runs }));
        i += 3;
        continue;
      }
      case "paragraph_open": {
        const runs = await inlineRuns(tokens[i + 1], baseDir, warnings);
        const opts = paraOpts();
        // 同一個清單項目的第二段起不再加項目符號，只縮排
        // 待辦清單項目已有 ☑／☐，不再加項目符號
        const isTask = tokens[i + 1]?.children?.[0]?.type === "html_inline" && tokens[i + 1].children![0].content.includes("checkbox");
        if (listStack.length > 0 && (!listItemFirstPara || isTask)) {
          delete opts.numbering;
          delete opts.bullet;
          opts.indent = { left: 720 * listStack.length };
        }
        listItemFirstPara = false;
        children.push(new Paragraph({ ...opts, children: runs, spacing: { after: 120 } }));
        i += 3;
        continue;
      }
      case "bullet_list_open":
        listStack.push({ ordered: false, instance: 0 });
        break;
      case "ordered_list_open":
        listStack.push({ ordered: true, instance: ++olInstance });
        break;
      case "bullet_list_close":
      case "ordered_list_close":
        listStack.pop();
        break;
      case "list_item_open":
        listItemFirstPara = true;
        break;
      case "blockquote_open":
        quoteDepth++;
        break;
      case "blockquote_close":
        quoteDepth--;
        break;
      case "hr":
        children.push(new Paragraph({ border: { bottom: { style: BorderStyle.SINGLE, size: 6, color: "999999", space: 1 } }, children: [] }));
        break;
      case "fence":
      case "code_block": {
        if (t.type === "fence" && t.info.trim().toLowerCase() === "mermaid") {
          const img = await mermaidImage(t.content);
          if (img) {
            children.push(new Paragraph({ alignment: AlignmentType.CENTER, children: [img] }));
            break;
          }
        }
        const lines = t.content.replace(/\n$/, "").split("\n");
        for (const line of lines) {
          children.push(new Paragraph({
            shading: { type: ShadingType.CLEAR, fill: "F3F3F3", color: "auto" },
            spacing: { after: 0, line: 260 },
            children: [new TextRun({ text: line || " ", font: "Consolas", size: 19 })],
          }));
        }
        children.push(new Paragraph({ children: [] }));
        break;
      }
      case "html_block":
        children.push(new Paragraph({ children: [new TextRun({ text: t.content.trim(), font: "Consolas", size: 19, color: "777777" })] }));
        break;
      case "table_open": {
        const { table, next } = await buildTable(tokens, i, baseDir, warnings);
        children.push(table, new Paragraph({ children: [] }));
        i = next;
        continue;
      }
    }
    i++;
  }

  const doc = new Document({
    styles: {
      default: {
        document: {
          run: { font: { ascii: "Calibri", hAnsi: "Calibri", eastAsia: "Microsoft JhengHei" }, size: 22 },
        },
      },
    },
    numbering: {
      config: [{
        reference: "ol",
        levels: Array.from({ length: 9 }, (_, lv) => ({
          level: lv,
          format: [LevelFormat.DECIMAL, LevelFormat.LOWER_LETTER, LevelFormat.LOWER_ROMAN][lv % 3],
          text: `%${lv + 1}.`,
          alignment: AlignmentType.START,
          style: { paragraph: { indent: { left: 720 * (lv + 1), hanging: 360 } } },
        })),
      }],
    },
    sections: [{ children }],
  });
  return { base64: await Packer.toBase64String(doc), warnings };
}

async function buildTable(tokens: Token[], start: number, baseDir: string | null, warnings: DocxWarnings) {
  const rows: TableRow[] = [];
  let cells: TableCell[] = [];
  let header = false;
  let i = start + 1;
  for (; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.type === "table_close") break;
    if (t.type === "thead_open") header = true;
    if (t.type === "thead_close") header = false;
    if (t.type === "tr_open") cells = [];
    if (t.type === "tr_close") rows.push(new TableRow({ children: cells, tableHeader: header }));
    if (t.type === "th_open" || t.type === "td_open") {
      const style = String(t.attrGet("style") ?? "");
      const align = style.includes("center") ? AlignmentType.CENTER : style.includes("right") ? AlignmentType.RIGHT : AlignmentType.LEFT;
      const runs = await inlineRuns(tokens[i + 1], baseDir, warnings, t.type === "th_open");
      cells.push(new TableCell({
        children: [new Paragraph({ alignment: align, children: runs })],
        shading: t.type === "th_open" ? { type: ShadingType.CLEAR, fill: "EDEDED", color: "auto" } : undefined,
        margins: { top: 60, bottom: 60, left: 100, right: 100 },
      }));
      i += 2;
    }
  }
  return { table: new Table({ rows, width: { size: 100, type: WidthType.PERCENTAGE } }), next: i + 1 };
}

async function inlineRuns(inline: Token | undefined, baseDir: string | null, warnings: DocxWarnings, forceBold = false): Promise<ParagraphChild[]> {
  const out: ParagraphChild[] = [];
  if (!inline?.children) return out;
  const style: RunStyle = { bold: forceBold };
  let linkRuns: TextRun[] | null = null;

  const push = (run: TextRun) => {
    if (linkRuns) linkRuns.push(run);
    else out.push(run);
  };
  const textRun = (text: string) =>
    new TextRun({
      text,
      bold: style.bold,
      italics: style.italics,
      strike: style.strike,
      ...(style.code ? { font: "Consolas", shading: { type: ShadingType.CLEAR, fill: "EFEFEF", color: "auto" } } : {}),
      ...(linkRuns ? { style: "Hyperlink", color: "0563C1", underline: {} } : {}),
    });

  for (const c of inline.children) {
    switch (c.type) {
      case "text":
        push(textRun(c.content));
        break;
      case "code_inline":
        style.code = true;
        push(textRun(c.content));
        style.code = false;
        break;
      case "strong_open": style.bold = true; break;
      case "strong_close": style.bold = forceBold; break;
      case "em_open": style.italics = true; break;
      case "em_close": style.italics = false; break;
      case "s_open": style.strike = true; break;
      case "s_close": style.strike = false; break;
      case "softbreak": push(new TextRun({ text: " " })); break;
      case "hardbreak": push(new TextRun({ break: 1 })); break;
      case "link_open":
        style.link = String(c.attrGet("href") ?? "");
        linkRuns = [];
        break;
      case "link_close":
        if (linkRuns) {
          out.push(/^(https?:|mailto:)/i.test(style.link ?? "")
            ? new ExternalHyperlink({ link: style.link!, children: linkRuns })
            : (linkRuns[0] ?? new TextRun("")));
          if (!/^(https?:|mailto:)/i.test(style.link ?? "")) out.push(...linkRuns.slice(1));
        }
        linkRuns = null;
        style.link = undefined;
        break;
      case "image": {
        const src = String(c.attrGet("src") ?? "");
        const img = await imageRun(src, baseDir);
        if (img) out.push(img);
        else {
          warnings.skippedImages.push(src);
          push(textRun(`[圖片：${c.content || src}]`));
        }
        break;
      }
      case "html_inline":
        if (/^<br\s*\/?>$/i.test(c.content)) push(new TextRun({ break: 1 }));
        else if (c.content.includes("checkbox")) push(textRun(c.content.includes("checked") ? "☑ " : "☐ "));
        break;
    }
  }
  return out;
}

type ImgType = "png" | "jpg" | "gif" | "bmp";

async function imageRun(src: string, baseDir: string | null): Promise<ImageRun | null> {
  const local = resolveLocal(src, baseDir);
  if (!local) return null; // 網路圖片不下載
  const ext = extname(local);
  const type: ImgType | null = ext === "png" ? "png" : ext === "jpg" || ext === "jpeg" ? "jpg" : ext === "gif" ? "gif" : ext === "bmp" ? "bmp" : null;
  try {
    if (!type) {
      // SVG、WebP 等先轉成 PNG
      const png = await rasterize(convertFileSrc(local));
      return png ? new ImageRun({ type: "png", data: png.data, transformation: fitSize(png.w, png.h) }) : null;
    }
    const data = await api.readBinary(local);
    const size = await naturalSize(convertFileSrc(local));
    return new ImageRun({ type, data, transformation: fitSize(size.w, size.h) });
  } catch {
    return null;
  }
}

function fitSize(w: number, h: number) {
  if (w > MAX_IMG_W) return { width: MAX_IMG_W, height: Math.round((h * MAX_IMG_W) / w) };
  return { width: w || 100, height: h || 100 };
}

function naturalSize(url: string): Promise<{ w: number; h: number }> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve({ w: img.naturalWidth, h: img.naturalHeight });
    img.onerror = reject;
    img.src = url;
  });
}

async function rasterize(url: string, scale = 2): Promise<{ data: ArrayBuffer; w: number; h: number } | null> {
  const img = new Image();
  img.crossOrigin = "anonymous";
  await new Promise((res, rej) => { img.onload = res; img.onerror = rej; img.src = url; });
  const w = img.naturalWidth || 800;
  const h = img.naturalHeight || 600;
  const canvas = document.createElement("canvas");
  canvas.width = w * scale;
  canvas.height = h * scale;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/png"));
  return blob ? { data: await blob.arrayBuffer(), w, h } : null;
}

let mmdSeq = 0;
async function mermaidImage(code: string): Promise<ImageRun | null> {
  try {
    // 文字改用純 SVG（不用 HTML 標籤），否則畫到 canvas 會被瀏覽器安全機制擋下
    mermaid.initialize({ startOnLoad: false, theme: "default", securityLevel: "strict", htmlLabels: false, flowchart: { htmlLabels: false } } as Parameters<typeof mermaid.initialize>[0]);
    let svg: string;
    try {
      svg = (await mermaid.render(`mmd-docx-${++mmdSeq}`, code)).svg;
    } finally {
      setMermaidTheme(isMermaidDark());
    }
    if (svg.includes("<foreignObject")) return null;
    // 依 viewBox 寫入實際寬高，避免 width="100%" 造成尺寸錯誤
    const vb = /viewBox="[\d.\-]+ [\d.\-]+ ([\d.]+) ([\d.]+)"/.exec(svg);
    if (vb) svg = svg.replace(/<svg([^>]*?) width="[^"]*"/, `<svg$1 width="${vb[1]}" height="${vb[2]}"`);
    const url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
    try {
      const png = await rasterize(url);
      return png ? new ImageRun({ type: "png", data: png.data, transformation: fitSize(png.w, png.h) }) : null;
    } finally {
      URL.revokeObjectURL(url);
    }
  } catch {
    return null;
  }
}
