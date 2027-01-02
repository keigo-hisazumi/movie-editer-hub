import { describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: vi.fn() }));

import type { JobItem, SourceItem, TrashItem, VideoDoc } from 'movie-editer-schema';
import { Api, type Transport } from '../src/app/api';
import { Home, normalizeUrl, upkeepNotice } from '../src/app/home';
import { finishedSince, pollDelay, toRequest, toSourcesDoc } from '../src/app/port';
import { scopeCss } from '../src/app/scope-css';
import { routeOf } from '../src/screens/screens';
import type { VideoData } from '../src/screens/types';

const SRC: SourceItem = {
  name: '20261017',
  rel: '2026-10/20261017.mp4',
  size: 1,
  mtime: '2026-10-17T12:00:00+00:00',
  transcript: true,
  topics: 2,
  cuts: 1,
  learned: 0,
  topic_shorts: 0,
};
const SRC2: SourceItem = { ...SRC, name: '20261020', rel: '2026-10/20261020.mp4', transcript: false, topics: null, cuts: 0 };

const DATA: VideoData = {
  schema: 2,
  name: '20261017',
  updated: '2026-10-17T12:00:00+00:00',
  stream_length: 900,
  topics: [
    { id: 1, start: 0, title: '雑談', summary: '', points: [] },
    { id: 2, start: 300, title: 'ゲーム', summary: '', points: ['叫ぶ'] },
  ],
  topics_error: '',
  legacy_topics: false,
  cuts: [],
  cuts_error: '',
  topic_cuts: [
    {
      name: 'topic_02', topic: 2, files: ['20261017_topic_02_cut.xml'], adjusted: null, adjusted_mtime: null, memo: null,
      cut: {
        topic: 2, title: 'ゲームで叫ぶ', titles: ['ゲームで叫ぶ'], heading: '[叫ぶ]', summary: '', reason: '', start: '00:05:00.000',
        end: '00:07:00.000', duration: 75, removed: {}, cuts: [['00:05:00.000', '00:05:30.000']], drop: [], files: [], made: '',
      },
    },
  ],
};
const DOC: VideoDoc = {
  schema: 2, name: '20261017', updated: DATA.updated, published: DATA.updated, topics_count: 2, shorts_count: 0, cuts_count: 1, sig: 'x',
  data: JSON.stringify(DATA),
};

const job = (id: string, status: JobItem['status'], extra: Partial<JobItem> = {}): JobItem => ({
  id, origin: 'studio', action: 'cut', video: SRC.rel, topics: [2], status, created: '2026-12-07T00:00:00+00:00', ...extra,
});

/** 本体の偽物（old なら /api/viewer が無い前の本体） */
function fakeServe(opts: { old?: boolean } = {}) {
  const jobs: JobItem[] = [];
  const posted: unknown[] = [];
  const deleted: string[] = [];
  const restored: string[] = [];
  let data = DATA;
  let trash: TrashItem[] = [
    {
      id: '20261231-183000/20261017/topic_01', path: '20261017/topic_01', video: '20261017', topic: 1, title: '雑談',
      moved: '2026-12-31T18:30:00+09:00', expires: '2027-01-30T18:30:00+09:00', conflict: false,
    },
    {
      id: '20261230-100000/20261017/topic_02', path: '20261017/topic_02', video: '20261017', topic: 2, title: 'ゲーム',
      moved: '2026-12-30T10:00:00+09:00', expires: '2027-01-29T10:00:00+09:00', conflict: true,
    },
  ];
  const transport: Transport = async (url, method, body) => {
    const u = new URL(url);
    const p = decodeURIComponent(u.pathname);
    const json = (status: number, obj: unknown) => ({ status, body: JSON.stringify(obj) });
    if (p === '/api/status') return json(200, { host: 'mac-mini' });
    if (p === '/api/sources') return json(200, [SRC, SRC2]);
    if (p === '/api/jobs' && method === 'GET') return json(200, jobs);
    if (p === '/api/jobs' && method === 'POST') {
      const b = JSON.parse(body!);
      posted.push(b);
      const j = job(`j${jobs.length + 1}`, 'queued', b);
      jobs.unshift(j);
      return json(202, j);
    }
    if (p.startsWith('/api/jobs/') && method === 'DELETE') {
      const j = jobs.find((x) => x.id === p.split('/').pop())!;
      j.status = 'error';
      j.error = '取り消しました';
      return json(200, j);
    }
    if (opts.old) return json(404, { error: '見つかりません' });
    if (p.startsWith('/api/v/') && method === 'DELETE') {
      deleted.push(p);
      data = { ...data, topic_cuts: [] };
      return json(200, { deleted: 'topic_02', trash: '/Users/k/.Trash/topic_02' });
    }
    if (p === '/api/trash') return json(200, trash);
    if (p === '/api/trash/restore' && method === 'POST') {
      const { id } = JSON.parse(body!) as { id: string };
      restored.push(id);
      trash = trash.filter((t) => t.id !== id);
      return json(200, { restored: id.split('/').slice(1).join('/') });
    }
    if (p === '/api/viewer/videos') return json(200, [DOC]);
    if (p === '/api/viewer/learning') return json(200, { updated: '', cut: '', short: '' });
    if (p === '/api/viewer/v/20261017') return json(200, { ...DOC, data: JSON.stringify(data) });
    if (p.startsWith('/api/viewer/v/')) return json(404, { error: '動画がありません: x' });
    return json(404, { error: '見つかりません' });
  };
  return { transport, jobs, posted, deleted, restored };
}

