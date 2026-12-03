use serde::Serialize;

/// 回給前端的錯誤：code 讓程式判斷，message 給使用者看
#[derive(Debug, Serialize)]
pub struct AppError {
    pub code: String,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub chars: Option<Vec<String>>,
}

impl AppError {
    pub fn new(code: &str, message: impl Into<String>) -> Self {
        Self { code: code.into(), message: message.into(), chars: None }
    }
}

impl From<std::io::Error> for AppError {
    fn from(e: std::io::Error) -> Self {
        use std::io::ErrorKind::*;
        let msg = match e.kind() {
            NotFound => "找不到檔案或資料夾".to_string(),
            PermissionDenied => "沒有權限，檔案可能被設為唯讀或正被其他程式使用".to_string(),
            AlreadyExists => "同名的檔案或資料夾已經存在".to_string(),
            _ => format!("檔案操作失敗：{e}"),
        };
        AppError::new("IO", msg)
    }
}

pub type AppResult<T> = Result<T, AppError>;
