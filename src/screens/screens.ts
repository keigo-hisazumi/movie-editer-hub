/**
 * 一覧の画面（元動画・出力一覧・学び／動画ごとのページ）を描き、ボタンで依頼を出す。ME Hub と ME Viewer が同じこれを使う
 * （画面の正本は movie-editer-hub。Viewer は package.json でこのリポジトリを pin して読み込む）。
 *
 * 画面はデータの取り方を知らない。渡された「データの窓口」（ScreenPort）から読み・依頼を出し、
 * 「できること」（ScreenActions。Hub だけ：開く・削除・取り消す・声を作り直す）を見てボタンを描く。
 * - Hub：窓口は本体の API（src/app/port.ts）。できることは全部。リンクは画面の中で移る（navigate）
 * - Viewer：窓口は Firestore（Viewer の firebase.ts）。できることは無し。リンクは普通のページの移動（?v=動画名）
 */
import { FoldState, reveal } from './fold';
import { esc } from './format';
import { learningBody } from './learning';
import { indexBody, videoBody } from './render';
import { parseSources, requestsBody, sourcesBody } from './sources';
import { topicCuts, videoRequests, type Caps, type StageCtx } from './stages';
import { SCHEMA, type LearningDoc, type RequestAction, type RequestDoc, type SourcesDoc, type TopicCut, type VideoData, type VideoDoc } from './types';

/** 見張りをやめる */
export type Stop = () => void;

/** データの窓口。on… は読めたとき・変わったときに cb を呼び、戻り値で見張りをやめる */
export interface ScreenPort {
  /** 出力一覧（Viewer は開いたときに 1 回、Hub は読み直すたび） */
  onVideos(cb: (docs: VideoDoc[]) => void, onError: (e: Error) => void): Stop;
  /** 動画 1 本（無ければ null） */
  onVideo(name: string, cb: (d: VideoDoc | null) => void, onError: (e: Error) => void): Stop;
  /** 元動画の一覧 */
  onSources(cb: (d: SourcesDoc | null) => void, onError: (e: Error) => void): Stop;
  /** 依頼（新しい順） */
  onRequests(cb: (r: RequestDoc[]) => void, onError: (e: Error) => void): Stop;
  /** 出力フォルダ直下の学び */
  onLearning(cb: (d: LearningDoc | null) => void, onError: (e: Error) => void): Stop;
  /** 依頼を出す */
  addRequest(action: RequestAction, video: string, topics?: number[]): Promise<unknown>;
  /** 「一覧を更新」で読み直す（Hub）。無ければ一覧の更新（scan）を依頼する（Viewer） */
  refresh?(): void;
}

/** Hub だけのこと（無いものはボタンを描かない） */
export interface ScreenActions {
  /** カットを ME Studio で開く */
  open?(name: string, topic: number): void;
  /** カット（topic_XX/）を捨てる（確かめは画面がする）。できなければ例外（理由） */
  remove?(name: string, topic: number): Promise<void>;
  /** 待ちの依頼を取り消す */
  cancel?(id: string): Promise<void>;
  /** remove が無いとき、「削除」を依頼（delete）で頼む（Viewer。Mac の本体が _ゴミ箱 に移す） */
  removeByRequest?: boolean;
  /** 「声を作り直す」を出す（依頼は addRequest の voice） */
  voice?: boolean;
}

type ErrKey = 'sources' | 'videos' | 'learning' | 'video';

export type Route = { kind: 'index' } | { kind: 'video'; name: string };

/** 一覧のページの箱（tabbed のときは 1 つずつ出す） */
export type IndexTab = 'sources' | 'requests' | 'outputs' | 'learning';
/** tabbed のときのタブ（Viewer は「元動画」の下に依頼を付けて縦に並べる） */
export const INDEX_TABS: [IndexTab, string][] = [
  ['sources', '動画一覧'],
  ['requests', '依頼'],
  ['outputs', '出力一覧'],
  ['learning', '学習'],
];

