//! 檔案與資料夾操作、設定檔、當機復原備份

use crate::error::{AppError, AppResult};
use crate::textcodec;
use serde::Serialize;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;
use tauri::{AppHandle, Manager};

const MAX_TEXT_SIZE: u64 = 100 * 1024 * 1024;
pub const HIDDEN_DIRS: [&str; 2] = [".git", "node_modules"];

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TextFile {
    content: String,
    encoding: String,
    bom: bool,
    eol: String,
    mixed_eol: bool,
    lossy: bool,
    mtime: u64,
    size: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileStat {
    exists: bool,
    is_dir: bool,
    mtime: u64,
    size: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DirEntry {
    name: String,
    path: String,
    is_dir: bool,
}

fn mtime_of(meta: &fs::Metadata) -> u64 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

#[tauri::command]
pub fn read_text_file(path: String, encoding: Option<String>) -> AppResult<TextFile> {
    let meta = fs::metadata(&path)?;
    if meta.len() > MAX_TEXT_SIZE {
        return Err(AppError::new("TOO_LARGE", "檔案超過 100 MB，無法用文字編輯器開啟。"));
    }
    let bytes = fs::read(&path)?;
    let d = textcodec::decode(&bytes, encoding.as_deref())?;
    Ok(TextFile {
        content: d.content,
        encoding: d.encoding.name().to_string(),
        bom: d.bom,
        eol: d.eol.to_string(),
        mixed_eol: d.mixed_eol,
        lossy: d.lossy,
        mtime: mtime_of(&meta),
        size: meta.len(),
    })
}

/// 檔案的硬連結數量（同一份內容在幾個路徑出現）；取不到時當成 1
fn hard_link_count(path: &Path) -> u32 {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Storage::FileSystem::{GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION};
    let Ok(f) = fs::File::open(path) else { return 1 };
    let mut info: BY_HANDLE_FILE_INFORMATION = unsafe { std::mem::zeroed() };
    let ok = unsafe { GetFileInformationByHandle(f.as_raw_handle() as _, &mut info) };
    if ok == 0 { 1 } else { info.nNumberOfLinks.max(1) }
}

/// 用 Windows ReplaceFileW 以暫存檔取代原檔：保留原檔的屬性（隱藏等）、權限、建立時間與替代資料流
fn replace_file(target: &Path, tmp: &Path) -> std::io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::{ReplaceFileW, REPLACEFILE_IGNORE_MERGE_ERRORS};
    let wide = |p: &Path| p.as_os_str().encode_wide().chain(std::iter::once(0)).collect::<Vec<u16>>();
    let (t, r) = (wide(target), wide(tmp));
    let ok = unsafe {
        ReplaceFileW(t.as_ptr(), r.as_ptr(), std::ptr::null(), REPLACEFILE_IGNORE_MERGE_ERRORS, std::ptr::null(), std::ptr::null())
    };
    if ok == 0 { Err(std::io::Error::last_os_error()) } else { Ok(()) }
}

/// 捷徑連結（symlink）指向的實際檔案路徑；指向的檔案已不存在時，照連結記載的位置重新建立
fn link_target(path: &Path) -> std::io::Result<PathBuf> {
    match fs::canonicalize(path) {
        Ok(p) => Ok(p),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            let t = fs::read_link(path)?;
            Ok(if t.is_absolute() { t } else { path.parent().unwrap_or(Path::new("")).join(t) })
        }
        Err(e) => Err(e),
    }
}

/// 安全寫入：先寫暫存檔，成功後再取代原檔，寫到一半失敗不會弄壞原檔。
/// - 捷徑連結（symlink）寫到它指向的實際檔案，連結本身保持不變。
/// - 取代時保留原檔的屬性、權限與替代資料流。
/// - 有硬連結的檔案：先確認暫存檔寫得進去（空間足夠），再直接覆寫原檔內容，讓所有連結都看到新內容。
/// - 取代到一半失敗、原檔已不完整或不在原位時，保留暫存檔（新內容）不刪，並在錯誤訊息中告知位置。
fn atomic_write(path: &Path, bytes: &[u8]) -> AppResult<()> {
    if let Ok(meta) = fs::metadata(path) {
        if meta.permissions().readonly() {
            return Err(AppError::new("READONLY", "檔案是唯讀的，無法存檔。"));
        }
    }
    let is_link = fs::symlink_metadata(path).map(|m| m.file_type().is_symlink()).unwrap_or(false);
    let target: PathBuf = if is_link { link_target(path)? } else { path.to_path_buf() };
    let exists = target.exists();
    let dir = target.parent().ok_or_else(|| AppError::new("IO", "路徑不正確"))?;
    let name = target.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
    let tmp = dir.join(format!(".{name}.8editor-{}.tmp", std::process::id()));
    // 原檔已被清空或移走時設為 true：此時暫存檔是唯一完整的新內容，失敗也不能刪
    let mut keep_tmp = false;
    let result = (|| -> std::io::Result<()> {
        let mut f = fs::File::create(&tmp)?;
        f.write_all(bytes)?;
        f.sync_all()?;
        drop(f);
        if !exists {
            return fs::rename(&tmp, &target);
        }
        if hard_link_count(&target) > 1 {
            let mut f = fs::OpenOptions::new().write(true).truncate(true).open(&target)?;
            keep_tmp = true;
            f.write_all(bytes)?;
            f.sync_all()?;
            drop(f);
            keep_tmp = false;
            return fs::remove_file(&tmp);
        }
        match replace_file(&target, &tmp) {
            // ERROR_UNABLE_TO_MOVE_REPLACEMENT：原檔已被移除，但暫存檔沒能改名到原位，改用一般改名補上
            Err(e) if e.raw_os_error() == Some(1176) => fs::rename(&tmp, &target).map_err(|e2| {
                keep_tmp = true;
                e2
            }),
            Err(e) => {
                // 其他失敗：原檔若已不在原位，暫存檔就是唯一的新內容
                keep_tmp = !target.exists();
                Err(e)
            }
            Ok(()) => Ok(()),
        }
    })();
    if let Err(e) = result {
        if keep_tmp && tmp.exists() {
            return Err(AppError::new(
                "IO",
                format!(
                    "存檔失敗：{e}。新內容已保留在「{}」，請手動改名回原檔名。這個暫存檔不會顯示在左側清單，請用檔案總管開啟該資料夾處理。",
                    tmp.display()
                ),
            ));
        }
        let _ = fs::remove_file(&tmp);
        return Err(e.into());
    }
    Ok(())
}

