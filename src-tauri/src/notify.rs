//! 通知を出すかどうかの決め方（I/O をしない。service.rs が本体から読んだものを渡す）。
//!
//! - 依頼の終わり・失敗：本体の `/api/status` の `jobs.last`（最後に終わった依頼）の終わった時刻が、最後に知らせた時刻より
//!   新しければ、`GET /api/jobs` の一覧からそれより後に終わったものをすべて拾う。Mac が寝ていた間に 2 件以上終わっても
//!   落とさない。3 件以上なら 1 つの通知にまとめる。最後に知らせた時刻は設定に残す（起動し直しても同じものを知らせない）。
//!   初めて見たとき（最後に知らせた時刻が無い）は、前に終わったものなので知らせない
//! - 同じ Mac の本体が自分で通知を出す（`/api/status` の `notify`）依頼は出さない（二重にしない）
//! - 学びの棚卸し：本体の `/api/status` の `learning.due`（学びが目安を超えた）が立ったら 1 回だけ知らせる
//!   （ME Hub を起動して初めて見たときも。倒れて（反映・見送る）からまた立てば、また知らせる）
//! - 本体につながらない：つながらない状態が `DOWN_AFTER` 続いたら 1 回だけ知らせ、またつながったら知らせる。
//!   Mac が寝ていた（前に見てから `SLEEP_GAP` 以上たった）ときは数え直す（起きた直後の、ネットがまだ戻らない間に知らせない）

use std::time::{Duration, SystemTime};

use serde_json::Value;

/// つながらないと知らせるまでの時間
pub const DOWN_AFTER: Duration = Duration::from_secs(180);
/// 前に見てからこれ以上たっていれば、Mac が寝ていたとみなす
pub const SLEEP_GAP: Duration = Duration::from_secs(30);
/// これより多く終わっていたら 1 つの通知にまとめる
pub const SUMMARY_FROM: usize = 3;

/// (題, 本文)
pub type Message = (String, String);

/// 依頼の終わった時刻（無ければ空）
pub fn finished(job: &Value) -> &str {
    job.get("finished").and_then(Value::as_str).unwrap_or("")
}

/// `/api/status` の最後に終わった依頼の時刻（無ければ空）
pub fn last_finished(api: &Value) -> &str {
    api.get("jobs").and_then(|j| j.get("last")).map(finished).unwrap_or("")
}

/// 時刻の比べ方：本体はいつも UTC の ISO 8601（`datetime.now(timezone.utc).isoformat()`）で書くので、文字の並びで比べてよい
fn later(a: &str, b: &str) -> bool {
    a > b
}

/// serve（movie-editer の shorts/notify.py）がこの依頼の通知を自分で出すか（`/api/status` の `notify`）
pub fn serve_notifies(api: &Value, job: &Value) -> bool {
    let key = if job.get("status").and_then(Value::as_str) == Some("error") { "error" } else { "done" };
    api.get("notify").and_then(|n| n.get(key)).and_then(Value::as_bool).unwrap_or(false)
}

/// 依頼の短い名前（例「20261017 のカット（3・5）」）
pub fn job_label(job: &Value) -> String {
    let name = job.get("video").and_then(Value::as_str).unwrap_or("");
    let name = std::path::Path::new(name).file_stem().and_then(|s| s.to_str()).unwrap_or(name);
    let what = match job.get("action").and_then(Value::as_str).unwrap_or("") {
        "topics" => "トピック".to_string(),
        "cut" => "カット".to_string(),
        "learn" => "学習".to_string(),
        "short" => "ショート".to_string(),
        "scan" => "一覧の更新".to_string(),
        "voice" => "声の作り直し".to_string(),
        "tidy" => "学びの棚卸しの案".to_string(),
        a => a.to_string(),
    };
    let topics = job
        .get("topics")
        .and_then(Value::as_array)
        .map(|t| t.iter().filter_map(Value::as_i64).map(|n| n.to_string()).collect::<Vec<_>>().join("・"))
        .filter(|s| !s.is_empty())
        .map(|s| format!("（{s}）"))
        .unwrap_or_default();
    if name.is_empty() {
        return format!("{what}{topics}");
    }
    format!("{name} の{what}{topics}")
}

