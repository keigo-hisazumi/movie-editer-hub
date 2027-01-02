// 一覧ページの「元動画」（video_dir の動画）と「依頼」の HTML。依頼は movie-editer の watch（Mac）が処理する
import { esc, localTime } from './format';
import { videoUrl } from './render';
import { activeByTopic, learnedFresh, type Caps } from './stages';
import type { RequestDoc, SourceItem, SourcesDoc, TopicCut, VideoData } from './types';

/** 処理待ち・処理中の依頼か */
export function isActive(r: RequestDoc): boolean {
  return r.status === 'queued' || r.status === 'running';
}

/** 処理待ち・処理中の依頼（scan 以外）を動画ごとに（同じ動画にもう一度頼ませない） */
export function activeRequests(requests: RequestDoc[]): Map<string, RequestDoc> {
  const m = new Map<string, RequestDoc>();
  for (const r of requests) {
    if (r.action !== 'scan' && isActive(r) && !m.has(r.video)) m.set(r.video, r);
  }
  return m;
}

/** 依頼の内容（一覧の「内容」） */
export function requestLabel(r: RequestDoc): string {
  const topics = r.topics?.length ? `（トピック ${r.topics.join('・')}）` : '';
  switch (r.action) {
    case 'scan':
      return '一覧の更新';
    case 'topics':
      return `トピック：${r.video}`;
    case 'cut':
      return `カット${topics}：${r.video}`;
    case 'learn':
      return `学習${topics}：${r.video}`;
    case 'short':
      return `ショート${topics}：${r.video}`;
    case 'voice':
      return `声の作り直し：${r.video}`;
    case 'delete':
      return `削除${topics}：${r.video}`;
    case 'recut':
      return `カットの作り直し${topics}：${r.video}`;
    default: // 廃止した依頼（前の candidates など）
      return `${r.action}：${r.video}`;
  }
}

/** 元動画の一覧を読む。読めなければ空 */
export function parseSources(d: SourcesDoc | null): SourceItem[] {
  if (!d) return [];
  try {
    const items = JSON.parse(d.data) as SourceItem[];
    return Array.isArray(items) ? items : [];
  } catch {
    return [];
  }
}

export function statusChip(r: RequestDoc): string {
  if (r.status === 'queued') return "<span class=chip>待機中</span>";
  if (r.status === 'running') return `<span class='chip ok'>処理中${r.step ? `：${esc(r.step)}` : ''}</span>`;
  if (r.status === 'done') return "<span class='chip ok'>完了</span>";
  return "<span class='chip warn'>エラー</span>";
}

/** 動画一覧の札（選ぶ＝アクセントの枠、編集＝アクセントの下地、ほかは灰色） */
export type Stage = 'todo' | 'busy' | 'pick' | 'edit' | 'done';
const STAGE_LABEL: Record<Stage, string> = { todo: '未作成', busy: '処理中', pick: '選ぶ', edit: '編集', done: '完了' };

/** 依頼が無いとしたときの段階（未作成・選ぶ・編集・完了） */
export function baseStage(s: SourceItem): Exclude<Stage, 'busy'> {
  if (!((s.topics ?? 0) > 0)) return 'todo';
  const cuts = s.cuts ?? 0;
  if (!cuts) return 'pick';
  return (s.learned ?? 0) >= cuts ? 'done' : 'edit';
}

/** 札の段階（処理待ち・処理中の依頼があれば「処理中」） */
export function stageOf(s: SourceItem, active: RequestDoc | undefined): Stage {
  return active ? 'busy' : baseStage(s);
}

/** 一覧を見る（トピックの一覧）に要るもの */
export interface TopicListCtx {
  /** 動画名 → 出力（VideoDoc の data）。無い動画は一覧を出せない */
  data: Map<string, VideoData>;
  /** 一覧を開いている動画（動画名） */
  expanded: Set<string>;
  /** 処理待ち・処理中の依頼（トピックごとに見る） */
  requests: RequestDoc[];
  caps?: Caps;
}

