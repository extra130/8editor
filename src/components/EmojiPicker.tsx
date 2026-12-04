// Emoji 面板：分類分頁、最近使用、中文搜尋；點一下插入到編輯區游標位置
// 兩種用法：Ctrl+; 跳出的小視窗（選完自動關閉），左側常駐面板（可連續點選）
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useStore } from "../store";
import { getView } from "../lib/docs";
import { insertEmoji, loadEmojiGroups, searchEmoji, type EmojiGroup, type EmojiItem } from "../lib/emoji";
import { toast } from "./Dialogs";

/** Ctrl+; 或選單「插入 Emoji」觸發 */
export const EMOJI_POPUP_EVENT = "emoji-popup";

const RECENT = -1;

function EmojiPicker({ onPicked, autoFocus }: { onPicked?: () => void; autoFocus?: boolean }) {
  const [groups, setGroups] = useState<EmojiGroup[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const recent = useStore((s) => s.config.emojiRecent);
  const [tab, setTab] = useState<number>(() => (useStore.getState().config.emojiRecent.length > 0 ? RECENT : 0));
  const [q, setQ] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const grid = useRef<HTMLDivElement>(null);

  useEffect(() => {
    loadEmojiGroups().then(setGroups, (e) => setError(String(e?.message ?? e)));
  }, []);

  useEffect(() => {
    if (autoFocus) input.current?.focus();
  }, [autoFocus]);

  // 換分頁或搜尋時捲回最上面
  useEffect(() => {
    if (grid.current) grid.current.scrollTop = 0;
  }, [tab, q]);

  const searching = q.trim() !== "";
  const items: EmojiItem[] = !groups ? []
    : searching ? searchEmoji(groups, q)
    : tab === RECENT ? recent.map((emoji) => findItem(groups, emoji))
    : groups.find((g) => g.id === tab)?.items ?? [];

  const pick = (emoji: string) => {
    if (!insertEmoji(emoji)) {
      toast("請切換到可以編輯的文字檔或編輯模式，再點選 emoji。");
      return;
    }
    onPicked?.();
  };

  const title = searching ? `搜尋結果（${items.length}）`
    : tab === RECENT ? "最近使用" : groups?.find((g) => g.id === tab)?.name ?? "";

  return (
    <div className="emoji-picker">
      <div className="emoji-search">
        <input ref={input} value={q} placeholder="搜尋 emoji（例如：笑、愛心、貓）"
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            // Enter 插入第一個結果
            if (e.key === "Enter" && !e.nativeEvent.isComposing && items[0]) { e.preventDefault(); pick(items[0].emoji); }
          }} />
      </div>
      <div className="emoji-tabs">
        <button className={"emoji-tab" + (!searching && tab === RECENT ? " on" : "")} title="最近使用"
          onClick={() => { setQ(""); setTab(RECENT); }}>🕘</button>
        {groups?.map((g) => (
          <button key={g.id} className={"emoji-tab" + (!searching && tab === g.id ? " on" : "")} title={g.name}
            onClick={() => { setQ(""); setTab(g.id); }}>{g.icon}</button>
        ))}
      </div>
      <div className="emoji-title">{title}</div>
      <div className="emoji-grid" ref={grid}>
        {error ? <div className="emoji-empty">Emoji 資料載入失敗：{error}</div>
          : !groups ? <div className="emoji-empty">載入中…</div>
          : items.length === 0 ? (
            <div className="emoji-empty">{searching ? "找不到符合的 emoji" : tab === RECENT ? "還沒有最近使用的 emoji" : ""}</div>
          ) : items.map((it) => (
            <button key={it.emoji} className="emoji-cell" title={it.label} onClick={() => pick(it.emoji)}>{it.emoji}</button>
          ))}
      </div>
    </div>
  );
}

function findItem(groups: EmojiGroup[], emoji: string): EmojiItem {
  for (const g of groups) {
    const it = g.items.find((x) => x.emoji === emoji);
    if (it) return it;
  }
  return { emoji, label: emoji, tags: [] };
}

/** 左側常駐面板 */
export function EmojiPanel({ onClose }: { onClose: () => void }) {
  return (
    <div className="e8-side emoji-panel">
      <div className="sidebar-head">
        <span>Emoji</span>
        <button className="icon-btn" title="關閉" onClick={onClose}>✕</button>
      </div>
      <EmojiPicker />
    </div>
  );
}

/** Ctrl+; 跳出的小視窗：出現在游標附近，選完或按 Esc、點外面就關閉 */
export function EmojiPopupHost() {
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const open = () => {
      const v = getView();
      if (!v) {
        toast("請切換到可以編輯的文字檔或編輯模式，再插入 emoji。");
        return;
      }
      const c = v.coordsAtPos(v.state.selection.main.head);
      const r = v.dom.getBoundingClientRect();
      setPos(c ? { left: c.left, top: c.bottom + 4 } : { left: r.left + 40, top: r.top + 40 });
    };
    window.addEventListener(EMOJI_POPUP_EVENT, open);
    return () => window.removeEventListener(EMOJI_POPUP_EVENT, open);
  }, []);

  // 不要超出視窗
  useLayoutEffect(() => {
    const el = box.current;
    if (!pos || !el) return;
    const w = el.offsetWidth, h = el.offsetHeight;
    let { left, top } = pos;
    if (left + w > window.innerWidth - 8) left = window.innerWidth - w - 8;
    if (top + h > window.innerHeight - 8) top = Math.max(8, top - h - 28);
    el.style.left = Math.max(8, left) + "px";
    el.style.top = Math.max(8, top) + "px";
  }, [pos]);

  useEffect(() => {
    if (!pos) return;
    const down = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setPos(null);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.isComposing) { e.preventDefault(); close(); }
    };
    window.addEventListener("mousedown", down, true);
    window.addEventListener("keydown", key, true);
    return () => {
      window.removeEventListener("mousedown", down, true);
      window.removeEventListener("keydown", key, true);
    };
  }, [pos]);

  const close = () => {
    setPos(null);
    getView()?.focus();
  };

  if (!pos) return null;
  return (
    <div ref={box} className="emoji-popup" style={{ left: pos.left, top: pos.top }}>
      <EmojiPicker autoFocus onPicked={() => setPos(null)} />
    </div>
  );
}
