import { describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: vi.fn() }));

import type { JobItem, TidyDraft, TidySummary } from 'movie-editer-schema';
import { Api, type Transport } from '../src/app/api';
import { Home } from '../src/app/home';
import { caseCount, diffHtml, draftHtml, lineDiff, tidyNotice, TidyView } from '../src/app/tidy';
import { jobLabel } from '../src/lib/status';

const SUMMARY: TidySummary = {
  limit_kb: 40,
  files: [
    { key: 'cut', name: 'cut_learning.md', rules_bytes: 122_880, total_bytes: 263_750, over: true },
    { key: 'short', name: 'short_learning.md', rules_bytes: 20_480, total_bytes: 40_000, over: false },
  ],
  due: true,
  draft: false,
  last: null,
};

const DRAFT: TidyDraft = {
  made: '2027-01-02T09:00:00+00:00',
  stale: false,
  summary: '# 棚卸しの変更点\n\n- まとめた：1 と 6\n',
  files: [
    {
      key: 'cut',
      name: 'cut_learning.md',
      current: '# カットの学び\n\n1. 長い項目\n2. 同じ\n\n## 事例\n\n### a\n- x\n',
      draft: '# カットの学び\n\n1. 短い項目\n2. 同じ\n\n## 事例\n\n### a\n- x\n',
      archive: '### 古い 1\n- y\n\n### 古い 2\n- z\n',
    },
    { key: 'short', name: 'short_learning.md', current: '', draft: '', archive: '' },
  ],
};

describe('棚卸しの知らせ', () => {
  it('目安を超えたら促し、案があれば確かめるよう言う', () => {
    expect(tidyNotice(SUMMARY)).toBe('学びが目安（40KB）を超えました（カットの学び 120KB）。棚卸しをおすすめします');
    expect(tidyNotice({ ...SUMMARY, due: false, draft: true })).toContain('案ができています');
    expect(tidyNotice({ ...SUMMARY, due: false })).toBeNull();
    expect(tidyNotice(undefined)).toBeNull(); // 前の本体
  });

  it('依頼の名前（動画の無い依頼）', () => {
    expect(jobLabel({ action: 'tidy', video: '' })).toBe('学びの棚卸し');
    expect(jobLabel({ action: 'cut', video: '2026-10/20261017.mp4', topics: [2] })).toBe('20261017 のカット（2）');
  });
});

describe('差分', () => {
  it('同じ・消した・足した行', () => {
    expect(lineDiff('a\nb\nc', 'a\nx\nc')).toEqual([
      [' ', 'a'],
      ['-', 'b'],
      ['+', 'x'],
      [' ', 'c'],
    ]);
    expect(lineDiff('a', 'a')).toEqual([[' ', 'a']]);
  });

  it('変わった所の前後だけ出し、文字はエスケープする', () => {
    const html = diffHtml(lineDiff('1\n2\n3\n4\n5\n<b>', '1\n2\n3\n4\n5\n<i>'));
    expect(html).not.toContain('>1<');
    expect(html).toContain('&lt;i&gt;');
    expect(html).toContain('d-gap');
    expect(diffHtml(lineDiff('a', 'a'))).toContain('変わる所はありません');
  });

  it('案の表示：大きさ・変更点・控えへ移す数', () => {
    const html = draftHtml(DRAFT);
    expect(html).toContain('まとめた：1 と 6');
    expect(html).toContain('控えへ移す事例 2 件');
    expect(html).toContain('短い項目');
    expect(caseCount(DRAFT.files[0].archive)).toBe(2);
    expect(draftHtml({ ...DRAFT, stale: true })).toContain('反映できません');
  });
});