/** 一覧の行の状態（学習済み・Premiere 作成済み・カット済み（版 X）） */
export function topicState(tc: TopicCut): 'learned' | 'premiere' | 'cut' {
  if (learnedFresh(tc)) return 'learned';
  return tc.memo ? 'premiere' : 'cut';
}

/** 「一覧を見る」で開くトピックの一覧。カットのあるトピックをいつもトピック番号順に */
export function topicList(s: SourceItem, v: VideoData, requests: RequestDoc[], caps?: Caps): string {
  const titles = new Map((v.topics ?? []).map((t) => [t.id, t.title]));
  const mine = requests.filter((r) => r.video === s.rel || r.video === s.name);
  const busy = activeByTopic(mine);
  const all = mine.some((r) => isActive(r) && r.action === 'topics');
  const items = (v.topic_cuts ?? []).filter((tc) => tc.cut).sort((a, b) => a.topic - b.topic);
  const left = items.filter((tc) => topicState(tc) !== 'learned').length;
  const attrs = (t: number) => `data-name="${esc(s.name)}" data-video="${esc(s.rel)}"`.concat(` data-topic=${t}`);
  const row = (tc: TopicCut) => {
    const st = topicState(tc);
    const title = `<span class=tl-t>${tc.topic}　${esc(titles.get(tc.topic) ?? tc.name)}</span>`;
    if (st === 'learned') return `<div class='tl-row dn'>${title}<span class=tl-s>学習済み</span></div>`;
    const r = busy.get(tc.topic);
    const label = st === 'premiere' ? 'Premiere 作成済み' : `カット済み${typeof tc.revision === 'number' ? `（版 ${tc.revision}）` : ''}`;
    if (r || all) return `<div class=tl-row>${title}<span class=tl-s>${esc(label)}</span>${statusChip(r ?? mine.find(isActive)!)}</div>`;
    const open = caps?.open ? `<button class='small tl-open' data-open=${tc.topic} ${attrs(tc.topic)}>開く</button>` : '';
    // カット済みは「作り直す」（今のカットをゴミ箱に移してから /cut。依頼 recut）と「削除」
    const second =
      st === 'premiere'
        ? `<button class=small data-stage=learn ${attrs(tc.topic)} ${tc.adjusted ? '' : 'disabled title="Premiere で保存したプロジェクトがまだありません"'}>学習</button>`
        : `<button class=small data-recut=${tc.topic} ${attrs(tc.topic)}>作り直す</button>` +
          (caps?.remove ? `<button class='small danger' data-delete=${tc.topic} ${attrs(tc.topic)}>削除</button>` : '');
    return `<div class=tl-row>${title}<span class=tl-s>${esc(label)}</span>${open}${second}</div>`;
  };
  return (
    `<div class=tlist><div class=tl-h>トピック（残り ${left} 本）</div>` +
    (items.length ? items.map(row).join('') : "<div class='tl-row muted'>カットはまだありません</div>") +
    '</div>'
  );
}

