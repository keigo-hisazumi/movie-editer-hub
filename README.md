# movie-editer-hub（ME Hub）

movie-editer の本体（`shorts serve`）を、家の中の Mac から管理する常駐アプリです。アプリの名前は「ME Hub」です。

| アプリ | 役割 | どこで動く | つなぎ方 |
| --- | --- | --- | --- |
| movie-editer（本体） | 処理する | 今は Mac mini、後で Ubuntu のサーバー | — |
| **ME Hub（これ）** | 家の中から管理する | Mac（メニューバーに常駐） | 本体に直接（HTTP） |
| ME Viewer | 外から管理する | スマホ・ブラウザ | Firebase 経由 |
| ME Studio | 編集する | Mac（使うときだけ開く） | 本体に直接（HTTP） |

計画書：Notion の「常駐アプリと ME Studio の役割分担：計画書」。いまは段階 2 です（一覧の画面を ME Studio のホームからここに移し、Studio は編集だけになった）。

**一覧の画面の正本はこのリポジトリ**（`src/screens/`）です。ME Viewer は `package.json` でこのリポジトリをコミットで pin して、同じ画面のコードを読み込みます。画面を直したら、Viewer の pin も上げます（上げるまで Viewer は前の画面のまま）。

## 主な機能

- **メニューバーに常駐する**。初めて起動したら「ログイン時に起動する」をオンにする（メニューと画面で切り替えられる）。ログイン時は画面を出さずに起動する。画面を閉じる・⌘Q では終わらず、終わるのはメニューの「ME Hub を終了」だけ
- **本体の様子**：つながっているか・どのマシンか・外付けのドライブを待っているか・処理中の依頼・準備や更新の知らせを、メニューバー（アイコンの横の短い文：未接続・処理中・要準備・更新あり）と画面に出す
- **通知**（Mac の通知センター）
  - 依頼（トピック・カット・学習・ショート・声の作り直し）が終わった・失敗した
  - Mac が寝ていた間に終わった依頼も、起きたときに知らせる（本体の `GET /api/jobs` から、最後に知らせたものより後に終わったものを拾う。3 件以上なら 1 つにまとめる）。最後に知らせた時刻は設定に残すので、ME Hub を起動し直しても同じものは知らせない
  - 本体につながらない状態が 3 分続いたら 1 回だけ知らせ、またつながったら知らせる（寝ていた間は数えない）
  - 同じ Mac の本体が自分で通知を出す設定（`/api/status` の `notify`）なら、その依頼は出さない（二重にしない）
- **上のタブ**：「動画一覧」「依頼」「出力一覧」「学習」「棚卸し」「ゴミ箱」「準備」「設定」。はじめの 4 つは一覧の画面を 1 つずつ出す（ME Viewer も同じタブ（動画一覧・依頼・出力一覧・学習）を画面の上に描く。`Screens` の `tabbed`・`tabLinks`）。本体の様子の 1 行は「設定」のタブに出す
- **一覧の画面**（ME Viewer と同じ。`src/screens/`）：元動画・出力一覧・学び、動画ごとのトピック・カット・学習・依頼。トピック・カット・学習を頼む。Hub だけのこととして、待ちの依頼の「取り消す」、カットの「削除」（ボツにした `topic_XX/` を本体の出力フォルダの `_ゴミ箱/` に移す。30 日たつと本体が消す）、「声を作り直す」、カットの「開く」（ME Studio でそのカットを開く。リンク `mestudio://open?video=<動画名>&topic=<番号>&serve=<本体の URL>`。Studio は本体の URL をリンクから覚えるので、Studio に URL の設定は要らない）
- **棚卸し**：学び（`cut_learning.md`・`short_learning.md`）の「学んだこと」が目安（本体の `learning.tidy_kb`、既定 40KB）を超えたら、上の知らせと Mac の通知（1 回だけ）で促す（本体の `/api/status` の `learning`）。「棚卸しの案を作る」で本体に依頼し（Claude Code の `/tidy`）、できた案の変更点・差分・控えへ移す古い事例を見て「反映する」か「見送る」。反映するまで今のファイルは変わらず、前の版は本体の `_棚卸し/前の版/` に残る。控え（古い事例。カット・ショート作りには読ませない）もここで見る
- **ゴミ箱**：「削除」したカットの一覧（本体の `GET /api/trash`）と「戻す」（`POST /api/trash/restore`。元の場所に同じ名前のもの（作り直したカット）があれば戻せない）。消えるまでの日数も出す
- **準備**：本体が自分で確かめた環境（`GET /api/service/doctor`）と ME Hub 自身の更新を並べ、直す・更新するのは合言葉を付けて本体に頼む（`POST /api/service/setup`）。フォルダ・ファイルを選ぶのは本体が同じ Mac にあるときだけ
- **Premiere の拡張パネル**：「準備」の「Premiere の拡張パネル」で、movie-editer-premiere の Releases の「最新版」（`panel.json`・`movie-editer-premiere-panel.zip`）から、この Mac の `~/Library/Application Support/Adobe/CEP/extensions/movie-editer` に入れる・更新する（SHA-256 を確かめてから入れ替え、署名していない拡張を読む設定（`PlayerDebugMode`）もする）。本体が別の Mac・サーバーにあっても入れられる（前は本体の `shorts setup premiere`）
- **設定**：つなぐ本体の URL（空なら同じ Mac の `http://127.0.0.1:8765`）と、本体を動かす API の合言葉（本体の `~/.config/shorts/update-key`。同じ Mac の本体なら要らない）。アプリの設定フォルダの `service.json` に、自分だけが読める形で置く
- **本体を起動し直す**（メニュー）：合言葉を付けて本体の `POST /api/service/restart` を呼ぶ（処理中なら断られる）
- **素材のフォルダ**（設定の中）：BGM・効果音・画像などのフォルダと、使う画像のフォルダ。変えるのは本体に頼む（本体が同じ Mac にあるときだけ）
- **ME Studio を開く**：メニューの「ME Studio を開く」（前回のカットが開く）と、一覧のカットの「開く」
- **自分の更新**：起動の少し後と 1 日 1 回、Releases の「最新版」の `latest.json` を読み、新しい版があればメニューと画面に出す。入れるのは画面の「更新する」を押したときだけ（署名を確かめてから入れて起動し直す）