/** 本体の偽物（棚卸しの API だけ） */
function fakeServe() {
  let summary: TidySummary = { ...SUMMARY };
  const jobs: JobItem[] = [];
  const calls: string[] = [];
  const transport: Transport = async (url, method, body) => {
    const p = decodeURIComponent(new URL(url).pathname);
    calls.push(`${method} ${p}`);
    const json = (status: number, obj: unknown) => ({ status, body: JSON.stringify(obj) });
    if (p === '/api/status') return json(200, { host: 'mac-mini', learning: summary });
    if (p === '/api/learning/tidy') return json(200, summary);
    if (p === '/api/jobs' && method === 'GET') return json(200, jobs);
    if (p === '/api/jobs' && method === 'POST') {
      const j: JobItem = { id: 'j1', origin: 'studio', action: 'tidy', video: '', status: 'queued', created: '', ...JSON.parse(body!) };
      jobs.push(j);
      return json(202, j);
    }
    if (p === '/api/learning/tidy/draft') return summary.draft ? json(200, DRAFT) : json(404, { error: '棚卸しの案がありません' });
    if (p === '/api/learning/tidy/apply') {
      summary = { ...summary, draft: false, due: false, last: '2027-01-02T10:00:00+00:00' };
      return json(200, { applied: ['cut_learning.md'], backup: '_棚卸し/前の版/20270102-100000' });
    }
    if (p === '/api/learning/tidy/dismiss') {
      summary = { ...summary, draft: false, due: false };
      return json(200, summary);
    }
    if (p === '/api/learning/archive') return json(200, { cut: '### 古い 1\n- y\n', short: '' });
    return json(404, { error: '見つかりません' });
  };
  return {
    transport,
    calls,
    jobs,
    setDraft: () => (summary = { ...summary, draft: true, due: false }),
  };
}

const settle = async () => {
  for (let i = 0; i < 8; i++) await new Promise((r) => setTimeout(r, 0));
};

describe('棚卸しの画面', () => {
  it('案を作る依頼 → 待っている間 → 案を見て反映', async () => {
    const s = fakeServe();
    const asked: string[] = [];
    const view = new TidyView({
      api: () => new Api('http://127.0.0.1:8765', s.transport),
      warn: () => undefined,
      ask: async (t) => (asked.push(t), true),
    });
    await view.load();
    expect(view.el.textContent).toContain('120KB');
    expect(view.el.querySelector('button[data-act=request]')!.className).toBe('primary');
    await view.act('request');
    expect(s.jobs.map((j) => j.action)).toEqual(['tidy']);
    expect(view.el.textContent).toContain('依頼が待っています');
    s.jobs[0].status = 'done';
    s.setDraft();
    await view.load();
    expect(view.el.textContent).toContain('まとめた：1 と 6');
    expect(view.el.querySelector('button[data-act=apply]')).not.toBeNull();
    await view.act('apply');
    expect(asked[0]).toContain('反映します');
    expect(s.calls).toContain('POST /api/learning/tidy/apply');
    expect(view.el.querySelector('button[data-act=apply]')).toBeNull();
    expect(view.el.textContent).toContain('前に反映したのは');
  });

  it('見送る', async () => {
    const s = fakeServe();
    s.setDraft();
    const view = new TidyView({ api: () => new Api('http://x:8765', s.transport), warn: () => undefined, ask: async () => true });
    await view.load();
    await view.act('dismiss');
    expect(s.calls).toContain('POST /api/learning/tidy/dismiss');
    expect(view.el.querySelector('button[data-act=request]')!.className).toBe(''); // もう促していない
  });

  it('前の本体（API が無い）', async () => {
    const view = new TidyView({
      api: () => new Api('http://x:8765', async () => ({ status: 404, body: '{"error":"見つかりません"}' })),
      warn: () => undefined,
      ask: async () => true,
    });
    await view.load();
    expect(view.el.textContent).toContain('本体が古い');
  });

  it('Hub：上の知らせから棚卸しのタブを開く', async () => {
    const s = fakeServe();
    const home = new Home({ url: 'http://127.0.0.1:8765', api: (b) => new Api(b, s.transport), ask: async () => true });
    document.body.replaceChildren(home.el);
    home.showService({ mode: 'connected', message: '', api: { host: 'mac-mini', learning: SUMMARY } });
    const notice = home.el.querySelector<HTMLElement>('.notice')!;
    expect(notice.hidden).toBe(false);
    expect(notice.textContent).toContain('棚卸しをおすすめします');
    expect(notice.querySelector('button')!.textContent).toBe('棚卸しを開く');
    notice.querySelector('button')!.click();
    await settle();
    expect(home.tidy.el.hidden).toBe(false);
    expect(home.tab).toBe('tidy');
    expect(home.tidy.el.textContent).toContain('cut_learning.md');
    // 準備の知らせが先
    home.showService({ mode: 'connected', message: '', api: { host: 'mac-mini', learning: SUMMARY, upkeep: { ok: false, update: false, checking: false, setup: null } } });
    expect(notice.querySelector('button')!.textContent).toBe('準備を開く');
  });
});
