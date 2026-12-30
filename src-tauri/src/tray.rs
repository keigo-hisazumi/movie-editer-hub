//! メニューバーの文（本体の様子の行・処理中の行・アイコンの横の短い文）。状態から作るだけ（I/O をしない）

use serde_json::Value;

use crate::notify::job_label;
use crate::service::Status;

/// 本体の行（マシンの名前と、本体が外付けのドライブを待っているなどの理由）
pub fn body_line(s: &Status) -> String {
    match s.mode.as_str() {
        "connected" => {}
        "disconnected" => return "本体：つながりません".into(),
        _ => return "本体：見ています…".into(),
    }
    let api = s.api.as_ref();
    let host = api.and_then(|a| a.get("host")).and_then(Value::as_str).filter(|h| !h.is_empty());
    let head = match host {
        Some(h) => format!("本体：{h} につながっています"),
        None => "本体：つながっています".to_string(),
    };
    let storage = api.and_then(|a| a.get("storage"));
    let ok = storage.and_then(|v| v.get("ok")).and_then(Value::as_bool).unwrap_or(true);
    let missing: Vec<&str> = storage.and_then(|v| v.get("missing")).and_then(Value::as_array).map(|a| a.iter().filter_map(Value::as_str).collect()).unwrap_or_default();
    if !ok && !missing.is_empty() {
        format!("{head}（外付けのドライブ「{}」を待っています）", missing.join("・"))
    } else if !ok {
        format!("{head}（外付けのドライブを読めません）")
    } else {
        head
    }
}

/// 処理中の行
pub fn job_line(s: &Status) -> String {
    let jobs = s.api.as_ref().and_then(|a| a.get("jobs"));
    let running = jobs.and_then(|j| j.get("running")).filter(|r| !r.is_null());
    let queued = jobs.and_then(|j| j.get("queued")).and_then(Value::as_u64).unwrap_or(0);
    let more = if queued > 0 { format!("（ほかに {queued} 件）") } else { String::new() };
    match running {
        Some(r) => {
            let step = r.get("step").and_then(Value::as_str).filter(|x| !x.is_empty()).map(|x| format!(" {x}")).unwrap_or_default();
            format!("処理中：{}{step}{more}", job_label(r))
        }
        None if queued > 0 => format!("待っている依頼：{queued} 件"),
        None if s.mode == "connected" => "処理中の依頼はありません".into(),
        None => "処理中の依頼：—".into(),
    }
}

/// アイコンの横の短い文（何も無ければ None）。app_update は ME Hub 自身の新しい版があるか
pub fn title(s: &Status, app_update: bool) -> Option<String> {
    let api = s.api.as_ref();
    let upkeep = api.and_then(|a| a.get("upkeep"));
    let running = api.and_then(|a| a.get("jobs")).and_then(|j| j.get("running")).is_some_and(|r| !r.is_null());
    let t = if s.mode == "disconnected" {
        "未接続"
    } else if s.mode != "connected" {
        return None;
    } else if running {
        "処理中"
    } else if upkeep.and_then(|u| u.get("ok")).and_then(Value::as_bool) == Some(false) {
        "要準備"
    } else if upkeep.and_then(|u| u.get("update")).and_then(Value::as_bool) == Some(true) || app_update {
        "更新あり"
    } else {
        return None;
    };
    Some(t.into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn st(mode: &str, api: Value) -> Status {
        Status { mode: mode.into(), message: String::new(), api: Some(api).filter(|a| !a.is_null()) }
    }

    #[test]
    fn lines() {
        let off = st("off", Value::Null);
        assert_eq!((body_line(&off), job_line(&off), title(&off, false)), ("本体：見ています…".into(), "処理中の依頼：—".into(), None));
        let down = st("disconnected", Value::Null);
        assert_eq!((body_line(&down), title(&down, true)), ("本体：つながりません".into(), Some("未接続".into())));
        let busy = st(
            "connected",
            json!({"host": "mac-mini", "storage": {"ok": false, "missing": ["RAID1_4TB"]}, "jobs": {"running": {"action": "cut", "video": "x/20261017.mp4", "topics": [3], "step": "文字起こし"}, "queued": 1}}),
        );
        assert_eq!(body_line(&busy), "本体：mac-mini につながっています（外付けのドライブ「RAID1_4TB」を待っています）");
        assert_eq!(job_line(&busy), "処理中：20261017 のカット（3） 文字起こし（ほかに 1 件）");
        assert_eq!(title(&busy, false), Some("処理中".into()));
        let idle = st("connected", json!({"jobs": {"running": null, "queued": 0}, "upkeep": {"ok": true, "update": false}}));
        assert_eq!((job_line(&idle), title(&idle, false), title(&idle, true)), ("処理中の依頼はありません".into(), None, Some("更新あり".into())));
        assert_eq!(title(&st("connected", json!({"upkeep": {"ok": false}})), false), Some("要準備".into()));
    }
}