fn failed(job: &Value) -> bool {
    job.get("status").and_then(Value::as_str) == Some("error")
}

/// 依頼 1 件の通知
pub fn job_message(job: &Value) -> Message {
    let label = job_label(job);
    if failed(job) {
        let err = job.get("error").and_then(Value::as_str).unwrap_or("").lines().next().unwrap_or("").to_string();
        (format!("{label}が失敗しました"), err)
    } else {
        (format!("{label}ができました"), String::new())
    }
}

/// 知らせる依頼の通知（SUMMARY_FROM 件以上なら 1 つにまとめる）。jobs は古い順
pub fn messages(jobs: &[Value]) -> Vec<Message> {
    if jobs.len() < SUMMARY_FROM {
        return jobs.iter().map(job_message).collect();
    }
    let errors = jobs.iter().filter(|j| failed(j)).count();
    let title = if errors > 0 { format!("{} 件の依頼が終わりました（失敗 {errors}）", jobs.len()) } else { format!("{} 件の依頼が終わりました", jobs.len()) };
    let body = jobs.iter().map(|j| format!("{}{}", if failed(j) { "✗ " } else { "✓ " }, job_label(j))).collect::<Vec<_>>().join("\n");
    vec![(title, body)]
}

/// 通知を出すかの状態
#[derive(Debug, Default)]
pub struct Notifier {
    /// 最後に知らせた（か、初めに見た）依頼の終わった時刻。空ならまだ見ていない
    pub seen: String,
    /// つながらなくなった時刻
    down_since: Option<SystemTime>,
    /// つながらないと知らせた
    alerted: bool,
    /// 前に見た時刻
    last_tick: Option<SystemTime>,
    /// 学びの棚卸しを促すと知らせた（learning.due が立っている間）
    tidy_due: bool,
}

impl Notifier {
    pub fn new(seen: String) -> Self {
        Self { seen, ..Default::default() }
    }

    /// 見るたびに呼ぶ（つながったか）。知らせることがあればそれ
    pub fn connection(&mut self, now: SystemTime, connected: bool, target: &str) -> Option<Message> {
        let slept = self.last_tick.and_then(|t| now.duration_since(t).ok()).is_some_and(|d| d >= SLEEP_GAP);
        self.last_tick = Some(now);
        if connected {
            self.down_since = None;
            if std::mem::take(&mut self.alerted) {
                return Some(("本体につながりました".into(), target.into()));
            }
            return None;
        }
        if slept || self.down_since.is_none() {
            self.down_since = Some(now); // 寝ていた間は数えない
            return None;
        }
        let down = self.down_since.and_then(|t| now.duration_since(t).ok()).unwrap_or_default();
        if !self.alerted && down >= DOWN_AFTER {
            self.alerted = true;
            return Some(("本体につながりません".into(), format!("{target}（本体の Mac が起きているか、本体が動いているかを確かめてください）")));
        }
        None
    }

    /// `/api/status` の学びの棚卸し（learning）を見て、促す通知（due が立ったときだけ）
    pub fn learning(&mut self, api: &Value) -> Option<Message> {
        let l = api.get("learning")?;
        let due = l.get("due").and_then(Value::as_bool).unwrap_or(false);
        let was = std::mem::replace(&mut self.tidy_due, due);
        if !due || was {
            return None;
        }
        let limit = l.get("limit_kb").and_then(Value::as_f64).unwrap_or(40.0);
        let over: Vec<String> = l
            .get("files")
            .and_then(Value::as_array)
            .map(|fs| {
                fs.iter()
                    .filter(|f| f.get("over").and_then(Value::as_bool).unwrap_or(false))
                    .map(|f| {
                        let kind = match f.get("key").and_then(Value::as_str) {
                            Some("cut") => "カット",
                            Some("short") => "ショート",
                            _ => "",
                        };
                        let kb = f.get("rules_bytes").and_then(Value::as_f64).unwrap_or(0.0) / 1024.0;
                        format!("{kind}の学び {kb:.0}KB")
                    })
                    .collect()
            })
            .unwrap_or_default();
        Some((
            "学びの棚卸しをおすすめします".into(),
            format!("{}（目安 {limit}KB）。ME Hub の「棚卸し」で案を作れます", over.join("・")),
        ))
    }

