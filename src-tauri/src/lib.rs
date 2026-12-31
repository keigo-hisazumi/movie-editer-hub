//! ME Hub のアプリ側（Rust）。movie-editer の本体を Mac から管理する常駐アプリ。
//!
//! - メニューバーに常駐する（本体の様子・処理中の依頼・ME Hub を開く・ME Studio を開く・本体を起動し直す・更新・
//!   ログイン時に起動する・終了）。画面を閉じても終わらない（終わるのはメニューの「終了」）。初めて起動したら
//!   「ログイン時に起動する」をオンにし、ログイン時は画面を出さずに起動する（`--hidden`、tauri-plugin-autostart）
//! - 本体の見張りと通知（service.rs・notify.rs）：依頼の終わり・失敗、つながらない・またつながった
//! - 画面（src/）から頼まれること：設定（`service_config`・`set_service`・`set_update_key`）、様子（`service_status`、
//!   変わると `hub://status`）、ログイン時の起動（`autostart_enabled`・`set_autostart`）、ME Studio をリンクで開く
//!   （`open_studio`）、自分の更新（`app_update_check`・`app_update_install`・`app_version`）
//! - 一覧の画面のための本体への HTTP（`http_request`。本体は CORS のヘッダーを返さないので画面の fetch でなくここから）、
//!   準備・素材のフォルダのための合言葉付きの API（`body_call`）、https のリンクを開く（`open_external`）
//! - Premiere の拡張パネルをこの Mac に入れる・更新する（panel.rs。`panel_check`・`panel_install`）
//! - ME Hub は本体を動かさない（本体は Mac に単体で常駐している。後で Ubuntu のサーバーに移す）

mod appupdate;
mod notify;
mod panel;
mod service;
mod tray;

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

use serde::Serialize;
use serde_json::Value;
use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{TrayIcon, TrayIconBuilder};
use tauri::{AppHandle, Emitter, Manager, RunEvent, State, WindowEvent, Wry};
use tauri_plugin_autostart::{MacosLauncher, ManagerExt};
use tauri_plugin_notification::NotificationExt;

use service::{Service, ServiceView, Status};

pub const APP_NAME: &str = "ME Hub";
/// ME Studio のアプリの名前（`open -a` で開く）
const STUDIO_APP: &str = "ME Studio";
/// ME Studio を開くリンク（src/lib/link.ts と同じ）
const STUDIO_SCHEME: &str = "mestudio://";

type Svc = Arc<Service>;

/// HTTP のエラーの返事から、人に見せる文（serve の {"error": "..."}。無ければ HTTP の番号）
pub fn error_text(status: u16, body: &[u8]) -> String {
    serde_json::from_slice::<Value>(body)
        .ok()
        .and_then(|v| v.get("error").and_then(Value::as_str).map(str::to_string))
        .unwrap_or_else(|| format!("HTTP {status}"))
}

#[derive(Serialize)]
struct HttpResponse {
    status: u16,
    body: String,
}

/// 本体の API を呼ぶ（一覧の画面から）。つながらなければ Err（理由）。HTTP のエラー（404 など）は status で返す
#[tauri::command]
async fn http_request(url: String, method: String, body: Option<String>, timeout_ms: u64) -> Result<HttpResponse, String> {
    service::tls_init();
    let client = reqwest::Client::builder()
        .timeout(Duration::from_millis(timeout_ms.max(1)))
        .build()
        .map_err(|e| e.to_string())?;
    let method = reqwest::Method::from_bytes(method.as_bytes()).map_err(|e| e.to_string())?;
    let mut req = client.request(method, &url);
    if let Some(b) = body {
        req = req.header("Content-Type", "application/json").body(b);
    }
    let r = req.send().await.map_err(|e| e.to_string())?;
    let status = r.status().as_u16();
    let bytes = r.bytes().await.map_err(|e| e.to_string())?;
    Ok(HttpResponse { status, body: String::from_utf8_lossy(&bytes).into_owned() })
}

