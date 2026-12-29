//! AI 知識庫：連線 DeepSeek（模型清單、串流回答），以及從分類資料夾擷取要給 AI 參考的文字

use crate::error::{AppError, AppResult};
use crate::search::{docx_text, pdf_text};
use crate::textcodec;
use futures_util::StreamExt;
use regex::Regex;
use serde::{Deserialize, Serialize};
use std::cell::RefCell;
use std::collections::{HashMap, HashSet};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, State};
use walkdir::WalkDir;

const API_BASE: &str = "https://api.deepseek.com";
/// 每個分類資料夾底下放問答紀錄的子資料夾
const LOG_DIR: &str = "AI問答紀錄";
const MAX_FILE: u64 = 20 * 1024 * 1024;
/// 「整個送」最多送出的字數（實作假設：DeepSeek 一次能收的長度有限，超過就截斷）
const FULL_LIMIT: usize = 80_000;
/// 「先搜尋再送」最多送出的字數
const SEARCH_LIMIT: usize = 24_000;
/// 搜尋時把文件切成約這麼長的段落
const CHUNK: usize = 1200;

/// 不擷取文字的檔案（圖片、壓縮檔、舊版 Office 等讀不出文字的格式）
const SKIP_EXT: &[&str] = &[
    "exe", "dll", "zip", "7z", "rar", "gz", "tar", "msi", "iso", "png", "jpg", "jpeg", "gif", "bmp", "ico",
    "webp", "avif", "mp3", "mp4", "wav", "avi", "mkv", "mov", "flac", "ttf", "otf", "woff", "woff2", "pdb",
    "obj", "lib", "class", "jar", "pyc", "db", "sqlite", "xls", "ods", "doc", "ppt", "pptx",
];

// 以下名單為實作假設，非已確認業務規則：依常見語言、程式與習慣整理，用來避免把別人的程式或機密送給 AI

/// 套件庫資料夾（各語言安裝的套件、別人的程式），不論檔案樹是否顯示都不讀
const LIB_DIRS: &[&str] = &[
    "node_modules", "bower_components", "jspm_packages", "web_modules", "vendor", "site-packages",
    "dist-packages", "__pycache__", "venv", "virtualenv", "lua_modules", "elm-stuff", "Pods", "Carthage", "deps",
];
/// 常拿來放別人程式庫或打包結果的資料夾：裡面的 js、css 不讀（其他文件照讀），例：wwwroot\lib、assets\plugins
const LIB_CODE_DIRS: &[&str] = &["lib", "libs", "plugins", "dist"];
/// 常見第三方程式庫的檔名開頭（自己複製進專案引用的 js、css）；檔名只有這個名稱也算
const LIB_NAMES: &[&str] = &[
    "jquery", "jquery-ui", "bootstrap", "vue", "react", "react-dom", "angular", "lodash", "underscore", "moment",
    "moment-timezone", "dayjs", "luxon", "d3", "echarts", "highcharts", "apexcharts", "popper",
    "axios", "fontawesome", "font-awesome", "select2", "datatables", "tailwind", "tailwindcss", "bulma",
    "materialize", "uikit", "prism", "codemirror", "monaco", "tinymce",
    "ckeditor", "summernote", "quill", "sweetalert", "sweetalert2", "toastr", "leaflet", "swiper", "slick",
    "owl.carousel", "normalize", "alpine", "htmx", "backbone", "ember", "knockout", "handlebars",
    "mustache", "socket.io", "pdf.worker", "mathjax", "katex", "requirejs", "jszip", "xlsx",
    "dropzone", "flatpickr", "markdown-it", "mermaid", "gsap", "fullcalendar", "plyr", "fancybox",
    "zepto", "mootools", "dojo", "ext-all", "kendo", "jstree", "layui", "element-ui",
    "vant", "antd", "bootbox", "inputmask", "modernizr", "html5shiv", "core-js",
];
/// 很普通、自己的程式也常取的程式庫名稱：後面要接版本或打包方式才算（chart.umd.js 算，chart.js 不算）
const LIB_NAMES_LOOSE: &[&str] = &[
    "chart", "three", "foundation", "semantic", "highlight", "animate", "pdf", "require", "sortable", "cropper",
    "clipboard", "marked", "hammer", "anime", "video", "lightbox", "isotope", "masonry", "aos", "wow",
    "prototype", "layer", "respond", "polyfill", "vis",
];
/// 程式庫檔名在名稱後面常接的字（版本或打包方式），例如 jquery-3.6.0、bootstrap.bundle、vue.global.prod
const LIB_SUFFIX: &[&str] = &[
    "min", "slim", "bundle", "esm", "umd", "cjs", "amd", "iife", "full", "all", "common", "global", "runtime",
    "prod", "production", "dev", "development", "core", "standalone", "browser", "legacy", "theme", "rtl",
    "grid", "reboot", "utilities", "js", "css",
];
/// 常用來放金鑰、憑證的副檔名
const SECRET_EXT: &[&str] = &[
    "pem", "key", "ppk", "p12", "pfx", "jks", "keystore", "kdbx", "kdb", "gpg", "pgp", "asc", "crt", "cer", "der",
    "csr", "pub", "ovpn", "rdp", "env", "tfvars", "tfstate", "keytab", "p8", "publishsettings", "kubeconfig",
];
/// 常用來放帳號密碼、金鑰的檔名
const SECRET_FILES: &[&str] = &[
    "authorized_keys", "known_hosts", "credentials", "netrc", "_netrc", "pgpass", "pgpass.conf", "htpasswd",
    "wp-config.php", "web.config", "auth.json", "database.yml", "secrets.yml", "sitemanager.xml",
    "recentservers.xml", "filezilla.xml", "winscp.ini", "hosts.yml", "my.cnf", "my.ini", "local.settings.json",
    "master.key", "shadow", "passwd", "database.php", "config.php", "kubeconfig", "settings.py", "config.json",
    "config.ini", "config.yml", "config.yaml",
];
/// 檔名開頭是這些就當成金鑰或帳密檔（SSH 金鑰、.NET 連線設定）
const SECRET_PREFIX: &[&str] = &["id_rsa", "id_dsa", "id_ecdsa", "id_ed25519", "client_secret"];
/// 檔名含這些字就當成帳密或金鑰檔，不論是不是說明文件（另外：secret 不含 secretary；token 的判斷見 has_secret_word）
const SECRET_WORDS: &[&str] = &[
    "credential", "apikey", "api_key", "api-key", "private_key", "privatekey", "private-key", "accesstoken",
    "service_account", "service-account", "tfstate", "帳密", "金鑰", "私鑰",
];
/// 檔名含這些字就當成密碼檔，但說明、規定類文件（名稱含 DOC_WORDS）除外，例：忘記密碼SOP.pdf
const PASSWORD_WORDS: &[&str] = &["password", "passwd", "密碼"];
/// 說明、規定類文件的字（中文用包含比對）；「說明、申請、操作、手冊」常被拿來命名真正的帳密表，所以不列入
const DOC_WORDS: &[&str] = &["流程", "政策", "教學", "指南", "規範", "規定", "辦法", "須知"];
/// 說明、規定類文件的英文字（要是獨立的一個字）
const DOC_WORDS_EN: &[&str] = &["sop", "guide", "policy", "howto", "faq", "readme", "tutorial"];
/// 常用來放帳號密碼、金鑰的資料夾名稱（名稱含 SECRET_WORDS 的資料夾也算），裡面的檔案都不讀
const SECRET_DIRS: &[&str] = &["secrets", "secret", "keys", "certs", "certificates", "ssl", "credentials"];
/// 其他程式存放資料的資料夾（常有帳號、密碼、token），任何一層都不讀
const APP_DATA_DIRS: &[&str] = &["AppData", "Application Data", "Local Settings"];
/// 磁碟根目錄底下的系統資料夾
const SYSTEM_DIRS: &[&str] = &[
    "Windows", "Program Files", "Program Files (x86)", "ProgramData", "$Recycle.Bin", "System Volume Information",
    "Recovery", "PerfLogs", "Config.Msi",
];

