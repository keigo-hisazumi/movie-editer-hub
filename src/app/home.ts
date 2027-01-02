/**
 * ME Hub の画面：上のタブ「元動画」「出力一覧」「学習」「ゴミ箱」「準備」「設定」と本体の様子。
 * （2026-12-31 に ME Studio のホームから移した。Studio は編集だけになった。2027-01-01 にタブに分けた）
 * - 元動画・出力一覧・学習：ME Viewer と同じ画面（src/screens/。Viewer は縦に並べ、Hub は 1 つずつ出す）と、
 *   動画ごとのページ。依頼を出す・取り消す・カットを捨てる・声を作り直す・
 *   カットを ME Studio で開く（mestudio:// のリンク。本体の URL も渡すので、Studio に URL の設定は要らない）
 * - 棚卸し：学び（cut_learning.md・short_learning.md）が目安を超えたら上の知らせで促し、案を作って確かめてから反映する（tidy.ts）
 * - ゴミ箱：「削除」したカットの一覧と、元の場所に戻す（trash.ts）
 * - 準備：本体が確かめた環境と、直すのを本体に頼むボタン（prepare.ts）
 * - 設定：本体の URL・合言葉・ログイン時に起動する・素材のフォルダ（folders.ts）・このアプリの版
 * - 本体の様子の 1 行（つながっているか・外付けのドライブ・処理中。設定のタブ）と、準備の知らせ（どのタブでも）
 */
import { listen } from '@tauri-apps/api/event';
import { studioLink } from '../lib/link';
import {
  appUpdateCheck,
  appVersion,
  autostartEnabled,
  inTauri,
  openStudio,
  restartBody,
  serviceConfig,
  serviceStatus,
  setAutostart,
  setService,
  setUpdateKey,
} from '../lib/native';
import { statusLines, type HubStatus } from '../lib/status';
import { esc } from '../screens/format';
import { INDEX_TABS, Screens, type IndexTab, type Route } from '../screens/screens';
import viewerCss from '../screens/style.css?raw';
import { Api, ApiError, isLocal } from './api';
import { domDialogs } from './dialogs';
import { FolderSettingsView } from './folders';
import { ApiPort } from './port';
import { Prepare } from './prepare';
import { scopeCss } from './scope-css';
import { TidyView, tidyNotice } from './tidy';
import { TrashView } from './trash';

/** 上のタブ（元動画・出力一覧・学習は一覧の画面、ほかは Hub だけの画面） */
export type HubTab = IndexTab | 'tidy' | 'trash' | 'prepare' | 'settings';
type Panel = 'tidy' | 'trash' | 'prepare' | 'settings';
export const HUB_TABS: [HubTab, string][] = [
  ...INDEX_TABS,
  ['tidy', '棚卸し'],
  ['trash', 'ゴミ箱'],
  ['prepare', '準備'],
  ['settings', '設定'],
];

export const DEFAULT_URL = 'http://127.0.0.1:8765';

/** 人が入れた URL をそろえる（http:// とポートは省ける。例：mac-mini.local → http://mac-mini.local:8765）。空なら既定 */
export function normalizeUrl(input: string): string {
  const t = input.trim().replace(/\/+$/, '');
  if (!t) return DEFAULT_URL;
  const u = /^https?:\/\//i.test(t) ? t : `http://${t}`;
  const [, origin, rest] = /^(https?:\/\/[^/]*)(.*)$/i.exec(u)!;
  return (/:\d+$/.test(origin) ? origin : `${origin}:8765`) + rest;
}

/** 本体の準備の要約（/api/status の upkeep）と ME Hub 自身の更新から、一覧の上に出す知らせ（無ければ null） */
export function upkeepNotice(api: HubStatus['api'] | undefined, appUpdate = false): string | null {
  const u = api?.upkeep;
  if (u?.setup) return `本体が準備（setup ${u.setup}）をしています`;
  if (u?.ok === false) return '本体の準備で足りないものがあります（直すまで依頼を処理できないことがあります）';
  if (u?.update) return 'movie-editer などに更新があります';
  if (appUpdate) return 'ME Hub の新しい版があります';
  return null;
}