export interface ScreenOptions {
  port: ScreenPort;
  actions?: ScreenActions;
  /** 動画ページへのリンクの前に付けるもの（Viewer は GitHub Pages のパス、Hub は空） */
  base: string;
  /** パンくずの先頭（[文字, リンク]） */
  home: [string, string];
  /** 確かめる（OK なら true） */
  ask(text: string, ok?: string): Promise<boolean>;
  /** できなかったことを知らせる */
  warn(title: string, text: string): Promise<void> | void;
  /** 読めない・頼めないときの理由の文 */
  errorText(e: unknown): string;
  /** 元動画の一覧の上の説明（無ければ Viewer の説明） */
  sourcesNote?: string;
  /** リンク（?v=…）を画面の中で移る（Hub）。false ならブラウザが移る（Viewer） */
  navigate?: boolean;
  /** 一覧のページを 3 つの箱の 1 つずつにする（Hub。どれを出すかは tab。上の # の移動先は出さない）。false なら縦に並べる（Viewer） */
  tabbed?: boolean;
  /** tabbed で、タブの帯を画面（nav）に描く（Viewer）。false なら描かない（Hub は自分の上のタブを持つ） */
  tabLinks?: boolean;
  /** tabbed で、出す箱が画面の中のリンク（#learning など）で変わった（Hub は上のタブを合わせる） */
  onTab?(tab: IndexTab): void;
  /** 動画ページのタブの題が変わった（Viewer はタブの題にする） */
  onTitle?(name: string | null): void;
}

/** ?v=動画名 のリンク（videoUrl）から行き先を読む。ページの外へのリンクは null */
export function routeOf(href: string): { route: Route; hash: string } | null {
  if (!href.startsWith('?') && href !== '' && !href.startsWith('/')) return null;
  const [path, hash = ''] = href.split('#');
  const name = new URLSearchParams(path.replace(/^[^?]*/, '')).get('v');
  return { route: name ? { kind: 'video', name } : { kind: 'index' }, hash: decodeURIComponent(hash) };
}

/** トピック番号 → カットを捨てるときの確かめの文 */
export function removeText(topic: number, tc: TopicCut | undefined): string {
  const dir = tc?.name ?? `topic_${String(topic).padStart(2, '0')}`;
  const parts = ['カットの XML・編集の記録（字幕の直しも）'];
  if (tc?.memo) parts.push('ショート');
  if (tc?.learn) parts.push('学習の記録（学んだことは cut_learning.md などに残ります）');
  parts.push('Premiere のプロジェクト');
  return `トピック ${topic} のカット（${dir}/ の中身すべて：${parts.join('・')}）を出力フォルダの _ゴミ箱 に移します。よいですか？\n（30 日たつと消えます。それまでは ME Hub の「ゴミ箱」から戻せます）`;
}

/** トピック番号 → カットを作り直すときの確かめの文（今のカットをゴミ箱に移してから /cut） */
export function recutText(topic: number, tc: TopicCut | undefined): string {
  const dir = tc?.name ?? `topic_${String(topic).padStart(2, '0')}`;
  return (
    `トピック ${topic} のカットを作り直します。今のカット（${dir}/ の中身すべて：studio で直した字幕も）を出力フォルダの _ゴミ箱 に移してから、新しく作ります。よいですか？\n` +
    '（30 日たつと消えます。それまでは ME Hub の「ゴミ箱」から戻せます）'
  );
}

export class Screens {
  readonly crumb: HTMLElement;
  readonly nav: HTMLElement;
  readonly body: HTMLElement;
  route: Route = { kind: 'index' };
  /** tabbed のとき、一覧のページで出す箱（Hub のタブ） */
  tab: IndexTab = 'sources';
  private stops: Stop[] = [];
  private stopTrack: Stop = () => undefined;
  private folds: FoldState | null = null;
  private readonly checked = new Set<number>();
  private open: Set<string> | null = null; // 元動画の開いているフォルダ
  private readonly expanded = new Set<string>(); // 「一覧を見る」を開いている動画（動画名）
  private pendingHash = '';
  // 一覧のページ
  private videos: VideoDoc[] | undefined;
  private sources: SourcesDoc | null | undefined;
  private requests: RequestDoc[] | undefined;
  private learning: LearningDoc | null | undefined;
  private errors: Partial<Record<ErrKey, string>> = {};
  // 動画のページ
  private video: VideoDoc | null | undefined;
  private data: VideoData | null = null;
  private ctx: StageCtx | null = null;
  private html = '';
  private readonly caps: Caps;