    /// `/api/status` を見て、依頼の一覧を読む必要があるか（最後に知らせたものより後に終わった依頼がある）。
    /// 初めて見たときは、いまの最後を覚えるだけ（false）。seen が変わったら true を返す側で保存する
    pub fn needs_jobs(&mut self, api: &Value) -> bool {
        let last = last_finished(api);
        if self.seen.is_empty() {
            self.seen = if last.is_empty() { "-".into() } else { last.to_string() }; // "-" は「見たが無かった」
            return false;
        }
        !last.is_empty() && later(last, &self.seen)
    }

    /// 依頼の一覧（新しい順）から、最後に知らせたものより後に終わった依頼の通知を作り、seen を進める
    pub fn take(&mut self, jobs: &[Value], api: &Value, body_here: bool) -> Vec<Message> {
        let since = if self.seen == "-" { "" } else { self.seen.as_str() };
        let mut new: Vec<Value> = jobs
            .iter()
            .filter(|j| matches!(j.get("status").and_then(Value::as_str), Some("done" | "error")))
            .filter(|j| !finished(j).is_empty() && later(finished(j), since))
            .cloned()
            .collect();
        new.sort_by(|a, b| finished(a).cmp(finished(b)));
        if let Some(last) = new.last() {
            self.seen = finished(last).to_string();
        } else {
            let last = last_finished(api);
            if !last.is_empty() && later(last, &self.seen) {
                self.seen = last.to_string(); // 一覧に無かった（取り消し中など）：同じものを何度も読まない
            }
        }
        let show: Vec<Value> = new.into_iter().filter(|j| !(body_here && serve_notifies(api, j))).collect();
        messages(&show)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn job(id: &str, t: &str, status: &str) -> Value {
        json!({"id": id, "finished": t, "status": status, "action": "cut", "video": "m/20261017.mp4", "topics": [3], "error": "失敗した\n詳しく"})
    }

    fn api(last: &str) -> Value {
        json!({"notify": {"done": false, "error": false}, "jobs": {"last": {"finished": last}}})
    }

    #[test]
    fn tidy_due_notifies_once() {
        let mut n = Notifier::new(String::new());
        let due = |d: bool| json!({"learning": {"due": d, "draft": false, "limit_kb": 40, "last": null,
            "files": [{"key": "cut", "name": "cut_learning.md", "rules_bytes": 122880, "total_bytes": 263750, "over": true}]}});
        let m = n.learning(&due(true)).expect("立ったら知らせる");
        assert_eq!(m.0, "学びの棚卸しをおすすめします");
        assert!(m.1.starts_with("カットの学び 120KB（目安 40KB）"), "{}", m.1);
        assert!(n.learning(&due(true)).is_none(), "立っている間は 1 回だけ");
        assert!(n.learning(&due(false)).is_none());
        assert!(n.learning(&due(true)).is_some(), "倒れてからまた立てば知らせる");
        assert!(n.learning(&json!({})).is_none(), "前の本体（learning が無い）");
        assert_eq!(job_label(&json!({"action": "tidy", "video": ""})), "学びの棚卸しの案");
    }

    #[test]
    fn first_look_does_not_notify() {
        let mut n = Notifier::default();
        assert!(!n.needs_jobs(&api("2026-12-30T10:00:00+00:00")));
        assert_eq!(n.seen, "2026-12-30T10:00:00+00:00");
        assert!(!n.needs_jobs(&api("2026-12-30T10:00:00+00:00")));
        // 本体にまだ終わった依頼が無い
        let mut e = Notifier::default();
        assert!(!e.needs_jobs(&json!({"jobs": {"last": null}})));
        assert!(e.needs_jobs(&api("2026-12-30T10:00:00+00:00")));
    }

    #[test]
    fn catches_up_after_sleep() {
        let mut n = Notifier::new("2026-12-30T10:00:00+00:00".into());
        let a = api("2026-12-30T12:00:00+00:00");
        assert!(n.needs_jobs(&a));
        // 寝ている間に 2 件終わった（一覧は新しい順）
        let jobs = vec![job("c", "2026-12-30T12:00:00+00:00", "error"), job("b", "2026-12-30T11:00:00+00:00", "done"), job("a", "2026-12-30T10:00:00+00:00", "done"), json!({"id": "q", "status": "queued"})];
        let m = n.take(&jobs, &a, false);
        assert_eq!(m, vec![("20261017 のカット（3）ができました".to_string(), String::new()), ("20261017 のカット（3）が失敗しました".to_string(), "失敗した".to_string())]);
        assert_eq!(n.seen, "2026-12-30T12:00:00+00:00");
        assert!(!n.needs_jobs(&a));
        assert!(n.take(&jobs, &a, false).is_empty());
    }

    #[test]
    fn many_become_one() {
        let mut n = Notifier::new("2026-12-30T09:00:00+00:00".into());
        let jobs: Vec<Value> = (0..4).map(|i| job(&i.to_string(), &format!("2026-12-30T1{i}:00:00+00:00"), if i == 2 { "error" } else { "done" })).collect();
        let m = n.take(&jobs, &api("2026-12-30T13:00:00+00:00"), false);
        assert_eq!(m.len(), 1);
        assert_eq!(m[0].0, "4 件の依頼が終わりました（失敗 1）");
        assert_eq!(m[0].1.lines().count(), 4);
        assert!(m[0].1.contains("✗ 20261017 のカット（3）"));
    }

    #[test]
    fn body_on_this_mac_notifies_itself() {
        let mut n = Notifier::new("2026-12-30T09:00:00+00:00".into());
        let a = json!({"notify": {"done": true, "error": false}, "jobs": {"last": {"finished": "2026-12-30T11:00:00+00:00"}}});
        let jobs = vec![job("b", "2026-12-30T11:00:00+00:00", "error"), job("a", "2026-12-30T10:00:00+00:00", "done")];
        let m = n.take(&jobs, &a, true);
        assert_eq!(m.len(), 1); // 終わったものは本体が出す。失敗は本体が出さないのでこちらで
        assert!(m[0].0.ends_with("失敗しました"));
        // ほかの機械の本体なら、本体の通知はこの Mac に出ないのですべて出す
        let mut o = Notifier::new("2026-12-30T09:00:00+00:00".into());
        assert_eq!(o.take(&jobs, &a, false).len(), 2);
    }

    #[test]
    fn missing_from_list_moves_on() {
        let mut n = Notifier::new("2026-12-30T09:00:00+00:00".into());
        let a = api("2026-12-30T11:00:00+00:00");
        assert!(n.take(&[], &a, false).is_empty());
        assert!(!n.needs_jobs(&a));
    }

    #[test]
    fn down_is_told_once_and_not_while_asleep() {
        let t0 = SystemTime::UNIX_EPOCH + Duration::from_secs(1_000_000);
        let at = |s: u64| t0 + Duration::from_secs(s);
        let mut n = Notifier::default();
        assert!(n.connection(at(0), true, "u").is_none());
        assert!(n.connection(at(2), false, "u").is_none());
        let mut told = Vec::new();
        for s in (4..=200).step_by(2) {
            if let Some(m) = n.connection(at(s), false, "u") {
                told.push((s, m.0));
            }
        }
        assert_eq!(told, vec![(182, "本体につながりません".to_string())]);
        assert_eq!(n.connection(at(202), true, "u").unwrap().0, "本体につながりました");
        assert!(n.connection(at(204), true, "u").is_none());
        // 寝ていた：起きた直後につながらなくても、そこから数え直す
        let mut s = Notifier::default();
        assert!(s.connection(at(0), false, "u").is_none());
        assert!(s.connection(at(170), false, "u").is_none());
        assert!(s.connection(at(5000), false, "u").is_none()); // 寝ていた（4830 秒あいた）
        assert!(s.connection(at(5100), false, "u").is_none()); // 寝ていたので 100 秒しか数えない…が 100 秒もあいたのでまた数え直す
        let mut m = None;
        for t in (5102..=5300).step_by(2) {
            m = m.or(s.connection(at(t), false, "u"));
        }
        assert!(m.is_some());
    }
}
