/**
 * 「ゴミ箱」：「削除」で出力フォルダの _ゴミ箱 に移したカット（topic_XX/）の一覧（本体の `GET /api/trash`）と、
 * 元の場所に戻すボタン（`POST /api/trash/restore`）。移してから 30 日たつと本体が消す（movie-editer の shorts/trash.py）。
 * 元の場所に同じ名前のもの（作り直したカット）があるときは戻せない（今あるものを削除してから戻す）。
 */
import type { TrashItem } from 'movie-editer-schema';
import { esc, localTime } from '../screens/format';
import { ApiError, type Api } from './api';

export interface TrashHost {
  api(): Api;
  /** 戻したあと、一覧（元動画・出力一覧）を読み直す */
  refresh(): void;
  warn(title: string, text: string): Promise<void> | void;
}

/** あと何日で消えるか（今日中なら 0） */
export function daysLeft(expires: string, now = Date.now()): number {
  return Math.max(0, Math.floor((new Date(expires).getTime() - now) / 86_400_000));
}

/** ゴミ箱の表（無ければその旨） */
export function trashBody(items: TrashItem[], now = Date.now()): string {
  if (!items.length) {
    return "<p class=muted>ゴミ箱は空です。「削除」したカットはここに入り、30 日たつと本体が消します。</p>";
  }
  const rows = items.map((i) => {
    const what = i.topic !== null ? `トピック ${i.topic}${i.title ? `　${esc(i.title)}` : ''}` : esc(i.path);
    const left = daysLeft(i.expires, now);
    const button = i.conflict
      ? `<button type=button disabled title="元の場所にもう ${esc(i.path.split('/').pop() ?? '')} があります。今あるものを削除してから戻してください">戻せません</button>`
      : `<button type=button data-restore="${esc(i.id)}">戻す</button>`;
    return (
      `<tr><td>${esc(i.video)}</td><td class=wide>${what}</td>` +
      `<td class='t muted small'>${esc(localTime(i.moved))}</td>` +
      `<td class='t small${left <= 3 ? ' warn' : ''}'>${left ? `あと ${left} 日` : '今日'}</td><td>${button}</td></tr>`
    );
  });
  return (
    '<div class=scroll><table><thead><tr><th>動画</th><th>カット</th><th>削除した日時</th><th>消えるまで</th><th></th></tr></thead><tbody>' +
    rows.join('') +
    '</tbody></table></div>' +
    "<p class='muted small'>戻すと、元の場所（出力フォルダの 動画名/topic_XX）に戻り、一覧にまた出ます。同じトピックのカットを作り直していると戻せません。</p>"
  );
}

export class TrashView {
  readonly el: HTMLElement;
  private readonly list: HTMLElement;

  constructor(private readonly host: TrashHost) {
    this.el = document.createElement('section');
    this.el.className = 'trash panel';
    this.el.hidden = true;
    this.el.innerHTML = `
      <div class="conn-head"><h2>ゴミ箱</h2><span class="grow"></span><button type="button" class="reload">読み直す</button></div>
      <div class="list"></div>`;
    this.list = this.el.querySelector('.list')!;
    this.el.querySelector('.reload')!.addEventListener('click', () => void this.load());
    this.list.addEventListener('click', (e) => {
      const b = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-restore]');
      if (b) void this.restore(b.dataset.restore!, b);
    });
  }

  async load(): Promise<void> {
    if (!this.list.innerHTML) this.list.innerHTML = '<p class=muted>読み込み中…</p>';
    try {
      this.list.innerHTML = trashBody(await this.host.api().trash());
    } catch (e) {
      const old = e instanceof ApiError && e.status === 404;
      this.list.innerHTML = `<p class=err>${esc(
        old
          ? '本体が古いためゴミ箱を出せません。「準備」で movie-editer を更新し、本体を起動し直してください。'
          : `ゴミ箱を読めません：${e instanceof Error ? e.message : String(e)}`,
      )}</p>`;
    }
  }

  async restore(id: string, button?: HTMLButtonElement): Promise<boolean> {
    if (button) button.disabled = true;
    try {
      await this.host.api().restoreTrash(id);
    } catch (e) {
      if (button) button.disabled = false;
      await this.host.warn('戻せませんでした', e instanceof Error ? e.message : String(e));
      await this.load();
      return false;
    }
    this.host.refresh();
    await this.load();
    return true;
  }
}