  constructor(
    els: { crumb: HTMLElement; nav: HTMLElement; body: HTMLElement },
    private readonly opts: ScreenOptions,
  ) {
    this.crumb = els.crumb;
    this.nav = els.nav;
    this.body = els.body;
    const a = opts.actions ?? {};
    this.caps = { open: !!a.open, remove: !!a.remove || !!a.removeByRequest, cancel: !!a.cancel, voice: !!a.voice };
    for (const el of new Set([this.crumb, this.nav, this.body])) el.addEventListener('click', (e) => this.onClick(e));
    this.body.addEventListener('change', (e) => this.onChange(e));
    // 元動画のフォルダの開け閉めを覚える（toggle は伝わらない（バブリングしない）ので capture で拾う）
    this.body.addEventListener(
      'toggle',
      (ev) => {
        const el = ev.target as HTMLElement;
        if (!(el instanceof HTMLDetailsElement) || el.dataset.folder === undefined) return;
        this.open = new Set(
          [...this.body.querySelectorAll<HTMLDetailsElement>('details[data-folder]')].filter((d) => d.open).map((d) => d.dataset.folder!),
        );
      },
      true,
    );
  }

  /** 行き先のページにして、データを見張り始める（前のページの見張りはやめる） */
  go(route: Route, hash = ''): void {
    this.stop();
    this.route = route;
    // tabbed：一覧のページの #sources などはタブ（Viewer は再読み込み・戻るでタブを残すため URL の # に入れる）
    const hashTab = INDEX_TABS.find(([t]) => t === hash)?.[0];
    if (this.opts.tabbed && route.kind === 'index' && hashTab) {
      this.tab = hashTab;
      hash = '';
    }
    this.pendingHash = hash;
    this.checked.clear();
    this.errors = {};
    this.videos = this.sources = this.requests = this.learning = this.video = undefined;
    this.html = '';
    this.folds = route.kind === 'video' ? new FoldState(route.name) : null;
    this.stopTrack = this.folds?.track(this.body) ?? (() => undefined);
    this.opts.onTitle?.(route.kind === 'video' ? route.name : null);
    this.body.closest('.vw')?.scrollTo?.(0, 0);
    const p = this.opts.port;
    const err = (key: ErrKey) => (e: Error) => {
      this.errors[key] = this.opts.errorText(e);
      this.draw();
    };
    const set = (f: () => void) => () => {
      f();
      this.draw();
    };
    this.stops.push(p.onSources((d) => set(() => ((this.sources = d), delete this.errors.sources))(), err('sources')));
    this.stops.push(p.onRequests((r) => set(() => ((this.requests = r), delete this.errors.sources))(), err('sources')));
    if (route.kind === 'index') {
      this.stops.push(p.onVideos((d) => set(() => ((this.videos = d), delete this.errors.videos))(), err('videos')));
      this.stops.push(p.onLearning((d) => set(() => ((this.learning = d), delete this.errors.learning))(), err('learning')));
    } else {
      this.stops.push(p.onVideo(route.name, (d) => set(() => ((this.video = d), delete this.errors.video))(), err('video')));
    }
    this.draw();
  }

  /** tabbed のとき、一覧のページの出す箱を変える（動画のページにいれば一覧に戻る） */
  setTab(tab: IndexTab): void {
    this.tab = tab;
    if (this.route.kind === 'index') this.draw();
    else this.go({ kind: 'index' });
    this.body.closest('.vw')?.scrollTo?.(0, 0);
  }

  /** 見張りをやめる */
  stop(): void {
    this.stops.forEach((s) => s());
    this.stops = [];
    this.stopTrack();
    this.stopTrack = () => undefined;
  }

  private drawFrame(crumbs: [string, string | null][], tabs: [string, string][]): void {
    // tabbed：一覧のページのパンくずは、Viewer は先頭（アプリの名前）だけ、Hub は無し（上のタブが代わり）。
    // 動画のページは今のタブに戻るリンクを付ける（Hub は ?（タブはそのまま）、Viewer は <base>#<タブ>）
    let heads: [string, string | null][] = [this.opts.home];
    if (this.opts.tabbed) {
      const label = INDEX_TABS.find(([t]) => t === this.tab)![1];
      if (!crumbs.length) {
        heads = this.opts.tabLinks ? [this.opts.home] : [];
        tabs = this.opts.tabLinks ? INDEX_TABS.map(([t, l]) => [l, t]) : [];
      } else heads = this.opts.tabLinks ? [this.opts.home, [label, `${this.opts.base}#${this.tab}`]] : [[label, '?']];
    }
    this.crumb.innerHTML = [...heads, ...crumbs]
      .map(([t, u]) => (u !== null ? `<a href="${esc(u)}">${esc(t)}</a>` : esc(t)))
      .join(' / ');
    const on = (a: string) => (this.opts.tabbed && !crumbs.length && a === this.tab ? ' class=on aria-current=page' : '');
    this.nav.innerHTML = tabs.length
      ? '<nav class=tabs>' + tabs.map(([t, a]) => `<a href="#${esc(a)}"${on(a)}>${esc(t)}</a>`).join('') + '</nav>'
      : '';
  }

