# Jhonbot — Bedrock Bot Console

Minecraft Bedrock Edition 向けの複数Bot管理デスクトップアプリです。Windows 11での利用を想定し、対象プロトコルは **Bedrock 1.26.60** です。

## 配布版

**Prototype 0.9.14**

[最新版のWindows配布ページ（Setup.exe / 手動更新ZIP）](https://github.com/Jhon4318/Jhonbot/releases/latest)

### 更新方法

既存インストールが **v0.3.9以降** で、Electronの実行バージョンが同じ場合は、手動更新ZIPを使えます。

1. Releaseページから最新版の `Bedrock-Bot-Console-Update-0.9.14.zip` をダウンロードします。
2. ZIPを右クリックして「すべて展開」を選びます。展開先は通常のフォルダーで構いません。
3. 展開したフォルダー内の `Apply-Update.bat` をダブルクリックします。
4. インストール情報がレジストリから取得できなくても、標準のインストール先とEXEのバージョン情報から検出します。独自の場所にインストールしている場合は、インストール先フォルダーの入力を求めます。
5. アプリが起動中の場合、BATが確認を表示します。Botを切断してから「Y」を入力すると、アプリを通常終了して更新します。
6. 更新成功のメッセージを確認してからアプリを起動します。

失敗した場合は診断ログが `%AppData%\bedrock-bot-console\logs` に保存されます。

更新ZIPの外側には短いファイル名だけを置き、深い階層の `app.asar.unpacked` は内側のZIPに格納しています。Apply-Update.batは内側のZIPをインストール先と同じドライブにある短い一時フォルダーへ展開し、展開済みフォルダーをコピーではなく移動して差し替えます。これにより、Windowsのパス長制限に引っかかりやすい長いパスを、ダウンロードZIPの展開時や更新時に再生成しないようにしています。

v0.4.3では、以前の配布版に混入していたJestのテスト用キャッシュを新しいパッケージから除外しました。旧版からSetup.exeで更新する際は、既存インストール内に残る同キャッシュだけを短い一時パスへ移して削除し、NSISの長いパス制限による旧版削除失敗を避けます。このキャッシュは実行時に使用せず、Bot一覧や設定などのユーザーデータとも別のものです。

更新前の `app.asar` と展開済みアプリファイルはバックアップされます。更新に失敗した場合は、可能な限り自動で元の状態へ戻します。Bot一覧、接続先、設定、保存済み認証情報は変更しません。Electronランタイムのバージョンが異なる場合、またはv0.3.9より古い場合は通常版 `Bedrock-Bot-Console-Setup.exe` を使用してください。

### 初回インストール・復旧

初めて利用する場合、手動更新の対象外になった場合、または手動更新で問題が起きた場合はReleaseページの `Bedrock-Bot-Console-Setup.exe` を実行してください。現在のWindowsユーザー用にインストールされ、通常は管理者権限を必要としません。デスクトップまたはスタートメニューの「Bedrock Bot Console」から起動できます。

## 主な機能

**接続とアカウント**

- Botを複数登録し、Botごとに認証・参加先を管理
- Microsoft/Xboxアカウント認証とワールド参加を別操作に分離。認証キャッシュは暗号化して保存し、起動時に復元
- 公開サーバーの接続プロファイルを共通管理(接続先の編集に対応)
- 公開サーバー、フレンドのワールド、LANワールド、Realms(招待コード・realms.ggリンク対応)をBotごとに選択
- RakNet / NetherNet LAN / NetherNet HTTP の接続方式。成功した接続方式を記憶
- サーバー公開鍵の初回確認、フィンガープリント固定、サーバーごとの鍵リセット
- 自動再接続、ゲストBot(同一アカウントのSubClient)の追加・操作

**操作**

- 移動操作、座標指定の経路探索(利用可能なチャンク情報に依存)、視点変更
- Botごとの移動モード(チャンク保持モードを含む)
- ワールドチャットの表示・送信
- グラフィカルなインベントリ表示、スロット移動、アイテムを投げる操作
- スキン変更(PNG・Geometry JSON・Animation JSON・SkinStealer BIN・MCpack。4Dスキン素材に対応)と、最近使ったスキンの切り替え

**Mod(Botごとに割り当て)**

| Mod | 内容 |
| --- | --- |
| インベントリ管理 | 所持アイテムの確認と、アイテムを投げる操作(標準搭載) |
| アイテム使用 | 選択したアイテムを1回または連続で使用。食べる・飲む動作に対応 |
| コンテナ補充 | 指定コンテナへ複数種類のアイテムを目標数まで補充 |
| 自動釣り | 釣り針イベントでアタリを検出し、回収と再キャストを繰り返す |
| 視点変更 | Yaw / Pitch を指定して視線を向ける |
| スキン変更 | 読み込んだスキンをログインスキンとして適用 |

## 現在の制限・未確認事項

- NetherNet HTTP対応の依存ライブラリは、上流未マージの開発コミットに固定されています。
- The Hiveなど公開サーバーへの接続可否や、Bedrock 1.26.60での実ワールド参加・スポーン・移動は、利用環境での確認が必要です。
- 採掘・ブロック設置は未実装です。

接続テストを行う場合は、各サーバーのアカウント規約・サーバールールを守ってください。Bot利用が禁止されている場所では使用しないでください。

変更履歴は [CHANGELOG.md](CHANGELOG.md) を参照してください。

## 診断ログとプライバシー

NetherNet HTTPでは、SDP送信前に構造診断を記録します(0.3.7で追加)。SDP送信前に、共通のDTLS fingerprintがメディア領域にしかない場合はセッション領域へ移動し、fingerprintをa=identityより前に配置します。異なるfingerprintが複数ある場合はSDPの意味を変えないよう自動変更しません。JWTヘッダーの署名アルゴリズム・audクレーム、公開鍵形式、cpkを使ったDTLS指紋署名のローカル検証結果も記録します。JWT自体のMicrosoft署名検証は行わず、これらは送信内容の整合性診断です。候補IP/ポート、ICEパスワード、DTLS fingerprint値、JWT、署名、SDP本文などの秘密値は出力しません。ログ共有時もMicrosoftのパスワード、デバイスコード、アクセストークンを含めないでください。

## 開発者向け

通常の利用者はReleaseページの配布ファイルを使ってください。ソースから開発する場合は、Node.js 24以降でリポジトリ直下から次を実行します。

```powershell
npm install
npm run check
npm start
```

Windows向けインストーラーを手元でビルドする場合は `npm run dist:win` を実行します。開発用の `start.bat` はソース実行時にのみ使用します。

手動更新ZIPが対象とする最低バージョンは `scripts/manual-update.config.json` の `minimumSupportedVersion` で管理します(更新ZIPの作成と検証の両方がこの値を参照します)。

`npm run check` は、`src/`・`scripts/`・`test/` 配下の全JavaScriptの構文確認(`scripts/check-syntax.js`)、インストーラー設定の検証、単体テストに加え、Mineflayer / Bedrock Protocolの実行時依存関係が読み込めることを確認します。新しいファイルを追加しても、チェック対象の一覧を手で更新する必要はありません。CIではWindows x64のNSISインストーラーと手動更新ZIPを生成し、ZIPの短い外側パスと内側アーカイブの展開も検証してGitHub Releasesへ添付します。自動テストとビルド成功は、実際のMicrosoft認証、The Hive接続、またはMinecraftワールド上でのスポーンを保証しません。

### ソース構成

```text
src/
  main.js      メインプロセスの入口(読み込み順だけを書いた短いファイル)
  main/        メインプロセスの本体(Electronに依存する処理)
  lib/         Electronに依存しないロジック(接続先の正規化、再接続の判断、スキンの読み込みなど)
  renderer/    画面(index.html、preload.js、js/、css/)
```

**`src/main/`**(メインプロセス)

| モジュール | 役割 |
| --- | --- |
| `bootstrap.js` | 最初に実行。アプリ名とuserDataフォルダーを固定し、旧フォルダーから引き継ぐ |
| `constants.js` / `state.js` | 定数と、モジュール間で共有する状態(`settings`・`bots`・`mainWindow` など) |
| `diagnostics.js` / `process-guards.js` | 診断ログの書き出しと、未処理エラーの捕捉 |
| `messaging.js` | レンダラーへの送信とログバッファ |
| `bot-records.js` / `bots.js` | Botの記録、公開用データへの変換、Botの追加と参加先の設定 |
| `settings-store.js` / `server-profiles.js` | 設定ファイルの読み書き、サーバープロファイルと信頼鍵の管理 |
| `auth.js` | Microsoft/Xboxアカウントの認証と、保存済み認証の復元 |
| `discovery.js` | LANワールド・Realmsの検索とワールド選択 |
| `connection.js` / `guests.js` | Botのワールド参加・切断・自動再接続と、ゲストBot(SubClient) |
| `agent-events.js` | 接続したBotのエージェントに登録する共通のリスナー(チャット・ワールド・パケット計数・インベントリ通知) |
| `agent.js` / `controls.js` | 接続済みBotの取得、移動・経路探索・動作モード |
| `chat.js` / `inventory.js` / `skins.js` | チャット、インベントリ操作、スキン変更 |
| `mods.js` | アイテム使用・コンテナ補充・自動釣り・視点変更などのMod |
| `window.js` / `ipc.js` / `lifecycle.js` | ウィンドウの作成、レンダラーからの要求の受け口、アプリのイベント処理 |

モジュールは上の行から下の行へ一方向に依存し、循環しません。`state.js` の `settings`・`mainWindow` などは再代入されるため、必ず `state.settings` のように読み書きします。

**`src/renderer/`**(画面)

画面のスクリプトはモジュールではなく、`index.html` の `<script>` で**上から順に**読み込まれるクラシックスクリプトです。ファイルをまたいだ関数・変数はグローバルで共有されるため、読み込み順を変えないでください。

| ファイル(`js/`) | 役割 |
| --- | --- |
| `control-keys.js` / `item-textures.js` | 操作キーの定義、アイテムアイコンの取得先 |
| `dom-state.js` | DOM要素の参照と画面の状態 |
| `ui-helpers.js` | トースト、エラー表示、ログ表示、選択中Botの取得など共通処理 |
| `connection-panel.js` / `mods-panel.js` / `interaction-panel.js` | 接続操作、Modパネル、チャット・インベントリ・スキンの各パネル |
| `dashboard-layout-view.js` / `bots-and-servers.js` / `controls-input.js` | パネルの配置、Bot・サーバー一覧、移動操作の入力 |
| `events-*.js` | ボタン・フォーム・キー入力・ダイアログ・メインプロセスからの通知のイベント登録 |
| `init.js` | 起動処理(必ず最後に読み込む) |

スタイルシートは `css/` の10ファイルで、番号順(= `index.html` の `<link>` の順)に読み込まれます。後のファイルが前のファイルを上書きするため、順序は変更できません。

**テスト**: `test/connection-flow.test.js` は、偽のBedrockセッション(`test/helpers/fake-session.js`。偽のエージェントと仮想の時計)を使い、`connectBot` と `joinGuestBot` の接続・切断・再接続・キック・ゲスト参加の流れを検証します。`test/main-modules.test.js` が、メインプロセスの全モジュールの読み込みとモジュール間の関係、IPCハンドラの登録を確認します。`test/module-paths.test.js` は、`require` や `path.join(__dirname, ...)` が指すファイルが実在することを確認します。画面のソースを検査するテストは `test/helpers/` のヘルパーで、`index.html` の読み込み順に結合して読みます。