/// 檔名看起來是金鑰、憑證或放帳號密碼的檔案
fn is_secret_file(name: &str, ext: &str) -> bool {
    let n = name.to_lowercase();
    SECRET_EXT.contains(&ext)
        || SECRET_FILES.contains(&n.as_str())
        || SECRET_PREFIX.iter().any(|p| n.starts_with(p))
        || has_secret_word(&n)
        // Spring 的連線設定：application.properties、application-prod.yml 等
        || (n.starts_with("application") && matches!(ext, "properties" | "yml" | "yaml"))
        // Docker、.NET 的連線設定：docker-compose.prod.yml、appsettings.Development.json（說明筆記不算）
        || (n.starts_with("docker-compose") && matches!(ext, "yml" | "yaml"))
        || (n.starts_with("appsettings") && ext == "json")
}

/// 名稱（已轉小寫）含帳密、金鑰相關的字；說明、規定類文件的名稱不算
fn has_secret_word(n: &str) -> bool {
    // 用英數字切字，中文也當成分隔（「LINE通知token」切出 token）
    let words: Vec<&str> = n.split(|c: char| !c.is_ascii_alphanumeric()).filter(|w| !w.is_empty()).collect();
    let is_doc = DOC_WORDS.iter().any(|w| n.contains(w)) || words.iter().any(|w| DOC_WORDS_EN.contains(w)) || n.contains("how-to");
    (!is_doc && PASSWORD_WORDS.iter().any(|w| n.contains(w)))
        || SECRET_WORDS.iter().any(|w| n.contains(w))
        || (n.contains("secret") && !n.contains("secretar"))
        // token：github_token、githubtoken、token2 算；tokenizer、design-tokens 不算
        || words.iter().any(|w| {
            w.ends_with("token") || w.strip_prefix("token").is_some_and(|r| !r.is_empty() && r.bytes().all(|b| b.is_ascii_digit()))
        })
}

/// 資料夾名稱看起來是放帳號密碼、金鑰的地方
fn is_secret_dir(name: &str) -> bool {
    let n = name.to_lowercase();
    SECRET_DIRS.contains(&n.as_str()) || has_secret_word(&n)
}

/// 副檔名和金鑰檔相同、但其實是別的程式的檔案（Keynote 簡報的 .key 是壓縮檔、Publisher 的 .pub 是舊版 Office 檔），
/// 這種檔案本來就讀不出文字，直接略過，不列進帳密清單
fn is_binary_doc(p: &Path) -> bool {
    let mut head = [0u8; 4];
    std::fs::File::open(p).and_then(|mut f| f.read_exact(&mut head)).is_ok()
        && (head == [0x50, 0x4B, 0x03, 0x04] || head == [0xD0, 0xCF, 0x11, 0xE0])
}

/// 檔案內容裡有私鑰（PEM 格式的私鑰區塊，或 Google 服務帳戶金鑰的 private_key 欄位）
fn has_private_key(text: &str, ext: &str) -> bool {
    text.contains("PRIVATE KEY-----") || (ext == "json" && text.contains("\"private_key\""))
}

fn is_code_ext(ext: &str) -> bool {
    matches!(ext, "js" | "mjs" | "cjs" | "css" | "scss" | "less" | "map")
}

/// 第三方程式庫或打包產生的 js、css（.min.js、.map、jquery-3.6.0.js、jquery.validate.js 等）
fn is_lib_file(name: &str, ext: &str) -> bool {
    if !is_code_ext(ext) {
        return false;
    }
    let n = name.to_lowercase();
    if ext == "map" || [".min.", "-min.", ".bundle.", ".chunk."].iter().any(|m| n.contains(m)) {
        return true;
    }
    // jQuery 外掛習慣取名 jquery.xxx.js
    if n.starts_with("jquery.") {
        return true;
    }
    let stem = &n[..n.len() - ext.len() - 1];
    LIB_NAMES.iter().map(|l| (l, true)).chain(LIB_NAMES_LOOSE.iter().map(|l| (l, false))).any(|(lib, exact_ok)| {
        let Some(rest) = stem.strip_prefix(lib) else { return false };
        if rest.is_empty() {
            return exact_ok;
        }
        // 名稱後面接版本或打包方式才算，避免把 chart-utils.js 這類自己的程式誤判
        let Some(rest) = rest.strip_prefix(['.', '-', '_']) else { return false };
        let rest = rest.strip_prefix('v').filter(|r| r.starts_with(|c: char| c.is_ascii_digit())).unwrap_or(rest);
        rest.starts_with(|c: char| c.is_ascii_digit())
            || LIB_SUFFIX.iter().any(|s| rest == *s || rest.starts_with(&format!("{s}.")) || rest.starts_with(&format!("{s}-")))
    })
}