/// 本体の API（/api/service/... など）を合言葉付きで呼ぶ（準備・素材のフォルダ）。HTTP のエラーは status で返す
#[tauri::command]
async fn body_call(app: AppHandle, method: String, path: String, body: Option<String>) -> Result<HttpResponse, String> {
    let svc = Arc::clone(app.state::<Svc>().inner());
    let (status, body) = tauri::async_runtime::spawn_blocking(move || svc.body_call(&method, &path, body)).await.map_err(|e| e.to_string())??;
    Ok(HttpResponse { status, body })
}

/// 本体に起動し直してもらう（処理中・合言葉が違うなら、その理由）
#[tauri::command]
async fn restart_body(app: AppHandle) -> Result<(), String> {
    let svc = Arc::clone(app.state::<Svc>().inner());
    tauri::async_runtime::spawn_blocking(move || svc.restart_body()).await.map_err(|e| e.to_string())?
}

/// https のリンクを既定のブラウザで開く（準備の「やり方」のリンク）
#[tauri::command]
fn open_external(target: String) -> Result<(), String> {
    if !target.starts_with("https://") {
        return Err(format!("https のリンクだけ開けます：{target}"));
    }
    open_with(&[&target])
}

#[tauri::command]
fn service_config(svc: State<'_, Svc>) -> ServiceView {
    svc.config().into()
}

#[tauri::command]
fn service_status(svc: State<'_, Svc>) -> Status {
    svc.status()
}

/// つなぐ本体の URL を変える（空なら同じ Mac の本体）
#[tauri::command]
fn set_service(svc: State<'_, Svc>, url: String) -> Result<ServiceView, String> {
    let url = url.trim().trim_end_matches('/').to_string();
    let url = if service::is_loopback(&url) && url.ends_with(&format!(":{}", service::DEFAULT_PORT)) { String::new() } else { url };
    svc.update_config(|c| c.url = url).map(Into::into)
}

/// 本体を動かす API の合言葉を覚える（空なら忘れる）
#[tauri::command]
fn set_update_key(svc: State<'_, Svc>, key: String) -> Result<ServiceView, String> {
    svc.update_config(|c| c.update_key = key.trim().to_string()).map(Into::into)
}

#[tauri::command]
fn autostart_enabled(app: AppHandle) -> bool {
    app.autolaunch().is_enabled().unwrap_or(false)
}

/// ログイン時に起動するかを変え、変えた後の様子を返す
#[tauri::command]
fn set_autostart(app: AppHandle, on: bool) -> bool {
    let al = app.autolaunch();
    let _ = if on { al.enable() } else { al.disable() };
    let now = al.is_enabled().unwrap_or(false);
    if let Some(t) = app.try_state::<Tray>() {
        let _ = t.autostart.set_checked(now);
    }
    now
}

/// ME Studio をリンク（mestudio://open?...）で開く
#[tauri::command]
fn open_studio(link: String) -> Result<(), String> {
    if !link.starts_with(STUDIO_SCHEME) {
        return Err(format!("ME Studio のリンクではありません：{link}"));
    }
    open_with(&[&link])
}

fn open_with(args: &[&str]) -> Result<(), String> {
    if !cfg!(target_os = "macos") {
        return Err("Mac だけで開けます".into());
    }
    let out = std::process::Command::new("open").args(args).output().map_err(|e| e.to_string())?;
    if out.status.success() {
        Ok(())
    } else {
        Err(String::from_utf8_lossy(&out.stderr).trim().to_string())
    }
}

#[tauri::command]
async fn app_update_check(app: AppHandle) -> Result<Value, String> {
    let a = app.clone();
    let v = tauri::async_runtime::spawn_blocking(move || appupdate::check(&a)).await.map_err(|e| e.to_string())?;
    set_app_update(&app, v.get("status").and_then(Value::as_str) == Some("warn"));
    Ok(v)
}

#[tauri::command]
async fn app_update_install(app: AppHandle) -> Result<(), String> {
    appupdate::install(&app).await?;
    app.state::<Quitting>().0.store(true, Ordering::SeqCst);
    app.restart();
}

/// Premiere の拡張パネルが入っているか・新しい版があるか（「準備」の項目の形）
#[tauri::command]
async fn panel_check() -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(panel::check).await.map_err(|e| e.to_string())
}

