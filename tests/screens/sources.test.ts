import { describe, expect, it } from 'vitest';
import { activeRequests, folderSummary, groupByFolder, requestLabel, sourcesBody, topicList } from '../../src/screens/sources';
import type { RequestDoc, SourceItem, SourcesDoc, TopicCut, VideoData } from '../../src/screens/types';

const item = (rel: string, over: Partial<SourceItem> = {}): SourceItem => ({
  name: rel.split('/').pop()!.replace(/\.[^.]+$/, ''),
  rel,
  size: 1,
  mtime: '',
  transcript: false,
  topics: null,
  ...over,
});
const src = (items: SourceItem[]): SourcesDoc => ({ updated: '2026-10-24T00:00:00+00:00', count: items.length, data: JSON.stringify(items) });
const tcut = (topic: number, over: Partial<TopicCut> = {}): TopicCut =>
  ({ topic, name: `topic_${String(topic).padStart(2, '0')}`, files: [], cut: { duration: 60 }, memo: null, learn: null, adjusted: null, ...over }) as unknown as TopicCut;
const learned = { adjusted_xml: 'a.prproj', adjusted_mtime: 't' } as unknown as TopicCut['learn'];
const vdata = {
  schema: 1,
  topics: [2, 5, 7, 9].map((id) => ({ id, title: `話${id}` })),
  topic_cuts: [
    tcut(9, { revision: 3 }),
    tcut(5, { memo: {}, adjusted: 'a.prproj', adjusted_mtime: 't', learn: learned }),
    tcut(7, { memo: {}, adjusted: 'b.prproj' }),
    tcut(2, { memo: {}, adjusted: 'a.prproj', adjusted_mtime: 't', learn: learned }),
  ],
} as unknown as VideoData;
const req = (over: Partial<RequestDoc>): RequestDoc => ({
  id: 'x', action: 'topics', video: '', status: 'queued', created: null, by: '', ...over,
});

describe('sourcesBody', () => {
  it('札は 未作成・選ぶ・編集・完了 で、ボタンは 1 つ（トピックを作る・トピックを選ぶ・一覧を見る）', () => {
    const html = sourcesBody(
      src([
        item('202610/20261017.mp4'),
        item('20261002.mp4', { transcript: true, topics: 5, cuts: 0 }),
        item('20261001.mp4', { transcript: true, topics: 5, cuts: 4, learned: 2 }),
        item('20261003.mp4', { transcript: true, topics: 5, cuts: 2, learned: 2 }),
      ]),
      [],
      '/',
      new Set(['20261001', '20261002', '20261003']),
      null,
      { list: { data: new Map([['20261001', vdata]]), expanded: new Set(), requests: [] } },
    );
    expect(html).toContain('data-request=topics data-video="202610/20261017.mp4" data-redo="">トピックを作る');
    expect(html).toContain('<span class="stage">未作成</span>');
    expect(html).toContain('<span class="stage on">選ぶ</span><span class=sub>トピック 5</span>');
    expect(html).toContain(`<a class='button outline small' href="/?v=20261002#topics">トピックを選ぶ`);
    expect(html).toContain('<span class="stage fill">編集</span><span class=sub><b>2/4</b> 編集済み</span>');
    expect(html).toContain('data-list="20261001" aria-expanded=false>一覧を見る ▾');
    expect(html).toContain('<span class="stage">完了</span><span class=sub><b>2/2</b> 編集済み</span>');
    expect(html).not.toContain('トピックを作り直す');
    expect(html).toContain('href="/?v=20261001"');
    expect(html).not.toContain('href="/?v=20261017"');
  });
  it('処理中の依頼がある動画にはボタンを出さず、進み具合を出す', () => {
    const html = sourcesBody(src([item('a.mp4')]), [req({ video: 'a.mp4', status: 'running', step: '文字起こし中' })], '/', new Set());
    expect(html).not.toContain('data-video="a.mp4"');
    expect(html).toContain('処理中：文字起こし中');
  });
  it('エラーの依頼は内容を出し、文字はエスケープする', () => {
    const html = sourcesBody(src([]), [req({ video: 'a.mp4', status: 'error', error: '<失敗>' })], '/', new Set());
    expect(html).toContain('&lt;失敗&gt;');
  });
  it('一覧がまだ無いときは watch の起動を案内する', () => {
    expect(sourcesBody(null, [], '/', new Set())).toContain('python -m shorts watch を起動すると');
  });
});

describe('activeRequests', () => {
  it('待機中・処理中の依頼（scan 以外）だけを動画ごとに拾う', () => {
    const m = activeRequests([
      req({ video: 'a.mp4', status: 'done' }),
      req({ video: 'b.mp4', status: 'queued' }),
      req({ action: 'cut', video: 'c.mp4', topics: [2], status: 'running' }),
      req({ action: 'scan', status: 'queued' }),
    ]);
    expect([...m.keys()]).toEqual(['b.mp4', 'c.mp4']);
  });
  it('依頼の内容にトピックの番号を出す', () => {
    expect(requestLabel(req({ action: 'cut', video: 'a.mp4', topics: [2, 5] }))).toBe('カット（トピック 2・5）：a.mp4');
    expect(requestLabel(req({ action: 'topics', video: 'a.mp4' }))).toBe('トピック：a.mp4');
    expect(requestLabel(req({ action: 'voice', video: 'a.mp4' }))).toBe('声の作り直し：a.mp4');
  });
});