## 入れ方

GitHub の Releases の「[最新版](https://github.com/keigo-hisazumi/movie-editer-hub/releases/tag/latest)」からダウンロードします。main にマージするたびに自動で置き直します。

- Mac（Apple シリコン）：[movie-editer-hub-mac.zip](https://github.com/keigo-hisazumi/movie-editer-hub/releases/download/latest/movie-editer-hub-mac.zip)

1 回展開するとアプリが出てきます。「アプリケーション」に入れて開きます。署名していないので、初回は右クリック ▸ 開くで開きます。初めてのとき、macOS が通知とローカルネットワーク（ほかの機械の本体を見るとき）の許可を聞きます。

更新ファイルは ME Studio と同じ更新用の鍵で署名します（公開鍵は `src-tauri/tauri.conf.json` の `plugins.updater.pubkey`、秘密鍵はこのリポジトリの Secrets `TAURI_SIGNING_PRIVATE_KEY`・`TAURI_SIGNING_PRIVATE_KEY_PASSWORD`。無ければ更新ファイルを作らず、zip だけを置く）。版は `tauri.conf.json` の「メジャー.マイナー」と書き出しの CI の実行番号です。

## 開発

- 画面：Vite + TypeScript（`src/`）。`npm ci`・`npm run type-check`・`npm test`（vitest）・`npm run build`
  - `src/screens/`：一覧の画面（Hub と Viewer で同じ）。`screens.ts` が描いてボタンを受け、データは渡された窓口（`ScreenPort`）から読む。Hub だけのボタンは「できること」（`ScreenActions`）があるときだけ描く。この中ではデータの取り方（API・Firestore）と Tauri を使わない（Viewer が読み込むため）。`window.confirm` も使わない（確かめは渡された `ask`）
  - `src/app/`：Hub だけの所（本体の API の窓口 `port.ts`・準備 `prepare.ts`・棚卸し `tidy.ts`・ゴミ箱 `trash.ts`・素材のフォルダ `folders.ts`・画面の枠 `home.ts`）
- アプリ側：Tauri 2（Rust、`src-tauri/`）。`cargo clippy --all-targets -- -D warnings`・`cargo test`（Linux では WebView のライブラリが要る。`ci.yml` を参照）
  - `service.rs`：本体の見張り・設定・合言葉付きの呼び出し（ME Studio の同じ名前のファイルから分けたもの）
  - `notify.rs`：通知を出すかの決め方（I/O をしないのでテストしやすい）
  - `tray.rs`：メニューバーの文
  - `appupdate.rs`：自分の更新
  - `panel.rs`：Premiere の拡張パネルを入れる・更新する
- データの形は [movie-editer-schema](https://github.com/keigo-hisazumi/movie-editer-schema)（`ServeStatus`・`JobItem` など）。版は `package.json` で main のマージコミットに pin する（タグは使わない）
- アイコンは `src-tauri/app-icon.png`（1024×1024）から `npx tauri icon src-tauri/app-icon.png -o src-tauri/icons` で作る
- CI：`ci.yml`（画面の型・テスト・ビルド、Rust の Lint・テスト）、`build.yml`（Mac の書き出しと Releases への配置。main への push）、`mac-runner-retry.yml`（Mac の割り当て失敗のやり直し）