#[tauri::command]
pub fn write_text_file(path: String, content: String, encoding: String, bom: bool, eol: String) -> AppResult<FileStat> {
    let enc = textcodec::lookup(&encoding)?;
    let bytes = textcodec::encode(&content, enc, bom, &eol)?;
    let p = PathBuf::from(&path);
    atomic_write(&p, &bytes)?;
    stat_path(path)
}

#[tauri::command]
pub fn check_encodable(content: String, encoding: String) -> AppResult<Vec<String>> {
    let enc = textcodec::lookup(&encoding)?;
    Ok(textcodec::unmappable_chars(&content, enc))
}

#[tauri::command]
pub fn read_binary_file(path: String) -> AppResult<tauri::ipc::Response> {
    Ok(tauri::ipc::Response::new(fs::read(&path)?))
}

#[tauri::command]
pub fn write_binary_file(path: String, base64: String) -> AppResult<FileStat> {
    use base64::Engine;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(base64.as_bytes())
        .map_err(|e| AppError::new("IO", format!("資料格式錯誤：{e}")))?;
    atomic_write(Path::new(&path), &bytes)?;
    stat_path(path)
}

#[tauri::command]
pub fn stat_path(path: String) -> AppResult<FileStat> {
    match fs::metadata(&path) {
        Ok(m) => Ok(FileStat { exists: true, is_dir: m.is_dir(), mtime: mtime_of(&m), size: m.len() }),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            Ok(FileStat { exists: false, is_dir: false, mtime: 0, size: 0 })
        }
        Err(e) => Err(e.into()),
    }
}

#[tauri::command]
pub fn list_dir(path: String, show_hidden: bool) -> AppResult<Vec<DirEntry>> {
    let mut out = Vec::new();
    for entry in fs::read_dir(&path)? {
        let Ok(entry) = entry else { continue };
        let name = entry.file_name().to_string_lossy().to_string();
        let is_dir = entry.file_type().map(|t| t.is_dir()).unwrap_or(false);
        if is_dir && !show_hidden && HIDDEN_DIRS.iter().any(|h| h.eq_ignore_ascii_case(&name)) {
            continue;
        }
        // 自己的暫存檔不顯示
        if name.ends_with(".tmp") && name.contains(".8editor-") {
            continue;
        }
        out.push(DirEntry { name, path: entry.path().to_string_lossy().to_string(), is_dir });
    }
    out.sort_by(|a, b| b.is_dir.cmp(&a.is_dir).then_with(|| natural_cmp(&a.name, &b.name)));
    Ok(out)
}

/// 自然排序：檔案2 排在 檔案10 前面
fn natural_cmp(a: &str, b: &str) -> std::cmp::Ordering {
    let (a, b) = (a.to_lowercase(), b.to_lowercase());
    let (mut ai, mut bi) = (a.chars().peekable(), b.chars().peekable());
    loop {
        match (ai.peek().copied(), bi.peek().copied()) {
            (None, None) => return std::cmp::Ordering::Equal,
            (None, _) => return std::cmp::Ordering::Less,
            (_, None) => return std::cmp::Ordering::Greater,
            (Some(x), Some(y)) if x.is_ascii_digit() && y.is_ascii_digit() => {
                let mut na = String::new();
                while let Some(c) = ai.peek().copied().filter(|c| c.is_ascii_digit()) {
                    na.push(c);
                    ai.next();
                }
                let mut nb = String::new();
                while let Some(c) = bi.peek().copied().filter(|c| c.is_ascii_digit()) {
                    nb.push(c);
                    bi.next();
                }
                let (ta, tb) = (na.trim_start_matches('0'), nb.trim_start_matches('0'));
                let ord = ta.len().cmp(&tb.len()).then_with(|| ta.cmp(tb));
                if ord != std::cmp::Ordering::Equal {
                    return ord;
                }
            }
            (Some(x), Some(y)) => {
                if x != y {
                    return x.cmp(&y);
                }
                ai.next();
                bi.next();
            }
        }
    }
}

