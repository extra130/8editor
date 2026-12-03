// 跨檔搜尋（Ctrl+Shift+F）：在左側已開啟的資料夾裡找文字
import { useEffect, useMemo, useRef, useState } from "react";
import { useStore } from "../store";
import { api, asAppError, type SearchHit } from "../lib/api";
import { openPath } from "../lib/docs";
import { basename, dirname, isInside } from "../lib/path";
import { iconOf } from "../lib/fileTypes";

export function SearchPanel({ scopeHint, focusKey }: { scopeHint: string | null; focusKey: number }) {
  const folders = useStore((s) => s.config.folders);
  const showHidden = useStore((s) => s.config.settings.showHidden);
  const [q, setQ] = useState("");
  const [cs, setCs] = useState(false);
  const [ww, setWw] = useState(false);
  const [re, setRe] = useState(false);
  const [docs, setDocs] = useState(false);
  const [scope, setScope] = useState<string>("*");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{ hits: SearchHit[]; truncated: boolean; files: number } | null>(null);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const input = useRef<HTMLInputElement>(null);
  const seq = useRef(0);

  useEffect(() => {
    if (scopeHint) setScope(scopeHint);
  }, [scopeHint]);

  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, [focusKey]);

  const roots = useMemo(() => (scope === "*" ? folders.map((f) => f.path) : [scope]), [scope, folders]);

  const run = async () => {
    const my = ++seq.current;
    if (!q) {
      setResult(null);
      setError(null);
      return;
    }
    if (roots.length === 0) {
      setError("請先在左側開啟資料夾");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const r = await api.search(roots, { query: q, caseSensitive: cs, wholeWord: ww, regex: re, includeDocs: docs, showHidden });
      if (my !== seq.current) return;
      setResult({ hits: r.hits, truncated: r.truncated, files: r.filesScanned });
      setCollapsed(new Set());
    } catch (e) {
      if (my === seq.current) setError(asAppError(e).message);
    } finally {
      if (my === seq.current) setBusy(false);
    }
  };

  // 打字停下 0.4 秒後自動搜尋
  useEffect(() => {
    const h = setTimeout(run, 400);
    return () => clearTimeout(h);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q, cs, ww, re, docs, roots.join("|"), showHidden]);

  const groups = useMemo(() => {
    const m = new Map<string, SearchHit[]>();
    for (const h of result?.hits ?? []) {
      const arr = m.get(h.path);
      if (arr) arr.push(h);
      else m.set(h.path, [h]);
    }
    return [...m.entries()];
  }, [result]);

  const scopeOptions = [
    { value: "*", label: "所有已開啟的資料夾" },
    ...folders.map((f) => ({ value: f.path, label: f.name })),
  ];
  if (scope !== "*" && !scopeOptions.some((o) => o.value === scope)) {
    const cat = folders.find((f) => isInside(scope, f.path));
    scopeOptions.push({ value: scope, label: (cat ? cat.name + " › " : "") + basename(scope) });
  }

  const rootOf = (p: string) => folders.find((f) => isInside(p, f.path));

  return (
    <div className="e8-side search-panel">
      <div className="sidebar-head"><span>在資料夾中搜尋</span></div>
      <div className="search-form">
        <div className="search-input-row">
          <input ref={input} value={q} placeholder="搜尋文字" onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") void run(); }} />
          <button className={"toggle" + (cs ? " on" : "")} title="大小寫須相符" onClick={() => setCs(!cs)}>Aa</button>
          <button className={"toggle" + (ww ? " on" : "")} title="全字比對" onClick={() => setWw(!ww)}>ab</button>
          <button className={"toggle" + (re ? " on" : "")} title="規則運算式" onClick={() => setRe(!re)}>.*</button>
        </div>
        <select value={scope} onChange={(e) => setScope(e.target.value)}>
          {scopeOptions.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
        <label className="chk"><input type="checkbox" checked={docs} onChange={(e) => setDocs(e.target.checked)} />也搜尋 Word／PDF 內容（較慢）</label>
      </div>
      <div className="search-summary">
        {busy ? "搜尋中…" : error ? <span className="err">{error}</span> : result ? (
          result.hits.length === 0 ? `找不到（共搜尋 ${result.files} 個檔案）`
            : `${groups.length} 個檔案，${result.hits.length}${result.truncated ? "+" : ""} 處符合${result.truncated ? "（只列出前 5000 筆）" : ""}`
        ) : ""}
      </div>
      <div className="sidebar-body search-results">
        {groups.map(([path, hits]) => {
          const isCol = collapsed.has(path);
          const icon = iconOf(path, false);
          const root = rootOf(path);
          const rel = root ? dirname(path).slice(root.path.length).replace(/^[\\/]/, "") : dirname(path);
          return (
            <div key={path} className="sr-file">
              <div className="sr-file-head" title={path} onClick={() => {
                const n = new Set(collapsed);
                if (isCol) n.delete(path);
                else n.add(path);
                setCollapsed(n);
              }}>
                <span className={"twisty" + (isCol ? "" : " open")}>▸</span>
                <span className={"file-ic " + icon.cls}>{icon.glyph}</span>
                <span className="sr-name">{basename(path)}</span>
                <span className="sr-dir">{root ? root.name + (rel ? " › " + rel : "") : rel}</span>
                <span className="sr-count">{hits.length}</span>
              </div>
              {!isCol && hits.map((h, i) => (
                <div key={i} className="sr-hit" onClick={() =>
                  void openPath(h.path, h.line > 0 ? { line: h.line, col: h.col, len: h.len } : undefined)}>
                  {h.line > 0 && <span className="sr-line">{h.line}</span>}
                  <HitText hit={h} />
                </div>
              ))}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function HitText({ hit }: { hit: SearchHit }) {
  const chars = Array.from(hit.text);
  const start = Math.min(hit.snipCol, chars.length);
  const before = chars.slice(0, start).join("").trimStart();
  const match = chars.slice(start, start + hit.len).join("");
  const after = chars.slice(start + hit.len).join("");
  return (
    <span className="sr-text">
      {before.length > 40 ? "…" + before.slice(-40) : before}
      <mark>{match}</mark>
      {after}
    </span>
  );
}