  /** 描く（変わったところだけ。スクロール・開け閉めを崩さない） */
  draw(): void {
    if (this.route.kind === 'index') this.drawIndex();
    else this.drawVideo(this.route.name);
    if (this.pendingHash && this.ready()) {
      reveal(this.pendingHash)?.scrollIntoView();
      this.pendingHash = '';
    }
  }

  /** # の位置へ移ってよいほど読めたか */
  private ready(): boolean {
    return this.route.kind === 'index' ? this.videos !== undefined : this.video !== undefined;
  }

  /** 一覧のページ：元動画・依頼（tabbed のときだけ別の箱）・出力一覧・学びの箱を、それぞれ変わったときだけ描き直す（tabbed なら tab の箱だけ見せる） */
  private drawIndex(): void {
    this.drawFrame([], [
      ['元動画', 'sources'],
      ['出力一覧', 'outputs'],
      ['学習', 'learning'],
    ]);
    if (!this.body.querySelector(':scope > #sources-box')) {
      this.body.innerHTML = '<div id=sources-box></div><div id=requests-box></div><div id=outputs-box></div><div id=learning-box></div>';
    }
    for (const [t] of INDEX_TABS) {
      this.body.querySelector<HTMLElement>(`:scope > #${t}-box`)!.hidden = !!this.opts.tabbed && t !== this.tab;
    }
    const box = (id: string, html: string) => {
      const el = this.body.querySelector<HTMLElement>(`:scope > #${id}`)!;
      if (el.dataset.html !== html) {
        el.innerHTML = html;
        el.dataset.html = html;
      }
    };
    const outputs = new Set((this.videos ?? []).map((d) => d.name));
    const list = { data: this.videoData(), expanded: this.expanded, requests: this.requests ?? [], caps: this.caps };
    box(
      'sources-box',
      this.errors.sources
        ? `<h2 id=sources>元動画</h2><p class=err>${esc(this.errors.sources)}</p>`
        : this.sources === undefined || this.requests === undefined
          ? '<p class=muted>元動画を読み込み中…</p>'
          : sourcesBody(this.sources, this.requests, this.opts.base, outputs, this.open, {
              note: this.opts.sourcesNote,
              reloadOnly: !!this.opts.port.refresh,
              caps: this.caps,
              list,
              ...(this.opts.tabbed ? { title: '動画一覧', noHistory: true } : {}),
            }),
    );
    box(
      'requests-box',
      !this.opts.tabbed
        ? ''
        : this.errors.sources
          ? `<h2 id=requests>依頼</h2><p class=err>${esc(this.errors.sources)}</p>`
          : this.requests === undefined
            ? '<p class=muted>依頼を読み込み中…</p>'
            : requestsBody(this.requests, this.opts.base, this.caps, 'まだ依頼はありません。'),
    );
    box(
      'outputs-box',
      this.errors.videos
        ? `<h2 id=outputs>出力一覧</h2><p class=err>${esc(this.errors.videos)}</p>`
        : this.videos === undefined
          ? '<p class=muted>読み込み中…</p>'
          : indexBody(this.videos, this.opts.base),
    );
    box(
      'learning-box',
      this.errors.learning ? `<h2 id=learning>学習</h2><p class=err>${esc(this.errors.learning)}</p>` : learningBody(this.learning),
    );
  }

  /** 出力一覧の動画名 → data（読めないもの・新しい形式のものは入れない） */
  private videoData(): Map<string, VideoData> {
    const m = new Map<string, VideoData>();
    for (const d of this.videos ?? []) {
      try {
        const v = JSON.parse(d.data) as VideoData;
        if (v.schema <= SCHEMA) m.set(d.name, v);
      } catch {
        // 読めない動画は一覧を出さない
      }
    }
    return m;
  }