/** 画面の見た目（Viewer の style.css を .vw の中だけに効かせる。一度だけ） */
export function installViewerCss(doc: Document = document): void {
  if (doc.getElementById('viewer-css')) return;
  const style = doc.createElement('style');
  style.id = 'viewer-css';
  style.textContent = scopeCss(viewerCss);
  doc.head.append(style);
}

/** テストで差し替えるもの */
export interface HomeDeps {
  /** つなぐ本体の URL（Rust の設定。無ければ既定） */
  url?: string;
  api?: (base: string) => Api;
  open?: (link: string) => Promise<void>;
  ask?: (text: string, ok?: string) => Promise<boolean>;
}

export class Home {
  readonly el: HTMLElement;
  readonly screens: Screens;
  readonly port: ApiPort;
  readonly prepare: Prepare;
  readonly trash: TrashView;
  readonly tidy: TidyView;
  /** いま出しているタブ */
  tab: HubTab = 'sources';
  api: Api;
  private readonly conn: HTMLElement;
  private readonly folders: FolderSettingsView;
  private status: HubStatus | null = null;
  private appUpdate = false;
  private failed = false;
  /** 上の知らせのボタンで開く画面 */
  private noticeTarget: 'prepare' | 'tidy' = 'prepare';
  /** 棚卸しの画面を読み直すかを決める、前に見た本体の様子（案の有無・処理中の依頼） */
  private tidyKey = '';

