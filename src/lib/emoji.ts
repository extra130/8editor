// Emoji 資料：繁體中文名稱、關鍵字與分類來自 emojibase-data（第一次開啟面板時才載入）
import { getView } from "./docs";
import { useStore } from "../store";

export interface EmojiItem {
  emoji: string;
  label: string;
  tags: string[];
}

export interface EmojiGroup {
  id: number;
  name: string;
  icon: string;
  items: EmojiItem[];
}

interface RawEmoji {
  emoji: string;
  label: string;
  tags?: string[];
  group?: number;
  order?: number;
  version: number;
}

// 分頁圖示（分類名稱用資料內的繁中名稱）
const GROUP_ICONS: Record<number, string> = {
  0: "😀", 1: "👋", 3: "🐶", 4: "🍔", 5: "🚗", 6: "⚽", 7: "💡", 8: "🔣", 9: "🏁",
};

/** 最近使用最多記幾個 */
const RECENT_MAX = 40;

let cache: Promise<EmojiGroup[]> | null = null;

export function loadEmojiGroups(): Promise<EmojiGroup[]> {
  cache ??= (async () => {
    const [data, messages] = await Promise.all([
      import("emojibase-data/zh-hant/data.json").then((m) => m.default as unknown as RawEmoji[]),
      import("emojibase-data/zh-hant/messages.json").then((m) => m.default as { groups: { message: string; order: number }[] }),
    ]);
    const isShown = makeSupportCheck();
    const groups = new Map<number, EmojiGroup>();
    for (const g of messages.groups) {
      if (!GROUP_ICONS[g.order]) continue; // 「元件」（膚色、髮型零件）不單獨列出
      groups.set(g.order, { id: g.order, name: g.message, icon: GROUP_ICONS[g.order], items: [] });
    }
    const sorted = [...data].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
    for (const e of sorted) {
      const g = e.group === undefined ? undefined : groups.get(e.group);
      if (!g || !isShown(e)) continue;
      g.items.push({ emoji: e.emoji, label: e.label, tags: e.tags ?? [] });
    }
    return [...groups.values()];
  })();
  return cache;
}

/**
 * 較新的 emoji 這台電腦的字型可能還畫不出來（會顯示成方框或拆成好幾個圖），這種就不列出。
 * 只檢查 Emoji 14 以後的版本，舊版本 Windows 10／11 都支援。
 */
function makeSupportCheck(): (e: RawEmoji) => boolean {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 32;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return () => true;
  ctx.font = '24px "Segoe UI Emoji", "Segoe UI Symbol", sans-serif';
  ctx.textBaseline = "top";
  const baseWidth = ctx.measureText("😀").width;
  return (e) => {
    if (e.version < 14) return true;
    // 拆成好幾個圖時寬度會明顯變大
    if (ctx.measureText(e.emoji).width > baseWidth * 1.4) return false;
    // 畫不出來時是單色方框；畫得出來的 emoji 有顏色
    ctx.clearRect(0, 0, 32, 32);
    ctx.fillText(e.emoji, 0, 0);
    const px = ctx.getImageData(0, 0, 32, 32).data;
    for (let i = 0; i < px.length; i += 4) {
      if (px[i + 3] > 0 && Math.max(px[i], px[i + 1], px[i + 2]) - Math.min(px[i], px[i + 1], px[i + 2]) > 40) return true;
    }
    return false;
  };
}

/**
 * 中文搜尋：名稱或關鍵字含有搜尋文字（不分大小寫）。
 * 排序：名稱完全相同 → 名稱包含 → 只有關鍵字符合；同一級照原本的分類順序
 */
export function searchEmoji(groups: EmojiGroup[], q: string): EmojiItem[] {
  const needle = q.trim().toLowerCase();
  if (!needle) return [];
  const exact: EmojiItem[] = [], inLabel: EmojiItem[] = [], inTags: EmojiItem[] = [];
  for (const g of groups) {
    for (const it of g.items) {
      const label = it.label.toLowerCase();
      if (label === needle) exact.push(it);
      else if (label.includes(needle)) inLabel.push(it);
      else if (it.tags.some((t) => t.toLowerCase().includes(needle))) inTags.push(it);
    }
  }
  return [...exact, ...inLabel, ...inTags];
}

/** 插入到編輯區游標位置（取代選取的文字），並記到最近使用。沒有可編輯的編輯區時回傳 false */
export function insertEmoji(emoji: string): boolean {
  const v = getView();
  if (!v) return false;
  v.dispatch(v.state.replaceSelection(emoji));
  v.focus();
  useStore.getState().setConfig((c) => ({
    ...c,
    emojiRecent: [emoji, ...c.emojiRecent.filter((x) => x !== emoji)].slice(0, RECENT_MAX),
  }));
  return true;
}
