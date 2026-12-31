/**
 * ME Hub の画面。ME Hub はメニューバーに常駐し、本体（movie-editer の serve）を見張って依頼の終わり・失敗を
 * Mac の通知で知らせる（Rust の側、src-tauri/src/service.rs）。この画面は「ME Hub を開く」で出る：
 * 一覧（ME Viewer と同じ画面。src/screens/）・準備・設定（src/app/home.ts）。
 * 閉じてもアプリは終わらない（メニューバーに残る）。終わるのはメニューバーの「終了」
 */
import './app/app.css';
import { Home } from './app/home';
import { inTauri, serviceConfig } from './lib/native';

async function main(): Promise<void> {
  const root = document.getElementById('app')!;
  const cfg = inTauri() ? await serviceConfig().catch(() => null) : null;
  const url = cfg?.url && cfg.url !== 'http://127.0.0.1:8765' ? cfg.url : '';
  const home = new Home({ url });
  root.append(home.el);
  home.go();
  if (!(await home.reconnect(5))) home.openSettings();
}

void main();
