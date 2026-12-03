// 文件管理：開檔、存檔、關閉、編碼切換、外部修改偵測、當機復原
import { EditorState, Text, type TransactionSpec } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { save as saveDialog, open as openDialog } from "@tauri-apps/plugin-dialog";
import { api, asAppError, type Eol } from "./api";
import { createState, languageComp, wrapComp, setDocChangeHandler } from "./editorSetup";
import { languageFor } from "./cmLanguages";
import { viewKindOf, encodingLabel } from "./fileTypes";
import { basename, dirname, norm } from "./path";
import { useStore, newId, type Tab } from "../store";
import { showDialog, alertDialog, confirmDialog, toast } from "../components/Dialogs";

// 每個分頁各自的編輯狀態（含復原紀錄），切換分頁時不會遺失
const states = new Map<string, EditorState>();
const savedDocs = new Map<string, Text>();
const scrollTops = new Map<string, number>();
/** 分頁還沒換上編輯器時要捲到的位置（換上後才捲，否則捲動會被遺失） */
const pendingScroll = new Map<string, number>();
let view: EditorView | null = null;
let viewTabId: string | null = null;

const st = () => useStore.getState();
const eolOf = (e: Eol | "NONE"): Eol => (e === "NONE" ? st().config.settings.newFileEol : e);
const getTab = (id: string) => st().tabs.find((t) => t.id === id);

const docListeners = new Set<(tabId: string) => void>();
/** 內容變更通知（預覽、CSV 表格用） */
export function subscribeDoc(fn: (tabId: string) => void) {
  docListeners.add(fn);
  return () => void docListeners.delete(fn);
}

setDocChangeHandler((tabId, state) => {
  if (viewTabId === tabId) states.set(tabId, state);
  docListeners.forEach((fn) => fn(tabId));
  const saved = savedDocs.get(tabId);
  const tab = getTab(tabId);
  if (!tab) return;
  const dirty = !(saved && state.doc.eq(saved)) || tab.encodingPending === true;
  if (dirty !== tab.dirty) st().updateTab(tabId, { dirty });
});

// ───────── 編輯器 view 綁定 ─────────

export function attachView(v: EditorView | null) {
  view = v;
  viewTabId = null;
}

/** 把目前 view 的狀態收回 map，再換上指定分頁 */
export function showTabInView(tabId: string | null) {
  if (!view) return;
  if (viewTabId && viewTabId !== tabId) {
    states.set(viewTabId, view.state);
    scrollTops.set(viewTabId, view.scrollDOM.scrollTop);
  }
  if (!tabId) {
    viewTabId = null;
    return;
  }
  const s = states.get(tabId);
  if (!s) return;
  if (viewTabId !== tabId) {
    view.setState(s);
    viewTabId = tabId;
    const pos = pendingScroll.get(tabId);
    if (pos !== undefined) {
      pendingScroll.delete(tabId);
      view.dispatch({ effects: EditorView.scrollIntoView(Math.min(pos, view.state.doc.length), { y: "center" }) });
      view.focus();
    } else {
      const top = scrollTops.get(tabId) ?? 0;
      requestAnimationFrame(() => view && (view.scrollDOM.scrollTop = top));
    }
  }
}

export function getView() {
  return viewTabId ? view : null;
}

export function getState(tabId: string): EditorState | undefined {
  if (view && viewTabId === tabId) return view.state;
  return states.get(tabId);
}

export function getText(tabId: string): string {
  return getState(tabId)?.doc.toString() ?? "";
}

function replaceState(tabId: string, s: EditorState) {
  states.set(tabId, s);
  if (view && viewTabId === tabId) view.setState(s);
  docListeners.forEach((fn) => fn(tabId));
}

function dispatchTo(tabId: string, spec: TransactionSpec) {
  if (view && viewTabId === tabId) view.dispatch(spec);
  else {
    const s = states.get(tabId);
    if (s) states.set(tabId, s.update(spec).state);
  }
}

/** 以一次修改替換整份內容（可用 Ctrl+Z 復原） */
export function replaceDocText(tabId: string, text: string) {
  const s = getState(tabId);
  if (s) dispatchTo(tabId, { changes: { from: 0, to: s.doc.length, insert: text } });
}

