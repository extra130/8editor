// 設定視窗
import { useStore } from "../store";
import { setWrapAll } from "../lib/docs";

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
        </div>
        <div className="dim small">設定會自動儲存。既有檔案一律沿用開檔時的編碼與換行，不受新檔案設定影響。</div>
        <div className="modal-buttons">
          <button className="btn primary" onClick={close} autoFocus>完成</button>
        </div>
      </div>
    </div>
  );
}