const tick = () => new Promise((r) => setTimeout(r, 0));
const settle = async () => {
  for (let i = 0; i < 6; i++) await tick();
};

function mount(opts: { old?: boolean; confirm?: (t: string) => boolean } = {}) {
  const serve = fakeServe(opts);
  const opened: string[] = [];
  const home = new Home({
    url: 'http://127.0.0.1:8765',
    api: (b) => new Api(b, serve.transport),
    open: async (link) => void opened.push(link),
    ask: async (t) => (opts.confirm ?? (() => true))(t),
  });
  document.body.replaceChildren(home.el);
  const body = home.screens.body;
  return { ...serve, home, body, opened };
}

describe('Viewer の CSS を .vw の中だけにする', () => {
  it('ダークモードだけ：prefers-color-scheme:dark の中身はいつも使う', () => {
    expect(scopeCss(':root{--bg:#fff}\n@media (prefers-color-scheme:dark){:root{--bg:#000}}')).toBe('.vw{--bg:#fff}\n.vw{--bg:#000}');
  });
});

describe('本体のデータを画面の形にする', () => {
  it('依頼・元動画の一覧', () => {
    const r = toRequest(job('a', 'done'));
    expect(r.created?.toISOString()).toBe('2026-12-07T00:00:00.000Z');
    expect(r.by).toBe('studio');
    expect(JSON.parse(toSourcesDoc([SRC]).data)).toEqual([SRC]);
  });
  it('リンクの行き先', () => {
    expect(routeOf('?v=20261017#topics')).toEqual({ route: { kind: 'video', name: '20261017' }, hash: 'topics' });
    expect(routeOf('?')).toEqual({ route: { kind: 'index' }, hash: '' });
    expect(routeOf('https://example.com/')).toBeNull();
  });
  it('依頼を見る間隔・終わった依頼', () => {
    expect(pollDelay([job('a', 'running')])).toBe(3000);
    expect(pollDelay([job('a', 'done')])).toBe(10_000);
    expect(finishedSince([job('a', 'running')], [job('a', 'done')])).toBe(true);
    expect(finishedSince([job('a', 'done')], [job('a', 'done')])).toBe(false);
  });
  it('URL をそろえる・準備の知らせ', () => {
    expect(normalizeUrl('')).toBe('http://127.0.0.1:8765');
    expect(normalizeUrl('mac-mini.local')).toBe('http://mac-mini.local:8765');
    expect(normalizeUrl('http://mac-mini.local:9000/')).toBe('http://mac-mini.local:9000');
    expect(upkeepNotice({ upkeep: { ok: false } } as never)).toContain('足りない');
    expect(upkeepNotice(null, true)).toContain('ME Hub');
    expect(upkeepNotice(null)).toBeNull();
  });
});

