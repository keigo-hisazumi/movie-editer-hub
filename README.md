# movie-editer-hub（ME Hub）

movie-editer の本体（`shorts serve`）を、家の中の Mac から管理する常駐アプリです。アプリの名前は「ME Hub」です。

| アプリ | 役割 | どこで動く | つなぎ方 |
| --- | --- | --- | --- |
| movie-editer（本体） | 処理する | 今は Mac mini、後で Ubuntu のサーバー | — |
| **ME Hub（これ）** | 家の中から管理する | Mac（メニューバーに常駐） | 本体に直接（HTTP） |
| ME Viewer | 外から管理する | スマホ・ブラウザ | Firebase 経由 |
| ME Studio | 編集する | Mac（使うときだけ開く） | 本体に直接（HTTP） |

計画書：Notion の「常駐アプリと ME Studio の役割分担：計画書」。いまは段階 1（最小版）です。一覧の画面（今の ME Studio のホーム）は段階 2 でここに移し、Viewer はその画面のコードを ME Hub から読み込む形にします。

## 主な機能（段階 1）

- **メニューバーに常駐する**。初めて起動したら「ログイン時に起動する」をオンにする（メニューと画面で切り替えられる）。ログイン時は画面を出さずに起動する。画面を閉じる・⌘Q では終わらず、終わるのはメニューの「ME Hub を終了」だけ
- **本体の様子**：つながっているか・どのマシンか・外付けのドライブを待っているか・処理中の依頼・準備や更新の知らせを、メニューバー（アイコンの横の短い文：未接続・処理中・要準備・更新あり）と画面に出す
- **通知**（Mac の通知センター）
  - 依頼（トピック・カット・学習・ショート・声の作り直し）が終わった・失敗した
  - Mac が寝ていた間に終わった依頼も、起きたときに知らせる（本体の `GET /api/jobs` から、最後に知らせたものより後に終わったものを拾う。3 件以上なら 1 つにまとめる）。最後に知らせた時刻は設定に残すので、ME Hub を起動し直しても同じものは知らせない
  - 本体につながらない状態が 3 分続いたら 1 回だけ知らせ、またつながったら知らせる（寝ていた間は数えない）
  - 同じ Mac の本体が自分で通知を出す設定（`/api/status` の `notify`）なら、その依頼は出さない（二重にしない）
- **設定**：つなぐ本体の URL（空なら同じ Mac の `http://127.0.0.1:8765`）と、本体を動かす API の合言葉（本体の `~/.config/shorts/update-key`。同じ Mac の本体なら要らない）。アプリの設定フォルダの `service.json` に、自分だけが読める形で置く
- **本体を起動し直す**（メニュー）：合言葉を付けて本体の `POST /api/service/restart` を呼ぶ（処理中なら断られる）
- **ME Studio を開く**：メニューの「ME Studio を開く」と、画面の「Studio で開く（試し）」（動画名とトピックの番号から、リンク `mestudio://open?video=<動画名>&topic=<番号>&serve=<本体の URL>` で ME Studio にそのカットを開かせる。段階 2 で一覧の「開く」に置き換える）
- **自分の更新**：起動の少し後と 1 日 1 回、Releases の「最新版」の `latest.json` を読み、新しい版があればメニューと画面に出す。入れるのは画面の「更新する」を押したときだけ（署名を確かめてから入れて起動し直す）

## 入れ方

GitHub の Releases の「[最新版](https://github.com/keigo-hisazumi/movie-editer-hub/releases/tag/latest)」からダウンロードします。main にマージするたびに自動で置き直します。

- Mac（Apple シリコン）：[movie-editer-hub-mac.zip](https://github.com/keigo-hisazumi/movie-editer-hub/releases/download/latest/movie-editer-hub-mac.zip)

1 回展開するとアプリが出てきます。「アプリケーション」に入れて開きます。署名していないので、初回は右クリック ▸ 開くで開きます。初めてのとき、macOS が通知とローカルネットワーク（ほかの機械の本体を見るとき）の許可を聞きます。

更新ファイルは ME Studio と同じ更新用の鍵で署名します（公開鍵は `src-tauri/tauri.conf.json` の `plugins.updater.pubkey`、秘密鍵はこのリポジトリの Secrets `TAURI_SIGNING_PRIVATE_KEY`・`TAURI_SIGNING_PRIVATE_KEY_PASSWORD`。無ければ更新ファイルを作らず、zip だけを置く）。版は `tauri.conf.json` の「メジャー.マイナー」と書き出しの CI の実行番号です。

## 開発

- 画面：Vite + TypeScript（`src/`）。`npm ci`・`npm run type-check`・`npm test`（vitest）・`npm run build`
- アプリ側：Tauri 2（Rust、`src-tauri/`）。`cargo clippy --all-targets -- -D warnings`・`cargo test`（Linux では WebView のライブラリが要る。`ci.yml` を参照）
  - `service.rs`：本体の見張り・設定・合言葉付きの呼び出し（ME Studio の同じ名前のファイルから分けたもの）
  - `notify.rs`：通知を出すかの決め方（I/O をしないのでテストしやすい）
  - `tray.rs`：メニューバーの文
  - `appupdate.rs`：自分の更新
- データの形は [movie-editer-schema](https://github.com/keigo-hisazumi/movie-editer-schema)（`ServeStatus`・`JobItem` など）。版は `package.json` で main のマージコミットに pin する（タグは使わない）
- アイコンは `src-tauri/app-icon.png`（1024×1024）から `npx tauri icon src-tauri/app-icon.png -o src-tauri/icons` で作る
- CI：`ci.yml`（画面の型・テスト・ビルド、Rust の Lint・テスト）、`build.yml`（Mac の書き出しと Releases への配置。main への push）、`mac-runner-retry.yml`（Mac の割り当て失敗のやり直し）
