/**
 * 本体の様子（/api/status）を、画面とメニューバーに出す文にする。
 * メニューバーの文は Rust の側（src-tauri/src/tray.rs）で同じように作る
 */
import type { ServeStatus } from 'movie-editer-schema';

/** Rust（service.rs）から届く状態。api は本体の /api/status（前の本体には無い項目もある） */
export interface HubStatus {
  /** connected・disconnected（まだ見ていなければ off） */
  mode: string;
  message: string;
  api: Partial<ServeStatus> | null;
}

const ACTIONS: Record<string, string> = {
  topics: 'トピック',
  cut: 'カット',
  learn: '学習',
  short: 'ショート',
  scan: '一覧の更新',
  voice: '声の作り直し',
  tidy: '学びの棚卸し',
};

/** 依頼の短い名前（例「20261017 のカット（3・5）」） */
export function jobLabel(j: { video?: string; action?: string; topics?: number[] | null }): string {
  const v = (j.video ?? '').split('/').pop()?.replace(/\.[^.]+$/, '') ?? '';
  const what = ACTIONS[j.action ?? ''] ?? j.action ?? '';
  const t = j.topics?.length ? `（${j.topics.join('・')}）` : '';
  return v ? `${v} の${what}${t}` : `${what}${t}`;
}

/** 様子の行（そのまま textContent に入れる文） */
export function statusLines(s: HubStatus | null): string[] {
  if (!s || s.mode === 'off') return ['本体：まだ見ていません'];
  if (s.mode !== 'connected') return [`本体：つながりません（${s.message || '本体が動いているか確かめてください'}）`];
  const a = s.api ?? {};
  const lines = [a.host ? `本体：${a.host} につながっています` : '本体：つながっています'];
  const st = a.storage;
  if (st && !st.ok) lines.push(st.missing?.length ? `外付けのドライブ「${st.missing.join('・')}」を待っています` : '外付けのドライブを読めません');
  const run = a.jobs?.running;
  const queued = a.jobs?.queued ?? 0;
  if (run) lines.push(`処理中：${jobLabel(run)}${run.step ? ` ${run.step}` : ''}${queued ? `（ほかに ${queued} 件）` : ''}`);
  else if (queued) lines.push(`待っている依頼：${queued} 件`);
  else lines.push('処理中の依頼はありません');
  const u = a.upkeep;
  if (u?.setup) lines.push(`本体が準備（setup ${u.setup}）をしています`);
  else if (u?.ok === false) lines.push('本体の準備で足りないものがあります');
  else if (u?.update) lines.push('movie-editer などに更新があります');
  if (a.outdated) lines.push('本体は更新の後に起動し直していません');
  return lines;
}
