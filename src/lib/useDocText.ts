import { useEffect, useState } from "react";
import { getText, subscribeDoc } from "./docs";

/** 取得分頁目前的文字內容，內容變更時自動更新 */
export function useDocText(tabId: string, enabled: boolean): string {
  const [text, setText] = useState(() => (enabled ? getText(tabId) : ""));
  useEffect(() => {
    if (!enabled) return;
    setText(getText(tabId));
    return subscribeDoc((id) => {
      if (id === tabId) setText(getText(tabId));
    });
  }, [tabId, enabled]);
  return text;
}