function sourceRow(s: SourceItem, active: RequestDoc | undefined, base: string, hasOutput: boolean, list?: TopicListCtx): string {
  const stage = stageOf(s, active);
  const under = baseStage(s);
  const cuts = s.cuts ?? 0;
  const sub =
    stage === 'busy'
      ? active?.status === 'queued'
        ? '待機中'
        : (active?.step ?? '')
      : stage === 'pick'
        ? `トピック ${s.topics}`
        : '';
  const count = under === 'edit' || under === 'done' ? `<span class=sub><b>${s.learned ?? 0}/${cuts}</b> 編集済み</span>` : '';
  // 人の番：「選ぶ」はアクセントの枠、「編集」はアクセントの下地（見分けやすくする）。ほかは灰色
  const badge = `<span class="stage${stage === 'pick' ? ' on' : stage === 'edit' ? ' fill' : ''}">${STAGE_LABEL[stage]}</span>${
    sub ? `<span class=sub>${esc(sub)}</span>` : ''
  }${count}`;
  const v = list?.data.get(s.name);
  const topicBusy = active && active.action !== 'topics' && active.action !== 'voice';
  let action = '';
  let more = '';
  if (stage === 'todo') {
    action = `<button class='primary small' data-request=topics data-video="${esc(s.rel)}" data-redo="">トピックを作る</button>`;
  } else if (stage === 'pick' && hasOutput) {
    action = `<a class='button outline small' href="${esc(videoUrl(base, s.name))}#topics">トピックを選ぶ</a>`;
  } else if ((stage === 'edit' || (topicBusy && under === 'edit')) && v) {
    const on = list!.expanded.has(s.name);
    action =
      `<button class='${on ? '' : 'primary '}small' data-list="${esc(s.name)}" aria-expanded=${on}>一覧を見る ${on ? '▴' : '▾'}</button>`;
    // 一覧は次の行に全部の列をまたいで出す（開いても列の幅が変わらないように）
    if (on) more = `<tr class=tl-tr><td colspan=3>${topicList(s, v, list!.requests, list!.caps)}</td></tr>`;
  }
  const name = hasOutput ? `<a href="${esc(videoUrl(base, s.name))}">${esc(s.name)}</a>` : esc(s.name);
  return `<tr class='src${action ? ' has-act' : ''}${more ? ' open' : ''}'><td class=wide>${name}</td><td>${badge}</td><td class=act>${action}</td></tr>${more}`;
}

/** フォルダの見出しの数（処理中は依頼が無いときの段階に数える） */
export function folderSummary(list: SourceItem[]): string {
  const c: Record<string, number> = {};
  for (const s of list) {
    const k = baseStage(s);
    c[k] = (c[k] ?? 0) + 1;
  }
  const parts = [`${list.length} 本`];
  if (c.todo) parts.push(`未作成 ${c.todo}`);
  if (c.pick) parts.push(`<b>選ぶ ${c.pick}</b>`);
  if (c.edit) parts.push(`<b>編集 ${c.edit}</b>`);
  if (c.done) parts.push(`完了 ${c.done}`);
  return `<span class=fsum>${parts.map((p) => `<span>${p}</span>`).join(' · ')}</span>`;
}

/** 動画のあるフォルダ（video_dir からの相対パス。直下は ''） */
export function folderOf(rel: string): string {
  const slash = rel.lastIndexOf('/');
  return slash >= 0 ? rel.slice(0, slash) : '';
}

/** フォルダごとにまとめる。新しい順（フォルダ名の逆順。直下は最後） */
export function groupByFolder(items: SourceItem[]): [string, SourceItem[]][] {
  const groups = new Map<string, SourceItem[]>();
  for (const s of items) {
    const f = folderOf(s.rel);
    groups.set(f, [...(groups.get(f) ?? []), s]);
  }
  return [...groups].sort(([a], [b]) => (a === '' ? 1 : b === '' ? -1 : a < b ? 1 : a > b ? -1 : 0));
}

/** 最初に開いておくフォルダ：いちばん新しいフォルダと、処理待ち・処理中の依頼があるフォルダ */
export function defaultOpenFolders(groups: [string, SourceItem[]][], active: Map<string, RequestDoc>): Set<string> {
  const open = new Set<string>(groups.length ? [groups[0][0]] : []);
  for (const rel of active.keys()) open.add(folderOf(rel));
  return open;
}

export function requestRow(r: RequestDoc, base: string, caps?: Caps): string {
  const what = esc(requestLabel(r));
  const name = r.video.split('/').pop()?.replace(/\.[^.]+$/, '') ?? '';
  const link = r.action !== 'scan' && r.status === 'done' ? ` <a href="${esc(videoUrl(base, name))}">見る</a>` : '';
  const when = r.finished ? localTime(r.finished) : r.created ? localTime(r.created.toISOString()) : '';
  const detail = r.error
    ? `<details open><summary class=small>エラー</summary><pre>${esc(r.error)}</pre></details>`
    : r.log
      ? `<details><summary class=small>Claude Code の報告</summary><pre>${esc(r.log)}</pre></details>`
      : '';
  const cancel = caps?.cancel && r.status === 'queued' ? ` <button class=small data-cancel="${esc(r.id)}">取り消す</button>` : '';
  return `<tr><td>${statusChip(r)}</td><td class=wide>${what}${link}${detail}</td><td class='t muted small'>${esc(when)}${cancel}</td></tr>`;
}

