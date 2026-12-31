/**
 * 一覧の画面（src/screens/）に渡すデータの窓口を、本体の API で作る（Viewer は同じ窓口を Firestore で作る）。
 * - 出力一覧・動画：GET /api/viewer/videos・/api/viewer/v/<動画名>（VideoDoc）
 * - 学び：GET /api/viewer/learning（LearningDoc）
 * - 元動画：GET /api/sources（SourceItem[]。Viewer の SourcesDoc に包む）
 * - 依頼：GET /api/jobs（JobItem[]。Viewer の RequestDoc にする）。依頼を出すのは POST /api/jobs
 * 本体は変わったことを知らせないので、依頼を処理中・待ちがあれば 3 秒、無ければ 10 秒ごとに依頼を見て、
 * 終わったものがあれば（と 30 秒ごとに）ほかも読み直す。画面が隠れている間は見に行かない。
 */
import type { ScreenPort, Stop } from '../screens/screens';
import type { LearningDoc, RequestAction, RequestDoc, SourcesDoc, VideoDoc } from '../screens/types';
import { ApiError, type Api, type JobAction, type JobItem, type SourceItem } from './api';

/** 本体の依頼（JobItem）を、画面の依頼（RequestDoc）の形にする */
export function toRequest(j: JobItem): RequestDoc {
  const created = j.created ? new Date(j.created) : null;
  return { ...j, by: j.origin, created: created && !Number.isNaN(created.getTime()) ? created : null };
}

/** 元動画の一覧を、Viewer の SourcesDoc（Firestore の sources/all）の形に包む */
export function toSourcesDoc(items: SourceItem[], now = new Date()): SourcesDoc {
  return { updated: now.toISOString(), count: items.length, data: JSON.stringify(items) };
}

/** 次に依頼を見に行くまで（処理中・待ちがあれば 3 秒、無ければ 10 秒） */
export const pollDelay = (jobs: JobItem[]): number => (jobs.some((j) => j.status === 'queued' || j.status === 'running') ? 3000 : 10_000);

/** 前に見たときは待ち・処理中で、いま終わった依頼があるか */
export function finishedSince(prev: JobItem[], cur: JobItem[]): boolean {
  const active = new Set(prev.filter((j) => j.status === 'queued' || j.status === 'running').map((j) => j.id));
  return cur.some((j) => active.has(j.id) && (j.status === 'done' || j.status === 'error'));
}

/** 本体が古くて一覧の API が無いときの文 */
export const OLD_SERVE = '本体が古いため一覧を出せません。「準備」で movie-editer を更新し、本体を起動し直してください。';

/** 一覧を読み直す間隔（依頼で変わらないもの：書き出した XML・Premiere のプロジェクトなど） */
const REFRESH_MS = 30_000;

type Listener<T> = { cb: (v: T) => void; onError: (e: Error) => void };

export class ApiPort implements ScreenPort {
  private jobs: JobItem[] = [];
  private readonly videos = new Set<Listener<VideoDoc[]>>();
  private readonly video = new Map<Listener<VideoDoc | null>, string>();
  private readonly sources = new Set<Listener<SourcesDoc | null>>();
  private readonly requests = new Set<Listener<RequestDoc[]>>();
  private readonly learning = new Set<Listener<LearningDoc | null>>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private lastLoad = 0;
  private loading: Promise<void> | null = null;
  private again = false;
  private soonQueued = false;

  constructor(
    private readonly api: () => Api,
    /** 見に行ってよいか（画面が隠れている・本体につながらない間は false） */
    private readonly visible: () => boolean = () => document.visibilityState !== 'hidden',
  ) {}

  private add<T>(set: Set<Listener<T>>, l: Listener<T>): Stop {
    set.add(l);
    this.soon();
    return () => {
      set.delete(l);
      this.idle();
    };
  }

  onVideos(cb: (d: VideoDoc[]) => void, onError: (e: Error) => void): Stop {
    return this.add(this.videos, { cb, onError });
  }

  onVideo(name: string, cb: (d: VideoDoc | null) => void, onError: (e: Error) => void): Stop {
    const l = { cb, onError };
    this.video.set(l, name);
    this.soon();
    return () => {
      this.video.delete(l);
      this.idle();
    };
  }

  onSources(cb: (d: SourcesDoc | null) => void, onError: (e: Error) => void): Stop {
    return this.add(this.sources, { cb, onError });
  }

  onRequests(cb: (r: RequestDoc[]) => void, onError: (e: Error) => void): Stop {
    return this.add(this.requests, { cb, onError });
  }

