//! 本体（movie-editer の serve）の見張り。ME Hub は本体を動かさず、見張って知らせる・頼むだけ
//! （本体は今は Mac に単体で常駐し（movie-editer の `shorts setup service`）、後で Ubuntu のサーバーに移す）。
//!
//! - 設定（つなぐ本体の URL・合言葉・最後に知らせた依頼の時刻）はアプリの設定フォルダの service.json に置く
//!   （合言葉があるので自分だけが読める形）
//! - 2 秒ごとに本体の `/api/status` を見て、つながっているか（mode: connected・disconnected）を画面とメニューバーに知らせる
//! - 依頼の終わり・失敗と、本体につながらない・またつながったことを通知で知らせる（決め方は notify.rs。Mac が寝ていた間に
//!   終わった依頼も、起きたときにまとめて知らせる）
//! - 本体を動かす API（起動し直す・準備）は合言葉を付けて呼ぶ（`body_call`）。同じ Mac の本体で設定に合言葉が無ければ、
//!   本体の合言葉のファイルを読む

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::notify::Notifier;

const TICK: Duration = Duration::from_secs(2);
const BODY_TIMEOUT: Duration = Duration::from_secs(5);
/// つながらないと知らせるまでに続けて失敗する回数（Wi-Fi の一瞬の途切れでは知らせない）
const MISS_LIMIT: u32 = 3;
/// 本体を動かす API の合言葉（movie-editer の shorts/update_key.py と同じ）
const KEY_HEADER: &str = "X-Shorts-Key";
const KEY_FILE: &str = "~/.config/shorts/update-key";
pub const DEFAULT_PORT: u16 = 8765;

/// service.json
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(default)]
pub struct ServiceConfig {
    /// つなぐ本体の URL。空なら http://127.0.0.1:<port>（同じ Mac の本体）
    pub url: String,
    /// url が空のときのポート
    pub port: u16,
    /// 本体を動かす API（起動し直す・準備）の合言葉
    pub update_key: String,
    /// 最後に知らせた（か、初めに見た）依頼の終わった時刻（notify.rs の Notifier::seen）。本体を変えたら空に戻す
    pub last_notified: String,
    /// 初めての起動で「ログイン時に起動する」をオンにした
    pub autostart_initialized: bool,
}

impl Default for ServiceConfig {
    fn default() -> Self {
        Self { url: String::new(), port: DEFAULT_PORT, update_key: String::new(), last_notified: String::new(), autostart_initialized: false }
    }
}

/// 画面に渡す設定（合言葉そのものは渡さない）
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct ServiceView {
    pub url: String,
    pub has_key: bool,
}

impl From<ServiceConfig> for ServiceView {
    fn from(c: ServiceConfig) -> Self {
        Self { has_key: !c.update_key.is_empty(), url: c.target() }
    }
}

impl ServiceConfig {
    pub fn load(path: &Path) -> Self {
        std::fs::read_to_string(path).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default()
    }

    pub fn save(&self, path: &Path) -> Result<(), String> {
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        }
        let text = serde_json::to_string_pretty(self).map_err(|e| e.to_string())?;
        write_private(path, &text).map_err(|e| e.to_string())
    }

    /// つなぐ本体の URL（末尾の / は外す）
    pub fn target(&self) -> String {
        let url = self.url.trim().trim_end_matches('/');
        if url.is_empty() {
            format!("http://127.0.0.1:{}", self.port)
        } else {
            url.to_string()
        }
    }

    /// つなぐ本体がこの Mac で動いているか
    pub fn body_here(&self) -> bool {
        is_loopback(&self.target())
    }
}

/// 自分だけが読めるファイルに書く（合言葉が入るため）
fn write_private(path: &Path, text: &str) -> std::io::Result<()> {
    #[cfg(unix)]
    {
        use std::io::Write;
        use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
        let mut f = std::fs::OpenOptions::new().write(true).create(true).truncate(true).mode(0o600).open(path)?;
        f.set_permissions(std::fs::Permissions::from_mode(0o600))?; // 前の版が作ったファイル
        f.write_all(text.as_bytes())
    }
    #[cfg(not(unix))]
    std::fs::write(path, text)
}

