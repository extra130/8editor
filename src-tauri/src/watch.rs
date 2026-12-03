//! 監看左側已開啟的資料夾，有變動就通知前端

use crate::error::{AppError, AppResult};
use crate::fsops::HIDDEN_DIRS;
use notify::{EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use serde::Serialize;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, State};

static SHOW_HIDDEN: AtomicBool = AtomicBool::new(false);

/// 與「顯示 .git、node_modules 資料夾」設定同步
#[tauri::command]
pub fn set_watch_show_hidden(show: bool) {
    SHOW_HIDDEN.store(show, Ordering::Relaxed);
}

#[derive(Default)]
pub struct Watchers(pub Mutex<HashMap<String, RecommendedWatcher>>);

#[derive(Serialize, Clone)]
struct FsChange {
    paths: Vec<String>,
}

#[tauri::command]
pub fn watch_folder(app: AppHandle, state: State<Watchers>, path: String) -> AppResult<()> {
    let key = path.to_lowercase();
    let mut map = state.0.lock().unwrap();
    if map.contains_key(&key) {
        return Ok(());
    }
    let handle = app.clone();
    let root = PathBuf::from(&path);
    let mut w = notify::recommended_watcher(move |res: notify::Result<notify::Event>| {
        if let Ok(ev) = res {
            if matches!(ev.kind, EventKind::Access(_)) {
                return;
            }
            // 與左側清單一樣略過 .git、node_modules 內的變動（設定顯示這些資料夾時才通知），
            // 避免 npm install、git 操作時大量事件
            let show_hidden = SHOW_HIDDEN.load(Ordering::Relaxed);
            let paths: Vec<String> = ev
                .paths
                .iter()
                .filter(|p| {
                    if show_hidden {
                        return true;
                    }
                    // 只看監看資料夾以下的部分；Windows 路徑不分大小寫，逐段比對時忽略大小寫
                    let root_n = root.components().count();
                    let under_root = p.components().count() >= root_n
                        && p.components().zip(root.components()).all(|(a, b)| {
                            a.as_os_str().to_string_lossy().eq_ignore_ascii_case(&b.as_os_str().to_string_lossy())
                        });
                    if !under_root {
                        return true;
                    }
                    !p.components().skip(root_n).any(|c| {
                        let n = c.as_os_str().to_string_lossy();
                        HIDDEN_DIRS.iter().any(|h| h.eq_ignore_ascii_case(&n))
                    })
                })
                .map(|p| p.to_string_lossy().to_string())
                .collect();
            if paths.is_empty() {
                return;
            }
            let _ = handle.emit("fs-change", FsChange { paths });
        }
    })
    .map_err(|e| AppError::new("WATCH", format!("無法監看資料夾：{e}")))?;
    w.watch(Path::new(&path), RecursiveMode::Recursive)
        .map_err(|e| AppError::new("WATCH", format!("無法監看資料夾：{e}")))?;
    map.insert(key, w);
    Ok(())
}

#[tauri::command]
pub fn unwatch_folder(state: State<Watchers>, path: String) -> AppResult<()> {
    state.0.lock().unwrap().remove(&path.to_lowercase());
    Ok(())
}