type TextCache = HashMap<PathBuf, (u64, u64, Option<String>)>;

#[derive(Default)]
pub struct AiState {
    /// 使用者按了「停止」的提問（整理資料中或回答中）
    cancelled: Arc<Mutex<HashSet<String>>>,
    /// 擷取過的文字（路徑 → 修改時間、大小、文字），檔案沒變就不重讀
    cache: Arc<Mutex<TextCache>>,
}

fn client() -> AppResult<reqwest::Client> {
    reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(15))
        // 回答串流中途斷線時不要一直等：超過這段時間都沒收到資料就當作中斷
        .read_timeout(Duration::from_secs(120))
        .build()
        .map_err(|e| AppError::new("AI_NET", format!("無法建立連線：{e}")))
}

fn net_err(e: reqwest::Error) -> AppError {
    if e.is_timeout() {
        return AppError::new("AI_NET", "等待 DeepSeek 回應逾時，連線可能已中斷，請再試一次。");
    }
    AppError::new("AI_NET", format!("無法連線到 DeepSeek，請確認網路：{e}"))
}

fn http_error(status: u16, body: &str) -> AppError {
    let detail = serde_json::from_str::<serde_json::Value>(body)
        .ok()
        .and_then(|v| v["error"]["message"].as_str().map(String::from))
        .unwrap_or_else(|| body.chars().take(200).collect());
    let msg = match status {
        401 => "API 金鑰不正確，請到「設定」重新輸入。".to_string(),
        402 => "DeepSeek 帳戶餘額不足。".to_string(),
        429 => "送出太頻繁，請稍後再試。".to_string(),
        _ => format!("DeepSeek 回應錯誤（{status}）：{detail}"),
    };
    AppError::new("AI_HTTP", msg)
}

fn check_key(key: &str) -> AppResult<&str> {
    let k = key.trim();
    if k.is_empty() {
        return Err(AppError::new("AI_NO_KEY", "請先到「設定」輸入 DeepSeek API 金鑰。"));
    }
    Ok(k)
}

#[tauri::command]
pub async fn ai_list_models(api_key: String) -> AppResult<Vec<String>> {
    let key = check_key(&api_key)?;
    let r = client()?.get(format!("{API_BASE}/models")).bearer_auth(key).send().await.map_err(net_err)?;
    let status = r.status().as_u16();
    let body = r.text().await.map_err(net_err)?;
    if status != 200 {
        return Err(http_error(status, &body));
    }
    let v: serde_json::Value = serde_json::from_str(&body)
        .map_err(|_| AppError::new("AI_HTTP", "DeepSeek 回傳的模型清單格式無法辨識"))?;
    Ok(v["data"]
        .as_array()
        .map(|a| a.iter().filter_map(|m| m["id"].as_str().map(String::from)).collect())
        .unwrap_or_default())
}

#[derive(Serialize, Deserialize)]
pub struct ChatMessage {
    role: String,
    content: String,
}

#[derive(Serialize, Clone)]
struct ChatChunk {
    id: String,
    delta: String,
    /// 推理模型先送出的思考內容（只用來顯示「思考中」，不存檔）
    reasoning: bool,
}

/// 送出問題，回答一段一段以 ai-chunk 事件送給前端；整段回答完成才回傳。
/// 回傳 DeepSeek 提前結束回答的原因（例如 length：回答太長被截斷）；正常結束或按了停止時回傳空字串
#[tauri::command]
pub async fn ai_chat(
    app: AppHandle,
    state: State<'_, AiState>,
    id: String,
    api_key: String,
    model: String,
    messages: Vec<ChatMessage>,
) -> AppResult<String> {
    let result = chat(&app, &state, &id, &api_key, &model, &messages).await;
    // 不論成功、失敗或停止，都清掉這次的停止紀錄
    state.cancelled.lock().unwrap().remove(&id);
    result
}

async fn chat(app: &AppHandle, state: &AiState, id: &str, api_key: &str, model: &str, messages: &[ChatMessage]) -> AppResult<String> {
    // 開始前就已經按了停止（停止的通知比送出先到）
    if state.cancelled.lock().unwrap().contains(id) {
        return Ok(String::new());
    }
    let key = check_key(api_key)?;
    let body = serde_json::json!({ "model": model, "messages": messages, "stream": true });
    let resp = client()?
        .post(format!("{API_BASE}/chat/completions"))
        .bearer_auth(key)
        .json(&body)
        .send()
        .await
        .map_err(net_err)?;
    let status = resp.status().as_u16();
    if status != 200 {
        let text = resp.text().await.unwrap_or_default();
        return Err(http_error(status, &text));
    }
    read_stream(app, state, id, resp).await
}

/// 處理串流中的一行；收到結束標記時回傳 Some（結束原因）
fn stream_line(app: &AppHandle, id: &str, raw: &[u8], finish: &mut String) -> Option<AppResult<String>> {
    let line = String::from_utf8_lossy(raw);
    let data = line.trim().strip_prefix("data:")?.trim();
    if data == "[DONE]" {
        // stop 是正常結束；其他原因（length：太長被截斷、insufficient_system_resource：資源不足中斷等）交給畫面註明
        return Some(Ok(if finish.as_str() == "stop" { String::new() } else { finish.clone() }));
    }
    let v = serde_json::from_str::<serde_json::Value>(data).ok()?;
    if let Some(msg) = v["error"]["message"].as_str() {
        return Some(Err(AppError::new("AI_HTTP", format!("DeepSeek 回應錯誤：{msg}"))));
    }
    let delta = &v["choices"][0]["delta"];
    for (field, reasoning) in [("reasoning_content", true), ("content", false)] {
        if let Some(s) = delta[field].as_str() {
            if !s.is_empty() {
                let _ = app.emit("ai-chunk", ChatChunk { id: id.to_string(), delta: s.to_string(), reasoning });
            }
        }
    }
    if let Some(r) = v["choices"][0]["finish_reason"].as_str() {
        *finish = r.to_string();
    }
    None
}