export function setWrapAll(wrap: boolean) {
  const ext = wrap ? EditorView.lineWrapping : [];
  for (const id of states.keys()) dispatchTo(id, { effects: wrapComp.reconfigure(ext) });
}

/** 跳到指定行列並選取 */
export function gotoPosition(tabId: string, line: number, col: number, len: number) {
  const s = getState(tabId);
  if (!s || line < 1) return;
  const ln = s.doc.line(Math.min(line, s.doc.lines));
  const from = Math.min(ln.from + col, ln.to);
  const to = Math.min(from + len, ln.to);
  if (view && viewTabId === tabId) {
    view.dispatch({ selection: { anchor: from, head: to }, effects: EditorView.scrollIntoView(from, { y: "center" }) });
    view.focus();
  } else {
    // 分頁尚未顯示：先設好選取範圍，等 EditorPane 換上這個分頁時再捲動
    dispatchTo(tabId, { selection: { anchor: from, head: to } });
    pendingScroll.set(tabId, from);
  }
}

// ───────── 開檔 ─────────

function addRecent(path: string) {
  st().setConfig((c) => ({
    ...c,
    recent: [path, ...c.recent.filter((p) => norm(p) !== norm(path))].slice(0, 20),
  }));
}

function baseTab(path: string | null, title: string): Tab {
  return {
    id: newId(),
    path,
    title,
    kind: "text",
    encoding: "UTF-8",
    bom: false,
    eol: "CRLF",
    mixedEol: false,
    lossy: false,
    dirty: false,
    mtime: 0,
    mdMode: "split",
    csvTable: false,
    external: null,
  };
}

export function findTabByPath(path: string) {
  const n = norm(path);
  return st().tabs.find((t) => t.path && norm(t.path) === n);
}

export async function openPath(path: string, pos?: { line: number; col: number; len: number }) {
  const existing = findTabByPath(path);
  if (existing) {
    st().setActive(existing.id);
    if (pos && existing.kind === "text") gotoPosition(existing.id, pos.line, pos.col, pos.len);
    return existing.id;
  }
  const kind = viewKindOf(path);
  const tab = baseTab(path, basename(path));
  tab.kind = kind;
  if (kind === "text") {
    try {
      const f = await api.readText(path);
      tab.encoding = f.encoding;
      tab.bom = f.bom;
      tab.eol = eolOf(f.eol);
      tab.mixedEol = f.mixedEol;
      tab.lossy = f.lossy;
      tab.mtime = f.mtime;
      const s = createState(tab.id, f.content, path, st().config.settings.wordWrap);
      states.set(tab.id, s);
      savedDocs.set(tab.id, s.doc);
      if (f.lossy) {
        toast(`「${tab.title}」有部分內容無法用 ${encodingLabel(f.encoding, f.bom)} 解讀，請從右下角改用正確編碼重新開啟`, "error");
      } else if (f.mixedEol) {
        toast(`「${tab.title}」混用了多種換行格式，存檔時會統一成 ${f.eol}`);
      }
    } catch (e) {
      const err = asAppError(e);
      if (err.code === "BINARY") {
        tab.kind = "binary";
        tab.note = "這個檔案看起來不是文字檔，無法用文字編輯器開啟。";
      } else if (err.code === "TOO_LARGE") {
        tab.kind = "binary";
        tab.note = err.message;
      } else {
        await alertDialog("無法開啟檔案", err.message, path);
        return null;
      }
    }
  } else {
    try {
      const s = await api.stat(path);
      tab.mtime = s.mtime;
    } catch {
      /* 檢視器自己會顯示錯誤 */
    }
  }
  st().addTab(tab);
  addRecent(path);
  if (pos && tab.kind === "text") gotoPosition(tab.id, pos.line, pos.col, pos.len);
  return tab.id;
}

export async function openFileDialog() {
  const r = await openDialog({ multiple: true, directory: false, title: "開啟檔案" });
  if (!r) return;
  for (const p of Array.isArray(r) ? r : [r]) await openPath(p);
}