/** 元動画のセクションの描き方（Hub と Viewer で違うところ） */
export interface SourcesOpts {
  /** 一覧の上の説明（無ければ Viewer の説明：Mac で watch を起動している間に処理される） */
  note?: string;
  /** 「一覧を更新」が依頼（scan）でなく読み直すだけ（Hub）。押せないことがない */
  reloadOnly?: boolean;
  caps?: Caps;
  /** 見出し（無ければ「元動画」。Hub のタブは「動画一覧」） */
  title?: string;
  /** 依頼の一覧を下に付けない（Hub は「依頼」のタブに requestsBody を出す） */
  noHistory?: boolean;
  /** 「一覧を見る」（編集の動画のトピックの一覧）。無ければボタンを出さない */
  list?: TopicListCtx;
}

/** 依頼の一覧（新しい順） */
export function requestsBody(requests: RequestDoc[], base: string, caps?: Caps, empty = ''): string {
  if (!requests.length) return empty ? `<h2 id=requests>依頼</h2><p class=muted>${esc(empty)}</p>` : '';
  return (
    '<h2 id=requests>依頼</h2><div class=scroll><table><thead><tr><th>状態</th><th>内容</th><th>日時</th></tr></thead><tbody>' +
    requests.map((r) => requestRow(r, base, caps)).join('') +
    '</tbody></table></div>'
  );
}

/**
 * 元動画と依頼のセクション。outputs は出力一覧にある動画名（動画ページへのリンクを付ける）
 * 元動画はフォルダ（月別フォルダなど）ごとに折りたたむ。open は開いておくフォルダ（null なら defaultOpenFolders）
 */
export function sourcesBody(
  src: SourcesDoc | null,
  requests: RequestDoc[],
  base: string,
  outputs: Set<string>,
  open: Set<string> | null = null,
  opts: SourcesOpts = {},
): string {
  const items = parseSources(src);
  const active = activeRequests(requests);
  const scanning = !opts.reloadOnly && requests.some((r) => r.action === 'scan' && (r.status === 'queued' || r.status === 'running'));
  const head =
    `<p class='muted small'>${
      opts.note === undefined
        ? 'Mac で <code>python -m shorts watch</code> を起動している間に処理されます（止まっている間の依頼は、次に起動したときに処理）。'
        : esc(opts.note)
    }` +
    (src && !opts.reloadOnly ? ` 一覧の更新：${esc(localTime(src.updated))}` : '') +
    ` <button class=small data-request=scan ${scanning ? 'disabled' : ''}>${scanning ? '更新を待っています' : '一覧を更新'}</button></p>`;
  const groups = groupByFolder(items);
  const opened = open ?? defaultOpenFolders(groups, active);
  const folder = ([f, list]: [string, SourceItem[]]) =>
    `<details class=folder data-folder="${esc(f)}" ${opened.has(f) ? 'open' : ''}>` +
    `<summary><strong>${f ? esc(f) + '/' : '（直下）'}</strong> ${folderSummary(list)}</summary>` +
    '<div class=scroll><table class=sources><tbody>' +
    list.map((s) => sourceRow(s, active.get(s.rel), base, outputs.has(s.name), opts.list)).join('') +
    '</tbody></table></div></details>';
  const table = items.length
    ? groups.map(folder).join('')
    : `<p class=muted>${src ? 'video_dir に動画がありません。' : 'まだ一覧が送られていません。Mac で python -m shorts watch を起動すると、ここに出ます。'}</p>`;
  const history = opts.noHistory ? '' : requestsBody(requests, base, opts.caps);
  return `<h2 id=sources>${esc(opts.title ?? '元動画')}（${items.length} 本）</h2>${head}${table}${history}`;
}