async fn read_stream(app: &AppHandle, state: &AiState, id: &str, resp: reqwest::Response) -> AppResult<String> {
    let mut stream = resp.bytes_stream();
    let mut buf: Vec<u8> = Vec::new();
    let mut finish = String::new();
    while let Some(item) = stream.next().await {
        if state.cancelled.lock().unwrap().contains(id) {
            return Ok(String::new());
        }
        buf.extend_from_slice(&item.map_err(net_err)?);
        // 串流格式：每行「data: {...}」，最後一行「data: [DONE]」
        while let Some(pos) = buf.iter().position(|&b| b == b'\n') {
            let raw: Vec<u8> = buf.drain(..=pos).collect();
            if let Some(done) = stream_line(app, id, &raw, &mut finish) {
                return done;
            }
        }
    }
    if state.cancelled.lock().unwrap().contains(id) {
        return Ok(String::new());
    }
    // 最後一行後面沒有換行就關閉連線：照樣處理這一行
    if let Some(done) = stream_line(app, id, &buf, &mut finish) {
        return done;
    }
    // 沒收到結束標記連線就關了：回答不完整，不當成完整回答
    Err(AppError::new("AI_NET", "連線中斷，回答不完整，請再試一次。"))
}

#[tauri::command]
pub fn ai_cancel(state: State<'_, AiState>, id: String) {
    state.cancelled.lock().unwrap().insert(id);
}

