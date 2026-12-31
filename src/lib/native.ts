/**
 * アプリ側（Rust、src-tauri/src/lib.rs）に頼むこと。画面は本体に直接つながず、ここを通す
 * （本体は CORS のヘッダーを返さないので、本体の見張り・通知も Rust の側でする）
 */
import { invoke } from '@tauri-apps/api/core';
import type { DoctorReport, SetupState, SetupTask } from 'movie-editer-schema';
import type { HubStatus } from './status';

/** 画面に渡す設定（合言葉そのものは渡さない） */
export interface ServiceView {
  /** つなぐ本体の URL */
  url: string;
  /** 合言葉が入っているか */
  has_key: boolean;
}

export const inTauri = (): boolean => typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

export const serviceConfig = (): Promise<ServiceView> => invoke('service_config');
export const serviceStatus = (): Promise<HubStatus> => invoke('service_status');
export const setService = (url: string): Promise<ServiceView> => invoke('set_service', { url });
export const setUpdateKey = (key: string): Promise<ServiceView> => invoke('set_update_key', { key });
export const autostartEnabled = (): Promise<boolean> => invoke('autostart_enabled');
export const setAutostart = (on: boolean): Promise<boolean> => invoke('set_autostart', { on });
/** ME Studio を開くリンク（mestudio://）を開く */
export const openStudio = (link: string): Promise<void> => invoke('open_studio', { link });
/** ME Hub 自身の新しい版を確かめる（Releases の latest.json）。「準備」の項目の形 */
export const appUpdateCheck = (): Promise<EnvItem> => invoke('app_update_check');
export const appUpdateInstall = (): Promise<void> => invoke('app_update_install');
/** Premiere の拡張パネル（movie-editer-premiere）がこの Mac に入っているか・新しい版があるか（「準備」の項目の形） */
export const panelCheck = (): Promise<EnvItem> => invoke('panel_check');
/** Premiere の拡張パネルの最新版（Releases の「最新版」）をこの Mac に入れる。入れた版を返す */
export const panelInstall = (): Promise<string> => invoke('panel_install');
export const appVersion = (): Promise<string> => invoke('app_version');

/** 本体の HTTP の返事 */
export interface HttpResponse {
  status: number;
  body: string;
}

/** 本体の API を呼ぶ（本体は CORS のヘッダーを返さないので Rust から）。つながらなければ例外 */
export async function httpRequest(url: string, method: string, body: string | null, timeoutMs: number): Promise<HttpResponse> {
  if (inTauri()) return invoke<HttpResponse>('http_request', { url, method, body, timeoutMs });
  // ブラウザで開いたとき（開発用）：fetch で呼ぶ（本体が同じオリジンでないと CORS で止まる）
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const r = await fetch(url, { method, body, headers: body === null ? {} : { 'Content-Type': 'application/json' }, signal: ctl.signal });
    return { status: r.status, body: await r.text() };
  } finally {
    clearTimeout(timer);
  }
}

/** 環境の確かめの項目の直し方（movie-editer の `shorts doctor --json` の fix。app は ME Hub 自身の更新） */
export interface EnvFix {
  /** auto（本体の shorts setup）・pick_folder・pick_file（選んで本体の shorts setup config に）・manual（本体の Mac で手で）・app・panel（この Mac に Premiere の拡張パネルを入れる） */
  kind: 'auto' | 'pick_folder' | 'pick_file' | 'manual' | 'app' | 'panel';
  setup?: string;
  arg?: string;
  help?: string;
  url?: string;
  command?: string;
}

/** 環境の確かめの項目（movie-editer-schema の DoctorItem。ME Hub 自身の更新の項目も同じ形） */
export interface EnvItem {
  id: string;
  title: string;
  status: 'ok' | 'missing' | 'warn' | 'error' | 'skip';
  required: boolean;
  detail: string;
  fix?: EnvFix | null;
  waiting?: boolean;
}

/** 本体の API を合言葉付きで呼んで JSON を読む。HTTP のエラーは本体の理由で例外 */
async function bodyJson<T>(method: string, path: string, body?: unknown): Promise<T> {
  const r = await invoke<HttpResponse>('body_call', { method, path, body: body === undefined ? null : JSON.stringify(body) });
  let data: unknown = null;
  try {
    data = JSON.parse(r.body);
  } catch {
    // 前の本体（API 3 まで）は HTML の 404 を返す
  }
  if (r.status >= 400) {
    const err = (data as { error?: string } | null)?.error;
    throw new Error(err ?? (r.status === 404 ? '本体が古いので使えません（movie-editer を更新してください）' : `HTTP ${r.status}`));
  }
  return data as T;
}

/** 本体が自分で確かめた環境（GET /api/service/doctor）。recheck なら確かめ直しを頼む（POST。すぐ返る） */
export const bodyDoctor = (recheck = false): Promise<DoctorReport> =>
  recheck ? bodyJson('POST', '/api/service/doctor', {}) : bodyJson('GET', '/api/service/doctor');
/** 本体のいま・最後の準備（GET /api/service/setup） */
export const bodySetupState = (): Promise<SetupState> => bodyJson('GET', '/api/service/setup');
/** 本体に準備（shorts setup <item>）を頼む。config だけ args（["--bgm-dir", "/path"] など）を取る */
export const bodySetup = (item: string, args: string[] = []): Promise<SetupTask> =>
  bodyJson('POST', '/api/service/setup', args.length ? { item, args } : { item });
/** 本体に起動し直してもらう（依頼の処理中・合言葉が違うなどなら例外（理由）） */
export const restartBody = (): Promise<void> => invoke('restart_body');
/** https のリンクを開く */
export const openExternal = (target: string): Promise<void> => invoke('open_external', { target });