/// URL がこの PC（localhost・127.0.0.1・::1）か
pub fn is_loopback(url: &str) -> bool {
    reqwest::Url::parse(url).ok().and_then(|u| u.host_str().map(|h| matches!(h, "localhost" | "127.0.0.1" | "[::1]"))).unwrap_or(false)
}

/// ~ で始まるパスをホームのフォルダにする
pub fn expand_home(p: &str) -> PathBuf {
    match (p.strip_prefix("~/"), std::env::var_os("HOME")) {
        (Some(rest), Some(home)) => PathBuf::from(home).join(rest),
        _ => PathBuf::from(p),
    }
}

#[derive(Serialize, Clone, Debug, Default, PartialEq)]
pub struct Status {
    /// connected・disconnected（まだ見ていなければ off）
    pub mode: String,
    pub message: String,
    /// 本体の /api/status（前の本体には無い項目もある）
    pub api: Option<Value>,
}

type Listener = Box<dyn Fn(&Status) + Send + Sync>;
type NoticeListener = Box<dyn Fn(&str, &str) + Send + Sync>;

pub struct Service {
    config_path: PathBuf,
    config: Mutex<ServiceConfig>,
    status: Mutex<Status>,
    stopping: AtomicBool,
    on_status: Mutex<Option<Listener>>,
    on_notice: Mutex<Option<NoticeListener>>,
}

impl Service {
    pub fn new(config_path: PathBuf) -> Arc<Self> {
        let config = ServiceConfig::load(&config_path);
        Arc::new(Self {
            config_path,
            config: Mutex::new(config),
            status: Mutex::new(Status { mode: "off".into(), ..Default::default() }),
            stopping: AtomicBool::new(false),
            on_status: Mutex::new(None),
            on_notice: Mutex::new(None),
        })
    }

    pub fn on_status(&self, f: impl Fn(&Status) + Send + Sync + 'static) {
        *self.on_status.lock().unwrap() = Some(Box::new(f));
    }

    /// 通知を出す（題, 本文）
    pub fn on_notice(&self, f: impl Fn(&str, &str) + Send + Sync + 'static) {
        *self.on_notice.lock().unwrap() = Some(Box::new(f));
    }

    fn notice(&self, title: &str, body: &str) {
        if let Some(f) = self.on_notice.lock().unwrap().as_ref() {
            f(title, body);
        }
    }

    pub fn config(&self) -> ServiceConfig {
        self.config.lock().unwrap().clone()
    }

    pub fn update_config(&self, f: impl FnOnce(&mut ServiceConfig)) -> Result<ServiceConfig, String> {
        let mut c = self.config.lock().unwrap();
        f(&mut c);
        c.save(&self.config_path)?;
        Ok(c.clone())
    }

    pub fn status(&self) -> Status {
        self.status.lock().unwrap().clone()
    }

    pub fn shutdown(&self) {
        self.stopping.store(true, Ordering::SeqCst);
    }

    fn set_status(&self, s: Status) {
        let changed = {
            let mut cur = self.status.lock().unwrap();
            let changed = *cur != s;
            *cur = s.clone();
            changed
        };
        if changed {
            if let Some(f) = self.on_status.lock().unwrap().as_ref() {
                f(&s);
            }
        }
    }

    /// 本体を動かす API の合言葉（設定のもの。無ければ、同じ Mac の本体なら本体のファイル）
    fn key(&self, cfg: &ServiceConfig) -> String {
        let key = cfg.update_key.trim().to_string();
        if key.is_empty() && cfg.body_here() {
            return std::fs::read_to_string(expand_home(KEY_FILE)).unwrap_or_default().trim().to_string();
        }
        key
    }

    /// 本体の API を合言葉付きで呼ぶ（path は /api/ から）。(HTTP の番号, 返事) を返し、つながらなければ Err
    pub fn body_call(&self, method: &str, path: &str, body: Option<String>) -> Result<(u16, String), String> {
        tls_init();
        let cfg = self.config();
        let key = self.key(&cfg);
        if key.is_empty() && method != "GET" {
            return Err("合言葉がまだありません。「設定」の「合言葉」に、本体のある Mac の合言葉を入れてください".into());
        }
        if !path.starts_with("/api/") {
            return Err(format!("本体の API ではありません：{path}"));
        }
        let url = format!("{}{path}", cfg.target());
        let method = reqwest::Method::from_bytes(method.as_bytes()).map_err(|e| e.to_string())?;
        tauri::async_runtime::block_on(async move {
            let client = reqwest::Client::builder().timeout(Duration::from_secs(15)).build().map_err(|e| e.to_string())?;
            let mut req = client.request(method, &url).header(KEY_HEADER, key);
            if let Some(b) = body {
                req = req.header("Content-Type", "application/json").body(b);
            }
            let r = req.send().await.map_err(|_| "本体につながりません".to_string())?;
            let status = r.status().as_u16();
            let bytes = r.bytes().await.unwrap_or_default();
            Ok((status, String::from_utf8_lossy(&bytes).into_owned()))
        })
    }