// ───────── 知識庫文字擷取 ─────────

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KnowledgeRequest {
    /// 這次提問的代號（與回答共用），按「停止」時用來中止讀取
    id: String,
    root: String,
    query: String,
    /// auto：資料不多就整個送，太多改搜尋；search：先搜尋再送；full：整個送
    mode: String,
    /// 目前這段對話的紀錄檔，不當成知識庫資料（對話內容本來就會送出）
    exclude: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Piece {
    path: String,
    from_log: bool,
    text: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Knowledge {
    pieces: Vec<Piece>,
    /// 實際用的方式：full 或 search
    used_mode: String,
    files: usize,
    total_chars: usize,
    /// 整個送但超過上限，後面的資料沒有送
    truncated: bool,
    /// 看起來是放帳號密碼、金鑰而沒有讀取的檔案與資料夾（資料夾路徑以「\」結尾）
    skipped: Vec<String>,
}

#[tauri::command]
pub async fn ai_knowledge(app: AppHandle, state: State<'_, AiState>, req: KnowledgeRequest) -> AppResult<Knowledge> {
    let (docs, skipped) = {
        let root = PathBuf::from(&req.root);
        // 8editor 自己的設定資料夾（設定檔含 API 金鑰、未存檔內容的備份）不當成知識庫資料
        // 找不到設定資料夾就無法排除，寧可不讀也不冒險把金鑰送出
        let own_dir = app.path().app_data_dir().map_err(|_| {
            AppError::new("AI_KB", "找不到 8editor 設定資料夾的位置，為避免把設定檔（含 API 金鑰）送出，這次不讀取知識庫。")
        })?;
        let exclude = req.exclude.clone();
        let cache = state.cache.clone();
        let cancelled = state.cancelled.clone();
        let id = req.id.clone();
        let stop = move || cancelled.lock().unwrap().contains(&id);
        let result = tauri::async_runtime::spawn_blocking(move || collect(&root, exclude.as_deref(), &own_dir, &cache, &stop)).await;
        // 讀完或停止都清掉停止紀錄；讀完後才按停止的，由回答開始前的檢查處理
        state.cancelled.lock().unwrap().remove(&req.id);
        result.map_err(|e| AppError::new("AI_KB", format!("讀取知識庫失敗：{e}")))??
    };
    let files = docs.len();
    let total_chars: usize = docs.iter().map(|d| d.text.chars().count()).sum();
    let full = req.mode == "full" || (req.mode != "search" && total_chars <= FULL_LIMIT);
    if full {
        let mut pieces = Vec::new();
        let mut used = 0usize;
        let mut truncated = false;
        for d in docs {
            let n = d.text.chars().count();
            if used + n > FULL_LIMIT {
                truncated = true;
                let rest = FULL_LIMIT - used;
                if rest > 200 {
                    pieces.push(Piece { text: d.text.chars().take(rest).collect(), ..d });
                }
                break;
            }
            used += n;
            pieces.push(d);
        }
        return Ok(Knowledge { pieces, used_mode: "full".into(), files, total_chars, truncated, skipped });
    }
    Ok(Knowledge { pieces: search_pieces(docs, &req.query), used_mode: "search".into(), files, total_chars, truncated: false, skipped })
}

fn collect(
    root: &Path,
    exclude: Option<&str>,
    own_dir: &Path,
    cache: &Mutex<TextCache>,
    stop: &dyn Fn() -> bool,
) -> AppResult<(Vec<Piece>, Vec<String>)> {
    // 因為像帳密、金鑰而略過的檔案與資料夾，回報給使用者看
    let skipped: RefCell<Vec<String>> = RefCell::new(Vec::new());
    let exclude = exclude.map(|p| p.to_lowercase());
    let mut seen: HashSet<PathBuf> = HashSet::new();
    let mut docs = Vec::new();
    // 比較路徑用：統一斜線、大小寫，去掉結尾斜線
    let norm = |p: &Path| p.to_string_lossy().replace('/', "\\").trim_end_matches('\\').to_lowercase();
    let own = norm(own_dir);
    // 分類本身就不該當知識庫的情況，直接說明原因（不然只會看到「共 0 個檔案」或讀到別的程式的資料）
    let root_n = norm(root);
    if root_n == own || root_n.starts_with(&format!("{own}\\")) {
        return Err(AppError::new("AI_KB", "這個分類在 8editor 的設定資料夾裡（含 API 金鑰），不能當成知識庫。"));
    }
    // 用磁碟上的實際位置再比一次（網路路徑、資料夾捷徑指到同一個設定資料夾時，字串比不出來）
    let real_own = std::fs::canonicalize(own_dir).ok();
    let in_own = |p: &Path| real_own.as_ref().is_some_and(|o| std::fs::canonicalize(p).is_ok_and(|c| c.starts_with(o)));
    if in_own(root) {
        return Err(AppError::new("AI_KB", "這個分類在 8editor 的設定資料夾裡（含 API 金鑰），不能當成知識庫。"));
    }
    // 分類在 AppData 裡（任何一層）：裡面都是各程式的資料，常有帳號密碼
    let is_app_data = |p: &Path| {
        p.components().any(|c| APP_DATA_DIRS.iter().any(|d| d.eq_ignore_ascii_case(&c.as_os_str().to_string_lossy())))
    };
    if is_app_data(root) || std::fs::canonicalize(root).is_ok_and(|c| is_app_data(&c)) {
        return Err(AppError::new("AI_KB", "這個分類是程式資料夾（AppData），裡面常有其他程式的帳號密碼，不能當成知識庫。"));
    }
    let walker = WalkDir::new(root).follow_links(false).into_iter().filter_entry(|e| {
        // 8editor 的設定資料夾本身及裡面的所有檔案都跳過（分類就設在裡面時，整個分類都不讀）
        let p = norm(e.path());
        if p == own || p.starts_with(&format!("{own}\\")) || (e.file_type().is_dir() && in_own(e.path())) {
            return false;
        }
        if e.depth() == 0 {
            return true;
        }
        let n = e.file_name().to_string_lossy();
        // 實作假設：以「.」開頭的檔案與資料夾（.env、.claude、.git 等常放設定或金鑰）一律不送給 AI
        if n.starts_with('.') {
            return false;
        }
        if !e.file_type().is_dir() {
            return true;
        }
        let is = |list: &[&str]| list.iter().any(|d| d.eq_ignore_ascii_case(&n));
        // 套件庫、其他程式的資料夾一律不讀（與檔案樹是否顯示 node_modules 無關）
        if is(LIB_DIRS) || is(APP_DATA_DIRS) {
            return false;
        }
        // 名稱像是放帳號密碼、金鑰的資料夾整個不讀（問答紀錄資料夾除外）
        if n != LOG_DIR && is_secret_dir(&n) {
            skipped.borrow_mut().push(format!("{}\\", e.path().to_string_lossy()));
            return false;
        }
        // 系統資料夾只在磁碟根目錄底下才跳過（例：C:\Windows），其他地方同名的資料夾照讀
        let at_drive_root = e.path().parent().is_some_and(|d| d.parent().is_none());
        !(at_drive_root && is(SYSTEM_DIRS))
    });
    for entry in walker.flatten() {
        if stop() {
            return Err(AppError::new("AI_CANCELLED", "已停止"));
        }
        if !entry.file_type().is_file() {
            continue;
        }
        let p = entry.path();
        if exclude.as_deref() == Some(p.to_string_lossy().to_lowercase().as_str()) {
            continue;
        }
        // 任何一層「AI問答紀錄」資料夾裡的檔案都是問答紀錄（分類資料夾裡可能包著另一個分類）
        let from_log = p
            .strip_prefix(root)
            .ok()
            .and_then(|r| r.parent())
            .is_some_and(|d| d.components().any(|c| c.as_os_str() == LOG_DIR));
        let ext = p.extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default();
        if from_log && ext != "md" {
            continue;
        }
        if SKIP_EXT.contains(&ext.as_str()) {
            continue;
        }
        // 問答紀錄是 8editor 自己建立的對話檔，檔名是提問標題，不用檔名判斷
        if !from_log {
            let name = entry.file_name().to_string_lossy();
            if is_secret_file(&name, &ext) {
                if !(matches!(ext.as_str(), "key" | "pub") && is_binary_doc(p)) {
                    skipped.borrow_mut().push(p.to_string_lossy().to_string());
                }
                continue;
            }
            if is_lib_file(&name, &ext) {
                continue;
            }
            // lib、plugins、dist 等資料夾裡的 js、css 多半是別人的程式庫或打包結果
            let in_lib_dir = p
                .strip_prefix(root)
                .ok()
                .and_then(|r| r.parent())
                .is_some_and(|d| d.components().any(|c| LIB_CODE_DIRS.iter().any(|l| l.eq_ignore_ascii_case(&c.as_os_str().to_string_lossy()))));
            if in_lib_dir && is_code_ext(&ext) {
                continue;
            }
        }
        let Ok(meta) = entry.metadata() else { continue };
        if meta.len() > MAX_FILE {
            continue;
        }
        let mtime = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);
        // 暫存逐檔讀寫：同時有兩次提問在讀，也不會互相清掉對方的暫存
        let cached = match cache.lock().unwrap().get(p) {
            Some((m, s, t)) if *m == mtime && *s == meta.len() => Some(t.clone()),
            _ => None,
        };
        let text = match cached {
            Some(t) => t,
            None => {
                let t = extract(p, &ext);
                cache.lock().unwrap().insert(p.to_path_buf(), (mtime, meta.len(), t.clone()));
                t
            }
        };
        seen.insert(p.to_path_buf());
        let Some(text) = text else { continue };
        // 內容有私鑰的檔案不送（例：Google 服務帳戶金鑰預設檔名是「專案名-亂碼.json」）；問答紀錄也檢查
        if has_private_key(&text, &ext) {
            skipped.borrow_mut().push(p.to_string_lossy().to_string());
            continue;
        }
        // 問答紀錄只收「納入知識庫」的對話
        let text = if from_log {
            match log_body(&text) {
                Some(body) => body,
                None => continue,
            }
        } else {
            text
        };
        if text.trim().is_empty() {
            continue;
        }
        docs.push(Piece { path: p.to_string_lossy().to_string(), from_log, text });
    }
    // 暫存只保留這次讀到的檔案（換分類或檔案刪除後就釋放，不累積在記憶體）
    cache.lock().unwrap().retain(|k, _| seen.contains(k));
    Ok((docs, skipped.into_inner()))
}

fn extract(p: &Path, ext: &str) -> Option<String> {
    match ext {
        "docx" => docx_text(p),
        "pdf" => pdf_text(p),
        "xlsx" | "xlsm" => xlsx_text(p),
        _ => {
            let bytes = std::fs::read(p).ok()?;
            textcodec::decode(&bytes, None).ok().map(|d| d.content)
        }
    }
}

/// 問答紀錄檔開頭的設定區有「8editor-ai: 1」與「include: true」才回傳內容（去掉設定區與「參考來源」，
/// 參考來源是這台電腦上的完整路徑，不送出）
fn log_body(text: &str) -> Option<String> {
    let rest = text.trim_start_matches('\u{feff}').strip_prefix("---")?;
    let end = rest.find("\n---")?;
    let head = &rest[..end];
    // 只收 8editor 建立的對話（自己放進資料夾的 md 不算問答紀錄）
    if !head.lines().any(|l| l.trim() == "8editor-ai: 1") || !head.lines().any(|l| l.trim() == "include: true") {
        return None;
    }
    // 「參考來源」從標記行開始，到下一個問或答的標記為止（與前端 parseConversation 的切法相同）
    let mut in_sources = false;
    let mut out = String::new();
    for l in rest[end + 4..].trim_start_matches(['\r', '\n']).split_inclusive('\n') {
        match l.trim() {
            "<!-- ai:sources -->" => in_sources = true,
            "<!-- ai:q -->" | "<!-- ai:a -->" => in_sources = false,
            _ => {}
        }
        if !in_sources {
            out.push_str(l);
        }
    }
    Some(out)
}

// ───────── 先搜尋再送：把文件切段，挑出跟問題最相關的段落 ─────────

fn search_pieces(docs: Vec<Piece>, query: &str) -> Vec<Piece> {
    let terms = query_terms(query);
    if terms.is_empty() {
        return vec![];
    }
    // (分數, 文件序號, 段落序號, 段落)
    let mut scored: Vec<(f64, usize, usize, String)> = Vec::new();
    for (di, d) in docs.iter().enumerate() {
        for (ci, chunk) in chunks(&d.text).into_iter().enumerate() {
            let lower = chunk.to_lowercase();
            let mut score = 0.0;
            for (t, w) in &terms {
                let n = lower.matches(t.as_str()).count();
                if n > 0 {
                    score += w * (1.0 + (n.min(5) as f64).ln());
                }
            }
            if score > 0.0 {
                scored.push((score, di, ci, chunk));
            }
        }
    }
    scored.sort_by(|a, b| b.0.partial_cmp(&a.0).unwrap_or(std::cmp::Ordering::Equal));
    let mut picked: Vec<(usize, usize, String)> = Vec::new();
    let mut used = 0usize;
    for (_, di, ci, chunk) in scored {
        let n = chunk.chars().count();
        if used + n > SEARCH_LIMIT {
            if used > 0 {
                continue;
            }
        }
        used += n;
        picked.push((di, ci, chunk));
        if used >= SEARCH_LIMIT {
            break;
        }
    }
    // 同一份文件的段落合在一起，依文件中原本的順序排列；文件依最相關的先
    let mut order: Vec<usize> = Vec::new();
    for (di, _, _) in &picked {
        if !order.contains(di) {
            order.push(*di);
        }
    }
    order
        .into_iter()
        .map(|di| {
            let mut parts: Vec<&(usize, usize, String)> = picked.iter().filter(|p| p.0 == di).collect();
            parts.sort_by_key(|p| p.1);
            let text = parts.iter().map(|p| p.2.as_str()).collect::<Vec<_>>().join("\n……\n");
            Piece { path: docs[di].path.clone(), from_log: docs[di].from_log, text }
        })
        .collect()
}

/// 搜尋用的關鍵字：英數字詞（權重 2）、中文每兩個字一組（權重 1）
fn query_terms(q: &str) -> Vec<(String, f64)> {
    fn push(out: &mut Vec<(String, f64)>, t: String, w: f64) {
        if !out.iter().any(|(x, _)| *x == t) {
            out.push((t, w));
        }
    }
    fn flush_cjk(out: &mut Vec<(String, f64)>, cjk: &mut Vec<char>) {
        if cjk.len() == 1 {
            push(out, cjk[0].to_string(), 0.5);
        }
        for w in cjk.windows(2) {
            push(out, w.iter().collect(), 1.0);
        }
        cjk.clear();
    }
    fn flush_word(out: &mut Vec<(String, f64)>, word: &mut String) {
        if word.len() >= 2 {
            push(out, std::mem::take(word), 2.0);
        }
        word.clear();
    }
    let mut out = Vec::new();
    let mut word = String::new();
    let mut cjk: Vec<char> = Vec::new();
    for c in q.to_lowercase().chars() {
        if c.is_ascii_alphanumeric() || c == '_' {
            flush_cjk(&mut out, &mut cjk);
            word.push(c);
        } else {
            flush_word(&mut out, &mut word);
            if c.is_alphanumeric() {
                cjk.push(c);
            } else {
                flush_cjk(&mut out, &mut cjk);
            }
        }
    }
    flush_word(&mut out, &mut word);
    flush_cjk(&mut out, &mut cjk);
    out
}

fn chunks(text: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut cur_len = 0usize;
    for line in text.lines() {
        let line = line.trim_end();
        let chars: Vec<char> = line.chars().collect();
        // 沒有換行的長段落（例如 PDF）硬切
        for piece in chars.chunks(CHUNK) {
            if cur_len + piece.len() > CHUNK && cur_len > 0 {
                out.push(std::mem::take(&mut cur));
                cur_len = 0;
            }
            cur.extend(piece.iter());
            cur.push('\n');
            cur_len += piece.len() + 1;
        }
    }
    if !cur.trim().is_empty() {
        out.push(cur);
    }
    out
}

// ───────── Excel（.xlsx）文字擷取 ─────────

fn re(s: &str) -> Regex {
    Regex::new(s).unwrap()
}

/// 儲存格的數字格式種類：Excel 內部存的是數字，依格式還原成畫面上看到的樣子
#[derive(Clone, Copy, PartialEq, Debug)]
enum NumKind {
    Plain,
    Date,
    Time,
    DateTime,
    /// [h]:mm 這類累計時數（可超過 24 小時）
    Elapsed,
    Percent,
}

/// Excel 內建格式編號（含中文版的日期、時間格式）
fn builtin_kind(id: u32) -> NumKind {
    match id {
        9 | 10 => NumKind::Percent,
        14..=17 | 27..=31 | 36 | 50..=58 => NumKind::Date,
        18..=21 | 32..=35 | 45 | 47 => NumKind::Time,
        46 => NumKind::Elapsed,
        22 => NumKind::DateTime,
        _ => NumKind::Plain,
    }
}

/// 自訂格式（例如 yyyy/mm/dd、[$-404]e/m/d、0.0%）判斷種類；只看第一段（正數的格式）
fn code_kind(code: &str) -> NumKind {
    let mut s = String::new();
    let mut chars = code.chars();
    while let Some(c) = chars.next() {
        match c {
            // 引號內是直接顯示的文字
            '"' => {
                for q in chars.by_ref() {
                    if q == '"' {
                        break;
                    }
                }
            }
            // [h]、[mm] 是經過時間；[$-404]、[Red] 等其他方括號內容不算
            '[' => {
                let inner: String = chars.by_ref().take_while(|&b| b != ']').collect();
                let inner = inner.to_ascii_lowercase();
                if !inner.is_empty() && inner.chars().all(|b| matches!(b, 'h' | 'm' | 's')) {
                    s.push('\u{1}'); // 內部記號：累計時數
                }
            }
            '\\' | '_' | '*' => {
                chars.next();
            }
            ';' => break,
            _ => s.push(c.to_ascii_lowercase()),
        }
    }
    let s = s.replace("general", "").replace("am/pm", "").replace("a/p", "");
    if s.contains('%') {
        return NumKind::Percent;
    }
    if s.contains('\u{1}') {
        return NumKind::Elapsed;
    }
    let sci = s.contains("e+") || s.contains("e-");
    let has_t = s.contains('h') || s.contains('s');
    let has_d = s.contains('y') || s.contains('d') || (s.contains('e') && !sci) || (s.contains('m') && !has_t);
    match (has_d, has_t) {
        (true, true) => NumKind::DateTime,
        (true, false) => NumKind::Date,
        (false, true) => NumKind::Time,
        _ => NumKind::Plain,
    }
}

/// 西元 1970-01-01 起算的天數 → 年月日
fn civil_from_days(z: i64) -> (i64, i64, i64) {
    let z = z + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    (yoe + era * 400 + i64::from(m <= 2), m, d)
}

/// 依格式把 Excel 的數字還原成文字（日期用 2027/12/31、時間用 13:05 的寫法）
fn format_number(raw: &str, kind: NumKind, date1904: bool) -> String {
    let Ok(n) = raw.trim().parse::<f64>() else { return raw.to_string() };
    match kind {
        // Excel 畫面最多顯示 15 位有效數字：3.3000000000000003 顯示成 3.3
        NumKind::Plain => {
            if !n.is_finite() {
                return raw.to_string();
            }
            format!("{n:.14e}").parse::<f64>().map(|r| r.to_string()).unwrap_or_else(|_| raw.to_string())
        }
        NumKind::Percent => {
            let p = format!("{:.4}", n * 100.0);
            format!("{}%", p.trim_end_matches('0').trim_end_matches('.'))
        }
        _ if n < 0.0 => raw.to_string(),
        NumKind::Elapsed => {
            let secs = (n * 86_400.0).round() as i64;
            let mut s = format!("{}:{:02}", secs / 3600, secs % 3600 / 60);
            if secs % 60 != 0 {
                s.push_str(&format!(":{:02}", secs % 60));
            }
            s
        }
        _ => {
            let secs = (n * 86_400.0).round() as i64;
            let mut days = secs.div_euclid(86_400);
            let sod = secs.rem_euclid(86_400);
            // 序號 60 是 Excel 自己多出來的 1900/2/29
            let fake_leap_day = !date1904 && days == 60;
            if date1904 {
                days += 1462;
            } else if (1..60).contains(&days) {
                // Excel 1900 日期系統把 1900 年當成閏年（多了 2/29），所以 1900/3/1 以前的序號要多算一天
                days += 1;
            }
            // Excel 1900 日期系統：25569 是 1970-01-01
            let (y, m, d) = civil_from_days(days - 25_569);
            let date = if fake_leap_day { "1900/02/29".to_string() } else { format!("{y:04}/{m:02}/{d:02}") };
            let mut time = format!("{:02}:{:02}", sod / 3600, sod % 3600 / 60);
            if sod % 60 != 0 {
                time.push_str(&format!(":{:02}", sod % 60));
            }
            match kind {
                NumKind::Date => date,
                NumKind::Time => time,
                _ => format!("{date} {time}"),
            }
        }
    }
}

/// 取出 XML 屬性值（attrs 是標籤名稱後面的屬性文字）；屬性之間可以是空白、換行或 Tab
fn xml_attr<'a>(attrs: &'a str, name: &str) -> Option<&'a str> {
    let pat = format!("{name}=\"");
    let mut from = 0;
    while let Some(i) = attrs[from..].find(&pat) {
        let at = from + i;
        // 前面必須是空白，避免 t=" 對到 xt=" 這類別的屬性
        if attrs[..at].ends_with(char::is_whitespace) {
            let start = at + pat.len();
            return attrs[start..].split('"').next();
        }
        from = at + pat.len();
    }
    None
}