/// Premiere の拡張パネルの最新版を入れる（入れた版）
#[tauri::command]
async fn panel_install() -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(panel::install).await.map_err(|e| e.to_string())?
}

#[tauri::command]
fn app_version(app: AppHandle) -> String {
    app.package_info().version.to_string()
}

/// ME Hub 自身の新しい版があるか
#[derive(Default)]
struct AppUpdateFlag(AtomicBool);

fn set_app_update(app: &AppHandle, on: bool) {
    app.state::<AppUpdateFlag>().0.store(on, Ordering::SeqCst);
    let s = app.state::<Svc>().status();
    update_tray(app, &s);
}

fn show_main(app: &AppHandle) {
    #[cfg(target_os = "macos")]
    let _ = app.set_activation_policy(tauri::ActivationPolicy::Regular);
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

fn hide_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.hide();
    }
    // 画面を閉じている間は Dock にアイコンを出さない（メニューバーだけ）
    #[cfg(target_os = "macos")]
    let _ = app.set_activation_policy(tauri::ActivationPolicy::Accessory);
}

/// メニューバーのメニューの項目（状態に合わせて文字を変える）
struct Tray {
    icon: TrayIcon<Wry>,
    body: MenuItem<Wry>,
    job: MenuItem<Wry>,
    update: MenuItem<Wry>,
    autostart: CheckMenuItem<Wry>,
}

fn update_tray(app: &AppHandle, s: &Status) {
    let Some(t) = app.try_state::<Tray>() else { return };
    let app_update = app.state::<AppUpdateFlag>().0.load(Ordering::SeqCst);
    let body = tray::body_line(s);
    let _ = t.body.set_text(&body);
    let _ = t.job.set_text(tray::job_line(s));
    let _ = t.update.set_text(if app_update { "ME Hub の新しい版があります…" } else { "ME Hub の更新を確かめる…" });
    let _ = t.icon.set_tooltip(Some(format!("{APP_NAME}\n{body}")));
    let _ = t.icon.set_title(tray::title(s, app_update));
}

fn notify(app: &AppHandle, title: &str, body: &str) {
    let _ = app.notification().builder().title(title).body(body).show();
}

fn build_tray(app: &AppHandle) -> tauri::Result<Tray> {
    let body = MenuItem::with_id(app, "st-body", "本体：見ています…", false, None::<&str>)?;
    let job = MenuItem::with_id(app, "st-job", "処理中の依頼：—", false, None::<&str>)?;
    let open = MenuItem::with_id(app, "open", "ME Hub を開く", true, None::<&str>)?;
    let studio = MenuItem::with_id(app, "studio", "ME Studio を開く", true, None::<&str>)?;
    let restart = MenuItem::with_id(app, "restart", "本体を起動し直す", true, None::<&str>)?;
    let update = MenuItem::with_id(app, "update", "ME Hub の更新を確かめる…", true, None::<&str>)?;
    let on_login = app.autolaunch().is_enabled().unwrap_or(false);
    let autostart = CheckMenuItem::with_id(app, "autostart", "ログイン時に起動する", true, on_login, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "ME Hub を終了", true, None::<&str>)?;
    let sep = || PredefinedMenuItem::separator(app);
    let menu = Menu::with_items(app, &[&body, &job, &sep()?, &open, &studio, &restart, &update, &sep()?, &autostart, &sep()?, &quit])?;
    let mut b = TrayIconBuilder::with_id("main").menu(&menu).tooltip(APP_NAME).show_menu_on_left_click(true);
    if let Some(icon) = app.default_window_icon() {
        b = b.icon(icon.clone());
    }
    let icon = b
        .on_menu_event(|app, e| match e.id.as_ref() {
            "open" | "update" => show_main(app),
            "studio" => {
                if let Err(e) = open_with(&["-a", STUDIO_APP]) {
                    notify(app, "ME Studio を開けません", &e);
                }
            }
            "restart" => {
                let app = app.clone();
                std::thread::spawn(move || match app.state::<Svc>().restart_body() {
                    Ok(()) => notify(&app, "本体を起動し直しています", "つながったら様子が戻ります"),
                    Err(e) => notify(&app, "本体を起動し直せませんでした", &e),
                });
            }
            "autostart" => {
                let on = !app.autolaunch().is_enabled().unwrap_or(false);
                set_autostart(app.clone(), on);
            }
            "quit" => {
                app.state::<Quitting>().0.store(true, Ordering::SeqCst);
                app.state::<Svc>().shutdown();
                app.exit(0);
            }
            _ => {}
        })
        .build(app)?;
    Ok(Tray { icon, body, job, update, autostart })
}