let untitledSeq = 0;
export function newFile() {
  const n = ++untitledSeq;
  const tab = baseTab(null, `未命名-${n}`);
  const set = st().config.settings;
  tab.bom = set.newFileBom;
  tab.eol = set.newFileEol;
  const s = createState(tab.id, "", null, set.wordWrap);
  states.set(tab.id, s);
  savedDocs.set(tab.id, s.doc);
  st().addTab(tab);
}

// ───────── 存檔 ─────────

/** 回傳 true 表示已成功存檔 */
export async function saveTab(tabId: string): Promise<boolean> {
  const tab = getTab(tabId);
  if (!tab || tab.kind !== "text") return true;
  if (!tab.path) return saveTabAs(tabId);

  const deleted = tab.keptMine && !(await api.stat(tab.path).then((s) => s.exists).catch(() => true));
  if (deleted) {
    const r = await showDialog({
      title: "原檔已被刪除",
      message: `「${tab.title}」已被其他程式刪除或移走。存檔會在原位置重新建立這個檔案。`,
      buttons: [
        { label: "取消", value: "cancel" },
        { label: "重新建立", value: "ok", primary: true },
      ],
    });
    if (r.value !== "ok") return false;
  } else if (tab.external === "changed" || tab.keptMine) {
    const r = await showDialog({
      title: "檔案已被其他程式修改",
      message: `「${tab.title}」在開啟後被其他程式修改過。存檔會用目前編輯器的內容覆蓋掉那些修改。`,
      buttons: [
        { label: "取消", value: "cancel" },
        { label: "仍然覆蓋", value: "ok", danger: true },
      ],
    });
    if (r.value !== "ok") return false;
  }
  if (tab.lossy && !tab.encodingPending) {
    const r = await showDialog({
      title: "內容可能被改變",
      message: `這個檔案用 ${encodingLabel(tab.encoding, tab.bom)} 開啟時，有部分內容無法解讀（顯示成 �）。直接存檔會把這些地方永久換掉。\n\n建議先點右下角的編碼，選「用其他編碼重新開啟」找到正確編碼。`,
      buttons: [
        { label: "取消", value: "cancel", primary: true },
        { label: "仍然存檔", value: "ok", danger: true },
      ],
    });
    if (r.value !== "ok") return false;
  }
  return writeTab(tabId, tab.path, tab.encoding, tab.bom, tab.eol);
}

async function writeTab(tabId: string, path: string, encoding: string, bom: boolean, eol: Eol): Promise<boolean> {
  const content = getText(tabId);
  try {
    const r = await api.writeText(path, content, encoding, bom, eol);
    const s = getState(tabId);
    if (s) savedDocs.set(tabId, s.doc);
    st().updateTab(tabId, {
      path,
      title: basename(path),
      encoding,
      bom,
      eol,
      mixedEol: false,
      lossy: false,
      dirty: false,
      encodingPending: false,
      mtime: r.mtime,
      external: null,
      keptMine: false,
    });
    void api.recoveryRemove(tabId).catch(() => {});
    return true;
  } catch (e) {
    const err = asAppError(e);
    if (err.code === "UNMAPPABLE") {
      const chars = (err.chars ?? []).join(" ");
      const r = await showDialog({
        title: "有字元無法用這個編碼儲存",
        message: `${encodingLabel(encoding, bom)} 存不下以下字元，直接存會變成亂碼，所以先停止存檔：`,
        detail: chars,
        buttons: [
          { label: "取消，我自己修改", value: "cancel" },
          { label: "改用 UTF-8 存檔", value: "utf8", primary: true },
        ],
      });
      if (r.value === "utf8") return writeTab(tabId, path, "UTF-8", false, eol);
      return false;
    }
    await alertDialog("存檔失敗", err.message, path);
    return false;
  }
}

