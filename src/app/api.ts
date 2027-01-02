/**
 * 本体（movie-editer の serve）の API のうち、ME Hub の一覧・依頼・素材のフォルダで使うもの。
 * 合言葉の要る API（準備・起動し直す）は Rust の側（body_call）で呼ぶ（src/lib/native.ts）。
 * 編集（edit.json・ショート）の API は ME Studio が使う（Hub は使わない）
 */
import type {
  JobItem,
  LearningArchive,
  LearningDoc,
  ServeStatus,
  SourceItem,
  TidyApplied,
  TidyDraft,
  TidySummary,
  TrashItem,
  TrashRestore,
  VideoDoc,
} from 'movie-editer-schema';
import { httpRequest, type HttpResponse } from '../lib/native';

export type { JobItem, LearningArchive, LearningDoc, SourceItem, TidyDraft, TidySummary, TrashItem, VideoDoc };
export type JobAction = 'topics' | 'cut' | 'learn' | 'short' | 'voice' | 'tidy';

export const TIMEOUT_MS = 15_000;

/** 素材のフォルダ 1 つ（serve の GET /api/settings/folders。変えるのは `shorts setup config <arg> <フォルダ>`） */
export interface FolderSetting {
  key: string;
  arg: string;
  title: string;
  /** 設定されたフォルダ（未設定なら空） */
  path: string;
  exists: boolean;
}

export interface FolderSettings {
  folders: FolderSetting[];
  /** 画像のフォルダ（image_dir）の中で使うフォルダ。selected が空ならすべて。choices は選べるもの（2 段まで） */
  image_folders: { selected: string[]; choices: string[]; arg: string };
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

/** HTTP を呼ぶ手段（テストでは差し替える） */
export type Transport = (url: string, method: string, body: string | null, timeoutMs: number) => Promise<HttpResponse>;

/** パスの 1 つの部分（動画名）を %XX にする（Python の quote(name, safe='')） */
const part = (s: string): string => encodeURIComponent(s).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());

export class Api {
  readonly base: string;

  constructor(
    base: string,
    private readonly transport: Transport = httpRequest,
  ) {
    this.base = base.replace(/\/+$/, '');
  }

  private async call<T>(path: string, method = 'GET', body: unknown = undefined, timeoutMs = TIMEOUT_MS): Promise<T> {
    const data = body === undefined ? null : JSON.stringify(body);
    let r: HttpResponse;
    try {
      r = await this.transport(this.base + path, method, data, timeoutMs);
    } catch {
      throw new ApiError(0, `本体（${this.base}）につながりません`);
    }
    if (r.status >= 400) {
      let msg = `HTTP ${r.status}`;
      try {
        msg = (JSON.parse(r.body) as { error?: string }).error || msg;
      } catch {
        // JSON でない返事はそのまま HTTP の番号を出す
      }
      throw new ApiError(r.status, msg);
    }
    return (r.body ? JSON.parse(r.body) : null) as T;
  }

  /** 本体の状態（外付けのドライブを待っている間は、これだけが答える） */
  status(): Promise<Partial<ServeStatus>> {
    return this.call('/api/status', 'GET', undefined, 5000);
  }

  /** 元動画の一覧と状態 */
  sources(): Promise<SourceItem[]> {
    return this.call('/api/sources');
  }

  /** 依頼の一覧（新しい順） */
  jobs(): Promise<JobItem[]> {
    return this.call('/api/jobs');
  }

  /** 依頼を出す（同じ依頼が待ち・処理中ならそれが返る） */
  submitJob(action: JobAction, video: string, topics?: number[]): Promise<JobItem> {
    return this.call('/api/jobs', 'POST', topics ? { action, video, topics } : { action, video });
  }

  /** 待ちの依頼を取り消す（処理中は ApiError 409） */
  cancelJob(id: string): Promise<JobItem> {
    return this.call(`/api/jobs/${part(id)}`, 'DELETE');
  }

  /** ボツにしたカット（topic_XX/ まるごと）を捨てる（そのトピックの依頼が待ち・処理中なら ApiError 409。前の serve は 404） */
  deleteTopic(name: string, topic: number): Promise<{ deleted: string; trash: string | null }> {
    return this.call(`/api/v/${part(name)}/t/${topic}`, 'DELETE');
  }

  /** 出力フォルダの _ゴミ箱 にあるもの（新しく移した順。前の本体は ApiError 404） */
  trash(): Promise<TrashItem[]> {
    return this.call('/api/trash');
  }

  /** ゴミ箱のものを元の場所に戻す（元の場所に同じ名前のものがあれば ApiError 409） */
  restoreTrash(id: string): Promise<TrashRestore> {
    return this.call('/api/trash/restore', 'POST', { id });
  }

  /** 学びの棚卸しの要約（前の本体は ApiError 404） */
  tidy(): Promise<TidySummary> {
    return this.call('/api/learning/tidy');
  }

  /** 棚卸しの案を作る依頼（動画は使わない。同じ依頼が待ち・処理中ならそれが返る） */
  requestTidy(): Promise<JobItem> {
    return this.call('/api/jobs', 'POST', { action: 'tidy' });
  }

  /** 棚卸しの案（変更点・今の中身・案の中身・控えに足す中身。無ければ ApiError 404） */
  tidyDraft(): Promise<TidyDraft> {
    return this.call('/api/learning/tidy/draft', 'GET', undefined, 60_000);
  }

  /** 案を反映する（前の版は本体の _棚卸し/前の版/ に残る。案が古ければ ApiError 409） */
  applyTidy(): Promise<TidyApplied> {
    return this.call('/api/learning/tidy/apply', 'POST', {}, 60_000);
  }

  /** 見送る（今より大きくなるまで促さない） */
  dismissTidy(): Promise<TidySummary> {
    return this.call('/api/learning/tidy/dismiss', 'POST', {});
  }

  /** 控え（棚卸しで移した古い事例。/cut・/short は読まない） */
  learningArchive(): Promise<LearningArchive> {
    return this.call('/api/learning/archive', 'GET', undefined, 60_000);
  }

  /** 出力一覧（Viewer が Firestore の videos から読むものと同じ VideoDoc） */
  viewerVideos(): Promise<VideoDoc[]> {
    return this.call('/api/viewer/videos', 'GET', undefined, 60_000);
  }

  /** 動画 1 本の VideoDoc（無ければ ApiError 404） */
  viewerVideo(name: string): Promise<VideoDoc> {
    return this.call(`/api/viewer/v/${part(name)}`, 'GET', undefined, 60_000);
  }

  /** 出力フォルダ直下の学び（cut_learning.md・short_learning.md） */
  viewerLearning(): Promise<LearningDoc> {
    return this.call('/api/viewer/learning');
  }

  /** 素材のフォルダの設定（BGM・効果音・画像など）と、画像のフォルダの中で使うフォルダ */
  folderSettings(): Promise<FolderSettings> {
    return this.call('/api/settings/folders');
  }
}

/** URL がこの Mac（localhost・127.0.0.1）の本体か（フォルダを選べるのはそのときだけ） */
export function isLocal(base: string): boolean {
  try {
    return ['localhost', '127.0.0.1', '[::1]', '::1'].includes(new URL(base).hostname);
  } catch {
    return false;
  }
}