    /// 本体に起動し直してもらう（処理中・合言葉が違うなら断られる。その理由を Err で）
    pub fn restart_body(&self) -> Result<(), String> {
        let (status, body) = self.body_call("POST", "/api/service/restart", Some("{}".into()))?;
        if status < 400 {
            Ok(())
        } else {
            Err(crate::error_text(status, body.as_bytes()))
        }
    }

    fn fetch(base: &str, timeout: Duration) -> Option<Value> {
        tls_init();
        let url = format!("{base}/api/status");
        tauri::async_runtime::block_on(async move {
            let client = reqwest::Client::builder().timeout(timeout).build().ok()?;
            let r = client.get(&url).send().await.ok()?;
            if !r.status().is_success() {
                return Some(Value::Null);
            }
            let bytes = r.bytes().await.ok()?;
            Some(serde_json::from_slice::<Value>(&bytes).unwrap_or(Value::Null))
        })
    }

    pub fn spawn(self: &Arc<Self>) {
        let me = Arc::clone(self);
        std::thread::Builder::new().name("body-watch".into()).spawn(move || me.run()).expect("見張りを始められません");
    }

    /// 依頼の一覧（新しい順）。読めなければ None
    fn fetch_jobs(base: &str) -> Option<Vec<Value>> {
        tls_init();
        let url = format!("{base}/api/jobs");
        tauri::async_runtime::block_on(async move {
            let client = reqwest::Client::builder().timeout(BODY_TIMEOUT).build().ok()?;
            let r = client.get(&url).send().await.ok()?;
            if !r.status().is_success() {
                return None;
            }
            let bytes = r.bytes().await.ok()?;
            serde_json::from_slice::<Vec<Value>>(&bytes).ok()
        })
    }

    /// 終わった依頼を知らせ、最後に知らせた時刻を設定に残す
    fn notice_jobs(&self, n: &mut Notifier, api: &Value, cfg: &ServiceConfig) {
        let before = n.seen.clone();
        if n.needs_jobs(api) {
            if let Some(jobs) = Self::fetch_jobs(&cfg.target()) {
                for (title, body) in n.take(&jobs, api, cfg.body_here()) {
                    self.notice(&title, &body);
                }
            }
        }
        if n.seen != before {
            let seen = n.seen.clone();
            let _ = self.update_config(|c| c.last_notified = seen);
        }
    }

    fn run(&self) {
        let mut target = String::new();
        let mut misses = 0u32;
        let mut n = Notifier::default();
        while !self.stopping.load(Ordering::SeqCst) {
            let cfg = self.config();
            let base = cfg.target();
            if base != target {
                // 本体を変えた：前の本体で最後に知らせた時刻は使わない（新しい本体の前の依頼を知らせない）
                if !target.is_empty() {
                    let _ = self.update_config(|c| c.last_notified = String::new());
                    n = Notifier::default();
                } else {
                    n = Notifier::new(cfg.last_notified.clone());
                }
                target = base.clone();
                misses = 0;
            }
            let api = Self::fetch(&base, BODY_TIMEOUT);
            misses = if api.is_some() { 0 } else { misses + 1 };
            if self.config() != cfg && self.config().target() != cfg.target() {
                continue; // 待っている間に本体を変えた
            }
            if let Some(m) = n.connection(SystemTime::now(), api.is_some(), &base) {
                self.notice(&m.0, &m.1);
            }
            if api.is_some() || misses >= MISS_LIMIT || self.status().mode != "connected" {
                let (mode, message) = if api.is_some() { ("connected", String::new()) } else { ("disconnected", format!("{base} の本体につながりません")) };
                let api = api.filter(|a| !a.is_null());
                if let Some(a) = &api {
                    self.notice_jobs(&mut n, a, &cfg);
                    if let Some((title, body)) = n.learning(a) {
                        self.notice(&title, &body);
                    }
                }
                self.set_status(Status { mode: mode.into(), message, api });
            }
            std::thread::sleep(TICK);
        }
    }
}

