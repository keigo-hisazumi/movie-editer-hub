/**
 * 「棚卸し」：学び（cut_learning.md・short_learning.md）の「学んだこと」が目安（本体の config の learning.tidy_kb、
 * 既定 40KB）を超えたら、本体の `/api/status` の `learning`（TidySummary）を見て上の知らせで促す（home.ts）。
 * ここでは、大きさ・棚卸しの案を作る依頼（action tidy）・案の変更点と差分・「反映」「見送る」・控え（古い事例）を出す
 * （本体の `/api/learning/*`。movie-editer の shorts/tidy.py）。反映するまで今のファイルは変わらない
 */
import type { JobItem, TidyDraft, TidyDraftFile, TidySummary } from 'movie-editer-schema';
import { learningRules, mdHtml } from '../screens/learning';
import { esc, localTime } from '../screens/format';
import { ApiError, type Api } from './api';

export interface TidyHost {
  api(): Api;
  warn(title: string, text: string): Promise<void> | void;
  ask(text: string, ok: string): Promise<boolean>;
}

const KIND: Record<string, string> = { cut: 'カット', short: 'ショート' };
const kb = (bytes: number) => `${Math.round(bytes / 1024)}KB`;
const size = (s: string) => new TextEncoder().encode(s).length;

/** 上の知らせの文（促さないなら null） */
export function tidyNotice(t: Partial<TidySummary> | undefined | null): string | null {
  if (!t) return null;
  if (t.draft) return '学びの棚卸しの案ができています。変更点を確かめて、反映するか見送るかを選んでください';
  if (!t.due) return null;
  const over = (t.files ?? []).filter((f) => f.over).map((f) => `${KIND[f.key] ?? f.key}の学び ${kb(f.rules_bytes)}`);
  return `学びが目安（${t.limit_kb ?? 40}KB）を超えました（${over.join('・')}）。棚卸しをおすすめします`;
}

/** 行ごとの差分（同じ・消した・足した）。行の数が多すぎるときは前後の同じ所を詰めてから比べる */
export type DiffLine = [' ' | '-' | '+', string];

