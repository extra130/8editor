// 統一的對話框：以 Promise 回傳使用者選擇
import { useEffect, useRef, useState } from "react";
import { create } from "zustand";

export interface DialogButton {
  label: string;
  value: string;
  primary?: boolean;
  danger?: boolean;
}

export interface DialogSpec {
  title: string;
  message?: string;
  detail?: string;
  buttons: DialogButton[];
  input?: { value: string; placeholder?: string; selectStem?: boolean };
  select?: { options: { value: string; label: string }[]; value: string };
  /** 顏色選擇：預設色塊＋自訂色 */
  color?: { options: string[]; value: string };
  cancelValue?: string;
}

export interface DialogResult {
  value: string;
  input?: string;
  select?: string;
  color?: string;
}

interface DialogState {
  queue: { spec: DialogSpec; resolve: (r: DialogResult) => void }[];
}

const useDialogs = create<DialogState>(() => ({ queue: [] }));

export function showDialog(spec: DialogSpec): Promise<DialogResult> {
  return new Promise((resolve) => {
    useDialogs.setState((s) => ({ queue: [...s.queue, { spec, resolve }] }));
  });
}

export async function alertDialog(title: string, message: string, detail?: string) {
  await showDialog({ title, message, detail, buttons: [{ label: "確定", value: "ok", primary: true }] });
}

export async function confirmDialog(title: string, message: string, okLabel = "確定", danger = false) {
  const r = await showDialog({
    title,
    message,
    buttons: [
      { label: "取消", value: "cancel" },
      { label: okLabel, value: "ok", primary: !danger, danger },
    ],
  });
  return r.value === "ok";
}

export async function promptDialog(title: string, message: string, value: string, selectStem = false) {
  const r = await showDialog({
    title,
    message,
    input: { value, selectStem },
    buttons: [
      { label: "取消", value: "cancel" },
      { label: "確定", value: "ok", primary: true },
    ],
  });
  return r.value === "ok" ? (r.input ?? "").trim() : null;
}

/** Toast 小提示 */
interface ToastState {
  items: { id: number; text: string; kind: "info" | "error" }[];
}
const useToasts = create<ToastState>(() => ({ items: [] }));
let toastSeq = 0;
export function toast(text: string, kind: "info" | "error" = "info") {
  const id = ++toastSeq;
  useToasts.setState((s) => ({ items: [...s.items, { id, text, kind }] }));
  setTimeout(() => useToasts.setState((s) => ({ items: s.items.filter((t) => t.id !== id) })), kind === "error" ? 6000 : 3000);
}

export function DialogHost() {
  const queue = useDialogs((s) => s.queue);
  const toasts = useToasts((s) => s.items);
  const current = queue[0];
  return (
    <>
      {current && <DialogView key={queue.length + current.spec.title} spec={current.spec} onDone={(r) => {
        useDialogs.setState((s) => ({ queue: s.queue.slice(1) }));
        current.resolve(r);
      }} />}
      <div className="toasts">
        {toasts.map((t) => (
          <div key={t.id} className={"toast toast-" + t.kind}>{t.text}</div>
        ))}
      </div>
    </>
  );
}

function DialogView({ spec, onDone }: { spec: DialogSpec; onDone: (r: DialogResult) => void }) {
  const [input, setInput] = useState(spec.input?.value ?? "");
  const [select, setSelect] = useState(spec.select?.value ?? "");
  const [color, setColor] = useState(spec.color?.value ?? "");
  const inputRef = useRef<HTMLInputElement>(null);
  const primaryRef = useRef<HTMLButtonElement>(null);
  const cancelValue = spec.cancelValue ?? "cancel";

  useEffect(() => {
    if (inputRef.current) {
      const el = inputRef.current;
      el.focus();
      if (spec.input?.selectStem) {
        const dot = el.value.lastIndexOf(".");
        el.setSelectionRange(0, dot > 0 ? dot : el.value.length);
      } else el.select();
    } else primaryRef.current?.focus();
  }, []);

  const finish = (value: string) => onDone({ value, input, select, color });
  const primary = spec.buttons.find((b) => b.primary) ?? spec.buttons[spec.buttons.length - 1];

  return (
    <div className="modal-mask" onKeyDown={(e) => {
      if (e.key === "Escape") { e.stopPropagation(); finish(cancelValue); }
      if (e.key === "Enter" && (inputRef.current || !(e.target instanceof HTMLButtonElement))) {
        e.preventDefault(); finish(primary.value);
      }
    }}>
      <div className="modal" role="dialog" aria-modal="true">
        <div className="modal-title">{spec.title}</div>
        {spec.message && <div className="modal-msg">{spec.message}</div>}
        {spec.detail && <pre className="modal-detail">{spec.detail}</pre>}
        {spec.input && (
          <input ref={inputRef} className="modal-input" value={input} placeholder={spec.input.placeholder}
            onChange={(e) => setInput(e.target.value)} />
        )}
        {spec.select && (
          <select className="modal-input" value={select} onChange={(e) => setSelect(e.target.value)}>
            {spec.select.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
        )}
        {spec.color && (
          <div className="color-pick">
            {spec.color.options.map((c) => (
              <button key={c} className={"swatch" + (c === color ? " on" : "")} style={{ background: c }} title={c}
                onClick={() => setColor(c)} />
            ))}
            <label className={"swatch custom" + (color && !spec.color.options.includes(color) ? " on" : "")} title="自訂顏色"
              style={{ background: color && !spec.color.options.includes(color) ? color : undefined }}>
              <input type="color" value={color || "#4aa3ff"} onChange={(e) => setColor(e.target.value)} />
            </label>
          </div>
        )}
        <div className="modal-buttons">
          {spec.buttons.map((b) => (
            <button key={b.value} ref={b === primary ? primaryRef : undefined}
              className={"btn" + (b.primary ? " primary" : "") + (b.danger ? " danger" : "")}
              onClick={() => finish(b.value)}>{b.label}</button>
          ))}
        </div>
      </div>
    </div>
  );
}
