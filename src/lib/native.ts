/**
 * アプリ側（Rust、src-tauri/src/lib.rs）に頼むこと。画面は本体に直接つながず、ここを通す
 * （本体は CORS のヘッダーを返さないので、本体の見張り・通知も Rust の側でする）
 */
import { invoke } from '@tauri-apps/api/core';
import type { HubStatus } from './status';

/** 画面に渡す設定（合言葉そのものは渡さない） */
export interface ServiceView {
  /** つなぐ本体の URL */
  url: string;
  /** 合言葉が入っているか */
  has_key: boolean;
}

/** アプリ自身の更新の様子 */
export interface AppUpdateView {
  /** ok：最新・warn：新しい版がある・skip：確かめられなかった */
  status: 'ok' | 'warn' | 'skip';
  detail: string;
}

export const inTauri = (): boolean => '__TAURI_INTERNALS__' in window;

export const serviceConfig = (): Promise<ServiceView> => invoke('service_config');
export const serviceStatus = (): Promise<HubStatus> => invoke('service_status');
export const setService = (url: string): Promise<ServiceView> => invoke('set_service', { url });
export const setUpdateKey = (key: string): Promise<ServiceView> => invoke('set_update_key', { key });
export const autostartEnabled = (): Promise<boolean> => invoke('autostart_enabled');
export const setAutostart = (on: boolean): Promise<boolean> => invoke('set_autostart', { on });
/** ME Studio を開くリンク（mestudio://）を開く */
export const openStudio = (link: string): Promise<void> => invoke('open_studio', { link });
export const appUpdateCheck = (): Promise<AppUpdateView> => invoke('app_update_check');
export const appUpdateInstall = (): Promise<void> => invoke('app_update_install');
export const appVersion = (): Promise<string> => invoke('app_version');