describe('フォルダごとの折りたたみ', () => {
  const items = [item('202609/a.mp4'), item('b.mp4'), item('202610/c.mp4'), item('202610/d.mp4', { topics: 1 })];
  it('新しいフォルダから並べ、直下は最後', () => {
    expect(groupByFolder(items).map(([f, l]) => [f, l.length])).toEqual([['202610', 2], ['202609', 1], ['', 1]]);
  });
  it('既定ではいちばん新しいフォルダと、処理中の依頼があるフォルダだけ開く', () => {
    const html = sourcesBody(src(items), [req({ video: 'b.mp4', status: 'running' })], '/', new Set());
    expect(html).toContain('data-folder="202610" open');
    expect(html).toContain('data-folder="" open');
    expect(html).not.toContain('data-folder="202609" open');
    expect(html).toContain('<strong>202610/</strong> <span class=fsum><span>2 本</span> · <span>未作成 1</span> · <span><b>選ぶ 1</b></span></span>');
  });
  it('開いているフォルダを指定すれば、その開閉を保つ', () => {
    const html = sourcesBody(src(items), [], '/', new Set(), new Set(['202609']));
    expect(html).toContain('data-folder="202609" open');
    expect(html).not.toContain('data-folder="202610" open');
  });
});

describe('一覧を見る（トピックの一覧）', () => {
  const s = item('202610/a.mp4', { topics: 9, cuts: 4, learned: 2 });
  const rows = (html: string) => [...html.matchAll(/<div class=(?:'tl-row[^']*'|tl-row)>(.*?)<\/div>/g)].map((m) => m[1]);
  it('トピック番号順に、状態ごとのボタンを出す（学習済みはボタンなし）', () => {
    const html = topicList(s, vdata, [], { open: true, remove: true });
    expect(html).toContain('トピック（残り 2 本）');
    const r = rows(html);
    expect(r.map((x) => x.match(/tl-t>(\d+)/)![1])).toEqual(['2', '5', '7', '9']);
    expect(r[0]).toContain('学習済み');
    expect(r[0]).not.toContain('<button');
    expect(r[2]).toContain('Premiere 作成済み');
    expect(r[2]).toContain('data-open=7');
    expect(r[2]).toContain('data-stage=learn');
    expect(r[2]).not.toContain('data-delete');
    expect(r[3]).toContain('カット済み（版 3）');
    expect(r[3]).toContain('data-open=9');
    expect(r[3]).toContain('data-delete=9 data-name="a" data-video="202610/a.mp4"');
    expect(r[3]).toContain('data-recut=9 data-name="a" data-video="202610/a.mp4"');
    expect(r[2]).not.toContain('data-recut');
    expect(r[3]).not.toContain('data-stage=learn');
  });
  it('開けないとき（ME Viewer）は「開く」を出さない', () => {
    const html = topicList(s, vdata, [], { remove: true });
    expect(html).not.toContain('data-open');
    expect(html).toContain('data-delete=9');
    expect(html).toContain('data-recut=9');
  });
  it('処理中のトピックはボタンの代わりに依頼の状態を出す', () => {
    const html = topicList(s, vdata, [req({ action: 'learn', video: '202610/a.mp4', topics: [7], status: 'running' })], { open: true, remove: true });
    const r = rows(html);
    expect(r[2]).toContain('処理中');
    expect(r[2]).not.toContain('<button');
    expect(r[3]).toContain('data-delete=9');
  });
  it('開いた動画だけ一覧を描く', () => {
    const list = (expanded: Set<string>) =>
      sourcesBody(src([s]), [], '/', new Set(['a']), null, { list: { data: new Map([['a', vdata]]), expanded, requests: [] } });
    expect(list(new Set())).not.toContain('class=tlist');
    expect(list(new Set(['a']))).toContain('class=tlist');
    expect(list(new Set(['a']))).toContain('一覧を見る ▴');
    // 一覧は次の行（全部の列をまたぐ）に出す。開いても列の幅が変わらないように
    expect(list(new Set(['a']))).toContain('<tr class=tl-tr><td colspan=3><div class=tlist>');
  });
  it('フォルダの見出しは処理中を依頼が無いときの段階に数える', () => {
    expect(folderSummary([item('a.mp4'), item('b.mp4', { topics: 3, cuts: 1 }), item('c.mp4', { topics: 3, cuts: 1, learned: 1 })])).toBe(
      '<span class=fsum><span>3 本</span> · <span>未作成 1</span> · <span><b>編集 1</b></span> · <span>完了 1</span></span>',
    );
  });
});
