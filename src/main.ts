/**
 * ME Hub の画面（設定と本体の様子）。ME Hub はメニューバーに常駐し、本体（movie-editer の serve）を見張って
 * 依頼の終わり・失敗を Mac の通知で知らせる（Rust の側、src-tauri/src/service.rs）。この画面は「ME Hub を開く」で出る。
 * - 本体の様子（つながっているか・外付けのドライブ・処理中の依頼・準備）
 * - 設定：つなぐ本体の URL・本体を動かす API の合言葉・ログイン時に起動する
 * - Studio で開く（試し）：動画名とトピックの番号から ME Studio を開く（一覧の画面を Hub に移すまでの間の確かめ用）
 * - このアプリ：版と更新
 * 閉じてもアプリは終わらない（メニューバーに残る）。終わるのはメニューバーの「終了」
 */
import { listen } from '@tauri-apps/api/event';
import './style.css';
import { studioLink } from './lib/link';
import {
  appUpdateCheck,
  appUpdateInstall,
  appVersion,
  autostartEnabled,
  inTauri,
  openStudio,
  serviceConfig,
  serviceStatus,
  setAutostart,
  setService,
  setUpdateKey,
} from './lib/native';
import { statusLines, type HubStatus } from './lib/status';

/** 人が入れた URL をそろえる（http:// とポートは省ける。例：mac-mini.local → http://mac-mini.local:8765）。空なら既定 */
export function normalizeUrl(input: string): string {
  const t = input.trim().replace(/\/+$/, '');
  if (!t) return 'http://127.0.0.1:8765';
  const u = /^https?:\/\//i.test(t) ? t : `http://${t}`;
  const [, origin, rest] = /^(https?:\/\/[^/]*)(.*)$/i.exec(u)!;
  return (/:\d+$/.test(origin) ? origin : `${origin}:8765`) + rest;
}

const $ = <T extends HTMLElement>(sel: string): T => document.querySelector<T>(sel)!;

function render(root: HTMLElement): void {
  root.innerHTML = `
    <h1>ME Hub</h1>
    <section>
      <h2>本体の様子</h2>
      <ul id="status"></ul>
    </section>
    <section>
      <h2>設定</h2>
      <label>本体の URL <input id="url" type="text" spellcheck="false" placeholder="http://127.0.0.1:8765"></label>
      <p class="hint">同じ Mac の本体なら空のまま（http://127.0.0.1:8765）。ほかの Mac なら http://&lt;名前&gt;.local:8765</p>
      <label>合言葉 <input id="key" type="password" autocomplete="off" placeholder="本体の ~/.config/shorts/update-key の中身"></label>
      <p class="hint" id="key-state"></p>
      <p><button id="save">保存する</button> <span id="saved" class="hint"></span></p>
      <label class="check"><input id="autostart" type="checkbox"> ログイン時に起動する</label>
    </section>
    <section>
      <h2>Studio で開く（試し）</h2>
      <p class="hint">ME Studio がリンクで開くかを確かめる。一覧の画面は次の段階でここに移す</p>
      <label>動画名 <input id="video" type="text" spellcheck="false" placeholder="20261028"></label>
      <label>トピック <input id="topic" type="number" min="1" step="1" value="1"></label>
      <p><button id="open">ME Studio で開く</button> <span id="open-state" class="hint"></span></p>
    </section>
    <section>
      <h2>このアプリ</h2>
      <p><span id="version"></span> <button id="check">更新を確かめる</button> <button id="install" hidden>更新する</button></p>
      <p class="hint" id="update"></p>
    </section>`;
}

function showStatus(s: HubStatus | null): void {
  const ul = $<HTMLUListElement>('#status');
  ul.replaceChildren(
    ...statusLines(s).map((t) => {
      const li = document.createElement('li');
      li.textContent = t;
      return li;
    }),
  );
}

async function main(): Promise<void> {
  const root = document.getElementById('app')!;
  render(root);
  if (!inTauri()) {
    showStatus(null);
    return;
  }
  const cfg = await serviceConfig();
  let target = cfg.url;
  $<HTMLInputElement>('#url').value = cfg.url;
  const keyState = (has: boolean): void => {
    $('#key-state').textContent = has ? '合言葉は入っています（変えるときだけ入れ直す）' : '合言葉はまだありません（同じ Mac の本体なら要りません）';
  };
  keyState(cfg.has_key);
  showStatus(await serviceStatus());
  void listen<HubStatus>('hub://status', (e) => showStatus(e.payload));

  $('#save').addEventListener('click', async () => {
    const url = normalizeUrl($<HTMLInputElement>('#url').value);
    let v = await setService(url);
    const key = $<HTMLInputElement>('#key').value;
    if (key.trim()) v = await setUpdateKey(key);
    $<HTMLInputElement>('#key').value = '';
    $<HTMLInputElement>('#url').value = v.url;
    target = v.url;
    keyState(v.has_key);
    $('#saved').textContent = '保存しました';
  });

  const auto = $<HTMLInputElement>('#autostart');
  auto.checked = await autostartEnabled().catch(() => false);
  auto.addEventListener('change', async () => {
    auto.checked = await setAutostart(auto.checked).catch(() => !auto.checked);
  });

  $('#open').addEventListener('click', async () => {
    const link = studioLink({ video: $<HTMLInputElement>('#video').value, topic: Number($<HTMLInputElement>('#topic').value), serve: target });
    const out = $('#open-state');
    if (!link) {
      out.textContent = '動画名とトピックの番号（1 以上）を入れてください';
      return;
    }
    try {
      await openStudio(link);
      out.textContent = '開きました（ME Studio に出なければ、ME Studio をアプリケーションに置いて一度起動してください）';
    } catch (e) {
      out.textContent = `開けません：${String(e)}`;
    }
  });

  $('#version').textContent = `版 ${await appVersion()}`;
  const check = async (): Promise<void> => {
    $('#update').textContent = '確かめています…';
    const u = await appUpdateCheck().catch((e) => ({ status: 'skip' as const, detail: String(e) }));
    $('#update').textContent = u.detail;
    $('#install').hidden = u.status !== 'warn';
  };
  $('#check').addEventListener('click', () => void check());
  $('#install').addEventListener('click', async () => {
    $('#update').textContent = '入れています…（終わったら起動し直します）';
    await appUpdateInstall().catch((e) => {
      $('#update').textContent = `入れられませんでした：${String(e)}`;
    });
  });
}

void main();
