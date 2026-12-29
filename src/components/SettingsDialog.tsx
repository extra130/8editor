// 設定視窗
import { useEffect, useRef, useState } from "react";
import { useStore } from "../store";
import { setWrapAll } from "../lib/docs";
import { asAppError } from "../lib/api";
import { fetchModels, pickDefaultModel } from "../lib/ai";

/** 模型清單向 DeepSeek 取得（需要 API 金鑰） */
function AiModelSelect() {
  const key = useStore((s) => s.config.settings.aiApiKey);
  const model = useStore((s) => s.config.settings.aiModel);
  const setSettings = useStore((s) => s.setSettings);
  const [models, setModels] = useState<string[]>([]);
  const [msg, setMsg] = useState<string | null>(null);
  // 只採用最後一次取得的結果（換金鑰時，舊金鑰較晚回來的結果不顯示）
  const seq = useRef(0);

  const load = async (refresh: boolean) => {
    const n = ++seq.current;
    if (!key) {
      setModels([]);
      setMsg("輸入 API 金鑰後才能取得模型清單");
      return;
    }
    setMsg("取得模型清單中…");
    try {
      const list = await fetchModels(key, refresh);
      if (n !== seq.current) return;
      setModels(list);
      setMsg(null);
    } catch (e) {
      if (n !== seq.current) return;
      setModels([]);
      setMsg(asAppError(e).message);
    }
  };

  // 輸入金鑰時等打完再取得，避免每打一個字就連線一次
  useEffect(() => {
    const t = setTimeout(() => void load(false), 600);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  const options = model && !models.includes(model) ? [model, ...models] : models;
  return (
    <div className="settings-model">
      <select value={model} onChange={(e) => setSettings({ aiModel: e.target.value })}>
        <option value="">自動（最新版 flash{models.length ? "：" + pickDefaultModel(models) : ""}）</option>
        {options.map((m) => <option key={m} value={m}>{m}</option>)}
      </select>
      <button className="btn sm" onClick={() => void load(true)}>重新取得</button>
      {msg && <div className="dim small settings-model-msg">{msg}</div>}
    </div>
  );
}

export function SettingsDialog() {
  const open = useStore((s) => s.settingsOpen);
  const settings = useStore((s) => s.config.settings);
  const setSettings = useStore((s) => s.setSettings);
  const close = () => useStore.getState().setSettingsOpen(false);
  if (!open) return null;

  return (
    <div className="modal-mask" onKeyDown={(e) => e.key === "Escape" && close()} onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="modal settings" role="dialog" aria-modal="true">
        <div className="modal-title">設定</div>
        <div className="settings-grid">
          <label>主題</label>
          <select value={settings.theme} onChange={(e) => setSettings({ theme: e.target.value as "dark" | "light" })}>
            <option value="dark">深色（黑灰）</option>
            <option value="light">淺色</option>
          </select>

          <label>編輯器字體大小</label>
          <input type="number" min={9} max={32} value={settings.fontSize}
            onChange={(e) => setSettings({ fontSize: Math.min(32, Math.max(9, Number(e.target.value) || 14)) })} />

          <label>自動換行</label>
          <input type="checkbox" checked={settings.wordWrap}
            onChange={(e) => { setSettings({ wordWrap: e.target.checked }); setWrapAll(e.target.checked); }} />

          <label>新檔案編碼</label>
          <select value={settings.newFileBom ? "bom" : "nobom"} onChange={(e) => setSettings({ newFileBom: e.target.value === "bom" })}>
            <option value="nobom">UTF-8（不加 BOM）</option>
            <option value="bom">UTF-8（含 BOM）</option>
          </select>

          <label>新檔案換行</label>
          <select value={settings.newFileEol} onChange={(e) => setSettings({ newFileEol: e.target.value as "CRLF" | "LF" })}>
            <option value="CRLF">CRLF（Windows）</option>
            <option value="LF">LF（Linux／macOS）</option>
          </select>

          <label>顯示 .git、node_modules</label>
          <input type="checkbox" checked={settings.showHidden} onChange={(e) => setSettings({ showHidden: e.target.checked })} />

          <label>DeepSeek API 金鑰</label>
          <input type="password" className="settings-text" value={settings.aiApiKey} placeholder="sk-…" autoComplete="off" spellCheck={false}
            onChange={(e) => setSettings({ aiApiKey: e.target.value.trim() })} />

          <label>AI 模型</label>
          <AiModelSelect />
        </div>
        <div className="dim small">API 金鑰以明碼存在本機設定檔（config.json），請勿把設定檔分享給別人。</div>
        <div className="dim small">設定會自動儲存。既有檔案一律沿用開檔時的編碼與換行，不受新檔案設定影響。</div>
        <div className="modal-buttons">
          <button className="btn primary" onClick={close} autoFocus>完成</button>
        </div>
      </div>
    </div>
  );
}
