# 8editor

Markdown 與萬用編輯器（Windows）。Tauri 2（Rust）＋ React ＋ CodeMirror 6。

## 編譯

需要：Node.js、Rust（stable-msvc）、Visual Studio C++ 建置工具。

```powershell
npm install
npx tauri dev      # 開發模式
npx tauri build    # 產生安裝檔：src-tauri\target\release\bundle\nsis\8editor_<版本>_x64-setup.exe
```

## 編碼處理原則

- 開檔時判斷順序：BOM → 沒有 BOM 的 UTF-16 → 是否為二進位檔 → 嚴格驗證 UTF-8 → chardetng 猜測（Big5、GBK、Shift_JIS 等）。
- 記住編碼、BOM、換行格式，存檔時原樣寫回。
- 存檔時若有原編碼存不下的字元，一律先擋下並列出這些字元，不會換成「?」。
- 先寫暫存檔再取代原檔，存到一半失敗不會弄壞原檔。
- 新檔案預設 UTF-8（不加 BOM）、CRLF，可在設定中修改。

## 程式位置

| 功能 | 檔案 |
|---|---|
| 編碼判斷與轉換 | `src-tauri/src/textcodec.rs` |
| 讀寫檔、設定、當機復原備份 | `src-tauri/src/fsops.rs` |
| 跨檔搜尋 | `src-tauri/src/search.rs` |
| 資料夾監看 | `src-tauri/src/watch.rs` |
| Word→PDF、Markdown→PDF | `src-tauri/src/convert.rs` |
| 開檔、存檔、分頁、外部修改、復原 | `src/lib/docs.ts` |
| 轉檔 | `src/lib/convert.ts`、`src/lib/mdToDocx.ts` |
| 左側資料夾 | `src/lib/folders.ts`、`src/components/Sidebar.tsx` |

## 資料位置

- 設定：`%APPDATA%\com.local.8editor\config.json`
- 當機復原備份：`%APPDATA%\com.local.8editor\recovery\`

## 安裝程式

- 安裝到目前使用者，不需要管理員權限。
- 在檔案總管右鍵選單加入「用 8editor 開啟」「用 8editor 開啟資料夾」，解除安裝時移除。
- 不會更改任何副檔名的預設開啟程式。
- 沒有程式碼簽章，第一次執行安裝檔時 Windows 可能顯示「Windows 已保護您的電腦」，按「其他資訊」→「仍要執行」。