  private drawVideo(name: string): void {
    let html: string;
    let tabs: [string, string][] = [];
    this.data = null;
    this.ctx = null;
    if (this.errors.video) {
      html = `<p class=err>${esc(this.errors.video)}</p>`;
    } else if (this.video === undefined) {
      html = '<p class=muted>読み込み中…</p>';
    } else if (!this.video) {
      html = `<h1>${esc(name)}</h1><p class=muted>見つかりません。</p>`;
    } else {
      const data = JSON.parse(this.video.data) as VideoData;
      if (data.schema > SCHEMA) {
        html = `<h1>${esc(name)}</h1><p class=err>新しい形式のデータです。アプリを更新してください。</p>`;
      } else {
        this.data = data;
        if (this.sources !== undefined && this.requests !== undefined) {
          const rel = parseSources(this.sources).find((s) => s.name === name)?.rel ?? null;
          this.ctx = { rel, requests: videoRequests(this.requests, rel, name), checked: this.checked, caps: this.caps };
        }
        html = videoBody(data, this.ctx, this.opts.base);
        tabs = [
          ['トピック', 'topics'],
          ['カット', 'cuts'],
          ['学習', 'learn'],
        ];
      }
    }
    this.drawFrame([[name, null]], tabs);
    if (html === this.html) return;
    this.html = html;
    this.body.innerHTML = html;
    this.folds?.apply(this.body);
  }

  private onChange(ev: Event): void {
    const box = ev.target as HTMLInputElement;
    if (box.dataset.topic === undefined) return;
    const t = Number(box.dataset.topic);
    if (box.checked) this.checked.add(t);
    else this.checked.delete(t);
    this.draw();
  }

