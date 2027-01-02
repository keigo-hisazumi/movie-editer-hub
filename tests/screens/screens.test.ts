import { describe, expect, it } from 'vitest';
import { recutText, Screens, type ScreenPort } from '../../src/screens/screens';
import type { RequestDoc, SourcesDoc } from '../../src/screens/types';

/** Firestore の代わり（ME Viewer の窓口と同じ形）。すぐに読めたことにする */
function port(): ScreenPort {
  const sources: SourcesDoc = { updated: '2026-12-31T00:00:00+00:00', data: JSON.stringify([]) } as SourcesDoc;
  const requests: RequestDoc[] = [];
  return {
    onVideos: (cb) => (cb([]), () => undefined),
    onVideo: (_n, cb) => (cb(null), () => undefined),
    onSources: (cb) => (cb(sources), () => undefined),
    onRequests: (cb) => (cb(requests), () => undefined),
    onLearning: (cb) => (cb(null), () => undefined),
    addRequest: async () => undefined,
  };
}

function mount() {
  document.body.innerHTML = '<header><span class=crumb></span><span id=nav></span></header><main id=app></main>';
  const els = { crumb: document.querySelector<HTMLElement>('.crumb')!, nav: document.querySelector<HTMLElement>('#nav')!, body: document.querySelector<HTMLElement>('#app')! };
  const s = new Screens(els, {
    port: port(),
    base: '/movie-editer-viewer/',
    home: ['ME Viewer', '/movie-editer-viewer/'],
    tabbed: true,
    tabLinks: true,
    ask: async () => true,
    warn: () => undefined,
    errorText: String,
  });
  return { s, ...els };
}

const shown = (body: HTMLElement) =>
  ['sources', 'requests', 'outputs', 'learning'].filter((t) => !body.querySelector<HTMLElement>(`#${t}-box`)!.hidden);

describe('ME Viewer のタブ（tabbed・tabLinks）', () => {
  it('タブの帯を描き、押すとその箱だけを出して URL の # にする', () => {
    const m = mount();
    m.s.go({ kind: 'index' });
    expect(m.crumb.textContent).toBe('ME Viewer');
    const links = [...m.nav.querySelectorAll<HTMLAnchorElement>('nav.tabs a')];
    expect(links.map((a) => a.textContent)).toEqual(['動画一覧', '依頼', '出力一覧', '学習']);
    expect(m.nav.querySelector('a.on')?.textContent).toBe('動画一覧');
    expect(shown(m.body)).toEqual(['sources']);
    links[2].click();
    expect(shown(m.body)).toEqual(['outputs']);
    expect(m.nav.querySelector('a.on')?.textContent).toBe('出力一覧');
    expect(location.hash).toBe('#outputs');
    m.s.stop();
  });

  it('開いたときの # のタブを出し、動画のページのパンくずはそのタブに戻る', () => {
    const m = mount();
    m.s.go({ kind: 'index' }, 'learning');
    expect(shown(m.body)).toEqual(['learning']);
    m.s.go({ kind: 'video', name: '20261017' });
    expect(m.crumb.innerHTML).toContain('href="/movie-editer-viewer/#learning"');
    expect(m.crumb.textContent).toBe('ME Viewer / 学習 / 20261017');
    m.s.stop();
  });
});

describe('動画一覧の「一覧を見る」', () => {
  const data = {
    schema: 1,
    topics: [{ id: 3, title: '話3' }, { id: 4, title: '話4' }],
    topic_cuts: [
      { topic: 3, name: 'topic_03', files: [], cut: { duration: 60 }, memo: null, learn: null, adjusted: null, revision: 2 },
      { topic: 4, name: 'topic_04', files: [], cut: { duration: 60 }, memo: {}, learn: null, adjusted: 'x.prproj' },
    ],
  };
  const sources = {
    updated: '2026-12-31T00:00:00+00:00',
    data: JSON.stringify([{ name: 'a', rel: '202612/a.mp4', size: 1, mtime: '', transcript: true, topics: 5, cuts: 2, learned: 0 }]),
  } as SourcesDoc;
  function mount2(actions: Parameters<typeof Object.assign>[0]) {
    document.body.innerHTML = '<header><span class=crumb></span><span id=nav></span></header><main id=app></main>';
    const sent: [string, string, number[] | undefined][] = [];
    const p: ScreenPort = {
      onVideos: (cb) => (cb([{ name: 'a', data: JSON.stringify(data) } as never]), () => undefined),
      onVideo: (_n, cb) => (cb(null), () => undefined),
      onSources: (cb) => (cb(sources), () => undefined),
      onRequests: (cb) => (cb([]), () => undefined),
      onLearning: (cb) => (cb(null), () => undefined),
      addRequest: async (a, v, t) => void sent.push([a, v, t]),
    };
    const body = document.querySelector<HTMLElement>('#app')!;
    const s = new Screens(
      { crumb: document.querySelector<HTMLElement>('.crumb')!, nav: document.querySelector<HTMLElement>('#nav')!, body },
      { port: p, actions, base: '/', home: ['ME', '/'], tabbed: true, ask: async () => true, warn: () => undefined, errorText: String },
    );
    s.go({ kind: 'index' });
    body.querySelector<HTMLButtonElement>('[data-list="a"]')!.click();
    return { s, body, sent };
  }
  const flush = () => new Promise((r) => setTimeout(r, 0));

  it('ME Viewer：「開く」は出さず、削除は依頼（delete）、学習は依頼（learn）', async () => {
    const m = mount2({ removeByRequest: true });
    expect(m.body.querySelector('.tlist')).not.toBeNull();
    expect(m.body.querySelector('[data-open]')).toBeNull();
    m.body.querySelector<HTMLButtonElement>('[data-delete="3"]')!.click();
    await flush();
    m.body.querySelector<HTMLButtonElement>('[data-stage=learn][data-topic="4"]')!.click();
    await flush();
    expect(m.sent).toEqual([
      ['delete', '202612/a.mp4', [3]],
      ['learn', '202612/a.mp4', [4]],
    ]);
    m.body.querySelector<HTMLButtonElement>('[data-list="a"]')!.click();
    expect(m.body.querySelector('.tlist')).toBeNull();
    m.s.stop();
  });

  it('「作り直す」は Hub でも Viewer でも依頼（recut）。確かめでゴミ箱に移すと伝える', async () => {
    for (const actions of [{ removeByRequest: true }, { open: () => undefined, remove: async () => undefined }]) {
      const m = mount2(actions);
      expect(m.body.querySelector('[data-recut="4"]')).toBeNull(); // Premiere 作成済みには出さない
      m.body.querySelector<HTMLButtonElement>('[data-recut="3"]')!.click();
      await flush();
      expect(m.sent).toEqual([['recut', '202612/a.mp4', [3]]]);
      m.s.stop();
    }
    expect(recutText(3, undefined)).toContain('topic_03/');
    expect(recutText(3, undefined)).toContain('_ゴミ箱');
  });

  it('ME Hub：「開く」「削除」は本体に頼む', async () => {
    const opened: [string, number][] = [];
    const removed: [string, number][] = [];
    const m = mount2({ open: (n: string, t: number) => opened.push([n, t]), remove: async (n: string, t: number) => void removed.push([n, t]) });
    m.body.querySelector<HTMLButtonElement>('[data-open="3"]')!.click();
    m.body.querySelector<HTMLButtonElement>('[data-delete="3"]')!.click();
    await flush();
    expect(opened).toEqual([['a', 3]]);
    expect(removed).toEqual([['a', 3]]);
    expect(m.sent).toEqual([]);
    m.s.stop();
  });
});