describe('一覧（Viewer と同じ画面）', () => {
  it('動画一覧・依頼・出力一覧・学習を出し、「トピックを作る」で依頼を出し、待ちの依頼を取り消す', async () => {
    const m = mount();
    m.home.go();
    await settle();
    expect(m.body.querySelector('#sources')?.textContent).toContain('動画一覧（2 本）');
    expect(m.body.textContent).toContain('本体（serve）が、依頼を 1 本ずつ順に処理します。');
    expect(m.body.querySelector('#outputs')).not.toBeNull();
    expect(m.body.querySelector('#learning')).not.toBeNull();
    // 上のタブ：はじめは元動画だけを見せる
    const tabs = [...m.home.el.querySelectorAll<HTMLButtonElement>('.hub-tabs button')];
    expect(tabs.map((b) => b.textContent)).toEqual(['動画一覧', '依頼', '出力一覧', '学習', '棚卸し', 'ゴミ箱', '準備', '設定']);
    expect(tabs[0].classList.contains('on')).toBe(true);
    const shown = () => ['sources', 'requests', 'outputs', 'learning'].filter((t) => !m.body.querySelector<HTMLElement>(`#${t}-box`)!.hidden);
    expect(shown()).toEqual(['sources']);
    expect(m.body.querySelector('#sources-box #requests')).toBeNull(); // 依頼は「依頼」のタブ
    tabs[2].click();
    expect(shown()).toEqual(['outputs']);
    expect(tabs[2].classList.contains('on') && !tabs[0].classList.contains('on')).toBe(true);
    tabs[3].click();
    expect(shown()).toEqual(['learning']);
    // 本体の様子の 1 行は設定のタブだけ
    expect(m.home.el.querySelector('.service')!.closest('.conn')).not.toBeNull();
    tabs[0].click();
    m.body.querySelector<HTMLButtonElement>('button[data-request=topics][data-video="2026-10/20261020.mp4"]')!.click();
    await settle();
    expect(m.posted).toEqual([{ action: 'topics', video: '2026-10/20261020.mp4' }]);
    tabs[1].click();
    expect(shown()).toEqual(['requests']);
    const cancel = m.body.querySelector<HTMLButtonElement>('#requests-box button[data-cancel=j1]')!;
    expect(cancel).not.toBeNull();
    cancel.click();
    await settle();
    expect(m.jobs[0].status).toBe('error');
    m.home.screens.stop();
  });

  it('動画名のリンクで動画のページに移り、カットを頼む・ME Studio で開く', async () => {
    const m = mount();
    m.home.go();
    await settle();
    m.home.select('outputs');
    m.body.querySelector<HTMLAnchorElement>('#outputs-box a[href="?v=20261017"]')!.click();
    await settle();
    expect(m.home.screens.route).toEqual({ kind: 'video', name: '20261017' });
    expect(m.body.querySelector('h1')?.textContent).toBe('20261017');
    expect(m.home.screens.crumb.textContent).toBe('出力一覧 / 20261017');
    expect(m.home.el.querySelector('.hub-tabs .on')?.textContent).toBe('出力一覧');
    const box = m.body.querySelector<HTMLInputElement>('input[data-topic="1"]')!;
    box.checked = true;
    box.dispatchEvent(new Event('change', { bubbles: true }));
    const cut = m.body.querySelector<HTMLButtonElement>('button[data-stage=cut]')!;
    expect(cut.disabled).toBe(false);
    cut.click();
    await settle();
    expect(m.posted).toEqual([{ action: 'cut', video: SRC.rel, topics: [1] }]);
    // カットのあるトピック（表とカードの 2 か所）に「開く」。本体の URL も渡す
    const open = m.body.querySelectorAll<HTMLButtonElement>('button[data-open="2"]');
    expect(open.length).toBe(2);
    open[1].click();
    await settle();
    expect(m.opened).toEqual(['mestudio://open?video=20261017&topic=2&serve=http%3A%2F%2F127.0.0.1%3A8765']);
    m.home.screens.stop();
  });

  it('「削除」は確かめてから topic_XX/ を捨て、一覧を読み直す', async () => {
    const asked: string[] = [];
    let ok = false;
    const m = mount({ confirm: (t) => (asked.push(t), ok) });
    m.home.go({ kind: 'video', name: '20261017' });
    await settle();
    const del = m.body.querySelectorAll<HTMLButtonElement>('button[data-delete="2"]');
    expect(del.length).toBe(2);
    expect(m.body.querySelector('button[data-delete="1"]')).toBeNull();
    del[1].click();
    await settle();
    expect(asked[0]).toContain('topic_02/');
    expect(asked[0]).toContain('_ゴミ箱');
    expect(asked[0]).toContain('30 日');
    expect(m.deleted).toEqual([]);
    ok = true;
    m.body.querySelectorAll<HTMLButtonElement>('button[data-delete="2"]')[0].click();
    await settle();
    expect(m.deleted).toEqual(['/api/v/20261017/t/2']);
    expect(m.body.querySelector('button[data-delete="2"]')).toBeNull();
    expect(m.body.querySelector('button[data-open="2"]')).toBeNull();
    m.home.screens.stop();
  });

  it('依頼が待ち・処理中のトピックは「削除」を押せない', async () => {
    const m = mount();
    m.jobs.push(job('j9', 'running', { action: 'learn', topics: [2] }));
    m.home.go({ kind: 'video', name: '20261017' });
    await settle();
    const del = m.body.querySelectorAll<HTMLButtonElement>('button[data-delete="2"]');
    expect(del.length).toBe(2);
    expect([...del].every((b) => b.disabled)).toBe(true);
    m.home.screens.stop();
  });

  it('「声を作り直す」は確かめてから voice の依頼を出し、作り直し中は押せない', async () => {
    const asked: string[] = [];
    const m = mount({ confirm: (t) => (asked.push(t), true) });
    m.home.go({ kind: 'video', name: '20261017' });
    await settle();
    m.body.querySelector<HTMLButtonElement>('button[data-voice]')!.click();
    await settle();
    expect(asked[0]).toContain('作り直します');
    expect(asked[0]).toContain('前の声のまま');
    expect(m.posted).toEqual([{ action: 'voice', video: SRC.rel }]);
    expect(m.body.querySelector<HTMLButtonElement>('button[data-voice]')!.disabled).toBe(true);
    m.home.screens.stop();
  });

  it('前の本体では更新を促す', async () => {
    const m = mount({ old: true });
    m.home.go();
    await settle();
    expect(m.body.textContent).toContain('本体が古い');
    m.home.screens.stop();
  });
});