#[tauri::command]
pub fn create_file(path: String) -> AppResult<()> {
    fs::OpenOptions::new().write(true).create_new(true).open(&path)?;
    Ok(())
}

#[tauri::command]
pub fn create_dir(path: String) -> AppResult<()> {
    fs::create_dir(&path)?;
    Ok(())
}

#[tauri::command]
pub fn rename_path(from: String, to: String) -> AppResult<()> {
    // 只改大小寫時 Windows 視為同一個檔案，可以直接改
    if Path::new(&to).exists() && !from.eq_ignore_ascii_case(&to) {
        return Err(AppError::new("EXISTS", "同名的檔案或資料夾已經存在"));
    }
    fs::rename(&from, &to)?;
    Ok(())
}

#[tauri::command]
pub fn trash_path(path: String) -> AppResult<()> {
    trash::delete(&path).map_err(|e| AppError::new("IO", format!("移到資源回收筒失敗：{e}")))
}

#[tauri::command]
pub fn reveal_in_explorer(app: AppHandle, path: String) -> AppResult<()> {
    use tauri_plugin_opener::OpenerExt;
    app.opener()
        .reveal_item_in_dir(&path)
        .map_err(|e| AppError::new("IO", format!("無法開啟檔案總管：{e}")))
}

#[tauri::command]
pub fn open_with_default(app: AppHandle, path: String) -> AppResult<()> {
    use tauri_plugin_opener::OpenerExt;
    let lower = path.to_lowercase();
    let r = if lower.starts_with("http://") || lower.starts_with("https://") || lower.starts_with("mailto:") {
        app.opener().open_url(&path, None::<&str>)
    } else {
        app.opener().open_path(&path, None::<&str>)
    };
    r.map_err(|e| AppError::new("IO", format!("無法開啟：{e}")))
}

// ───────── 設定與當機復原 ─────────

fn data_dir(app: &AppHandle) -> AppResult<PathBuf> {
    let d = app
        .path()
        .app_data_dir()
        .map_err(|e| AppError::new("IO", format!("找不到設定資料夾：{e}")))?;
    fs::create_dir_all(&d)?;
    Ok(d)
}

fn recovery_dir(app: &AppHandle) -> AppResult<PathBuf> {
    let d = data_dir(app)?.join("recovery");
    fs::create_dir_all(&d)?;
    Ok(d)
}

fn safe_id(id: &str) -> AppResult<String> {
    if !id.is_empty() && id.chars().all(|c| c.is_ascii_alphanumeric()) {
        Ok(id.to_string())
    } else {
        Err(AppError::new("BAD_ID", "識別碼不正確"))
    }
}

#[tauri::command]
pub fn load_config(app: AppHandle) -> AppResult<Option<String>> {
    let p = data_dir(&app)?.join("config.json");
    match fs::read_to_string(&p) {
        Ok(s) => Ok(Some(s)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.into()),
    }
}

/// 啟動時讀設定中的主題（dark／light），讓標題列一開始就是對的顏色；讀不到時回傳 None
pub fn startup_theme(app: &AppHandle) -> Option<String> {
    let s = fs::read_to_string(data_dir(app).ok()?.join("config.json")).ok()?;
    let v: serde_json::Value = serde_json::from_str(&s).ok()?;
    v.get("settings")?.get("theme")?.as_str().map(|t| t.to_string())
}

#[tauri::command]
pub fn save_config(app: AppHandle, json: String) -> AppResult<()> {
    let p = data_dir(&app)?.join("config.json");
    atomic_write(&p, json.as_bytes())
}

#[tauri::command]
pub fn recovery_write(app: AppHandle, id: String, json: String) -> AppResult<()> {
    let p = recovery_dir(&app)?.join(format!("{}.json", safe_id(&id)?));
    atomic_write(&p, json.as_bytes())
}

#[tauri::command]
pub fn recovery_list(app: AppHandle) -> AppResult<Vec<String>> {
    let mut out = Vec::new();
    for e in fs::read_dir(recovery_dir(&app)?)?.flatten() {
        if e.path().extension().map(|x| x == "json").unwrap_or(false) {
            if let Ok(s) = fs::read_to_string(e.path()) {
                out.push(s);
            }
        }
    }
    Ok(out)
}

#[tauri::command]
pub fn recovery_remove(app: AppHandle, id: String) -> AppResult<()> {
    let p = recovery_dir(&app)?.join(format!("{}.json", safe_id(&id)?));
    match fs::remove_file(p) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.into()),
        _ => Ok(()),
    }
}

#[tauri::command]
pub fn launch_args() -> Vec<String> {
    std::env::args().skip(1).filter(|a| !a.starts_with('-')).collect()
}
