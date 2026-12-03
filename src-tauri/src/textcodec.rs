//! 文字編碼判斷、解碼與編碼。
//! 原則：開檔時判斷並記住編碼、BOM、換行；存檔時原樣寫回；存不下的字元一律回報，不偷換。

use crate::error::{AppError, AppResult};
use chardetng::EncodingDetector;
use encoding_rs::{Encoding, UTF_16BE, UTF_16LE, UTF_8};
use std::collections::BTreeSet;

pub struct Decoded {
    pub content: String,
    pub encoding: &'static Encoding,
    pub bom: bool,
    pub eol: &'static str,
    pub mixed_eol: bool,
    pub lossy: bool,
}

pub fn lookup(label: &str) -> AppResult<&'static Encoding> {
    Encoding::for_label(label.trim().as_bytes())
        .ok_or_else(|| AppError::new("BAD_ENCODING", format!("不支援的編碼：{label}")))
}

/// 沒有 BOM 的 UTF-16：偶數或奇數位置大量是 0
fn sniff_utf16(bytes: &[u8]) -> Option<&'static Encoding> {
    let n = bytes.len().min(4096) & !1;
    if n < 4 {
        return None;
    }
    let (mut even0, mut odd0) = (0usize, 0usize);
    for i in (0..n).step_by(2) {
        if bytes[i] == 0 {
            even0 += 1;
        }
        if bytes[i + 1] == 0 {
            odd0 += 1;
        }
    }
    let half = n / 2;
    if odd0 * 10 > half * 6 && even0 * 10 < half {
        Some(UTF_16LE)
    } else if even0 * 10 > half * 6 && odd0 * 10 < half {
        Some(UTF_16BE)
    } else {
        None
    }
}

fn looks_binary(bytes: &[u8]) -> bool {
    bytes[..bytes.len().min(8192)].contains(&0)
}

/// 判斷換行格式：回傳 (主要格式, 是否混用)；沒有換行時回傳 NONE
fn detect_eol(s: &str) -> (&'static str, bool) {
    let b = s.as_bytes();
    let (mut crlf, mut lf, mut cr) = (0usize, 0usize, 0usize);
    let mut i = 0;
    while i < b.len() {
        match b[i] {
            b'\r' => {
                if i + 1 < b.len() && b[i + 1] == b'\n' {
                    crlf += 1;
                    i += 1;
                } else {
                    cr += 1;
                }
            }
            b'\n' => lf += 1,
            _ => {}
        }
        i += 1;
    }
    let kinds = (crlf > 0) as u8 + (lf > 0) as u8 + (cr > 0) as u8;
    let eol = if crlf == 0 && lf == 0 && cr == 0 {
        "NONE"
    } else if crlf >= lf && crlf >= cr {
        "CRLF"
    } else if lf >= cr {
        "LF"
    } else {
        "CR"
    };
    (eol, kinds > 1)
}

/// forced：使用者指定「用某編碼重新開啟」
pub fn decode(bytes: &[u8], forced: Option<&str>) -> AppResult<Decoded> {
    let (enc, bom_len): (&'static Encoding, usize) = if let Some(label) = forced {
        let enc = lookup(label)?;
        // 指定的編碼與 BOM 相符時，BOM 不算內容
        let bom_len = match Encoding::for_bom(bytes) {
            Some((b, len)) if b == enc => len,
            _ => 0,
        };
        (enc, bom_len)
    } else if let Some((enc, len)) = Encoding::for_bom(bytes) {
        (enc, len)
    } else if let Some(enc) = sniff_utf16(bytes) {
        (enc, 0)
    } else if looks_binary(bytes) {
        return Err(AppError::new("BINARY", "不是文字檔"));
    } else if std::str::from_utf8(bytes).is_ok() {
        (UTF_8, 0)
    } else {
        let mut det = EncodingDetector::new();
        det.feed(bytes, true);
        (det.guess(None, false), 0)
    };

    let (text, had_errors) = enc.decode_without_bom_handling(&bytes[bom_len..]);
    let content = text.into_owned();
    let (eol, mixed_eol) = detect_eol(&content);
    Ok(Decoded { content, encoding: enc, bom: bom_len > 0, eol, mixed_eol, lossy: had_errors })
}

/// 找出指定編碼存不下的字元（最多 30 個）
pub fn unmappable_chars(content: &str, enc: &'static Encoding) -> Vec<String> {
    if enc == UTF_8 || enc == UTF_16LE || enc == UTF_16BE || enc.name() == "gb18030" {
        return Vec::new();
    }
    let distinct: BTreeSet<char> = content.chars().filter(|c| !c.is_ascii()).collect();
    let mut bad = Vec::new();
    let mut buf = [0u8; 4];
    for c in distinct {
        let (_, _, had_errors) = enc.encode(c.encode_utf8(&mut buf));
        if had_errors {
            bad.push(c.to_string());
            if bad.len() >= 30 {
                break;
            }
        }
    }
    bad
}

/// 把編輯器內容（換行為 \n）轉成要寫入的位元組
pub fn encode(content: &str, enc: &'static Encoding, bom: bool, eol: &str) -> AppResult<Vec<u8>> {
    let sep = match eol {
        "CRLF" => "\r\n",
        "CR" => "\r",
        _ => "\n",
    };
    // 編輯器內部換行一律是 \n；先統一再換成目標格式
    let normalized = content.replace("\r\n", "\n").replace('\r', "\n");
    let text = if sep == "\n" { normalized } else { normalized.replace('\n', sep) };

    if enc == UTF_8 {
        let mut out = Vec::with_capacity(text.len() + 3);
        if bom {
            out.extend_from_slice(&[0xEF, 0xBB, 0xBF]);
        }
        out.extend_from_slice(text.as_bytes());
        return Ok(out);
    }
    if enc == UTF_16LE || enc == UTF_16BE {
        let le = enc == UTF_16LE;
        let mut out = Vec::with_capacity(text.len() * 2 + 2);
        if bom {
            out.extend_from_slice(if le { &[0xFF, 0xFE] } else { &[0xFE, 0xFF] });
        }
        for u in text.encode_utf16() {
            out.extend_from_slice(&if le { u.to_le_bytes() } else { u.to_be_bytes() });
        }
        return Ok(out);
    }

    let bad = unmappable_chars(&text, enc);
    if !bad.is_empty() {
        let mut err = AppError::new("UNMAPPABLE", format!("{} 存不下部分字元", enc.name()));
        err.chars = Some(bad);
        return Err(err);
    }
    let (bytes, _, had_errors) = enc.encode(&text);
    if had_errors {
        return Err(AppError::new("UNMAPPABLE", format!("{} 存不下部分字元", enc.name())));
    }
    Ok(bytes.into_owned())
}