describe('ゴミ箱', () => {
  it('削除したカットを並べ、「戻す」で元の場所に戻して一覧を読み直す。同じ名前があるものは戻せない', async () => {
    const m = mount();
    m.home.go();
    await settle();
    m.home.select('trash');
    await settle();
    expect(m.home.trash.el.hidden).toBe(false);
    expect(m.body.hidden).toBe(true);
    expect(m.home.el.querySelector('.hub-tabs .on')?.textContent).toBe('ゴミ箱');
    const rows = m.home.trash.el.querySelectorAll('tbody tr');
    expect(rows.length).toBe(2);
    expect(rows[0].textContent).toContain('トピック 1　雑談');
    const stuck = rows[1].querySelector<HTMLButtonElement>('button')!;
    expect(stuck.disabled && stuck.textContent === '戻せません').toBe(true);
    rows[0].querySelector<HTMLButtonElement>('button[data-restore]')!.click();
    await settle();
    expect(m.restored).toEqual(['20261231-183000/20261017/topic_01']);
    expect(m.home.trash.el.querySelectorAll('tbody tr').length).toBe(1);
    // 元動画のタブに戻る
    m.home.select('sources');
    expect(m.home.trash.el.hidden).toBe(true);
    expect(m.body.hidden).toBe(false);
    m.home.screens.stop();
  });

  it('前の本体では更新を促す', async () => {
    const m = mount({ old: true });
    m.home.select('trash');
    await settle();
    expect(m.home.trash.el.textContent).toContain('本体が古い');
    m.home.screens.stop();
  });
});

describe('ネイティブのダイアログ', () => {
  it('window.confirm・alert・prompt は使わない（Tauri では dialog の権限で止められ「not allowed by ACL」になる）', () => {
    const files = import.meta.glob('../src/**/*.ts', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
    expect(Object.keys(files).length).toBeGreaterThan(5);
    const bad = Object.entries(files)
      .filter(([, text]) => /window\.(confirm|alert|prompt)\(/.test(text))
      .map(([f]) => f);
    expect(bad).toEqual([]);
  });
});
