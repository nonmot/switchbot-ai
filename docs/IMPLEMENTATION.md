# P1〜P3 実装・検証記録

確認日: 2026-12-13（日本時間）。P1〜P3コードのローカル検証・独立レビュー・PR・CIが成功。実機とGoogle stagingの受け入れ確認は未完了。タスクの正本は[TODO.md](TODO.md)。

## 提出先と担当

- 本人が既存の `origin`（`nonmot/switchbot-ai`）、現在の公開範囲、`main` を承認。GitHub APIで公開リポジトリ・ADMIN権限を確認した。
- 既存リモートに参照がないことを `git ls-remote origin` で確認後、ローカルの文書履歴を保持して `main` をpushした。pushの秘密値検査は成功。比較先は `1b38afc466317f5782c43f6083caf14e104890fc`。
- stacked PRの順序は `main` → `p1-foundation` → `p2-direct-cli` → `p3-auth-mcp-cli`。[P1 PR #1](https://github.com/nonmot/switchbot-ai/pull/1)・[P2 PR #2](https://github.com/nonmot/switchbot-ai/pull/2)・[P3 PR #4](https://github.com/nonmot/switchbot-ai/pull/4)を[GitHub stack](https://github.com/nonmot/switchbot-ai/stack/3)に提出した。
- Herdrの実プロセスとこの会話の親プロセスを照合し、確認したworkspace内で計画・実装・独立レビューの担当を別ペインで起動した。Codexは `--no-daemon` を使用。

## 本人環境の確認状況

| TODO  | 確認済み                                           | 残る条件                                                                   |
| ----- | -------------------------------------------------- | -------------------------------------------------------------------------- |
| P1-01 | 2026-12-20にHub 2所有を確認（旧Hub 3記載を訂正）   | ケーブル・台数・操作対象・専用OFF・アプリ設定                              |
| P1-02 | 既存の公式仕様・無料枠調査はPLAN第6節に記録        | 本人のAI契約・スマホ経路・実CPU時間・無料枠内の運用                        |
| P2-05 | 2026-12-20に直接接続CLIでGETのみの温湿度取得に成功 | ケーブル・アプリ表示との比較、照明の専用OFF・実操作。機器への操作は未実施  |
| P3-09 | Google stagingは未設定との本人回答                 | 環境を分離して設定し、本人ログイン・別人拒否・個別失効・競合を実環境で確認 |

実機やGoogle設定の結果をモック結果から推測しない。P2-05・P3-09の完了には本人環境の準備と実測が必要であり、未設定のままP1〜P3全体を完了扱いにしない。秘密値をチャット・コミット・PRへ貼らない。

## 自動検証とレビュー

P1でクリーンな `npm ci` と `npm run check` が終了コード0。Node単体1件、Workers結合5件、フック等のtooling回帰6件が成功した。format・lint・型・coverage・依存順ビルド・Wrangler dry-runを含む。主担当も `git diff --check` と `npm run format:check` を確認した。

独立レビューで、未追跡ファイルの隔離、フック設定を退避前に読み込む問題、ルートのTypeScript設定の検査漏れを修正した。`--hide-all`、フック制御設定の未ステージ編集の拒否、tooling tsconfigを追加し、再レビューで追加指摘なし。フックの回帰試験は一時Gitリポジトリで部分ステージ・失敗時復元・設定による検査抑制・品質ゲートの意図的失敗を検証する。

固定した主要依存はHono 4.13.26、MCP SDK 1.32.2、OAuth Provider 1.4.2、Zod 4.6.7、jose 6.3.1、Wrangler 4.173.1、Workers Vitest plugin 1.11.3、Vitest 4.1.12、TypeScript 5.9.3。`compatibility_date` は2026-12-08。SDK公式の `CfWorkerJsonSchemaValidator` と `@cfworker/json-schema` 4.1.8を使い、`nodejs_compat`・unsafe-evalなしでWorkers試験とビルドを通した。OAuth発行はP1で閉じ、認証付き本機能の証明はP3へ残す。

[P1 PR #1](https://github.com/nonmot/switchbot-ai/pull/1)のhead `80f3df4da566b183b196f9d73350bd03b87baa90` に対する[CI run](https://github.com/nonmot/switchbot-ai/actions/runs/49113413080)でquality・test・build・ciの全4ジョブが成功。主担当がGitHub APIでhead SHAと各結果を照合した。追加で一時領域のVitestに意図的な失敗を入れ、実際のVitest 4.1.12が終了コード1で検出することも確認した。P1-01・P1-02の本人環境は引き続き未完了。P1-03のGoogle設定・認証手順は後述のP3で詳細化した。

## P2のローカル検証

`npm run check` が終了コード0。Node単体153件、Workers結合5件、tooling回帰6件が成功した。署名はPythonの独立計算による固定ベクターと一致。許可失敗時の通信未実施、毎回の一覧照合、HTTP/APIエラー、本文読取を含む期限、壊れた応答・切断・受付不明、CLIのJSON／表示／終了コード、macOSでの秘密値ファイル権限をモックで検証した。coverageは参考値で、閾値を設けていない。

独立レビューの2件（任意objectをIR受付成功としていた点、Content-Lengthによる早期拒否時の本文解放）を修正。公式に確認できる空 `body:{}` だけを受付成功にし、不正・内側の拒否・機器不一致を含む未知の形式はunknownとして保持する。本文は早期拒否でも解放し、期限切れを含め再送しない。回帰試験を追加し、再レビューで未解消の指摘なし。主担当の追加確認で未知ツール名の拒否・明示的オフライン状態・送信前失敗の型も修正した。

主担当がクリーンな `npm ci`、CLI binの生成、資格情報なしの引数拒否（終了コード2）も確認した。実機・SwitchBot資格情報は使っていない。P2-05は未実施で、実機の受付・状態・専用OFFを確認済みとは扱わない。[P2 PR #2](https://github.com/nonmot/switchbot-ai/pull/2)のhead `3567d092494ae77b502ce506d482018577ef8597` に対する[CI run](https://github.com/nonmot/switchbot-ai/actions/runs/49114854630)でquality・test・build・ciが全成功。主担当がGitHub APIでhead SHAと各結果を照合した。

## P3のローカル検証

主担当がクリーンな `npm ci` と統合後の `npm run check` を実行し、終了コード0を確認した。Node単体234件、実Workersの結合57件、Node CLIからMiniflare上の実Workerへ接続する結合1件、tooling回帰6件が成功。format・lint・全workspace／toolingの型・coverage・依存順ビルド・development／staging／productionのWrangler dry-runを含む。全体検査後にループバックの不正URL回帰を1件追加し、単体235件・format・影響箇所のlintと型検査が成功した。配備はしていない。Worker bundleは4,421.51 KiB（gzip参考値748.87 KiB）で、CPU・無料枠内での実運用を測定した結果ではない。

| 境界             | 自動検証した内容                                                                                                                                                                                                                                |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Google・ブラウザ | ローカル鍵での署名検証、issuer／audience／期限／nonce／azp、別ユーザー拒否、state・PKCE、同一ブラウザの複数タブ、元のclient／redirect／scope／resource／challengeの有効な別値への差し替え拒否                                                   |
| OAuth保存と失効  | コード同時交換、refresh競合と古い世代の再使用、検証済みidentityと使用記録の同時保存、削除前の永続失効、削除途中の障害、接続元分離、本人・client失効設定の再確認、SQLite再起動・期限・物理削除                                                   |
| MCP              | 公式クライアントの認証済み初期化・ツール一覧・呼出し、独立したread／controlスコープ、未確認OFFの非公開、構造化結果とテキスト一致、受付・拒否・受付不明・未実行、操作後の実時間タイムアウトと再送なし                                            |
| CLI              | 実Workerのdiscovery・DCR・同意・Google callback・実ループバックを通るログイン、両スコープ発行、OFF受付／不正応答、片方だけのlogout。URL／issuer／client分離、0700／0600、別origin・redirect拒否、プロセス間更新、lock解放障害でも操作結果を保持 |
| 入口・秘密値     | 公開metadataと保護経路、不正Origin403とOriginなし接続、本文／待機量の上限、キュー期限と復旧、再起動しても残る入口制限、上流・保存例外の秘匿、未定義の外部通信拒否                                                                               |

独立レビューの指摘は修正・回帰検証済みで、最終レビューに未解消の指摘なし。特にProvider 1.4.2の失効時の列挙順を調べ、ライブラリが所有権を検証したOAuth grantを、保存行の物理削除より先に永続失効させる境界を追加した。ライブラリ更新時にはこの保存APIの使い方と回帰試験を再確認する。独自にOAuthトークンを発行・認証する方式へは置き換えていない。

CLI結合試験は実配備のproduction設定から互換日・互換フラグだけを読み、秘密値は明示したダミーbindingに置き換える。Google／SwitchBotの応答はモックで、実Google・実機・実Cloudflareの動作を確認したとは扱わない。実ランタイムで `fetch_redirect_error` が必要と判明し、3環境の設定に追加した。

[P3 PR #4](https://github.com/nonmot/switchbot-ai/pull/4)のコードhead `d153a3066504f1c62d7c2c290b3013202f439c4f` に対する[CI run](https://github.com/nonmot/switchbot-ai/actions/runs/49118615250)でquality・test・build・ciの全4ジョブが成功。主担当がhead SHAと結果を照合した。CIでは追加回帰を含む単体235件も成功。P1-03の調査・採用判断・認証手順と、P3-02〜P3-08のコード・自動検証を完了として記録する。P3-01は環境別構成と経路を実装したが、実際のWorker・Googleクライアント・Secretsは未設定。P3-09の実認証・失効・競合、P2-05の実機、P1-01／P1-02の本人環境条件を未完了のまま残す。

## P1の一次資料確認

2026-12-13に次の一次資料を取得して確認した。本人のCloudflare・Google設定や本番の利用量を確認したものではない。

| 項目             | 根拠と確認結果                                                                                                                                                              | 未確認・適用条件                                                                                            |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| Google OIDC      | [公式OIDCガイド](https://developers.google.com/identity/openid-connect/openid-connect): state・nonce、署名・issuer・audience・期限を検証し、メールでなくsubを本人識別に使う | 本人のGoogleプロジェクト・同意画面・コールバック登録・テストユーザー設定は未設定                            |
| Google環境分離   | [本番移行ポリシー](https://developers.google.com/identity/protocols/oauth2/production-readiness/policy-compliance): テストと本番を別プロジェクトに分離する                  | 公開状態・対象ユーザー種別・審査要否は実際のGoogle Consoleで確認する                                        |
| Workers          | [公式limits](https://developers.cloudflare.com/workers/platform/limits/): Freeは100,000要求/日、CPU 10ms/HTTP要求。日次超過は1027                                           | ローカル試験は本番CPU予算の証明にならない。アカウントのプラン・上限・超過時動作はstagingで確認              |
| KV               | [公式limits](https://developers.cloudflare.com/kv/platform/limits/): Freeは100,000読取/日、1,000書込/日、同一キー書込は毎秒1回、1GB                                         | 認証・登録・失効を含めた読書量は未計測。結果整合性と単回使用は別問題                                        |
| 強い整合性の候補 | [Durable Objects料金](https://developers.cloudflare.com/durable-objects/platform/pricing/): Free枠と超過による失敗がある                                                    | 認証で採用する場合はSQLiteを使い、アカウントで無料利用条件と実CPU・保存量を確認。課金プランへ自動変更しない |
| GitHub Actions   | [公式billing](https://docs.github.com/en/billing/concepts/product-billing/github-actions): 公開リポジトリの標準GitHub-hosted runnerは無料                                   | larger runnerは公開でも課金。artifact・cacheは別枠。現在の公開範囲を変えた場合は再評価                      |

Codex・ChatGPT・Muse・スマホの本人環境、既存AI契約の費用条件は引き続き未確認。[PLAN第6節](PLAN.md)の既存調査と区別し、P1-02全体を完了扱いにしない。

## 手動検証の再開条件

1. Hub 2の温湿度センサーケーブルと、操作候補の機器・専用OFFを確認する。個人用設定はGit除外ファイルに保存する。
2. 直接接続CLIで一覧と状態を取得する。記録には別名と検証結果だけを残し、実ID・状態値・資格情報を公開しない。
3. 対象と操作を本人が確認したうえで実機操作を試す。照明OFFは点灯中・消灯中の両方を確認し、API受付と実状態を分けて記録する。
4. stagingのWorker・OAuth保存先・Secrets・Googleクライアントをproductionと分離して設定する。本人と別ユーザー、接続ごとの解除と再ログイン、コード再利用と同時更新を確認する。
5. 無料プランのままCPU・要求・保存・ログ量を測定する。未達の条件を記録し、公開前に設計を再評価する。

## pnpm移行（2026-12-20）

Node.js 24.14.0を維持し、pnpm 10.34.9を `engines.pnpm` と `packageManager` に固定した。`package.json` のworkspacesを `pnpm-workspace.yaml` に移し、既存の `package-lock.json` を `pnpm --config.link-workspace-packages=true import` で取り込んでから内部依存を `workspace:*` に変更し、lockfileを再整合した。以後の固定解決は `pnpm-lock.yaml` を使い、npm lockfileは削除した。

保存済みnpm lock基準（401配置レコード）とpnpm lockの外部依存を名前・版・integrityで照合した結果、両方とも一意の名前／版は392件、追加0・削除0・integrity差分0だった。既存の外部直接依存の指定版もすべて維持した。rootのProvider検証scriptが直接解決する `@cloudflare/workers-oauth-provider@1.4.2` をrootの開発依存に宣言し、CLIテストが直接importする `zod@4.6.7` をCLIの開発依存に宣言した。後者は従来の未宣言hoistによる4.6.6参照を、既存workspaceと同じ4.6.7へ明示する修正である。root toolingにjoseの直接importはなく、CLI／Workerが既存の6.3.1を宣言しているためrootへの追加は不要だった。

依存のビルド許可は `esbuild`・`workerd` に限定し、任意依存 `fsevents` のビルドだけを明示的に無効にした。包括的なhoistやscript無効化は追加していない。共通パッケージ→CLI→Workerのビルド順を維持し、再帰型検査はrootを除く5workspaceを対象にする。coverage引数はpnpmの直接転送へ変更した。SDKを使う実2プロセスのrefresh試験は、解決したSDKだけを一時fixtureへリンクし、node_modulesの階層探索への依存を除いた。JSONテストヘルパーには `Response` 戻り値型を付け、分離された依存配置での宣言型の可搬性を確保した。

実装担当の `pnpm install --frozen-lockfile` は終了コード0で、依存postinstallはesbuild／workerdだけが実行された。`pnpm ignored-builds` は未承認による自動スキップなしと報告した。`pnpm run test:coverage:unit apps/cli/src/token-store.test.ts apps/cli/src/index.remote.test.ts apps/cli/src/remote.test.ts scripts/provider-storage.test.ts` は4ファイル39件成功し、coverage引数の転送も確認した。この試験はモックOAuth用の数値loopback socketを使うため、sandboxのbind制限外で実行した。Google・SwitchBot等の実サービスは使っていない。

`pnpm run test:tooling` は12件成功した。従来の退避・部分ステージ・失敗時復元と品質ゲート異常検出に加え、lockfile／workspace設定／.npmrcだけのステージでも単体試験が走ること、これらの未ステージ・未追跡変更をpnpm起動前に拒否することを一時リポジトリで確認した。テストから依存のインストールやダウンロードは行わない。`pnpm run typecheck`、変更したJS／TSのESLint、`pnpm run format:check`、`git diff --check` も終了コード0だった。

CIは既存のジョブ・Node版・checkout／setup-nodeの固定SHAを維持し、固定SHAのpnpm/action-setup v4（自動installなし）、pnpmストアキャッシュ、frozen installへ変更した。主担当がクリーンな一時checkoutで `pnpm install --frozen-lockfile` と `pnpm run check` を実行し、終了コード0を確認した（ローカルログ: `/tmp/switchbot-pnpm-clean-check.log`）。Node単体235件、Workers結合57件、CLI結合1件、tooling回帰12件に加え、coverage・format・lint・型検査・development／staging／productionの3環境のWrangler dry-runが成功した。この全体検査は以下のレビュー後修正前の結果である。独立レビューの指摘2点は後述のとおり修正・検証した。提出コミットのSHA、GitHub Actionsの結果・実行リンク、レビュー対応の提出情報は移行PR本文を参照する。従来のP1／P2／P3のnpm実行証跡とPREFLIGHTは保存した。

### レビュー後の修正と検証

一時tooling fixtureの `package.json` にrootから読み取った正確な `packageManager` をコピーし、Corepackが既定版を選択・ダウンロードしたり、自動pinでスナップショットを書き換えたりする原因を除いた。開発手順とAGENTSは既存のバージョン管理ツールによる固定版の準備を先に示し、CorepackはNode.js 24に同梱されず、別途導入済みの場合だけ使える選択肢と明記した。依存とlockfileは変更していない。

レビュー後に `COREPACK_ENABLE_AUTO_PIN=1 pnpm run test:tooling` を実行し、12件すべて成功した（終了コード0）。変更した `scripts/tooling.test.mjs` のESLint、同script・AGENTS・DEVELOPMENT・この記録のPrettier検査、`git diff --check` も成功した。全体checkは上記の主担当によるクリーン検証と区別し、この修正後は影響するtoolingと静的検査だけを再実行した。lockfileのSHA-256は修正前後で `e90f02f00112ffc86e92ecbc3f389f647c4c4f516d6a58e2658608242830d9a9` のままである。

## Hub 2対応（2026-12-20）

所有機器はHub 2と確認されたため、従来のHub 3所有との記載を訂正した。過去のP1〜P3・pnpm移行のテスト件数、コミット、PR・CIの証跡は当時の検証記録として保持する。主担当は実機の一覧読取による対象一致とクラウドサービス有効化を非公開で確認済み。2026-12-20に主担当がビルド済みの直接接続CLI（`runCli`）で実機の温湿度取得に成功した（終了コード0）。GETのみに制限し、機器への操作は行っていない。

仕様の根拠は[公式Hub 2仕様の固定コミット](https://github.com/OpenWonderLabs/SwitchBotAPI/blob/e36d61b7817a87d2561456efda93ed55ec8b6ce3/devices/hubs/hub-2.md)（最終変更 `e36d61b7817a87d2561456efda93ed55ec8b6ce3`）。Hub 2の状態は自身と同じhubDeviceId、温度、整数湿度を持ち、onlineStatusは必須ではない。lightLevel（最大20）とversionは公開気候結果に含めない。

設定と公開一覧に `hub2` を追加し、既存の `hub3` を維持した。共通ポートを `HubClimateReading`／`getHubClimate(deviceId, expectedDeviceType)` に変更した。期待機種の未指定・未対応は通信前に拒否し、一覧と状態で機種・ID・自身のHub IDを完全一致させる。照明の親は両Hubに対応し、親の機種・ID・重複・存在を再帰的に検証する。同じIDのHub 2／Hub 3差し替えも拒否する。操作の受付判定・再送禁止、依存・lockfile・署名・OAuthの処理は変更していない。

自動検証ではGoogle・SwitchBotをモック化し、未定義の外部通信を拒否した。`pnpm run test:unit packages/core/src/devices.test.ts packages/switchbot/src/index.test.ts apps/cli/src/index.test.ts` は3ファイル255件成功。`pnpm run typecheck` は共通パッケージのビルド、5workspaceとtoolingの型検査を含めて成功した。`pnpm run test:integration:worker apps/worker/test/server.test.ts` は42件、`pnpm run test:integration:cli` はHub 2／Hub 3の2件が成功した。結合試験はsandboxのloopback bind制限により通常権限では起動できず、ローカルbindを許可した実行で成功した。実CLIの `runCli` から実Workerへ一覧・温湿度を要求し、両機種の正常応答、逆方向の同一ID機種差し替え、状態応答の機種不一致、操作前拒否、失効後の未送信、既存の受付／受付不明・再送なしを確認した。独立静的レビューは指摘なし。

主担当は秘密ファイルと既存node_modulesを含まないクリーンなスナップショットで `pnpm install --frozen-lockfile` と `pnpm run check` を実行し、終了コード0を確認した。単体339件、Workers結合65件、CLI結合2件、tooling12件が成功した。coverage・lint・format・型検査と、development／staging／productionのWrangler dry-runも成功した。配備はしていない。

Hub 2対応の最終文書レビューと最新headのCI照合の証跡は対応PR本文で管理する。提出コミット・最終レビュー・最新CIの証跡はHub 2対応PR本文に記録する。過去のPR・CI成功を今回のHub 2対応のCI結果として扱わない。ケーブル・アプリ表示との比較、照明の専用OFF・実操作、Google staging、本人のAI環境、CPU・無料枠の受け入れは未検証。P2-05とP3-09は未完了のままとする。

## 同意フォームのOriginとReferrer-Policy（2026-12-20）

[WHATWG FetchのOriginヘッダー追加手順](https://fetch.spec.whatwg.org/#append-a-request-origin-header)では、非CORSのGET／HEAD以外の要求で `no-referrer` を使うと、送信するOriginは `null` になる。`same-origin` は送信先が同一originならそのoriginを保持する。同意HTMLにも一律適用していた `no-referrer` と、`POST /authorize` の正確なOrigin一致検証の組み合わせを修正した。実ユーザーのブラウザーで起きた問題の原因を確定した記録ではない。

`secureResponse` に型付きのpolicy指定を追加し、既定値は `no-referrer` のまま、入力応答の任意のReferrer-Policyを必ず上書きする。authorityのブラウザー応答処理だけが、`GET /authorize` のstatus 200かつ `text/html` の応答に `same-origin` を指定する。POST・HEAD・他経路・エラー・Googleへの遷移・同意拒否の遷移・callback成功／失敗・APIは `no-referrer` を保持する。Cache-Control、Pragma、CSP、frame拒否、nosniffも維持した。POSTのOrigin完全一致検証は変更せず、`null`・欠落・foreignは403で拒否する。依存、lockfile、OAuthのスコープやプロトコル処理は変更していない。

回帰試験は実エンドポイントで配信された同意HTMLのURL・form action・handle・Referrer-Policyを読み、上記仕様の限定モデルからフォームPOSTのOriginを導いてcookie jar付きで送信する。Workerヘルパーの無条件Origin上書きを削除し、明示的な不正Originと欠落も実際のエンドポイントへ渡す。CLIと実Workerの相互接続試験も同じモデルを使い、issuer固定のOriginを無条件に送らない。これはpolicy由来のフォームモデルであり、ネイティブブラウザーによる実証ではない。CUAでネイティブブラウザーを利用できず、実ブラウザーでの再現・修正確認は行っていない。

本体修正前に `pnpm run test:integration:worker apps/worker/test/consent.test.ts` を実行し、`served policy: no-referrer; modeled Origin: null: expected 403 to be 302` の1件失敗（終了コード1）を確認した。本体修正後は `pnpm run test:integration:worker` が6ファイル85件、`pnpm run test:integration:cli apps/cli/test/worker-interop.integration.test.ts` がHub 2／Hub 3の2件、`pnpm run test:unit scripts/consent-form-model.test.ts` が6件成功した。承認のGoogle向け302と再送拒否、拒否の302と再送拒否、不正Origin拒否後の正しい承認、別ブラウザー拒否、callback成功／失敗、他経路のprivacyヘッダー、入力policyの上書きを検証した。Google・SwitchBotはモックであり、実サービスへの認証や実機操作は行っていない。Workers／CLI相互接続試験はMiniflareのloopback bind制限外で実行した。

実装担当の `pnpm --filter @switchbot-ai/worker run typecheck`、`pnpm exec tsc -p tsconfig.tooling.json`、変更したTypeScriptのESLintが成功した。本節は実装担当の検証証跡を記録し、提出コミットに対応する独立レビュー・統合全体check・最新headのCI照合は同意フォームOrigin修正PR本文を参照する。配備は行っていない。

主担当のクリーンな一時スナップショット（秘密ファイル・既存node_modulesなし）でも `pnpm install --frozen-lockfile` と `pnpm run check` が終了コード0。単体345件、Workers結合85件、CLI結合2件、tooling12件、coverage・format・lint・全型検査・3環境のdry-runが成功した。ローカルのstaging専用設定を使う追加dry-runも成功し、実配備は行っていない。既存stagingのhealth 200と公開origin設定の一致は読み取り専用で確認したが、修正版の実ブラウザーでの再承認は配備後に本人が確認する。

## Curtain 3の状態取得

- 公式の機器一覧と状態の型表はいずれも `deviceType: "Curtain3"` を定義する。状態表は `slidePosition` を文字列、`battery` を段階報告される整数として記載している。位置指定の方向は0が全開、100が全閉。 [SwitchBot APIのCurtain 3仕様](https://github.com/OpenWonderLabs/SwitchBotAPI/blob/main/devices/curtains-blinds/curtain-3.md)
- ユーザーの実機確認では、全開時の状態応答で `slidePosition` が数値の `0` だった。実装はこれを `openPercent: 100` に変換する。全閉時の `slidePosition: 100` はモックで検証し、実機では未確認。
- ローカル検証では整形・lint・型検査と対象の単体テスト298件が成功した。ローカル待ち受けを許可した環境で CLI と Worker の結合テスト2件が成功した。サンドボックス内の全チェックと Workers 結合テストは `127.0.0.1` の待ち受けが `EPERM` で拒否されたため、主担当の環境で `pnpm run check` を実行する。

## Curtain 3の開度指定

モックで開度0・50・75・100のAPIパラメーターと、直接・遠隔CLIからの50%指定を確認した。操作権限と非公開設定の不足、一覧の代表・メンバーの不一致、メンバーの未校正・所属不一致・オフライン・状態ID不一致は送信前に停止する。POSTのタイムアウトは受付不明となり、送信は1回。旧CLIが読む `list_devices.actions` は既存契約を維持し、新操作の発見にはMCPの `tools/list` を使う。

モックの受付結果と実際の開度は別に扱う。実機の操作・受付応答・到達開度は未検証。

Node.js 24.14.0・pnpm 10.34.9で `pnpm run check` が成功した。単体403件、Workers結合86件、CLI・Worker結合2件、tooling 12件、Wrangler dry-run、CLI pack検査が成功。最初のサンドボックス実行はOAuthテストのループバック待ち受け制限で停止し、ローカル待ち受けを許可した再実行で解消した。

## PR1の機器発見とPlug Mini (JP)

- `discover_devices` で現在の物理機器と赤外線リモコンを列挙する。固定別名は既存の `list_devices` と操作条件を維持する。公開参照は最新一覧で再計算し、重複や衝突を拒否する。表示情報は機器ID、親Hub ID、CurtainメンバーIDを含む場合に伏せる。
- Hub 2／Hub 3とCurtain 3の既存読み取りを公開参照から利用できる。Curtainの開度操作は代表と全メンバーの構成・校正を検証する。参照を構成に結び付け、組み替え前の参照による送信を防ぐ。
- Plug Mini (JP)はMCPとdirect／remote CLIから電源状態を読み取れる。ON／OFFは `devices:control` を要求し、API受付と実状態を区別する。POSTの自動再送は行わない。
- Node.js 24.14.0／pnpm 10.34.9で型検査、単体408件、Workers結合86件、CLI結合2件が通過。CLI結合では新機能を第2 OAuthクライアントと別の接続元IPで検証し、既存の認可・レート制限を維持した。
- PR #12 のCI全4件が成功した。直接CLIでは実機一覧11件とPlug Mini (JP)の電源状態 `off` を取得した。実機への操作コマンドは送信していない。

## PR2の通常IR照明

- `discover_devices` に電源と明るさの操作能力を追加し、MCPとdirect／remote CLIで型付き入力を受け付ける。操作前に `devices:control` と最新一覧の親Hubを検証する。HMACの入力に機器ID・親Hub ID・赤外線種別を含める。
- モックで標準4コマンド、親Hubの不在・重複・種別不一致、親Hub付け替え後に旧参照から操作POSTが送信されないこと、専用OFFの未確認設定が公開参照にも適用されること、リモート応答喪失時の再送防止を確認した。
- API受付後も実状態は `unknown`。実機操作とリモートCIは未実施。TVとDIYはPR3で扱う。
- Node.js 24.14.0／pnpm 10.34.9で、ローカル待ち受けを許可して `pnpm run check` が成功した。単体415件、Workers結合87件、CLI結合2件、tooling 12件、Wrangler dry-run、CLI pack検査が通過した。

## DIY登録 PR2のWorker設定適用

- `apply_device_config` は対象環境の非公開ファイルを既存スキーマで検証し、対象と設定件数を表示してから `DEVICE_CONFIG` を全文置換する。手順と正本の管理方法は [セットアップ](SETUP.md#環境別の設定をcliでworkerに適用する) を参照。
- CLIのfetchモックでは、全項目の送信、API受付、権限拒否、切断時の結果不明と非再送、秘密値の非表示、環境とWorker名の不一致、DIY登録なしの拒否を検証する。CLIパッケージの検査でも環境不一致の拒否を確認する。
- Cloudflare本番APIへの送信と実機確認は未実施。