export async function saveTabAs(tabId: string): Promise<boolean> {
  const tab = getTab(tabId);
  if (!tab || tab.kind !== "text") return false;
  const p = await saveDialog({
    title: "另存新檔",
    defaultPath: tab.path ?? tab.title + ".txt",
  });
  if (!p) return false;
  const other = findTabByPath(p);
  if (other && other.id !== tabId) {
    await alertDialog("無法另存", "這個檔案已經在另一個分頁開啟，請先關閉那個分頁。", p);
    return false;
  }
  const ok = await writeTab(tabId, p, tab.encoding, tab.bom, tab.eol);
  if (ok) {
    dispatchTo(tabId, { effects: languageComp.reconfigure(languageFor(p)) });
    addRecent(p);
  }
  return ok;
}

export async function saveAll() {
  for (const t of st().tabs) if (t.dirty) if (!(await saveTab(t.id))) return false;
  return true;
}

// ───────── 關閉 ─────────

export async function closeTab(tabId: string): Promise<boolean> {
  const tab = getTab(tabId);
  if (!tab) return true;
  if (tab.dirty) {
    const r = await showDialog({
      title: "尚未存檔",
      message: `「${tab.title}」有修改尚未存檔，要先存檔嗎？`,
      buttons: [
        { label: "取消", value: "cancel" },
        { label: "不存檔", value: "discard", danger: true },
        { label: "存檔", value: "save", primary: true },
      ],
    });
    if (r.value === "cancel") return false;
    if (r.value === "save" && !(await saveTab(tabId))) return false;
  }
  disposeTab(tabId);
  return true;
}

function disposeTab(tabId: string) {
  if (viewTabId === tabId) viewTabId = null;
  states.delete(tabId);
  savedDocs.delete(tabId);
  scrollTops.delete(tabId);
  recoverySnap.delete(tabId);
  void api.recoveryRemove(tabId).catch(() => {});
  st().removeTab(tabId);
}

export async function closeOthers(keepId: string) {
  for (const t of [...st().tabs]) if (t.id !== keepId) if (!(await closeTab(t.id))) return;
}

export async function closeAll(): Promise<boolean> {
  for (const t of [...st().tabs]) if (!(await closeTab(t.id))) return false;
  return true;
}

/** 關閉程式前確認：回傳 true 表示可以關閉 */
export async function confirmQuit(): Promise<boolean> {
  const dirty = st().tabs.filter((t) => t.dirty);
  if (dirty.length === 0) return true;
  const r = await showDialog({
    title: "尚未存檔",
    message: `有 ${dirty.length} 個檔案尚未存檔：`,
    detail: dirty.map((t) => t.path ?? t.title).join("\n"),
    buttons: [
      { label: "取消", value: "cancel" },
      { label: "全部不存", value: "discard", danger: true },
      { label: "全部存檔", value: "save", primary: true },
    ],
  });
  if (r.value === "cancel") return false;
  // 先停止自動備份並等正在寫入的備份完成，避免刪掉後又被寫回來
  await stopRecoveryTimer();
  if (r.value === "save") {
    const ok = await saveAll();
    if (!ok) startRecoveryTimer();
    return ok;
  }
  for (const t of dirty) await api.recoveryRemove(t.id).catch(() => {});
  return true;
}

// ───────── 編碼與換行 ─────────

export async function reopenWithEncoding(tabId: string, encoding: string) {
  const tab = getTab(tabId);
  if (!tab?.path) return;
  if (tab.dirty && !(await confirmDialog("重新開啟", "重新開啟會放棄尚未存檔的修改，確定嗎？", "重新開啟", true))) return;
  try {
    const f = await api.readText(tab.path, encoding);
    const s = createState(tabId, f.content, tab.path, st().config.settings.wordWrap);
    replaceState(tabId, s);
    savedDocs.set(tabId, s.doc);
    st().updateTab(tabId, {
      encoding: f.encoding,
      bom: f.bom,
      eol: eolOf(f.eol),
      mixedEol: f.mixedEol,
      lossy: f.lossy,
      mtime: f.mtime,
      dirty: false,
      encodingPending: false,
      external: null,
    });
    if (f.lossy) toast(`用 ${encodingLabel(f.encoding, f.bom)} 仍有無法解讀的內容，可能不是這個編碼`, "error");
  } catch (e) {
    await alertDialog("重新開啟失敗", asAppError(e).message);
  }
}