  private onClick(ev: Event): void {
    const target = ev.target as HTMLElement;
    const a = target.closest<HTMLAnchorElement>('a[href]');
    if (a) {
      const href = a.getAttribute('href') ?? '';
      if (href.startsWith('#')) {
        // tabbed：一覧の箱（#learning など）へのリンクは、その箱のタブに移る
        const tab = INDEX_TABS.find(([t]) => t === href.slice(1))?.[0];
        if (this.opts.tabbed && tab) {
          ev.preventDefault();
          this.setTab(tab);
          this.opts.onTab?.(tab);
          // Viewer：再読み込み・戻るで同じタブを開くよう、URL の # にする（ページは移らない）
          if (!this.opts.navigate) history.replaceState(null, '', `${location.pathname}${location.search}#${tab}`);
          return;
        }
        // ページの中の移動：行き先がたたんであれば開く
        const el = reveal(decodeURIComponent(href.slice(1)));
        if (this.opts.navigate) {
          ev.preventDefault();
          el?.scrollIntoView();
        }
        return;
      }
      if (!this.opts.navigate) return;
      const r = routeOf(href);
      if (!r) return;
      ev.preventDefault(); // 画面（WebView）ごと移らないように、自分で移る
      this.go(r.route, r.hash);
      return;
    }
    const button = target.closest<HTMLButtonElement>('button');
    if (!button) return;
    const d = button.dataset;
    const act = this.opts.actions ?? {};
    if (d.foldAll && this.folds) {
      this.folds.setAll(this.body, d.foldAll);
      return;
    }
    // 動画一覧の「一覧を見る」の行のボタンは data-name・data-video（元動画の相対パス）を持つ
    const name = d.name ?? (this.route.kind === 'video' ? this.route.name : null);
    if (d.list !== undefined) {
      if (this.expanded.has(d.list)) this.expanded.delete(d.list);
      else this.expanded.add(d.list);
      this.draw();
      return;
    }
    if (d.open !== undefined && act.open && name) {
      ev.preventDefault(); // カードの summary の中なので、開け閉めしない
      act.open(name, Number(d.open));
      return;
    }
    if (d.delete !== undefined && this.caps.remove && name) {
      ev.preventDefault();
      void this.remove(name, Number(d.delete), button, d.video ?? this.ctx?.rel ?? null);
      return;
    }
    if (d.cancel && act.cancel) {
      button.disabled = true;
      void act.cancel(d.cancel).catch((e: unknown) => {
        button.disabled = false;
        void this.opts.warn('取り消せませんでした', this.opts.errorText(e));
      });
      return;
    }
    if (d.request === 'scan') {
      button.disabled = true;
      if (this.opts.port.refresh) this.opts.port.refresh();
      else void this.send('scan', '', undefined, button);
      return;
    }
    if (d.voice !== undefined && act.voice && this.route.kind === 'video' && this.ctx?.rel) {
      const rel = this.ctx.rel;
      const name = this.route.name;
      void (async () => {
        const ok = await this.opts.ask(
          `${name} の声（_voice）を作り直します。数分かかり、_voice_v2 のように版の付いた新しいファイルになります（今のファイルは残ります）。` +
            '作ったショート（Premiere のプロジェクト）は前の声のままです。新しい声にするには、この後でショートを作り直してください。よいですか？',
        );
        if (ok) await this.send('voice', rel, undefined, button);
      })();
      return;
    }
    if (d.request === 'topics') {
      const video = d.video ?? '';
      const warn = 'トピックの番号が変わると、作ったカット（topic_XX/）と合わなくなります。';
      void (async () => {
        if (d.redo && !(await this.opts.ask(`${video} のトピック（topics.yaml）を作り直します（今のファイルは書き換わります）。${warn}よいですか？`))) return;
        await this.send('topics', video, undefined, button);
      })();
      return;
    }
    if (d.recut !== undefined && d.video && name) {
      // 動画一覧の「一覧を見る」の「作り直す」（Hub も Viewer も依頼 recut）
      const topic = Number(d.recut);
      const video = d.video;
      const tc = this.videoData().get(name) ? topicCuts(this.videoData().get(name)!).get(topic) : undefined;
      void (async () => {
        if (!(await this.opts.ask(recutText(topic, tc), '作り直す'))) return;
        await this.send('recut', video, [topic], button);
      })();
      return;
    }
    if (d.stage === 'learn' && d.video && d.name) {
      // 動画一覧の「一覧を見る」の「学習」
      void this.send('learn', d.video, [Number(d.topic)], button);
      return;
    }
    if (!d.stage || !this.data || !this.ctx?.rel) return;
    const cuts = topicCuts(this.data);
    const rel = this.ctx.rel;
    if (d.stage === 'cut') {
      const topics = [...this.checked].sort((x, y) => x - y);
      if (!topics.length) return;
      const made = topics.filter((t) => cuts.get(t)?.cut);
      void (async () => {
        if (
          made.length &&
          !(await this.opts.ask(
            `トピック ${made.join('・')} のカットは作成済みです。作り直すと今のカットの XML は書き換わります（微調整して書き出した XML はそのまま残ります）。よいですか？`,
          ))
        )
          return;
        if (await this.send('cut', rel, topics, button)) this.checked.clear();
      })();
      return;
    }
    const t = Number(d.topic);
    void (async () => {
      if (d.redo && !(await this.opts.ask(`トピック ${t} の ${cuts.get(t)?.adjusted} はもう学習済みです。もう一度学習させますか？`))) return;
      await this.send('learn', rel, [t], button);
    })();
  }

  /** 依頼を出す（できなければ知らせる）。出せたら true */
  async send(action: RequestAction, video: string, topics: number[] | undefined, button?: HTMLButtonElement): Promise<boolean> {
    if (button) button.disabled = true;
    try {
      await this.opts.port.addRequest(action, video, topics);
      return true;
    } catch (e) {
      if (button) button.disabled = false;
      await this.opts.warn('依頼できませんでした', this.opts.errorText(e));
      return false;
    }
  }

  /**
   * ボツにしたカット（topic_XX/）を捨てる（確かめてから）。Hub は本体の API、Viewer は依頼（delete。rel は元動画の相対パス）
   */
  async remove(name: string, topic: number, button?: HTMLButtonElement, rel: string | null = null): Promise<boolean> {
    const act = this.opts.actions ?? {};
    const remove = act.remove;
    if (!remove && !(act.removeByRequest && rel)) return false;
    const data = this.route.kind === 'video' ? this.data : (this.videoData().get(name) ?? null);
    const tc = data ? topicCuts(data).get(topic) : undefined;
    if (!(await this.opts.ask(removeText(topic, tc), '削除'))) return false;
    if (!remove) return this.send('delete', rel!, [topic], button);
    if (button) button.disabled = true;
    try {
      await remove(name, topic);
    } catch (e) {
      if (button) button.disabled = false;
      await this.opts.warn('削除できませんでした', this.opts.errorText(e));
      return false;
    }
    this.checked.delete(topic);
    this.opts.port.refresh?.();
    return true;
  }
}
