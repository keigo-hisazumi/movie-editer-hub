//! Premiere の拡張パネル（movie-editer-premiere）を、この Mac に入れる・更新する（2026-12-31 に本体の `shorts setup premiere` から移した）。
//!
//! パネルは movie-editer-premiere の Releases の「最新版」（タグ latest）に置いてある：
//! - `panel.json`：`{version, sha256, commit, url}`（版は manifest.xml の ExtensionBundleVersion）
//! - `movie-editer-premiere-panel.zip`：extension/ の中身（直下に CSXS/manifest.xml）
//!
//! 入れる先は `~/Library/Application Support/Adobe/CEP/extensions/movie-editer`（本体の Mac でなく、Premiere のあるこの Mac）。
//! 署名していない拡張を読めるように、`defaults write com.adobe.CSXS.<9〜15> PlayerDebugMode 1` もする（scripts/install-mac.sh と同じ）。
//! ダウンロードと展開は Mac の curl・ditto を使う（TLS や zip のクレートを入れない）。zip は SHA-256 を確かめてから入れる。

use std::path::{Path, PathBuf};
use std::process::Command;

use serde_json::{json, Value};

const REPO: &str = "keigo-hisazumi/movie-editer-premiere";
const ZIP: &str = "movie-editer-premiere-panel.zip";
const TITLE: &str = "Premiere の拡張パネル（movie-editer-premiere）";
/// 署名していない拡張を読む設定をする CSXS の番号（Premiere の版ごとに違うので、まとめて）
const CSXS: std::ops::RangeInclusive<u32> = 9..=15;
/// 設定があるかを見る CSXS の番号（Premiere 2025 以降は 12）
const CSXS_CHECK: u32 = 12;

fn release_url(file: &str) -> String {
    format!("https://github.com/{REPO}/releases/download/latest/{file}")
}

/// パネルを入れる先
pub fn cep_dir() -> Option<PathBuf> {
    let home = std::env::var_os("HOME")?;
    Some(PathBuf::from(home).join("Library/Application Support/Adobe/CEP/extensions/movie-editer"))
}

/// manifest.xml の ExtensionBundleVersion（無ければ空）
pub fn manifest_version(text: &str) -> String {
    let key = "ExtensionBundleVersion=\"";
    text.find(key)
        .and_then(|i| text[i + key.len()..].split('"').next())
        .unwrap_or("")
        .to_string()
}

fn installed_version(dir: &Path) -> String {
    std::fs::read_to_string(dir.join("CSXS").join("manifest.xml"))
        .map(|t| manifest_version(&t))
        .unwrap_or_default()
}

/// 版を比べる（0.2.10 > 0.2.9。数字でない所は 0）
pub fn newer(a: &str, b: &str) -> bool {
    let p = |s: &str| s.split('.').map(|x| x.trim().parse::<u64>().unwrap_or(0)).collect::<Vec<_>>();
    let (a, b) = (p(a), p(b));
    for i in 0..a.len().max(b.len()) {
        let (x, y) = (a.get(i).copied().unwrap_or(0), b.get(i).copied().unwrap_or(0));
        if x != y {
            return x > y;
        }
    }
    false
}

fn run(cmd: &str, args: &[&str]) -> Result<String, String> {
    let out = Command::new(cmd).args(args).output().map_err(|e| format!("{cmd}: {e}"))?;
    if out.status.success() {
        Ok(String::from_utf8_lossy(&out.stdout).trim().to_string())
    } else {
        Err(format!("{cmd}: {}", String::from_utf8_lossy(&out.stderr).trim()))
    }
}

/// Releases の「最新版」の panel.json
fn latest() -> Result<Value, String> {
    let text = run("curl", &["-fsSL", "--max-time", "20", &release_url("panel.json")])?;
    serde_json::from_str(&text).map_err(|e| format!("panel.json を読めません：{e}"))
}

fn debug_mode_on() -> bool {
    run("defaults", &["read", &format!("com.adobe.CSXS.{CSXS_CHECK}"), "PlayerDebugMode"]).is_ok_and(|v| v == "1")
}

/// 「準備」の項目の形（ME Hub の src/lib/native.ts の EnvItem）。直すのは fix.kind = panel
pub fn item(installed: &str, latest: Result<&str, &str>, debug_mode: bool) -> Value {
    let fix = json!({"kind": "panel"});
    let (status, detail, fix) = match (installed, latest) {
        ("", Ok(v)) => ("missing", format!("入っていません（最新は {v}）。入れたら Premiere を起動し直します"), fix),
        ("", Err(e)) => ("missing", format!("入っていません。最新の版を確かめられませんでした：{e}"), fix),
        (i, Ok(v)) if newer(v, i) => ("warn", format!("新しい版 {v} があります（いまは {i}）。入れたら Premiere を起動し直します"), fix),
        (i, _) if !debug_mode => ("warn", format!("{i}。署名していない拡張を読む設定（PlayerDebugMode）がありません"), fix),
        (i, Ok(_)) => ("ok", format!("{i}（最新）"), Value::Null),
        (i, Err(e)) => ("ok", format!("{i}（新しい版は確かめられませんでした：{e}）"), Value::Null),
    };
    json!({"id": "premiere-panel", "title": TITLE, "status": status, "required": false, "detail": detail, "fix": fix})
}

