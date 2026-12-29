//! 跨檔搜尋（Ctrl+Shift+F）：只搜尋左側已開啟的資料夾

use crate::error::{AppError, AppResult};
use crate::fsops::HIDDEN_DIRS;
use crate::textcodec;
use regex::{Regex, RegexBuilder};
use serde::{Deserialize, Serialize};
use std::io::Read;
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use tauri::State;
use walkdir::WalkDir;

const MAX_HITS: usize = 5000;
const MAX_FILE: u64 = 20 * 1024 * 1024;

#[derive(Default)]
pub struct SearchGen(pub Arc<AtomicU64>);

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchOptions {
    query: String,
    case_sensitive: bool,
    whole_word: bool,
    regex: bool,
    include_docs: bool,
    show_hidden: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchHit {
    path: String,
    line: usize,
    col: usize,
    len: usize,
    text: String,
    /// 符合處在 text 片段中的位置（字元）
    snip_col: usize,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchResult {
    hits: Vec<SearchHit>,
    truncated: bool,
    files_scanned: usize,
    cancelled: bool,
}

const SKIP_EXT: &[&str] = &[
    "exe", "dll", "zip", "7z", "rar", "gz", "tar", "msi", "iso", "png", "jpg", "jpeg", "gif", "bmp", "ico",
    "webp", "avif", "mp3", "mp4", "wav", "avi", "mkv", "mov", "flac", "ttf", "otf", "woff", "woff2", "pdb",
    "obj", "lib", "class", "jar", "pyc", "db", "sqlite", "xlsx", "xls", "xlsm", "ods", "doc", "ppt", "pptx",
];

fn build_regex(o: &SearchOptions) -> AppResult<Regex> {
    let mut pat = if o.regex { o.query.clone() } else { regex::escape(&o.query) };
    if o.whole_word {
        pat = format!(r"\b(?:{pat})\b");
    }
    RegexBuilder::new(&pat)
        .case_insensitive(!o.case_sensitive)
        .multi_line(true)
        .build()
        .map_err(|e| AppError::new("BAD_REGEX", format!("規則運算式有誤：{e}")))
}

/// 截取一行裡符合處附近的文字，避免一行太長
fn snippet(line: &str, byte_start: usize, byte_end: usize) -> (String, usize) {
    let chars_before = line[..byte_start].chars().count();
    let match_len = line[byte_start..byte_end].chars().count();
    let total = line.chars().count();
    if total <= 240 {
        return (line.trim_end().to_string(), chars_before);
    }
    let start = chars_before.saturating_sub(60);
    let s: String = line.chars().skip(start).take(60 + match_len + 120).collect();
    (format!("…{s}"), chars_before - start + 1)
}

fn search_text(path: &str, text: &str, re: &Regex, line_mode: bool, hits: &mut Vec<SearchHit>) {
    for (i, raw) in text.split('\n').enumerate() {
        let line = raw.strip_suffix('\r').unwrap_or(raw);
        for m in re.find_iter(line) {
            if m.start() == m.end() {
                continue;
            }
            let (text, col_in_snip) = snippet(line, m.start(), m.end());
            let col = line[..m.start()].chars().count();
            let len = line[m.start()..m.end()].chars().count();
            hits.push(SearchHit {
                path: path.to_string(),
                line: if line_mode { i + 1 } else { 0 },
                col,
                len,
                text,
                snip_col: col_in_snip,
            });
            if hits.len() >= MAX_HITS {
                return;
            }
        }
    }
}

pub(crate) fn docx_text(path: &Path) -> Option<String> {
    let f = std::fs::File::open(path).ok()?;
    let mut zip = zip::ZipArchive::new(f).ok()?;
    let mut xml = String::new();
    zip.by_name("word/document.xml").ok()?.read_to_string(&mut xml).ok()?;
    let xml = xml.replace("</w:p>", "\n").replace("<w:tab/>", "\t").replace("<w:br/>", "\n");
    let mut out = String::with_capacity(xml.len() / 3);
    let mut in_tag = false;
    for c in xml.chars() {
        match c {
            '<' => in_tag = true,
            '>' => in_tag = false,
            _ if !in_tag => out.push(c),
            _ => {}
        }
    }
    Some(
        out.replace("&lt;", "<")
            .replace("&gt;", ">")
            .replace("&quot;", "\"")
            .replace("&apos;", "'")
            .replace("&amp;", "&"),
    )
}

pub(crate) fn pdf_text(path: &Path) -> Option<String> {
    let bytes = std::fs::read(path).ok()?;
    // pdf-extract 遇到特殊 PDF 可能 panic，攔下來當作讀不到文字
    std::panic::catch_unwind(|| pdf_extract::extract_text_from_mem(&bytes).ok()).ok().flatten()
}

#[tauri::command]
pub async fn search_in_folders(gen: State<'_, SearchGen>, roots: Vec<String>, opts: SearchOptions) -> AppResult<SearchResult> {
    if opts.query.is_empty() {
        return Ok(SearchResult { hits: vec![], truncated: false, files_scanned: 0, cancelled: false });
    }
    let re = build_regex(&opts)?;
    // 每次新的搜尋讓舊的搜尋停下來
    let my_gen = gen.0.fetch_add(1, Ordering::SeqCst) + 1;
    let gen_ptr = Arc::clone(&gen.0);

    tauri::async_runtime::spawn_blocking(move || {
        let mut hits = Vec::new();
        let mut files = 0usize;
        for root in &roots {
            let walker = WalkDir::new(root).follow_links(false).into_iter().filter_entry(|e| {
                if e.depth() == 0 || !e.file_type().is_dir() || opts.show_hidden {
                    return true;
                }
                let n = e.file_name().to_string_lossy();
                !HIDDEN_DIRS.iter().any(|h| h.eq_ignore_ascii_case(&n))
            });
            for entry in walker.flatten() {
                if gen_ptr.load(Ordering::SeqCst) != my_gen {
                    return SearchResult { hits, truncated: false, files_scanned: files, cancelled: true };
                }
                if !entry.file_type().is_file() {
                    continue;
                }
                let p = entry.path();
                let ext = p.extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default();
                let path_str = p.to_string_lossy().to_string();
                if ext == "docx" || ext == "pdf" {
                    if !opts.include_docs {
                        continue;
                    }
                    files += 1;
                    let text = if ext == "docx" { docx_text(p) } else { pdf_text(p) };
                    if let Some(t) = text {
                        search_text(&path_str, &t, &re, false, &mut hits);
                    }
                } else {
                    if SKIP_EXT.contains(&ext.as_str()) {
                        continue;
                    }
                    if entry.metadata().map(|m| m.len() > MAX_FILE).unwrap_or(true) {
                        continue;
                    }
                    let Ok(bytes) = std::fs::read(p) else { continue };
                    let Ok(d) = textcodec::decode(&bytes, None) else { continue };
                    files += 1;
                    search_text(&path_str, &d.content, &re, true, &mut hits);
                }
                if hits.len() >= MAX_HITS {
                    return SearchResult { hits, truncated: true, files_scanned: files, cancelled: false };
                }
            }
        }
        SearchResult { hits, truncated: false, files_scanned: files, cancelled: false }
    })
    .await
    .map_err(|e| AppError::new("SEARCH", format!("搜尋失敗：{e}")))
}