/** 改變存檔時使用的編碼（下次存檔生效） */
export async function changeSaveEncoding(tabId: string, encoding: string, bom: boolean) {
  const tab = getTab(tabId);
  if (!tab) return;
  const bad = await api.checkEncodable(getText(tabId), encoding);
  if (bad.length > 0) {
    await alertDialog(
      "無法改用這個編碼",
      `${encodingLabel(encoding, bom)} 存不下以下字元，改用它存檔會產生亂碼，所以沒有變更：`,
      bad.join(" "),
    );
    return;
  }
  st().updateTab(tabId, { encoding, bom, encodingPending: true, dirty: true, lossy: false });
}

export function changeEol(tabId: string, eol: Eol) {
  const tab = getTab(tabId);
  if (!tab || tab.eol === eol) return;
  st().updateTab(tabId, { eol, mixedEol: false, encodingPending: true, dirty: true });
}

// ───────── 外部修改偵測 ─────────

// 檢查進行中又收到新的要求時先記下來，這輪結束後再補查，不會漏掉
let checking: Promise<void> | null = null;
let pendingAll = false;
const pendingPaths = new Set<string>();

export function checkExternalChanges(paths?: string[]): Promise<void> {
  if (paths) paths.forEach((p) => pendingPaths.add(norm(p)));
  else pendingAll = true;
  if (checking) return checking;
  checking = (async () => {
    try {
      while (pendingAll || pendingPaths.size > 0) {
        const filter = pendingAll ? null : new Set(pendingPaths);
        pendingAll = false;
        pendingPaths.clear();
        await checkOnce(filter);
      }
    } finally {
      checking = null;
    }
  })();
  return checking;
}

async function checkOnce(filter: Set<string> | null) {
  for (const tab of st().tabs) {
    if (!tab.path) continue;
    if (filter && !filter.has(norm(tab.path))) continue;
    let s;
    try {
      s = await api.stat(tab.path);
    } catch {
      continue;
    }
    if (!s.exists) {
      // 使用者已對「已被刪除」選了保留自己的內容（mtime 記為 0），檔案仍不存在時不再重複提示
      if (tab.keptMine && tab.mtime === 0) continue;
      if (tab.external !== "deleted") st().updateTab(tab.id, { external: "deleted" });
    } else if (s.mtime !== tab.mtime) {
      if (tab.external !== "changed") st().updateTab(tab.id, { external: "changed" });
    } else if (tab.external) {
      st().updateTab(tab.id, { external: null });
    }
  }
}

/** 外部修改提示條：「重新載入」 */
export async function reloadFromDisk(tabId: string) {
  const tab = getTab(tabId);
  if (!tab?.path) return;
  if (tab.kind !== "text") {
    const s = await api.stat(tab.path).catch(() => null);
    st().updateTab(tabId, { external: null, mtime: s?.mtime ?? tab.mtime, reloadKey: (tab.reloadKey ?? 0) + 1 });
    return;
  }
  try {
    const f = await api.readText(tab.path, tab.encoding);
    const cur = getState(tabId);
    if (cur) {
      // 以一次修改的方式替換內容，使用者還能用 Ctrl+Z 回到舊內容
      dispatchTo(tabId, { changes: { from: 0, to: cur.doc.length, insert: f.content } });
      const s = getState(tabId)!;
      savedDocs.set(tabId, s.doc);
    }
    st().updateTab(tabId, {
      eol: eolOf(f.eol),
      mixedEol: f.mixedEol,
      lossy: f.lossy,
      mtime: f.mtime,
      dirty: false,
      encodingPending: false,
      external: null,
    });
  } catch (e) {
    await alertDialog("重新載入失敗", asAppError(e).message);
  }
}

/** 外部修改提示條：「保留我的版本」 */
export function keepMine(tabId: string) {
  const tab = getTab(tabId);
  if (!tab) return;
  // 保留編輯器內容，標成未存檔；存檔時仍會再提醒一次會覆蓋
  st().updateTab(tabId, { external: null, dirty: tab.kind === "text" ? true : tab.dirty, keptMine: true });
  if (tab.path)
    void api.stat(tab.path).then((s) => {
      st().updateTab(tabId, { mtime: s.exists ? s.mtime : 0 });
    });
}