  constructor(private readonly deps: HomeDeps = {}) {
    installViewerCss();
    const makeApi = deps.api ?? ((b: string) => new Api(b));
    this.api = makeApi(normalizeUrl(deps.url ?? ''));
    this.el = document.createElement('div');
    this.el.className = 'home vw';
    this.el.innerHTML = `
      <header><nav class="hub-tabs" role="tablist">${HUB_TABS.map(
        ([t, label]) => `<button type="button" role="tab" data-tab="${t}">${label}</button>`,
      ).join('')}</nav></header>
      <main>
        <div class="notice" hidden><span class="text"></span><button type="button" class="small open-notice">準備を開く</button></div>
        <div class="status"></div>
        <div class="crumbs"><span class="crumb"></span><span class="nav"></span></div>
        <section class="conn panel" hidden>
        <div class="conn-head"><h2>設定</h2></div>
        <form class="settings">
          <h3>本体</h3>
          <div class="items">
            <div class="item"><span class="title">つながり</span><span class="detail service"><span class="line"></span></span>
              <span class="act"><button type="button" class="restart" hidden>本体を再起動</button></span></div>
            <div class="item"><span class="title">本体の URL</span>
              <span class="detail"><input name="url" spellcheck="false" placeholder="例 http://mac-mini.local:8765（同じ Mac なら空のまま）"></span>
              <span class="act"><button type="submit" class="primary">つなぐ</button></span></div>
            <div class="item"><span class="title">合言葉</span>
              <span class="detail"><input name="key" type="password" autocomplete="off"><span class="muted small key-note"></span></span>
              <span class="act"><button type="button" class="save-key">覚える</button></span></div>
          </div>
          <h3>このアプリ</h3>
          <div class="items">
            <div class="item"><span class="title">起動</span>
              <label class="detail check"><input type="checkbox" name="autostart"> ログイン時に起動する（メニューバーに常駐して、依頼の終わりを知らせる）</label><span></span></div>
            <div class="item"><span class="title">版</span><span class="detail app-version"></span><span></span></div>
          </div>
        </form></section>
        <div class="pages"></div>
      </main>`;
    this.conn = this.el.querySelector('.conn')!;
    const form = this.el.querySelector('form')!;
    const url = form.querySelector<HTMLInputElement>('[name=url]')!;
    url.value = deps.url ?? '';
    this.folders = new FolderSettingsView(() => this.api, async () => void (await this.reconnect(60)));
    this.conn.append(this.folders.el);
    this.prepare = new Prepare({ api: () => this.api, reconnect: (sec) => this.reconnect(sec) });
    this.conn.after(this.prepare.el);
    this.trash = new TrashView({ api: () => this.api, refresh: () => this.port.refresh(), warn: (t, x) => domDialogs.warn(t, x) });
    this.prepare.el.after(this.trash.el);
    this.tidy = new TidyView({ api: () => this.api, warn: (t, x) => domDialogs.warn(t, x), ask: (text, ok) => ask(text, ok) });
    this.trash.el.after(this.tidy.el);
    this.port = new ApiPort(
      () => this.api,
      () => document.visibilityState !== 'hidden' && !this.el.classList.contains('settings-open'),
    );
    const ask = deps.ask ?? ((text: string, ok = 'OK') => domDialogs.confirm('確認', text, ok));
    const open = deps.open ?? openStudio;
    this.screens = new Screens(
      { crumb: this.el.querySelector('.crumb')!, nav: this.el.querySelector('.nav')!, body: this.el.querySelector('.pages')! },
      {
        port: this.port,
        base: '',
        home: ['出力一覧', '?'],
        navigate: true,
        tabbed: true,
        onTab: (tab) => this.markTab(tab),
        sourcesNote: '本体（serve）が、依頼を 1 本ずつ順に処理します。',
        ask,
        warn: (title, text) => domDialogs.warn(title, text),
        errorText: (e) => (e instanceof Error ? e.message : String(e)),
        actions: {
          open: (name, topic) => {
            const link = studioLink({ video: name, topic, serve: this.api.base });
            if (link) void open(link).catch((e: unknown) => domDialogs.warn('ME Studio を開けません', String(e)));
          },
          remove: async (name, topic) => {
            try {
              await this.api.deleteTopic(name, topic);
            } catch (e) {
              if (e instanceof ApiError && e.status === 404 && e.message === '見つかりません') {
                throw new Error('本体が古いため削除できません。「準備」で movie-editer を更新し、本体を起動し直してください。');
              }
              throw e;
            }
          },
          cancel: (id) => this.port.cancel(id),
          voice: true,
        },
      },
    );
    // 上の帯の高さ（ボタンの帯・# の移動先が隠れないように。Viewer と同じ --head-h）
    const header = this.el.querySelector('header')!;
    if (typeof ResizeObserver !== 'undefined') {
      new ResizeObserver(() => this.el.style.setProperty('--head-h', `${header.offsetHeight}px`)).observe(header);
    }
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      void this.connect(url.value).then((ok) => ok && this.showPanel(null));
    });
    form.querySelector('.save-key')!.addEventListener('click', () => void this.saveKey());
    const auto = form.querySelector<HTMLInputElement>('[name=autostart]')!;
    auto.addEventListener('change', async () => {
      auto.checked = await setAutostart(auto.checked).catch(() => !auto.checked);
    });
    this.el.querySelector('.restart')!.addEventListener('click', () => void this.restart());
    for (const b of this.el.querySelectorAll<HTMLButtonElement>('.hub-tabs button')) {
      b.addEventListener('click', () => this.select(b.dataset.tab as HubTab));
    }
    this.el.querySelector('.open-notice')!.addEventListener('click', () => this.select(this.noticeTarget));
    this.markTab(this.tab);
    if (inTauri()) {
      void listen<HubStatus>('hub://status', (e) => this.showService(e.payload));
      void serviceStatus().then((s) => this.showService(s));
      void appUpdateCheck()
        .then((i) => {
          this.appUpdate = i.status === 'warn';
          this.showService(this.status);
        })
        .catch(() => undefined);
    }
  }

  /** 一覧でない画面（ゴミ箱・準備・設定）を開いているか */
  get panelOpen(): boolean {
    return !this.conn.hidden || !this.prepare.el.hidden || !this.trash.el.hidden || !this.tidy.el.hidden;
  }

  /** 上のタブを押した */
  select(tab: HubTab): void {
    if (tab === 'settings') return this.openSettings();
    if (tab === 'prepare') return this.openPrepare();
    if (tab === 'trash') {
      this.showPanel('trash');
      void this.trash.load();
      return;
    }
    if (tab === 'tidy') {
      this.showPanel('tidy');
      void this.tidy.load();
      return;
    }
    const wasPanel = this.panelOpen;
    this.showPanel(null, tab);
    if (!wasPanel || this.screens.route.kind !== 'index' || this.screens.tab !== tab) this.screens.setTab(tab);
  }

  /** 押したように見せるタブ */
  private markTab(tab: HubTab): void {
    this.tab = tab;
    for (const b of this.el.querySelectorAll<HTMLButtonElement>('.hub-tabs button')) {
      const on = b.dataset.tab === tab;
      b.classList.toggle('on', on);
      b.setAttribute('aria-selected', String(on));
    }
  }

  /** 一覧を出す（行き先のページ） */
  go(route: Route = { kind: 'index' }, hash = ''): void {
    this.screens.go(route, hash);
  }

  openSettings(): void {
    this.showPanel('settings');
    void this.folders.load();
    void this.showKey();
    if (inTauri()) {
      const auto = this.el.querySelector<HTMLInputElement>('[name=autostart]')!;
      void autostartEnabled().then((on) => (auto.checked = on)).catch(() => undefined);
      void appVersion().then((v) => (this.el.querySelector('.app-version')!.textContent = `ME Hub ${v}（更新は「準備」のタブ）`));
    }
  }

  openPrepare(): void {
    this.showPanel('prepare');
    void this.prepare.load();
  }

  /** Hub だけの画面（panel）か、一覧の画面（null。そのときのタブは tab、無ければ一覧の今のタブ）にする */
  showPanel(panel: Panel | null, tab: IndexTab = this.screens.tab): void {
    const was = this.panelOpen;
    this.conn.hidden = panel !== 'settings';
    this.prepare.el.hidden = panel !== 'prepare';
    this.trash.el.hidden = panel !== 'trash';
    this.tidy.el.hidden = panel !== 'tidy';
    const open = panel !== null;
    this.el.classList.toggle('settings-open', open);
    for (const el of [this.screens.body, this.el.querySelector<HTMLElement>('.crumbs')!]) el.hidden = open;
    this.markTab(panel ?? tab);
    if (open) this.el.scrollTop = 0;
    else if (was) this.port.refresh();
  }

  private async showKey(): Promise<void> {
    const key = this.el.querySelector<HTMLInputElement>('[name=key]')!;
    const c = inTauri() ? await serviceConfig().catch(() => null) : null;
    key.placeholder = c?.has_key
      ? '（入れてあります。変えるときだけ）'
      : isLocal(this.api.base)
        ? '同じ Mac の本体なら空でよい（本体の合言葉のファイルを読みます）'
        : '本体の Mac の ~/.config/shorts/update-key の中身';
  }

  private async saveKey(): Promise<void> {
    const key = this.el.querySelector<HTMLInputElement>('[name=key]')!;
    const note = this.el.querySelector<HTMLElement>('.key-note')!;
    if (!inTauri() || !key.value.trim()) return;
    try {
      await setUpdateKey(key.value);
      key.value = '';
      note.textContent = '覚えました（本体を起動し直す・準備を頼むときに使います）';
      await this.showKey();
    } catch (e) {
      note.textContent = `覚えられませんでした：${String(e)}`;
    }
  }

  private setStatus(text: string, error = false): void {
    const el = this.el.querySelector<HTMLElement>('.status')!;
    el.textContent = text;
    el.classList.toggle('error', error);
    el.hidden = !text;
  }

  /** つなぐ本体を変えて（Rust の設定に保存して）一覧を読み直す。つながれば true */
  async connect(input: string): Promise<boolean> {
    const url = normalizeUrl(input);
    if (inTauri()) await setService(url).catch(() => undefined);
    this.api = (this.deps.api ?? ((b: string) => new Api(b)))(url);
    (this.el.querySelector('[name=url]') as HTMLInputElement).value = url === DEFAULT_URL ? '' : url;
    return this.reconnect(5);
  }

  /** 本体につながるまで waitSec 秒まで待って、一覧を読み直す */
  async reconnect(waitSec = 5): Promise<boolean> {
    this.setStatus('つないでいます…');
    for (let n = 0; ; n++) {
      try {
        await this.api.status();
        break;
      } catch {
        if (n >= waitSec) {
          this.failed = true;
          this.setStatus(
            isLocal(this.api.base)
              ? `${this.api.base} の本体につながりません。この Mac に本体が常駐しているか（movie-editer のフォルダで .venv/bin/python -m shorts setup service）を確かめてください`
              : `${this.api.base} の本体につながりません。本体の Mac が起きているか、同じ LAN にいるか、` +
                  'この Mac のシステム設定 ▸ プライバシーとセキュリティ ▸ ローカルネットワーク で ME Hub を許しているかを確かめてください',
            true,
          );
          return false;
        }
        await new Promise((r) => setTimeout(r, 1000));
      }
    }
    this.failed = false;
    this.setStatus('');
    await this.port.refreshAll();
    return true;
  }

  /** 本体の様子（Rust の見張りから） */
  showService(s: HubStatus | null): void {
    this.status = s;
    const lines = s && s.mode !== 'off' ? statusLines(s) : [];
    this.el.querySelector('.service .line')!.innerHTML = lines.map(esc).join('・');
    const bad = s?.mode === 'disconnected' || (s?.api?.storage && !s.api.storage.ok);
    this.el.querySelector('.service')!.classList.toggle('warn', !!bad || !!s?.api?.outdated);
    const up = s?.mode === 'connected' ? upkeepNotice(s.api, this.appUpdate) : this.appUpdate ? upkeepNotice(null, true) : null;
    // 準備の知らせが先。無ければ学びの棚卸し（目安を超えた・案ができた）
    const tidy = s?.mode === 'connected' && !up ? tidyNotice(s.api?.learning) : null;
    const text = up ?? tidy;
    this.noticeTarget = up ? 'prepare' : 'tidy';
    const notice = this.el.querySelector<HTMLElement>('.notice')!;
    notice.hidden = !text;
    notice.classList.toggle('error', !!up && s?.api?.upkeep?.ok === false);
    notice.querySelector('.text')!.textContent = text ?? '';
    notice.querySelector('.open-notice')!.textContent = up ? '準備を開く' : '棚卸しを開く';
    // 棚卸しの画面を開いている間に、案ができた・依頼が終わった：読み直す
    const run = s?.api?.jobs?.running;
    const key = JSON.stringify([s?.api?.learning?.draft, s?.api?.learning?.due, run?.action === 'tidy' ? run.id : '', s?.api?.jobs?.last?.finished]);
    if (key !== this.tidyKey) {
      const first = !this.tidyKey;
      this.tidyKey = key;
      if (!first && !this.tidy.el.hidden) void this.tidy.load();
    }
    this.el.querySelector<HTMLButtonElement>('.restart')!.hidden = !(s?.mode === 'connected' && !!s.api?.restart && !!s.api?.outdated);
    // つながらなかった本体につながった（スリープから戻った・ドライブがつながったなど）：一覧を読み直す
    if (s?.mode === 'connected' && this.failed) void this.reconnect(0);
  }

  private async restart(): Promise<void> {
    try {
      await restartBody();
    } catch (e) {
      await domDialogs.warn('本体を起動し直せませんでした', String(e));
      return;
    }
    this.setStatus('本体を起動し直しています…');
    await new Promise((r) => setTimeout(r, 2000));
    await this.reconnect(40);
  }
}