/// メニューの「終了」を押した（⌘Q・画面を閉じるでは終わらない）
struct Quitting(AtomicBool);

pub fn run() {
    service::tls_init();
    let hidden = std::env::args().any(|a| a == "--hidden");
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_autostart::init(MacosLauncher::LaunchAgent, Some(vec!["--hidden"])))
        .manage(appupdate::AppUpdate::default())
        .manage(AppUpdateFlag::default())
        .manage(Quitting(AtomicBool::new(false)))
        .setup(move |app| {
            let h = app.handle().clone();
            let cfg_path = h.path().app_config_dir().unwrap_or_else(|_| std::env::temp_dir()).join("service.json");
            let svc = Service::new(cfg_path);
            app.manage(Arc::clone(&svc));
            // 初めて起動したら「ログイン時に起動する」をオンにする（Mac だけ。あとはメニューと画面で切り替える）
            if cfg!(target_os = "macos") && !svc.config().autostart_initialized {
                let _ = h.autolaunch().enable();
                let _ = svc.update_config(|c| c.autostart_initialized = true);
            } else if h.autolaunch().is_enabled().unwrap_or(false) {
                let _ = h.autolaunch().enable(); // アプリの場所を移しても、次のログインから新しい場所で起動する
            }
            match build_tray(&h) {
                Ok(t) => {
                    app.manage(t);
                }
                Err(e) => eprintln!("メニューバーに出せません：{e}"),
            }
            let h2 = h.clone();
            svc.on_status(move |s| {
                update_tray(&h2, s);
                let _ = h2.emit_to("main", "hub://status", s);
            });
            let h3 = h.clone();
            svc.on_notice(move |title, body| notify(&h3, title, body));
            svc.spawn();
            if hidden {
                hide_main(&h);
            } else {
                show_main(&h);
            }
            // 起動の少し後と 1 日 1 回、ME Hub 自身の更新を確かめる（入れるのは画面の「更新する」を押したときだけ）
            let h4 = h.clone();
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_secs(60));
                loop {
                    let v = appupdate::check(&h4);
                    set_app_update(&h4, v.get("status").and_then(Value::as_str) == Some("warn"));
                    std::thread::sleep(Duration::from_secs(24 * 3600));
                }
            });
            Ok(())
        })
        .on_window_event(|w, e| {
            // 閉じるボタン：画面を隠すだけ（メニューバーに残って見張り続ける）
            if let WindowEvent::CloseRequested { api, .. } = e {
                api.prevent_close();
                hide_main(w.app_handle());
            }
        })
        .invoke_handler(tauri::generate_handler![
            service_config,
            service_status,
            set_service,
            set_update_key,
            autostart_enabled,
            set_autostart,
            open_studio,
            http_request,
            body_call,
            restart_body,
            open_external,
            app_update_check,
            app_update_install,
            app_version,
            panel_check,
            panel_install
        ])
        .build(tauri::generate_context!())
        .expect("アプリを起動できません");
    app.run(|app, event| {
        // ⌘Q：画面を隠すだけ（終わるのはメニューの「終了」）
        if let RunEvent::ExitRequested { api, .. } = event {
            if !app.state::<Quitting>().0.load(Ordering::SeqCst) {
                api.prevent_exit();
                hide_main(app);
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::error_text;

    #[test]
    fn error_text_reads_serve_error() {
        assert_eq!(error_text(404, "{\"error\": \"ありません\"}".as_bytes()), "ありません");
        assert_eq!(error_text(500, b"oops"), "HTTP 500");
    }
}