export function lineDiff(a: string, b: string): DiffLine[] {
  const x = a.split('\n');
  const y = b.split('\n');
  let head = 0;
  while (head < x.length && head < y.length && x[head] === y[head]) head++;
  let tail = 0;
  while (tail < x.length - head && tail < y.length - head && x[x.length - 1 - tail] === y[y.length - 1 - tail]) tail++;
  const xs = x.slice(head, x.length - tail);
  const ys = y.slice(head, y.length - tail);
  const n = xs.length;
  const m = ys.length;
  const out: DiffLine[] = x.slice(0, head).map((l) => [' ', l]);
  if (n * m > 4_000_000) {
    // 大きすぎる：比べずに、消した行・足した行として並べる
    out.push(...xs.map((l): DiffLine => ['-', l]), ...ys.map((l): DiffLine => ['+', l]));
  } else {
    // 最長共通部分列（後ろから）
    const w = m + 1;
    const dp = new Uint32Array((n + 1) * w);
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        dp[i * w + j] = xs[i] === ys[j] ? dp[(i + 1) * w + j + 1] + 1 : Math.max(dp[(i + 1) * w + j], dp[i * w + j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < n || j < m) {
      if (i < n && j < m && xs[i] === ys[j]) {
        out.push([' ', xs[i++]]);
        j++;
      } else if (j < m && (i >= n || dp[i * w + j + 1] > dp[(i + 1) * w + j])) {
        out.push(['+', ys[j++]]);
      } else {
        out.push(['-', xs[i++]]);
      }
    }
  }
  out.push(...x.slice(x.length - tail).map((l): DiffLine => [' ', l]));
  return out;
}

/** 差分の HTML（変わった所の前後 context 行だけ。空行は出さない） */
export function diffHtml(lines: DiffLine[], context = 1): string {
  const keep = new Set<number>();
  lines.forEach(([k], i) => {
    if (k === ' ') return;
    for (let d = -context; d <= context; d++) keep.add(i + d);
  });
  const rows: string[] = [];
  let gap = false;
  lines.forEach(([k, l], i) => {
    if (!keep.has(i) || (k === ' ' && !l.trim())) {
      gap = gap || keep.size > 0;
      return;
    }
    if (gap) rows.push("<div class='d-gap muted small'>…</div>");
    gap = false;
    const cls = k === '+' ? 'd-add' : k === '-' ? 'd-del' : 'd-same';
    rows.push(`<div class=${cls}><span class=d-mark>${k === ' ' ? '' : k}</span>${esc(l) || '&nbsp;'}</div>`);
  });
  return rows.length ? `<div class=diff>${rows.join('')}</div>` : '<p class=muted>変わる所はありません</p>';
}

/** 事例（### ごと）の数 */
export function caseCount(text: string): number {
  return (text.match(/^###\s/gm) ?? []).length;
}

/** 大きさの表 */
export function sizesHtml(t: TidySummary): string {
  const rows = t.files.map(
    (f) =>
      `<tr><td>${esc(f.name)}</td><td class='t${f.over ? ' warn' : ''}'>${kb(f.rules_bytes)}</td><td class=t>${kb(f.total_bytes)}</td></tr>`,
  );
  return (
    `<table><thead><tr><th>ファイル</th><th>学んだこと（目安 ${esc(t.limit_kb)}KB）</th><th>ファイル全体</th></tr></thead>` +
    `<tbody>${rows.join('')}</tbody></table>` +
    "<p class='muted small'>「学んだこと」（「事例」より前）は、カット・ショートを作るたびに毎回読まれます。" +
    (t.last ? `前に反映したのは ${esc(localTime(t.last))}。` : '') +
    '</p>'
  );
}

/** 案の 1 つのファイル（大きさ・まとめ直した決め方・差分・控えへ移す事例） */
export function draftFileHtml(f: TidyDraftFile): string {
  const before = learningRules(f.current);
  const after = learningRules(f.draft);
  const moved = caseCount(f.archive);
  return (
    `<h3>${esc(KIND[f.key] ?? f.key)}（${esc(f.name)}）</h3>` +
    `<p>学んだこと ${kb(size(before))} → <strong>${kb(size(after))}</strong>、ファイル全体 ${kb(size(f.current))} → ${kb(size(f.draft))}` +
    (moved ? `、控えへ移す事例 ${moved} 件` : '') +
    '</p>' +
    `<details class=tidy-fold><summary>案の「学んだこと」を読む</summary><div class=md>${mdHtml(after)}</div></details>` +
    `<details class=tidy-fold><summary>今との差分（学んだこと）</summary>${diffHtml(lineDiff(before, after))}</details>` +
    (moved ? `<details class=tidy-fold><summary>控えへ移す事例（${moved} 件）</summary><div class=md>${mdHtml(f.archive)}</div></details>` : '')
  );
}

/** 案（変更点と、ファイルごと） */
export function draftHtml(d: TidyDraft): string {
  const stale = d.stale
    ? "<p class=err>案を作った後に学習があったので、この案は反映できません。「案を作り直す」を押してください。</p>"
    : '';
  return (
    `<p class='muted small'>案を作った時刻：${esc(localTime(d.made))}</p>${stale}` +
    `<div class='md tidy-summary'>${mdHtml(d.summary)}</div>` +
    d.files.map(draftFileHtml).join('')
  );
}

export class TidyView {
  readonly el: HTMLElement;
  private readonly body: HTMLElement;
  private readonly archive: HTMLDetailsElement;
  private busy = false;

  constructor(private readonly host: TidyHost) {
    this.el = document.createElement('section');
    this.el.className = 'tidy panel';
    this.el.hidden = true;
    this.el.innerHTML = `
      <div class="conn-head"><h2>学びの棚卸し</h2><span class="grow"></span><button type="button" class="reload">読み直す</button></div>
      <div class="body"></div>
      <details class="archive tidy-fold"><summary>控え（棚卸しで移した古い事例。カット・ショート作りには読ませない）</summary><div class="md"></div></details>`;
    this.body = this.el.querySelector('.body')!;
    this.archive = this.el.querySelector('.archive')!;
    this.el.querySelector('.reload')!.addEventListener('click', () => void this.load());
    this.archive.addEventListener('toggle', () => {
      if (this.archive.open) void this.loadArchive();
    });
    this.body.addEventListener('click', (e) => {
      const b = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-act]');
      if (b && !this.busy) void this.act(b.dataset.act!);
    });
  }

  /** 棚卸しの依頼が待ち・処理中か */
  private async pending(): Promise<JobItem | null> {
    try {
      return (await this.host.api().jobs()).find((j) => j.action === 'tidy' && (j.status === 'queued' || j.status === 'running')) ?? null;
    } catch {
      return null;
    }
  }

  async load(): Promise<void> {
    if (!this.body.innerHTML) this.body.innerHTML = '<p class=muted>読み込み中…</p>';
    let t: TidySummary;
    try {
      t = await this.host.api().tidy();
    } catch (e) {
      const old = e instanceof ApiError && e.status === 404;
      this.body.innerHTML = `<p class=err>${esc(
        old
          ? '本体が古いため棚卸しを出せません。「準備」で movie-editer を更新し、本体を起動し直してください。'
          : `棚卸しを読めません：${e instanceof Error ? e.message : String(e)}`,
      )}</p>`;
      return;
    }
    const job = await this.pending();
    let html = sizesHtml(t);
    if (job) {
      html +=
        `<p>${job.status === 'running' ? '棚卸しの案を作っています（Claude Code。数分かかります）…' : '棚卸しの案を作る依頼が待っています…'}</p>` +
        "<p class='muted small'>できたら知らせます。今のファイルは変わりません。</p>";
    } else if (t.draft) {
      try {
        const d = await this.host.api().tidyDraft();
        html +=
          draftHtml(d) +
          '<div class=tidy-acts>' +
          (d.stale
            ? "<button type=button class=primary data-act=request>案を作り直す</button>"
            : "<button type=button class=primary data-act=apply>反映する</button>") +
          "<button type=button data-act=dismiss>見送る</button></div>" +
          "<p class='muted small'>反映すると、前の版は出力フォルダの _棚卸し/前の版/ に残ります。見送ると、今より大きくなるまで促しません。</p>";
      } catch (e) {
        html += `<p class=err>${esc(`案を読めません：${e instanceof Error ? e.message : String(e)}`)}</p>`;
      }
    } else {
      html +=
        `<div class=tidy-acts><button type=button${t.due ? ' class=primary' : ''} data-act=request>棚卸しの案を作る</button></div>` +
        "<p class='muted small'>Claude Code が、似た学びをまとめて 1 項目を短くし、古い事例を控えへ移した案を作ります。" +
        'できた案を確かめてから反映します（それまで今のファイルは変わりません）。</p>';
    }
    this.body.innerHTML = html;
    if (this.archive.open) void this.loadArchive();
  }

  private async loadArchive(): Promise<void> {
    const el = this.archive.querySelector<HTMLElement>('.md')!;
    el.innerHTML = '<p class=muted>読み込み中…</p>';
    try {
      const a = await this.host.api().learningArchive();
      const parts = [
        ['カット', a.cut],
        ['ショート', a.short],
      ].filter(([, text]) => text.trim());
      el.innerHTML = parts.length
        ? parts.map(([k, text]) => `<h3>${k}（${caseCount(text)} 件）</h3>${mdHtml(text)}`).join('')
        : '<p class=muted>まだありません（棚卸しを反映すると、古い事例がここに移ります）。</p>';
    } catch (e) {
      el.innerHTML = `<p class=err>${esc(`控えを読めません：${e instanceof Error ? e.message : String(e)}`)}</p>`;
    }
  }

  /** ボタン（request：案を作る／apply：反映する／dismiss：見送る） */
  async act(act: string): Promise<void> {
    const api = this.host.api();
    this.busy = true;
    try {
      if (act === 'apply') {
        if (!(await this.host.ask('棚卸しの案を反映します。今の学びのファイルは案で置き換わり、前の版は本体の _棚卸し/前の版/ に残ります。', '反映する'))) return;
        await api.applyTidy();
      } else if (act === 'dismiss') {
        if (!(await this.host.ask('今回は棚卸しを見送ります（案があれば前の版へ移します）。今より大きくなったら、また促します。', '見送る'))) return;
        await api.dismissTidy();
      } else if (act === 'request') {
        await api.requestTidy();
      }
    } catch (e) {
      await this.host.warn(
        act === 'apply' ? '反映できませんでした' : act === 'dismiss' ? '見送れませんでした' : '依頼できませんでした',
        e instanceof Error ? e.message : String(e),
      );
    } finally {
      this.busy = false;
    }
    await this.load();
  }
}
