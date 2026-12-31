import { describe, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';

vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: vi.fn() }));

import type { EnvItem } from '../src/lib/native';
import { upkeepNotice } from '../src/app/home';
import { doctorNotice, fixLabel, Prepare } from '../src/app/prepare';
import type { Api } from '../src/app/api';

const item = (id: string, status: EnvItem['status'], required: boolean, fix: EnvItem['fix']): EnvItem => ({
  id,
  title: id,
  status,
  required,
  detail: '',
  fix,
});

describe('準備', () => {
  it('直し方ごとのボタンの文', () => {
    expect(fixLabel(item('venv', 'missing', true, { kind: 'auto', setup: 'venv' }))).toBe('直す');
    expect(fixLabel(item('update', 'warn', false, { kind: 'auto', setup: 'update' }))).toBe('更新する');
    expect(fixLabel(item('app-update', 'warn', false, { kind: 'app' }))).toBe('更新する');
    expect(fixLabel(item('video_dir', 'missing', true, { kind: 'pick_folder', setup: 'config', arg: '--video-dir' }))).toBe('選ぶ');
    expect(fixLabel(item('claude', 'missing', false, { kind: 'manual', help: 'x' }))).toBe('やり方');
    expect(fixLabel(item('venv', 'ok', true, { kind: 'auto', setup: 'venv' }))).toBeNull();
    expect(fixLabel(item('output', 'ok', true, { kind: 'pick_folder', setup: 'config', arg: '--output-root' }))).toBe('変える');
    expect(fixLabel(item('firebase', 'ok', false, { kind: 'pick_file', setup: 'config', arg: '--firebase-key' }))).toBe('変える');
    expect(fixLabel(item('x', 'skip', false, { kind: 'auto', setup: 'venv' }))).toBeNull();
    expect(fixLabel(item('premiere-panel', 'missing', false, { kind: 'panel' }))).toBe('入れる');
    expect(fixLabel({ ...item('premiere-panel', 'warn', false, { kind: 'panel' }), detail: '新しい版 0.2.3 があります' })).toBe('更新する');
    expect(fixLabel({ ...item('premiere-panel', 'warn', false, { kind: 'panel' }), detail: '0.2.2。署名していない…' })).toBe('直す');
    expect(fixLabel(item('premiere-panel', 'ok', false, null))).toBeNull();
  });

  it('Premiere の拡張パネルは ME Hub がこの Mac に入れる（本体の premiere の項目は出さない）', async () => {
    (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
    let installed = '';
    const calls: string[] = [];
    vi.mocked(invoke).mockImplementation((async (cmd: string) => {
      calls.push(cmd);
      if (cmd === 'body_call') {
        const report = { checked: null, quick: false, checking: false, ok: true, error: '', items: [item('premiere', 'missing', false, { kind: 'auto', setup: 'premiere' })] };
        return { status: 200, body: JSON.stringify(report) };
      }
      if (cmd === 'app_update_check') return item('app-update', 'ok', false, null);
      if (cmd === 'panel_check')
        return installed ? { ...item('premiere-panel', 'ok', false, null), detail: `${installed}（最新）` } : item('premiere-panel', 'missing', false, { kind: 'panel' });
      if (cmd === 'panel_install') {
        installed = '0.2.2';
        return installed;
      }
      throw new Error(cmd);
    }) as typeof invoke);
    const p = new Prepare({ api: () => ({ base: 'http://127.0.0.1:8765' }) as Api, reconnect: async () => true });
    await p.load();
    const rows = () => [...p.el.querySelectorAll<HTMLElement>('.item')].map((r) => r.querySelector('.title')!.textContent);
    expect(rows()).toEqual(['premiere-panel', 'app-update']);
    const button = p.el.querySelector<HTMLButtonElement>('.item .fix')!;
    expect(button.textContent).toBe('入れる');
    button.click();
    await vi.waitFor(() => expect(p.el.querySelector('.msg')!.textContent).toContain('0.2.2 を入れました'));
    expect(calls).toContain('panel_install');
    expect(p.el.querySelector('.item .detail')!.textContent).toBe('0.2.2（最新）');
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
  });

  it('本体の確かめの結果の知らせ', () => {
    const update = item('update', 'warn', false, { kind: 'auto', setup: 'update' });
    expect(doctorNotice(null)).toBeNull();
    expect(doctorNotice({ ok: null, items: [] })).toBeNull(); // まだ確かめていない
    expect(doctorNotice({ ok: false, items: [] })).toContain('足りない');
    expect(doctorNotice({ ok: true, items: [update] })).toContain('更新があります');
    expect(doctorNotice({ ok: true, items: [item('voice', 'missing', false, null)] })).toBeNull();
  });

  it('一覧の上の知らせ（本体の状態の upkeep と、ME Hub 自身の更新）', () => {
    const up = (u: object) => ({ upkeep: { ok: true, update: false, checking: false, setup: null, ...u } });
    expect(upkeepNotice(null)).toBeNull();
    expect(upkeepNotice({})).toBeNull(); // 前の本体
    expect(upkeepNotice(up({}))).toBeNull();
    expect(upkeepNotice(up({ ok: false }))).toContain('足りない');
    expect(upkeepNotice(up({ update: true }))).toContain('更新があります');
    expect(upkeepNotice(up({ setup: 'update' }))).toContain('setup update');
    expect(upkeepNotice(up({}), true)).toContain('ME Hub');
  });
});
