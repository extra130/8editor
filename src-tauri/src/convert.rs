//! 需要外部程式的轉檔：Word → PDF（透過已安裝的 Word）、HTML → PDF（透過 Edge）

use crate::error::{AppError, AppResult};
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::Command;

const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// 每次轉檔用不同的暫存名稱，同時進行兩個轉檔不會互相覆蓋
fn unique_tag() -> String {
    use std::sync::atomic::{AtomicU64, Ordering};
    static SEQ: AtomicU64 = AtomicU64::new(0);
    format!("{}-{}", std::process::id(), SEQ.fetch_add(1, Ordering::Relaxed))
}

#[tauri::command]
pub fn word_available() -> bool {
    Command::new("reg")
        .args(["query", r"HKCR\Word.Application\CurVer"])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false)
}

#[tauri::command]
pub async fn docx_to_pdf_via_word(src: String, dst: String) -> AppResult<()> {
    tauri::async_runtime::spawn_blocking(move || {
        // 路徑用環境變數傳入，避免引號與特殊字元問題
        let script = r#"
$ErrorActionPreference = 'Stop'
$w = New-Object -ComObject Word.Application
$w.Visible = $false
$w.DisplayAlerts = 0
try {
  $d = $w.Documents.Open($env:E8_SRC, $false, $true)
  $d.ExportAsFixedFormat($env:E8_DST, 17)
  $d.Close(0)
} finally {
  $w.Quit()
}
"#;
        // 先輸出到暫存檔，成功後才放到目的地
        let tmp_pdf = std::env::temp_dir().join(format!("8editor-word-{}.pdf", unique_tag()));
        let _ = std::fs::remove_file(&tmp_pdf);
        let out = Command::new("powershell")
            .args(["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script])
            .env("E8_SRC", &src)
            .env("E8_DST", &tmp_pdf)
            .creation_flags(CREATE_NO_WINDOW)
            .output()
            .map_err(|e| AppError::new("CONVERT", format!("無法啟動 Word：{e}")))?;
        if !out.status.success() || !tmp_pdf.exists() {
            let err = String::from_utf8_lossy(&out.stderr);
            return Err(AppError::new("CONVERT", format!("Word 轉 PDF 失敗：{}", err.trim())));
        }
        let r = std::fs::copy(&tmp_pdf, &dst).map(|_| ()).map_err(AppError::from);
        let _ = std::fs::remove_file(&tmp_pdf);
        r
    })
    .await
    .map_err(|e| AppError::new("CONVERT", e.to_string()))?
}

fn find_edge() -> Option<PathBuf> {
    let mut cands = Vec::new();
    for var in ["ProgramFiles(x86)", "ProgramFiles", "LOCALAPPDATA"] {
        if let Ok(base) = std::env::var(var) {
            cands.push(PathBuf::from(base).join(r"Microsoft\Edge\Application\msedge.exe"));
        }
    }
    cands.into_iter().find(|p| p.exists())
}

fn file_url(p: &Path) -> String {
    let s = p.to_string_lossy().replace('\\', "/");
    let enc: String = s
        .split('/')
        .map(|seg| {
            seg.bytes()
                .map(|b| match b {
                    b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' | b':' => (b as char).to_string(),
                    _ => format!("%{b:02X}"),
                })
                .collect::<String>()
        })
        .collect::<Vec<_>>()
        .join("/");
    format!("file:///{enc}")
}

/// Markdown 匯出 PDF：把預覽同樣的 HTML 交給 Edge 列印成 PDF
#[tauri::command]
pub async fn html_to_pdf(html: String, base_dir: String, dst: String) -> AppResult<()> {
    tauri::async_runtime::spawn_blocking(move || {
        let edge = find_edge().ok_or_else(|| AppError::new("CONVERT", "找不到 Microsoft Edge，無法輸出 PDF。"))?;
        let tmp = std::env::temp_dir().join(format!("8editor-pdf-{}", unique_tag()));
        std::fs::create_dir_all(&tmp)?;
        let html_path = tmp.join("export.html");
        let mut base = base_dir.clone();
        if !base.ends_with('\\') && !base.ends_with('/') {
            base.push('\\');
        }
        // 加上 base，讓相對路徑的圖片找得到
        let base_tag = format!("<base href=\"{}/\">", file_url(Path::new(base.trim_end_matches('\\'))));
        let html = html.replacen("<head>", &format!("<head>{base_tag}"), 1);
        std::fs::write(&html_path, html.as_bytes())?;
        // 先輸出到暫存位置，成功後才放到目的地，失敗時不影響既有檔案
        let tmp_pdf = tmp.join("out.pdf");
        let out = Command::new(edge)
            .arg("--headless")
            .arg("--disable-gpu")
            .arg("--no-pdf-header-footer")
            .arg("--allow-file-access-from-files")
            .arg(format!("--user-data-dir={}", tmp.join("profile").to_string_lossy()))
            .arg(format!("--print-to-pdf={}", tmp_pdf.to_string_lossy()))
            .arg(file_url(&html_path))
            .creation_flags(CREATE_NO_WINDOW)
            .output()
            .map_err(|e| AppError::new("CONVERT", format!("無法啟動 Edge：{e}")))?;
        let result = if tmp_pdf.exists() {
            std::fs::copy(&tmp_pdf, &dst).map(|_| ()).map_err(AppError::from)
        } else {
            let err = String::from_utf8_lossy(&out.stderr);
            Err(AppError::new("CONVERT", format!("輸出 PDF 失敗：{}", err.trim())))
        };
        let _ = std::fs::remove_dir_all(&tmp);
        result
    })
    .await
    .map_err(|e| AppError::new("CONVERT", e.to_string()))?
}