/// reqwest（rustls）の暗号の実装を入れる（tauri-plugin-updater が rustls を暗号の実装なしで使うため。Client を作る前に呼ぶ）
pub fn tls_init() {
    static ONCE: std::sync::Once = std::sync::Once::new();
    // ring の版は耐量子の鍵交換が無いので deprecated だが、updater がもう ring を使っている（aws-lc-rs は C のビルドが要る）
    #[allow(deprecated)]
    ONCE.call_once(|| {
        let _ = rustls::crypto::ring::default_provider().install_default();
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::time::Instant;

    #[test]
    fn fetch_without_serve_does_not_panic() {
        // 何も待ち受けていないポート：落ちずに None（前は暗号の実装が無くて panic し、見張りが止まっていた）
        assert!(Service::fetch("http://127.0.0.1:1", Duration::from_millis(500)).is_none());
    }

    #[test]
    fn config_roundtrip_and_old_files() {
        let dir = std::env::temp_dir().join(format!("hub-svc-{}", std::process::id()));
        let p = dir.join("service.json");
        let _ = std::fs::remove_dir_all(&dir);
        assert_eq!(ServiceConfig::load(&p), ServiceConfig::default());
        let c = ServiceConfig { url: "http://mac-mini.local:8765".into(), ..Default::default() };
        c.save(&p).unwrap();
        assert_eq!(ServiceConfig::load(&p), c);
        // 足りない項目は既定、知らない項目は読み飛ばす
        std::fs::write(&p, r#"{"port": 8766, "other": 1}"#).unwrap();
        let l = ServiceConfig::load(&p);
        assert_eq!(l.target(), "http://127.0.0.1:8766");
        assert!(l.body_here() && l.last_notified.is_empty());
        std::fs::write(&p, r#"{"url": "http://mac-mini.local:8765/", "update_key": "k"}"#).unwrap();
        let l = ServiceConfig::load(&p);
        assert_eq!((l.target().as_str(), l.update_key.as_str(), l.body_here()), ("http://mac-mini.local:8765", "k", false));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn config_is_private() {
        use std::os::unix::fs::PermissionsExt;
        let dir = std::env::temp_dir().join(format!("hub-svc-key-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let p = dir.join("service.json");
        std::fs::write(&p, "{}").unwrap();
        std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o644)).unwrap();
        let c = ServiceConfig { update_key: "himitsu".into(), ..Default::default() };
        c.save(&p).unwrap();
        assert_eq!(std::fs::metadata(&p).unwrap().permissions().mode() & 0o777, 0o600);
        assert_eq!(ServiceConfig::load(&p).update_key, "himitsu");
        // 画面には合言葉そのものを渡さない
        let v = serde_json::to_string(&ServiceView::from(c)).unwrap();
        assert!(v.contains("\"has_key\":true") && !v.contains("himitsu"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn loopback() {
        assert!(!is_loopback("http://192.168.1.5:8765") && !is_loopback("x"));
        assert!(is_loopback("http://[::1]:8765") && is_loopback("http://localhost:8765"));
    }

    /// 1 回ごとに決めた返事をする小さな HTTP サーバー。来たリクエストを返す
    fn fake_body(replies: Vec<(u16, String)>) -> (String, std::sync::mpsc::Receiver<String>) {
        use std::io::{Read, Write};
        let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://127.0.0.1:{}", l.local_addr().unwrap().port());
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            for (code, body) in replies {
                let Ok((mut s, _)) = l.accept() else { return };
                let mut buf = vec![0u8; 8192];
                let n = s.read(&mut buf).unwrap_or(0);
                let _ = tx.send(String::from_utf8_lossy(&buf[..n]).into_owned());
                let _ = write!(s, "HTTP/1.1 {code} X\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
            }
        });
        (url, rx)
    }

    fn service_with(name: &str, c: &ServiceConfig) -> (Arc<Service>, PathBuf) {
        let dir = std::env::temp_dir().join(format!("hub-svc-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        c.save(&dir.join("service.json")).unwrap();
        (Service::new(dir.join("service.json")), dir)
    }

    fn wait(cond: impl Fn() -> bool) -> bool {
        let end = Instant::now() + Duration::from_secs(20);
        while Instant::now() < end {
            if cond() {
                return true;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        false
    }

    #[test]
    fn watches_body() {
        let status = |id: &str| {
            json!({"host": "mac-mini", "notify": {"done": true, "error": true}, "jobs": {"running": null, "queued": 0, "last": {"id": id, "finished": id, "action": "cut", "video": "a.mp4", "status": "done"}}}).to_string()
        };
        let (url, _rx) = fake_body(vec![(200, status("a")), (200, status("b"))]);
        let (svc, dir) = service_with("watch", &ServiceConfig { url, ..Default::default() });
        let modes = Arc::new(Mutex::new(Vec::new()));
        let m = Arc::clone(&modes);
        svc.on_status(move |s| m.lock().unwrap().push(s.mode.clone()));
        svc.spawn();
        assert!(wait(|| svc.status().mode == "connected"));
        assert_eq!(svc.status().api.unwrap()["host"], "mac-mini");
        assert!(wait(|| svc.status().mode == "disconnected")); // 2 回答えたあと、つながらなくなる
        assert_eq!(*modes.lock().unwrap(), vec!["connected", "connected", "disconnected"]);
        svc.shutdown();
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn body_call_sends_key() {
        let (url, rx) = fake_body(vec![(202, "{}".into()), (409, r#"{"error": "処理中です"}"#.into()), (202, r#"{"id": "t"}"#.into())]);
        let c = ServiceConfig { url, update_key: " abcde-fghij ".into(), ..Default::default() };
        let (svc, dir) = service_with("restart", &c);
        assert_eq!(svc.restart_body(), Ok(()));
        let req = rx.recv().unwrap().to_lowercase();
        assert!(req.starts_with("post /api/service/restart") && req.contains("x-shorts-key: abcde-fghij") && req.contains("content-type: application/json"));
        assert_eq!(svc.restart_body(), Err("処理中です".into()));
        rx.recv().unwrap();
        let (code, body) = svc.body_call("POST", "/api/service/setup", Some(r#"{"item": "update"}"#.into())).unwrap();
        assert_eq!((code, body.as_str()), (202, r#"{"id": "t"}"#));
        assert!(rx.recv().unwrap().contains(r#"{"item": "update"}"#));
        assert!(svc.body_call("GET", "/media/x", None).is_err()); // 本体の API だけ
        svc.update_config(|c| {
            c.url = "http://mac-mini.local:8765".into();
            c.update_key = String::new();
        })
        .unwrap();
        assert!(svc.restart_body().unwrap_err().contains("合言葉")); // つなぐ前に知らせる
        let _ = std::fs::remove_dir_all(&dir);
    }


    #[test]
    fn notices_jobs_finished_while_away() {
        // 初めに見た本体の最後は a。あとで b・c が終わる
        // 見張るのは 127.0.0.1（同じ Mac の本体）だが、本体は通知を出さない設定
        let st = |last: &str| json!({"notify": {"done": false, "error": false}, "jobs": {"running": null, "queued": 0, "last": {"id": last, "finished": last, "status": "done"}}}).to_string();
        let jobs = json!([
            {"id": "c", "finished": "t3", "status": "error", "action": "cut", "video": "a.mp4", "error": "だめ"},
            {"id": "b", "finished": "t2", "status": "done", "action": "topics", "video": "a.mp4"},
            {"id": "a", "finished": "t1", "status": "done", "action": "cut", "video": "a.mp4"}
        ]).to_string();
        let (url, _rx) = fake_body(vec![(200, st("t1")), (200, st("t3")), (200, jobs), (200, st("t3"))]);
        let (svc, dir) = service_with("away", &ServiceConfig { url, ..Default::default() });
        let got = Arc::new(Mutex::new(Vec::new()));
        let g = Arc::clone(&got);
        svc.on_notice(move |t, _| g.lock().unwrap().push(t.to_string()));
        svc.spawn();
        assert!(wait(|| got.lock().unwrap().len() >= 2));
        assert_eq!(*got.lock().unwrap(), vec!["a のトピックができました", "a のカットが失敗しました"]);
        assert!(wait(|| svc.config().last_notified == "t3"));
        svc.shutdown();
        let _ = std::fs::remove_dir_all(&dir);
    }
}
