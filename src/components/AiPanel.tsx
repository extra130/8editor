// 左側 AI 知識庫面板：選分類 → 對話清單（新對話、續問、刪除、納入知識庫）→ 問答
import { useEffect, useMemo, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { useStore, newId, type AiMode, type FolderCategory } from "../store";
import { api, asAppError, type AiKnowledge } from "../lib/api";
import { openPath } from "../lib/docs";
import { renderMarkdown } from "../lib/markdown";
import { drawMermaidIn } from "../lib/aiMermaid";
import { basename, isInside, normalizePath } from "../lib/path";
import {
  buildMessages, deleteConversation, listConversations, loadConversation, nowText, resolveModel, saveConversation, setInclude,
  sourcesOf, titleOf, type AiConvSummary, type AiConversation, type AiSource,
} from "../lib/ai";
import { confirmDialog, toast } from "./Dialogs";

const MODES: { value: AiMode; label: string; hint: string }[] = [
  { value: "auto", label: "自動", hint: "資料不多時整個送出，資料太多時改成先搜尋相關段落再送出" },
  { value: "search", label: "先搜尋再送", hint: "先在資料夾中找出和問題相關的段落，只送出這些段落（較省費用）" },
  { value: "full", label: "整個送", hint: "把資料夾中的全部資料送出（資料多時費用較高，超過上限的部分不會送出）" },
];

interface Pending {
  q: string;
  phase: "collect" | "answer";
  answer: string;
  thinking: boolean;
}

export function AiPanel({ onClose, onCatChange, request, shown }: {
  onClose: () => void;
  // 面板目前是否顯示（關掉時面板保留在背景，回答照樣進行）
  shown: boolean;
  onCatChange: (catId: string | null) => void;
  // keepConv：從左側圖示打開，分類沒變時保留開著的對話
  request: { catId: string; n: number; keepConv?: boolean } | null;
}) {
  const folders = useStore((s) => s.config.folders);
  const apiKey = useStore((s) => s.config.settings.aiApiKey);
  const [catId, setCatId] = useState<string | null>(request?.catId ?? folders[0]?.id ?? null);
  const cat = folders.find((f) => f.id === catId) ?? folders[0] ?? null;
  const [convs, setConvs] = useState<AiConvSummary[] | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [conv, setConv] = useState<AiConversation | null>(null);
  const [input, setInput] = useState("");
  const [pending, setPending] = useState<Pending | null>(null);
  const [error, setError] = useState<string | null>(null);
  // 送出前的說明，附上送出的檔案與因為像帳密而沒讀的檔案
  const [info, setInfo] = useState<{ text: string; full: boolean; files: string[]; skipped: string[] } | null>(null);
  const reqRef = useRef<string | null>(null);
  const stopRef = useRef<(() => void) | null>(null);
  const answerRef = useRef("");
  const bodyRef = useRef<HTMLDivElement>(null);
  const busy = pending !== null;

  // 從分類右鍵「詢問這個知識庫」或左側圖示開啟。
  // 回答進行中：右鍵選的分類先記著，回答結束後再切過去；按圖示只是重新打開面板，停在原本的分類
  const appliedReq = useRef(0);
  const deferredReq = useRef<typeof request>(null);
  useEffect(() => {
    let r = request;
    if (r && appliedReq.current !== r.n) {
      appliedReq.current = r.n;
      if (busy) {
        if (!r.keepConv) deferredReq.current = r;
        return;
      }
    } else if (!busy && deferredReq.current) {
      r = deferredReq.current;
    } else return;
    deferredReq.current = null;
    setCatId(r.catId);
    if (!r.keepConv) setConv(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request?.n, busy]);

  // 告訴外層目前的分類，關掉面板再打開時沿用
  useEffect(() => {
    onCatChange(cat?.id ?? null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cat?.id]);

  // 只採用最後一次讀的清單：快速切換分類時，前一個分類較慢讀完的清單不會蓋掉目前分類的
  const listSeq = useRef(0);
  const refreshList = async (c: FolderCategory | null = cat) => {
    if (!c) return;
    const n = ++listSeq.current;
    try {
      setListError(null);
      const list = await listConversations(c.path);
      if (n === listSeq.current) setConvs(list);
    } catch (e) {
      if (n !== listSeq.current) return;
      setListError(asAppError(e).message);
      setConvs([]);
    }
  };

  // 換了分類（含原本的分類被從左側移除）：關閉開著的對話，避免用別的分類資料續問
  const catPathRef = useRef(cat?.path);
  catPathRef.current = cat?.path;
  useEffect(() => {
    // 回答中分類被移除：先停止這次提問（已收到的回答照樣存回原本的分類）
    if (reqRef.current) stopRef.current?.();
    setConv(null);
    setError(null);
    setInfo(null);
    setConvs(null);
    void refreshList(cat);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cat?.path]);

  // 回答一段一段送來：文字先累積，畫面最多每 0.1 秒更新一次（長回答每段都重轉整篇會越來越卡）
  useEffect(() => {
    let timer: number | null = null;
    const un = listen<{ id: string; delta: string; reasoning: boolean }>("ai-chunk", (ev) => {
      if (ev.payload.id !== reqRef.current) return;
      if (ev.payload.reasoning) {
        setPending((p) => (p && !p.thinking ? { ...p, thinking: true } : p));
        return;
      }
      answerRef.current += ev.payload.delta;
      if (timer !== null) return;
      timer = window.setTimeout(() => {
        timer = null;
        if (reqRef.current === null) return; // 回答已經結束
        const a = answerRef.current;
        setPending((p) => (p ? { ...p, phase: "answer", answer: a, thinking: false } : p));
      }, 100);
    });
    return () => {
      if (timer !== null) clearTimeout(timer);
      void un.then((f) => f());
    };
  }, []);

  // 有新內容時捲到最下面；面板關著時捲不動，等打開再捲
  const missedScroll = useRef(false);
  useEffect(() => {
    const el = bodyRef.current;
    if (!el) return;
    if (el.offsetParent === null) missedScroll.current = true;
    else {
      el.scrollTop = el.scrollHeight;
      missedScroll.current = false;
    }
  }, [pending?.answer, pending?.phase, conv?.turns.length, error]);
  useEffect(() => {
    if (!shown) return;
    const el = bodyRef.current;
    if (el && missedScroll.current) el.scrollTop = el.scrollHeight;
    // 打開時停在對話清單（沒有回答區）也清掉，之後打開對話會照常捲到最下面
    missedScroll.current = false;
  }, [shown]);

  const setMode = (mode: AiMode) => {
    if (!cat) return;
    useStore.getState().setConfig((c) => ({
      ...c,
      folders: c.folders.map((f) => (f.id === cat.id ? { ...f, aiMode: mode } : f)),
    }));
  };

  const openConv = async (path: string) => {
    const from = catPathRef.current;
    try {
      setError(null);
      setInfo(null);
      const c = await loadConversation(path);
      // 讀檔期間換了分類：不把前一個分類的對話開到目前的分類
      if (catPathRef.current === from) setConv(c);
    } catch (e) {
      toast("無法開啟這段對話：" + asAppError(e).message, "error");
    }
  };

  const newConv = () => {
    setError(null);
    setInfo(null);
    setConv({ path: null, title: "新對話", created: "", include: false, turns: [] });
  };

  const removeConv = async (s: AiConvSummary) => {
    const from = catPathRef.current;
    if (!(await confirmDialog("刪除對話", `「${s.title}」會移到資源回收筒。`, "刪除", true))) return;
    try {
      await deleteConversation(s.path);
      if (conv?.path === s.path) setConv(null);
      // 刪除期間換了分類：不用前一個分類的清單蓋掉目前分類的
      if (catPathRef.current === from) void refreshList();
    } catch (e) {
      toast("刪除失敗：" + asAppError(e).message, "error");
    }
  };

  const toggleInclude = async (path: string | null, v: boolean) => {
    if (conv && conv.path === path) setConv({ ...conv, include: v });
    if (!path) return; // 還沒存檔的新對話，第一次存檔時一起寫入
    try {
      await setInclude(path, v);
      setConvs((list) => list?.map((x) => (x.path === path ? { ...x, include: v } : x)) ?? list);
    } catch (e) {
      toast("無法變更：" + asAppError(e).message, "error");
    }
  };

  const send = async () => {
    const q = input.trim();
    if (!q || busy || !cat || !conv) return;
    const key = useStore.getState().config.settings.aiApiKey;
    if (!key.trim()) {
      setError("請先到「設定」輸入 DeepSeek API 金鑰。");
      return;
    }
    const base: AiConversation = conv.turns.length ? conv : { ...conv, title: titleOf(q), created: nowText() };
    const id = newId();
    reqRef.current = id;
    answerRef.current = "";
    let stopped = false;
    let failed = false;
    // 只有後端正在整理資料或回答時才通知後端停止（已經做完的不用）
    let running = false;
    const stopPromise = new Promise<void>((resolve) => {
      stopRef.current = () => {
        stopped = true;
        if (running) void api.aiCancel(id);
        resolve();
      };
    });
    // 按停止後就不再等待這些工作；之後才失敗也不用處理，避免留下未處理的錯誤
    const detach = <T,>(p: Promise<T>) => {
      p.catch(() => {});
      return p;
    };
    setInput("");
    setError(null);
    setInfo(null);
    setPending({ q, phase: "collect", answer: "", thinking: false });
    let k: AiKnowledge | null = null;
    try {
      // 取得模型清單（沒指定模型時）也可以按停止中斷等待
      const model = await Promise.race([detach(resolveModel()), stopPromise.then(() => null)]);
      if (model === null) {
        setInput(q);
        return;
      }
      // 追問時把上一題一起當成搜尋關鍵字，「那要多久？」這類接著前面問的句子才找得到資料
      // （實作假設，非已確認業務規則）
      const last = base.turns[base.turns.length - 1];
      running = true;
      k = await Promise.race([
        detach(api.aiKnowledge({
          id, root: cat.path, query: last ? `${last.q}\n${q}` : q, mode: cat.aiMode ?? "auto", exclude: base.path,
        })),
        stopPromise.then(() => null),
      ]);
      running = false;
      if (!k) {
        setInput(q);
        return;
      }
      const { messages, dropped } = buildMessages(k, cat.path, base.turns, q);
      setInfo({
        text: describe(k, model) + (dropped ? `對話太長，最早的 ${dropped} 輪問答沒有送出。` : ""),
        full: k.usedMode === "full",
        files: [...new Set(k.pieces.map((p) => p.path))],
        skipped: k.skipped,
      });
      setPending((p) => (p ? { ...p, phase: "answer" } : p));
      running = true;
      // 空字串＝正常結束；其他是 DeepSeek 提前結束的原因
      const finish = await Promise.race([detach(api.aiChat(id, key, model, messages)), stopPromise.then(() => "")]);
      running = false;
      // 回答已經收完：接下來存檔時按停止不再作用（不當成中途停止）
      stopRef.current = null;
      let answer = answerRef.current.trim();
      if (stopped) {
        if (!answer) {
          setInput(q);
          return;
        }
        answer += "\n\n（已停止回答）";
      } else if (finish === "length") {
        answer += "\n\n（回答過長，已被截斷）";
      } else if (finish) {
        answer += "\n\n（DeepSeek 提前結束回答，內容可能不完整）";
      }
      const next: AiConversation = { ...base, turns: [...base.turns, { q, a: answer, sources: sourcesOf(k, answer) }] };
      let saved: AiConversation;
      try {
        saved = await saveConversation(cat.path, next);
      } catch (e) {
        // 存檔失敗：這一輪問答仍留在畫面上，並說明沒有存成紀錄
        failed = true;
        const msg = "這則回答沒有存成問答紀錄：" + asAppError(e).message;
        if (catPathRef.current === cat.path) {
          setConv(next);
          setError(msg);
        } else toast(msg, "error");
        return;
      }
      // 回答期間分類被換掉或移除：紀錄照樣存到原本的分類，但不再把對話開回目前的畫面
      if (catPathRef.current === cat.path) {
        setConv(saved);
        void refreshList();
      }
    } catch (e) {
      failed = true;
      setError(asAppError(e).message);
      setInput(q);
    } finally {
      // 失敗或中途停止：留在原本的對話畫面看錯誤或重送，回答中右鍵選的分類不再切過去
      if (failed || stopped) deferredReq.current = null;
      reqRef.current = null;
      stopRef.current = null;
      setPending(null);
    }
  };

  if (folders.length === 0 || !cat) {
    return (
      <div className="e8-side ai-panel">
        <Head onClose={onClose} />
        <div className="ai-empty">請先在左側「資料夾」開啟資料夾，每個資料夾分類各自是一個知識庫。</div>
      </div>
    );
  }

  return (
    <div className="e8-side ai-panel">
      <Head onClose={onClose} />
      <div className="ai-top">
        <select value={cat.id} disabled={busy} title="知識庫（資料夾分類）"
          onChange={(e) => { setCatId(e.target.value); setConv(null); }}>
          {folders.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
        </select>
        <select value={cat.aiMode ?? "auto"} disabled={busy} onChange={(e) => setMode(e.target.value as AiMode)}
          title={MODES.find((m) => m.value === (cat.aiMode ?? "auto"))?.hint}>
          {MODES.map((m) => <option key={m.value} value={m.value} title={m.hint}>{m.label}</option>)}
        </select>
      </div>

      {!conv ? (
        <>
          <div className="ai-list-head">
            <button className="btn sm primary" onClick={newConv}>＋ 新對話</button>
            <button className="icon-btn" title="重新整理" onClick={() => void refreshList()}>⟳</button>
          </div>
          <div className="sidebar-body ai-list">
            {listError ? <div className="ai-empty err">{listError}</div>
              : convs === null ? <div className="ai-empty">讀取中…</div>
              : convs.length === 0 ? <div className="ai-empty">還沒有問答紀錄。按「新對話」開始詢問這個知識庫。</div>
              : convs.map((s) => (
                <div key={s.path} className="ai-conv" onClick={() => void openConv(s.path)} title={s.path}>
                  <div className="ai-conv-main">
                    <div className="ai-conv-title">{s.title}</div>
                    <div className="ai-conv-meta">{s.created}　{s.turns} 則問答</div>
                  </div>
                  <label className="ai-inc" title="勾選後，這段對話的內容也會當成知識庫資料" onClick={(e) => e.stopPropagation()}>
                    <input type="checkbox" checked={s.include} onChange={(e) => void toggleInclude(s.path, e.target.checked)} />納入
                  </label>
                  <button className="icon-btn" title="刪除（移到資源回收筒）" onClick={(e) => { e.stopPropagation(); void removeConv(s); }}>✕</button>
                </div>
              ))}
          </div>
        </>
      ) : (
        <>
          <div className="ai-chat-head">
            <button className="icon-btn" title="回到對話清單" disabled={busy} onClick={() => { setConv(null); setError(null); setInfo(null); }}>←</button>
            <span className="ai-chat-title" title={conv.path ?? ""}>{conv.turns.length ? conv.title : pending ? titleOf(pending.q) : "新對話"}</span>
            <label className="ai-inc" title="勾選後，這段對話的內容也會當成知識庫資料（目前這段對話本身不會重複送出）">
              <input type="checkbox" checked={conv.include} disabled={busy} onChange={(e) => void toggleInclude(conv.path, e.target.checked)} />納入知識庫
            </label>
          </div>
          <div className="ai-body" ref={bodyRef}>
            {conv.turns.length === 0 && !pending && (
              <div className="ai-empty">
                向「{cat.name}」知識庫提問。AI 會參考這個資料夾（含子資料夾）裡的文字檔、Markdown、Word、PDF、Excel。
                {!apiKey.trim() && <><br /><br /><button className="btn sm" onClick={() => useStore.getState().setSettingsOpen(true)}>先到設定輸入 API 金鑰</button></>}
              </div>
            )}
            {conv.turns.map((t, i) => <Turn key={i} q={t.q} a={t.a} sources={t.sources} root={cat.path} />)}
            {pending && (
              <Turn q={pending.q} root={cat.path} live
                a={pending.answer}
                waiting={!pending.answer ? (pending.phase === "collect" ? "整理知識庫資料中…" : pending.thinking ? "思考中…" : "等待回答…") : undefined} />
            )}
            {info && (
              <div className="ai-info">
                {info.text}
                {info.files.length > 0 && (
                  <details className="ai-sent">
                    <summary>{info.full ? "送出的檔案" : "送出段落的檔案"}（{info.files.length}）</summary>
                    {info.files.map((f) => <div key={f} title={f}>{relTo(f, cat.path)}</div>)}
                  </details>
                )}
                {info.skipped.length > 0 && (
                  <details className="ai-sent">
                    <summary>看起來是帳號密碼、金鑰，沒有讀取（{info.skipped.length}）</summary>
                    {info.skipped.map((f) => <div key={f} title={f}>{relTo(f, cat.path)}</div>)}
                  </details>
                )}
              </div>
            )}
            {error && <div className="ai-error">{error}</div>}
          </div>
          <div className="ai-input">
            <textarea value={input} rows={3} placeholder="輸入問題（Enter 送出，Shift+Enter 換行）"
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send(); }
              }} />
            <div className="ai-input-bar">
              <ModelLabel />
              {busy
                ? <button className="btn sm danger" onClick={() => stopRef.current?.()}>停止</button>
                : <button className="btn sm primary" disabled={!input.trim()} onClick={() => void send()}>送出</button>}
            </div>
          </div>
        </>
      )}
    </div>
  );
}

function Head({ onClose }: { onClose: () => void }) {
  return (
    <div className="sidebar-head">
      <span>AI 知識庫</span>
      <button className="icon-btn" title="關閉" onClick={onClose}>✕</button>
    </div>
  );
}

function ModelLabel() {
  const model = useStore((s) => s.config.settings.aiModel);
  return (
    <button className="ai-model" title="到設定變更模型" onClick={() => useStore.getState().setSettingsOpen(true)}>
      模型：{model || "自動（最新版 flash）"}
    </button>
  );
}

/** 顯示成分類資料夾底下的相對路徑 */
function relTo(path: string, root: string): string {
  return isInside(path, root) ? path.slice(root.replace(/[\\/]+$/, "").length + 1) : path;
}

function describe(k: AiKnowledge, model: string): string {
  const how = k.usedMode === "full" ? "整份送出" : "搜尋相關段落後送出";
  let s = `使用 ${model}；知識庫共 ${k.files} 個檔案，這次${how} ${k.pieces.length} 份資料。`;
  if (k.usedMode === "search" && k.pieces.length === 0) s += "沒有找到和問題相關的段落。";
  if (k.truncated) s += "資料超過上限，後面的部分沒有送出。";
  return s;
}

function Turn({ q, a, sources, root, waiting, live }: {
  q: string; a: string; sources?: AiSource[]; root: string; waiting?: string;
  live?: boolean; // 回答還在進行：流程圖還沒寫完，先顯示原始內容
}) {
  // 切換深色／亮色時重畫，流程圖才會換成對應配色
  const theme = useStore((s) => s.config.settings.theme);
  // 整個物件一起記住：內容沒變時 React 不會重設畫面，畫好的流程圖才不會被清掉
  const html = useMemo(() => ({ __html: a ? blockRemote(renderMarkdown(a, root)) : "" }), [a, root, theme]);
  const ansRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (live || !ansRef.current) return;
    let cancelled = false;
    void drawMermaidIn(ansRef.current, theme === "dark", () => cancelled);
    return () => {
      cancelled = true;
    };
  }, [html, live, theme]);
  return (
    <div className="ai-turn">
      <div className="ai-q">{q}</div>
      {waiting ? <div className="ai-wait">{waiting}</div>
        : <div ref={ansRef} className="ai-a" dangerouslySetInnerHTML={html} onClick={onAnswerClick} />}
      {sources && sources.length > 0 && (
        <div className="ai-sources">
          <div className="dim small">參考來源</div>
          {sources.map((s) => {
            // 來源路徑是從紀錄檔讀回來的，只開分類資料夾裡的檔案（避免被改成網路路徑或其他位置）
            // 只認完整路徑（C:\… 或 \\主機\…）；「C:foo」這種相對寫法不算，開檔也用檢查過的同一個路徑
            const full = normalizePath(s.path);
            const inside = /^([A-Za-z]:[\\/]|\\\\)/.test(s.path) && isInside(full, root);
            return (
              <button key={s.path} className="ai-src" disabled={!inside}
                title={inside ? s.path : `${s.path}\n不在這個分類資料夾內，不開啟`}
                onClick={() => { if (inside) void openPath(full); }}>
                <span className={"ai-src-tag" + (s.fromLog ? " log" : "")}>{s.fromLog ? "問答紀錄" : "原始文件"}</span>
                {basename(s.path)}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

/**
 * AI 回答不自動連到外部網址：外部圖片改成文字連結（按了才用瀏覽器開），
 * 其他會自動載入外部資源的屬性直接移除，避免資料被夾在網址裡送出去
 */
function blockRemote(html: string): string {
  const tpl = document.createElement("template"); // template 內的內容不會載入圖片
  tpl.innerHTML = html;
  // 用瀏覽器實際會用的方式解析網址再判斷（少了斜線、夾 Tab 等寫法也一樣認得）。
  // 只放行：本程式自己的網址、data:／blob:、本機磁碟的檔案（asset.localhost）；
  // 網路芳鄰路徑（\\主機\…）雖然也轉成 asset.localhost，但讀取時會連到別台主機，一樣不放行
  const remote = (u: string | null) => {
    if (u === null) return false;
    let url: URL;
    try {
      url = new URL(u, document.baseURI);
    } catch {
      return true;
    }
    if (url.protocol === "data:" || url.protocol === "blob:" || url.origin === location.origin) return false;
    if (url.hostname !== "asset.localhost") return true;
    let p = url.pathname.slice(1);
    try {
      p = decodeURIComponent(p);
    } catch {
      return true;
    }
    return /^[\\/]{2}/.test(p);
  };
  tpl.content.querySelectorAll("*").forEach((el) => {
    for (const name of ["srcset", "background", "poster", "ping"]) el.removeAttribute(name);
    // CSS 可用跳脫字元改寫 url(…)，有可疑字樣（含反斜線）就整個移除
    const style = el.getAttribute("style");
    if (style && /url|image|@import|\\/i.test(style)) el.removeAttribute("style");
    if (el.tagName.toLowerCase() !== "a") {
      for (const name of ["href", "xlink:href"]) if (remote(el.getAttribute(name))) el.removeAttribute(name);
    }
    const src = el.getAttribute("src");
    if (!remote(src)) return;
    if (el.tagName.toLowerCase() === "img") {
      // 網址圖片改成連結（按了才用瀏覽器開）；網路芳鄰等其他位置只顯示文字
      let href: string | null = null;
      try {
        const url = new URL(src!, document.baseURI);
        if (url.protocol === "http:" || url.protocol === "https:") href = url.href;
      } catch {
        /* 無法解析就只顯示文字 */
      }
      if (href && new URL(href).hostname === "asset.localhost") href = null;
      const link = document.createElement(href ? "a" : "span");
      // 顯示網站名稱、滑鼠停留時顯示完整網址，按之前看得出會連到哪裡
      if (href) {
        link.setAttribute("href", href);
        link.setAttribute("title", href);
      }
      const host = href ? new URL(href).hostname : "";
      link.textContent = `［外部圖片${host ? "：" + host : ""}］` + (el.getAttribute("alt") ?? "");
      el.replaceWith(link);
    } else {
      el.removeAttribute("src");
    }
  });
  // 流程圖畫好之前（或畫不出來時）先顯示原始內容，不留空白
  tpl.content.querySelectorAll<HTMLElement>(".mermaid-block").forEach((el) => {
    const pre = document.createElement("pre");
    try {
      pre.textContent = decodeURIComponent(el.dataset.code ?? "");
    } catch {
      return;
    }
    el.replaceChildren(pre);
  });
  return tpl.innerHTML;
}

/** 回答中的連結：網址用預設瀏覽器開，不在程式視窗內跳頁 */
function onAnswerClick(e: React.MouseEvent) {
  const a = (e.target as Element).closest("a");
  if (!a) return;
  e.preventDefault();
  const href = a.getAttribute("href") ?? "";
  if (/^(https?:|mailto:)/i.test(href)) void api.openDefault(href);
}