/// 入っている版と最新の版を確かめる
pub fn check() -> Value {
    if !cfg!(target_os = "macos") {
        return json!({"id": "premiere-panel", "title": TITLE, "status": "skip", "required": false, "detail": "Mac だけ", "fix": null});
    }
    let installed = cep_dir().map(|d| installed_version(&d)).unwrap_or_default();
    let latest = latest();
    let v = latest.map(|l| l.get("version").and_then(Value::as_str).unwrap_or("").to_string());
    let v = match &v {
        Ok(s) => Ok(s.as_str()),
        Err(e) => Err(e.as_str()),
    };
    item(&installed, v, debug_mode_on())
}

/// 最新のパネルを入れる（入れた版を返す）。前のものは、新しいものを展開し終えてから入れ替える
pub fn install() -> Result<String, String> {
    if !cfg!(target_os = "macos") {
        return Err("Mac だけで入れられます".into());
    }
    let dest = cep_dir().ok_or("ホームのフォルダが分かりません")?;
    let parent = dest.parent().ok_or("入れる先が分かりません")?.to_path_buf();
    std::fs::create_dir_all(&parent).map_err(|e| format!("{}：{e}", parent.display()))?;
    let info = latest()?;
    let want = info.get("sha256").and_then(Value::as_str).unwrap_or("").to_lowercase();
    let work = parent.join(".movie-editer.download");
    let _ = std::fs::remove_dir_all(&work);
    std::fs::create_dir_all(&work).map_err(|e| e.to_string())?;
    let result = (|| {
        let zip = work.join(ZIP);
        let zip_s = zip.to_string_lossy().to_string();
        run("curl", &["-fsSL", "--max-time", "120", "-o", &zip_s, &release_url(ZIP)])?;
        let got = run("shasum", &["-a", "256", &zip_s])?.split_whitespace().next().unwrap_or("").to_lowercase();
        if want.is_empty() || got != want {
            return Err(format!("ダウンロードしたパネルが panel.json と合いません（SHA-256 {got}）"));
        }
        let unpacked = work.join("movie-editer");
        run("ditto", &["-x", "-k", &zip_s, &unpacked.to_string_lossy()])?;
        let version = installed_version(&unpacked);
        if version.is_empty() {
            return Err("zip に CSXS/manifest.xml がありません".into());
        }
        // 前のものをどけてから入れ替える（同じフォルダの中なので名前を変えるだけ）
        let old = work.join("old");
        if dest.exists() {
            std::fs::rename(&dest, &old).map_err(|e| format!("前のパネルをどけられません：{e}"))?;
        }
        if let Err(e) = std::fs::rename(&unpacked, &dest) {
            if old.exists() {
                let _ = std::fs::rename(&old, &dest);
            }
            return Err(format!("パネルを入れられません：{e}"));
        }
        for v in CSXS {
            run("defaults", &["write", &format!("com.adobe.CSXS.{v}"), "PlayerDebugMode", "1"])?;
        }
        Ok(version)
    })();
    let _ = std::fs::remove_dir_all(&work);
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_manifest_version() {
        let m = r#"<ExtensionManifest Version="9.0" ExtensionBundleId="com.keigohisazumi.movieediter" ExtensionBundleVersion="0.2.2"
  ExtensionBundleName="movie-editer">"#;
        assert_eq!(manifest_version(m), "0.2.2");
        assert_eq!(manifest_version("<x/>"), "");
    }

    #[test]
    fn compares_versions() {
        assert!(newer("0.2.10", "0.2.9"));
        assert!(newer("0.3", "0.2.9"));
        assert!(!newer("0.2.2", "0.2.2"));
        assert!(!newer("0.2.1", "0.2.2"));
    }

    #[test]
    fn item_status() {
        let s = |v: &Value| v["status"].as_str().unwrap().to_string();
        assert_eq!(s(&item("", Ok("0.2.2"), false)), "missing");
        assert_eq!(item("", Ok("0.2.2"), false)["fix"]["kind"], "panel");
        assert_eq!(s(&item("0.2.1", Ok("0.2.2"), true)), "warn");
        assert_eq!(s(&item("0.2.2", Ok("0.2.2"), false)), "warn");
        let ok = item("0.2.2", Ok("0.2.2"), true);
        assert_eq!(s(&ok), "ok");
        assert!(ok["fix"].is_null());
        assert_eq!(s(&item("0.2.2", Err("つながりません"), true)), "ok");
    }
}