  onLearning(cb: (d: LearningDoc | null) => void, onError: (e: Error) => void): Stop {
    return this.add(this.learning, { cb, onError });
  }

  async addRequest(action: RequestAction, video: string, topics?: number[]): Promise<JobItem> {
    if (action === 'scan') throw new Error('一覧の更新は「一覧を更新」で読み直します');
    const job = await this.api().submitJob(action as JobAction, video, topics);
    if (!this.jobs.some((j) => j.id === job.id)) this.jobs = [job, ...this.jobs];
    this.emitRequests();
    this.schedule();
    return job;
  }

  /** 待ちの依頼を取り消して、依頼を読み直す */
  async cancel(id: string): Promise<void> {
    try {
      const j = await this.api().cancelJob(id);
      this.jobs = this.jobs.map((x) => (x.id === id ? j : x));
      this.emitRequests();
    } catch (e) {
      if (!(e instanceof ApiError) || e.status !== 409) throw e;
    }
    await this.poll();
  }

  /** 「一覧を更新」：すべて読み直す */
  refresh(): void {
    void this.refreshAll();
  }

  private get listening(): boolean {
    return this.videos.size + this.video.size + this.sources.size + this.requests.size + this.learning.size > 0;
  }

  private idle(): void {
    if (this.listening) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private emitRequests(): void {
    const r = this.jobs.map(toRequest);
    for (const l of this.requests) l.cb(r);
  }

  /** 見張りを足したすぐ後に読む（画面は続けて何本も足すので、足し終わってから 1 回だけ読む） */
  private soon(): void {
    if (this.soonQueued) return;
    this.soonQueued = true;
    queueMicrotask(() => {
      this.soonQueued = false;
      void this.refreshAll();
    });
  }

  /** 見ているものをすべて読み直す（読んでいる途中なら、終わった後にもう一度読む） */
  refreshAll(): Promise<void> {
    if (this.loading) {
      this.again = true;
      return this.loading;
    }
    this.loading = this.load().finally(() => {
      this.loading = null;
      if (this.again) {
        this.again = false;
        void this.refreshAll();
      } else this.schedule();
    });
    return this.loading;
  }

  private async load(): Promise<void> {
    const api = this.api();
    this.lastLoad = Date.now();
    const fail = (ls: Iterable<Listener<never>>, e: unknown) => {
      const err = e instanceof ApiError && e.status === 404 ? new Error(OLD_SERVE) : e instanceof Error ? e : new Error(String(e));
      for (const l of ls) l.onError(err);
    };
    const tasks: Promise<void>[] = [];
    if (this.sources.size) {
      tasks.push(
        api.sources().then(
          (s) => {
            const d = toSourcesDoc(s);
            for (const l of this.sources) l.cb(d);
          },
          (e) => fail(this.sources as Set<Listener<never>>, e),
        ),
      );
    }
    tasks.push(
      api.jobs().then(
        (j) => {
          this.jobs = j;
          this.emitRequests();
        },
        (e) => fail(this.requests as Set<Listener<never>>, e),
      ),
    );
    if (this.videos.size) {
      tasks.push(
        api.viewerVideos().then(
          (v) => {
            for (const l of this.videos) l.cb(v);
          },
          (e) => fail(this.videos as Set<Listener<never>>, e),
        ),
      );
    }
    if (this.learning.size) {
      tasks.push(
        api.viewerLearning().then(
          (d) => {
            for (const l of this.learning) l.cb(d);
          },
          (e) => fail(this.learning as Set<Listener<never>>, e),
        ),
      );
    }
    for (const [l, name] of this.video) {
      tasks.push(
        api.viewerVideo(name).then(
          (d) => l.cb(d),
          (e) => {
            if (e instanceof ApiError && e.status === 404 && e.message.startsWith('動画がありません')) l.cb(null);
            else fail([l] as Listener<never>[], e);
          },
        ),
      );
    }
    await Promise.all(tasks);
  }

  /** 依頼を見て、終わったものがあれば（30 秒たっていても）ほかも読み直す */
  async poll(): Promise<void> {
    const prev = this.jobs;
    try {
      this.jobs = await this.api().jobs();
    } catch {
      return; // つながらない間はそのまま（次にまた見る）
    }
    if (finishedSince(prev, this.jobs) || Date.now() - this.lastLoad >= REFRESH_MS) await this.refreshAll();
    else this.emitRequests();
  }

  private schedule(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (!this.listening) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      if (!this.listening) return;
      if (this.visible()) void this.poll().finally(() => this.schedule());
      else this.schedule();
    }, pollDelay(this.jobs));
  }
}
