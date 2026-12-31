import { describe, expect, it } from 'vitest';
import { jobLabel, statusLines } from '../src/lib/status';

describe('statusLines', () => {
  it('まだ見ていない・つながらない', () => {
    expect(statusLines(null)).toEqual(['本体：まだ見ていません']);
    expect(statusLines({ mode: 'disconnected', message: 'x の本体につながりません', api: null })[0]).toContain('つながりません');
  });

  it('つながっている：マシン・処理中・準備', () => {
    const lines = statusLines({
      mode: 'connected',
      message: '',
      api: {
        host: 'mac-mini',
        jobs: { running: { id: 'a', action: 'cut', video: '2026/20261017.mp4', topics: [3, 5], status: 'running', step: '文字起こし' }, queued: 2, last: null },
        storage: { ok: false, missing: ['RAID1_4TB'], error: '' },
        upkeep: { ok: true, update: true, checking: false, setup: null },
      } as never,
    });
    expect(lines).toEqual([
      '本体：mac-mini につながっています',
      '外付けのドライブ「RAID1_4TB」を待っています',
      '処理中：20261017 のカット（3・5） 文字起こし（ほかに 2 件）',
      'movie-editer などに更新があります',
    ]);
  });

  it('依頼の名前', () => {
    expect(jobLabel({ video: 'x.mp4', action: 'topics' })).toBe('x のトピック');
  });
});