/** 檔案在左側被改名或移動時，更新已開啟分頁的路徑 */
export function pathRenamed(from: string, to: string) {
  const f = norm(from);
  for (const t of st().tabs) {
    if (!t.path) continue;
    const n = norm(t.path);
    if (n === f || n.startsWith(f + "\\")) {
      const np = to + t.path.slice(from.length);
      st().updateTab(t.id, { path: np, title: basename(np), external: null });
      if (t.kind === "text") dispatchTo(t.id, { effects: languageComp.reconfigure(languageFor(np)) });
    }
  }
}

// ───────── 當機復原 ─────────

interface RecoveryData {
  id: string;
  path: string | null;
  title: string;
  encoding: string;
  bom: boolean;
  eol: Eol;
  content: string;
  time: number;
}

const recoverySnap = new Map<string, Text>();

export async function writeRecoverySnapshots() {
  for (const tab of st().tabs) {
    if (tab.kind !== "text") continue;
    const s = getState(tab.id);
    if (!s) continue;
    if (!tab.dirty) {
      if (recoverySnap.has(tab.id)) {
        recoverySnap.delete(tab.id);
        void api.recoveryRemove(tab.id).catch(() => {});
      }
      continue;
    }
    const last = recoverySnap.get(tab.id);
    if (last && last.eq(s.doc)) continue;
    const data: RecoveryData = {
      id: tab.id,
      path: tab.path,
      title: tab.title,
      encoding: tab.encoding,
      bom: tab.bom,
      eol: tab.eol,
      content: s.doc.toString(),
      time: Date.now(),
    };
    try {
      await api.recoveryWrite(tab.id, JSON.stringify(data));
      recoverySnap.set(tab.id, s.doc);
    } catch {
      /* 備份失敗不打擾使用者，下次再試 */
    }
  }
}

export async function offerRecovery() {
  let list: RecoveryData[] = [];
  try {
    list = (await api.recoveryList()).map((j) => JSON.parse(j) as RecoveryData);
  } catch {
    return;
  }
  if (list.length === 0) return;
  const r = await showDialog({
    title: "還原未存檔的內容",
    message: `上次關閉時有 ${list.length} 個檔案的修改沒有存檔（可能是程式異常結束）。要還原嗎？`,
    detail: list
      .map((d) => `${d.path ?? d.title}　（${new Date(d.time).toLocaleString("zh-TW")}）`)
      .join("\n"),
    buttons: [
      { label: "捨棄", value: "discard", danger: true },
      { label: "還原", value: "restore", primary: true },
    ],
    cancelValue: "later",
  });
  if (r.value === "later") return;
  for (const d of list) {
    await api.recoveryRemove(d.id).catch(() => {});
    if (r.value !== "restore") continue;
    let tabId: string | null = null;
    if (d.path) {
      const exists = await api.stat(d.path).then((s) => s.exists).catch(() => false);
      if (exists) tabId = await openPath(d.path);
    }
    if (!tabId) {
      newFile();
      tabId = st().activeId;
      if (tabId) st().updateTab(tabId, { title: d.path ? basename(d.path) + "（還原）" : d.title });
    }
    if (!tabId) continue;
    const cur = getState(tabId);
    if (cur) dispatchTo(tabId, { changes: { from: 0, to: cur.doc.length, insert: d.content } });
    st().updateTab(tabId, { encoding: d.encoding, bom: d.bom, eol: d.eol, dirty: true });
  }
}

let recoveryTimer: ReturnType<typeof setInterval> | null = null;
let recoveryRunning: Promise<void> | null = null;

export function startRecoveryTimer() {
  if (recoveryTimer) return;
  recoveryTimer = setInterval(() => {
    if (recoveryRunning) return;
    recoveryRunning = writeRecoverySnapshots().finally(() => (recoveryRunning = null));
  }, 5000);
}

async function stopRecoveryTimer() {
  if (recoveryTimer) clearInterval(recoveryTimer);
  recoveryTimer = null;
  await recoveryRunning;
}

export function tabDir(tab: Tab | undefined): string | null {
  return tab?.path ? dirname(tab.path) : null;
}
