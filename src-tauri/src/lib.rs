mod ai;
mod convert;
mod error;
mod fsops;
mod search;
mod textcodec;
mod watch;

use tauri::{Emitter, Manager};

#[derive(Clone, serde::Serialize)]
struct OpenPaths {
    paths: Vec<String>,
}

pub fn run() {
    tauri::Builder::default()
        // 只允許一個視窗：再次開啟時把檔案交給已開啟的視窗
        .plugin(tauri_plugin_single_instance::init(|app, argv, cwd| {
            let paths: Vec<String> = argv
                .iter()
                .skip(1)
                .filter(|a| !a.starts_with('-'))
                .map(|a| {
                    let p = std::path::Path::new(a);
                    if p.is_absolute() { a.clone() } else { std::path::Path::new(&cwd).join(p).to_string_lossy().to_string() }
                })
                .collect();
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.unminimize();
                let _ = w.set_focus();
            }
            let _ = app.emit("open-paths", OpenPaths { paths });
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            // 視窗預設深色；設定為亮色主題時立刻改成亮色，避免啟動時標題列先黑再變白
            if fsops::startup_theme(app.handle()).as_deref() == Some("light") {
                if let Some(w) = app.get_webview_window("main") {
                    let _ = w.set_theme(Some(tauri::Theme::Light));
                    let _ = w.set_background_color(Some(tauri::window::Color(0xf3, 0xf3, 0xf3, 0xff)));
                }
            }
            Ok(())
        })
        .manage(watch::Watchers::default())
        .manage(search::SearchGen::default())
        .manage(ai::AiState::default())
        .invoke_handler(tauri::generate_handler![
            fsops::read_text_file,
            fsops::write_text_file,
            fsops::check_encodable,
            fsops::read_binary_file,
            fsops::write_binary_file,
            fsops::stat_path,
            fsops::list_dir,
            fsops::create_file,
            fsops::create_dir,
            fsops::rename_path,
            fsops::trash_path,
            fsops::reveal_in_explorer,
            fsops::open_with_default,
            fsops::load_config,
            fsops::save_config,
            fsops::recovery_write,
            fsops::recovery_list,
            fsops::recovery_remove,
            fsops::launch_args,
            watch::watch_folder,
            watch::unwatch_folder,
            watch::set_watch_show_hidden,
            search::search_in_folders,
            convert::word_available,
            convert::docx_to_pdf_via_word,
            convert::html_to_pdf,
            ai::ai_list_models,
            ai::ai_chat,
            ai::ai_cancel,
            ai::ai_knowledge,
        ])
        .run(tauri::generate_context!())
        .expect("8editor 啟動失敗");
}