fn xlsx_text(path: &Path) -> Option<String> {
    static RX: OnceLock<[Regex; 11]> = OnceLock::new();
    let [si, t, rph, sheet, rel, row, cell, v, num_fmt, xfs, xf] = RX.get_or_init(|| {
        [
            re(r"(?s)<si>(.*?)</si>"),
            re(r"(?s)<t(?:\s[^>]*)?>(.*?)</t>"),
            re(r"(?s)<rPh\b.*?</rPh>"),
            re(r#"<sheet\b[^>]*?name="([^"]*)"[^>]*?r:id="([^"]*)""#),
            re(r#"<Relationship\b[^>]*?Id="([^"]*)"[^>]*?Target="([^"]*)""#),
            // 不比對自我結束的空列 <row r="5"/>，否則會把下一列吞進來
            re(r"(?s)<row\b(?:[^>]*[^/>])?>(.*?)</row>"),
            re(r"(?s)<c\b([^>]*?)(?:/>|>(.*?)</c>)"),
            re(r"(?s)<v>(.*?)</v>"),
            re(r"<numFmt\b([^>]*)"),
            re(r"(?s)<cellXfs\b[^>]*>(.*?)</cellXfs>"),
            re(r"<xf\b([^>]*)"),
        ]
    });
    let f = std::fs::File::open(path).ok()?;
    let mut zip = zip::ZipArchive::new(f).ok()?;
    let mut read = |name: &str| -> Option<String> {
        let mut s = String::new();
        zip.by_name(name).ok()?.read_to_string(&mut s).ok()?;
        Some(s)
    };
    let shared: Vec<String> = read("xl/sharedStrings.xml")
        .map(|x| {
            si.captures_iter(&x)
                .map(|c| {
                    let inner = rph.replace_all(&c[1], "");
                    xml_unescape(&t.captures_iter(&inner).map(|m| m[1].to_string()).collect::<String>())
                })
                .collect()
        })
        .unwrap_or_default();
    let rels: HashMap<String, String> = read("xl/_rels/workbook.xml.rels")
        .map(|x| rel.captures_iter(&x).map(|c| (c[1].to_string(), c[2].to_string())).collect())
        .unwrap_or_default();
    // 儲存格樣式編號 → 數字格式種類
    let kinds: Vec<NumKind> = read("xl/styles.xml")
        .map(|x| {
            let custom: HashMap<u32, NumKind> = num_fmt
                .captures_iter(&x)
                .filter_map(|c| {
                    let id = xml_attr(&c[1], "numFmtId")?.parse().ok()?;
                    Some((id, code_kind(&xml_unescape(xml_attr(&c[1], "formatCode")?))))
                })
                .collect();
            xfs.captures(&x)
                .map(|c| {
                    xf.captures_iter(&c[1])
                        .map(|f| {
                            let id: u32 = xml_attr(&f[1], "numFmtId").and_then(|s| s.parse().ok()).unwrap_or(0);
                            custom.get(&id).copied().unwrap_or_else(|| builtin_kind(id))
                        })
                        .collect()
                })
                .unwrap_or_default()
        })
        .unwrap_or_default();
    let workbook = read("xl/workbook.xml")?;
    let date1904 = workbook.contains("date1904=\"1\"") || workbook.contains("date1904=\"true\"");
    let mut out = String::new();
    for s in sheet.captures_iter(&workbook) {
        let Some(target) = rels.get(&s[2]) else { continue };
        let target = target.trim_start_matches('/');
        let name = if target.starts_with("xl/") { target.to_string() } else { format!("xl/{target}") };
        let Some(xml) = read(&name) else { continue };
        out.push_str(&format!("【工作表：{}】\n", xml_unescape(&s[1])));
        for r in row.captures_iter(&xml) {
            let mut cells: Vec<String> = Vec::new();
            for c in cell.captures_iter(&r[1]) {
                let attrs = &c[1];
                let body = c.get(2).map(|m| m.as_str()).unwrap_or("");
                let kind = xml_attr(attrs, "t").unwrap_or("");
                let text = match kind {
                    "s" => v
                        .captures(body)
                        .and_then(|m| m[1].trim().parse::<usize>().ok())
                        .and_then(|i| shared.get(i).cloned())
                        .unwrap_or_default(),
                    "inlineStr" => xml_unescape(&t.captures_iter(body).map(|m| m[1].to_string()).collect::<String>()),
                    // 勾選值：Excel 內部存 1／0
                    "b" => match v.captures(body).map(|m| m[1].trim().to_string()).as_deref() {
                        Some("1") => "TRUE".to_string(),
                        Some("0") => "FALSE".to_string(),
                        other => other.unwrap_or("").to_string(),
                    },
                    // 數字：依儲存格格式還原日期、時間、百分比
                    "" | "n" => {
                        let raw = v.captures(body).map(|m| xml_unescape(&m[1])).unwrap_or_default();
                        let k = xml_attr(attrs, "s")
                            .and_then(|s| s.parse::<usize>().ok())
                            .and_then(|i| kinds.get(i).copied())
                            .unwrap_or(NumKind::Plain);
                        format_number(&raw, k, date1904)
                    }
                    _ => v.captures(body).map(|m| xml_unescape(&m[1])).unwrap_or_default(),
                };
                cells.push(text.replace(['\r', '\n', '\t'], " "));
            }
            while cells.last().is_some_and(|c| c.is_empty()) {
                cells.pop();
            }
            if !cells.is_empty() {
                out.push_str(&cells.join("\t"));
                out.push('\n');
            }
        }
        out.push('\n');
    }
    Some(out)
}

fn xml_unescape(s: &str) -> String {
    if !s.contains('&') {
        return s.to_string();
    }
    let mut out = String::with_capacity(s.len());
    let mut rest = s;
    while let Some(i) = rest.find('&') {
        out.push_str(&rest[..i]);
        rest = &rest[i..];
        let Some(end) = rest.find(';').filter(|&e| e <= 10) else {
            out.push('&');
            rest = &rest[1..];
            continue;
        };
        let ent = &rest[1..end];
        let ch = match ent {
            "lt" => Some('<'),
            "gt" => Some('>'),
            "amp" => Some('&'),
            "quot" => Some('"'),
            "apos" => Some('\''),
            _ if ent.starts_with("#x") || ent.starts_with("#X") => u32::from_str_radix(&ent[2..], 16).ok().and_then(char::from_u32),
            _ if ent.starts_with('#') => ent[1..].parse::<u32>().ok().and_then(char::from_u32),
            _ => None,
        };
        match ch {
            Some(c) => {
                out.push(c);
                rest = &rest[end + 1..];
            }
            None => {
                out.push('&');
                rest = &rest[1..];
            }
        }
    }
    out.push_str(rest);
    out
}
