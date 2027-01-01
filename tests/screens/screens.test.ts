import { describe, expect, it } from 'vitest';
import { Screens, type ScreenPort } from '../../src/screens/screens';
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
