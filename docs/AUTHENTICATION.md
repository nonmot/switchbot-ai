# 認証の設定と検証

P3の認証設定と運用手順。実装との照合・独立レビュー済み。実機・Google stagingの試験結果ではない。

## 2種類の認証

Google OIDCはブラウザを操作する本人の確認に使う。MCPクライアント・通常CLIには別のOAuthトークンを発行する。GoogleトークンをMCPのBearerとして使わず、本人確認後にGoogleトークンを保存しない。Googleのrefresh tokenも要求しない。

MCPは認可コードとPKCE S256を使う。登録だけでは機器の権限は付かない。要求元クライアント・redirect URI・scope・resource・PKCE challengeを元の認可要求に固定し、ブラウザと認証トランザクションを結び付ける。同意後のフォームやcallbackから別の要求へ差し替えない。

| 経路・責務                                                   | 担当                                                                    |
| ------------------------------------------------------------ | ----------------------------------------------------------------------- |
| AS metadata・`/oauth/register`・`/oauth/token`（失効も含む） | 公式OAuthAuthorizationServer。issuerを固定                              |
| `/authorize`・`/callback`                                    | HonoとProviderのconsent/upstreamヘルパー、Google IDトークンはjoseで検証 |
| resource metadata・MCPのBearer検証                           | 公式OAuthResourceServer                                                 |
| `/mcp`のPOSTとツール                                         | Hono・公式MCP SDKのステートレスWeb標準transport・共通ユースケース       |
| 永続状態・排他・入口制限                                     | 環境ごとのSQLite Durable Objectと要求キュー                             |

互換日は2026-12-08に固定し、`fetch_redirect_error` フラグをdevelopment・staging・productionへ設定する。このランタイムではフラグがないと `redirect:'error'` 自体が拒否されることを実CLI結合試験で確認した。資格情報をリダイレクト先へ送らない設定を維持し、互換フラグを省略して配備しない。MCPはPOSTを使い、認証後のGET／DELETEは405で拒否する。

## Googleクライアントを環境ごとに作る

1. stagingとproductionでGoogle CloudプロジェクトとWebアプリ用OAuthクライアントを分ける。本人が管理するGoogleアカウントでConsoleへアクセスする。
2. Google Auth PlatformのBranding・Audience・Data Accessを設定する。要求スコープは `openid email` のみ。ExternalのTestingを選ぶ場合は本人をテストユーザーとして登録する。本人のアカウントで実際に選べる公開状態・警告・利用上限を確認する。
3. 各クライアントに、その環境のWorkerのHTTPS callback URIを完全一致で登録する。stagingのURIをproductionのクライアントに流用しない。
4. client secretはその環境のWorkers Secretに投入する。Token・Secret・実機対応表・本人のsubは公開設定例・PRに記載しない。
5. Google Consoleの公開状態や審査表示を確認する。`openid email`だけで第三者のデータアクセスは要求しないが、プロジェクト固有の公開・検証要件は実際のConsoleで確認し、未確認のまま本番公開しない。

根拠（2026-12-13取得）: [Google OIDC](https://developers.google.com/identity/openid-connect/openid-connect)、[本番移行ポリシー](https://developers.google.com/identity/protocols/oauth2/production-readiness/policy-compliance)。

## 本人を信頼できる経路で登録する

公開Workerの最初のログインを管理者として登録しない。許可するGoogleの `iss` と `sub` は、管理者がローカルで署名・issuer・audience・期限・nonceを検証したIDトークンから取得して設定する。メールアドレス・表示名・未検証JWTのデコード結果だけで登録しない。

ローカルの本人確認用bootstrapでは、Googleクライアントに固定のループバックcallbackを一時登録する。ブラウザで本人のアカウントを選び、state・nonce・PKCEとIDトークン検証を完了してから、Git除外済みの非公開ファイルに `iss/sub` を保存する。通常CLIのDCRで使う可変ポートと、Googleの完全一致redirect登録を混同しない。bootstrap後は一時的なGoogle redirect URIを削除する。

本人設定が空・不正なら拒否する。許可する本人を変更したときは既存トークンにも新しい許可設定を適用し、旧本人のgrantを失効させる。stagingとproductionの本人登録・トークンは分離する。

ローカルbootstrapの実行例（実サービス試験を始める本人向け）:

```sh
install -d -m 700 secrets
cp examples/google.example.json secrets/google-staging.json
chmod 600 secrets/google-staging.json
pnpm run build
node apps/cli/dist/main.js bootstrap-owner --credentials secrets/google-staging.json --output secrets/owner-staging.json
```

実行前に非公開のgoogle-staging.jsonへ本人のclientId・clientSecretを設定し、Google Consoleに `http://127.0.0.1:42813/callback` を完全一致で一時登録する。ポートを変える場合は非公開設定のloopbackPortとGoogle登録URIの両方を変える。出力先のsecrets/はGit除外済みで、生成ファイルは0600。所有者の値を公開PRに転記しない。

## Worker設定と通常CLI

`apps/worker/wrangler.jsonc` のstaging／productionそれぞれに、実際のWorkerに一致する `PUBLIC_ORIGIN` を設定する。値はHTTPSのoriginそのもの（末尾のスラッシュなし）。issuerはそのorigin、MCP resourceはそのoriginに `/mcp` を加えたURL。Googleの本番callbackはそのoriginに `/callback` を加える。

| 設定                                             | 投入先・意味                                                                             |
| ------------------------------------------------ | ---------------------------------------------------------------------------------------- |
| PUBLIC_ORIGIN・SERVICE_STAGE                     | 環境別の公開設定。実際の配備先と一致させる                                               |
| GOOGLE_CLIENT_ID・GOOGLE_CLIENT_SECRET           | 環境ごとのGoogleクライアント。個人値はWorkers Secretsへ                                  |
| OWNER_ISSUER・OWNER_SUB                          | ローカルbootstrapで検証した本人。Workers Secretsへ                                       |
| SWITCHBOT_TOKEN・SWITCHBOT_SECRET・DEVICE_CONFIG | サーバーだけに置く資格情報と許可機器JSON。Workers Secretsへ                              |
| ALLOWED_ORIGINS・REVOKED_CLIENT_IDS              | 明示許可するMCP Originと無効化したclient IDのJSON配列。既定は空。後者の個人値はSecretsへ |

Secretsは `apps/worker` から `pnpm exec wrangler secret put <名前> --env staging` のように、その環境を明示して投入する。productionへ流用しない。SQLite Durable Objectは各Worker固有のbindingとmigrationで分離する。設定例の `workers_dev:false` とpreview無効は自動公開を防ぐ初期値であり、実際のstaging接続先を準備してから本人が配備・検証する。この実装作業では配備していない。

ローカル設定例は `apps/worker/.dev.vars.example`。実値はGit除外された `.dev.vars` だけに置く。ローカルでhealthを確認する場合はPUBLIC_ORIGINを実際のローカルHTTPS originに合わせ、`pnpm exec wrangler dev --local-protocol https` を使う。認証・CLIの動作検証は、外部通信をモックした結合試験または設定済みのstagingで行う。

通常CLIはSwitchBot資格情報を読まない。設定済みWorkerに対して次を実行する:

```sh
node apps/cli/dist/main.js login --server https://YOUR_WORKER/mcp
node apps/cli/dist/main.js list_devices --server https://YOUR_WORKER/mcp --json
node apps/cli/dist/main.js get_climate living-hub --server https://YOUR_WORKER/mcp --json
node apps/cli/dist/main.js logout --server https://YOUR_WORKER/mcp
```

URLを省略する場合は `~/.config/switchbot-ai/connection.json` に `{"serverUrl":"https://YOUR_WORKER/mcp"}` を置く。`--config` でも公開URL設定のパスを指定できる。トークンは専用のtoken-cacheディレクトリに保存する。書込ツールが未公開なら、CLIはOFFを送信前に拒否する。ログイン時には読み取りと操作の両スコープを明示して要求し、サーバーはツールごとに認可する。

## 保存・競合・障害

OAuth Provider 1.4.2のコード交換はKVの読取と更新が別で、refreshは直前のトークンも受理する。このためKV単体を単回使用・即時失効の根拠にしない。OAuthプロトコルはProviderへ任せ、環境ごとに独立したSQLite Durable Objectで認証状態を保存し、要求の状態遷移全体を直列化する。

refresh tokenは認証後のcallbackで使用を永続記録し、同じトークンの再使用を拒否する。使用記録後に応答や保存が失敗したときは、使用済みを取り消さない。応答を受け取れなかったクライアントは再ログインする。コード・refreshの自動再送で復旧しない。

保存先のTTLは読取時にも検査する。削除処理・失効記録は期限内のaccess/refresh tokenに対して有効に保つ。保存先の障害時は認証を拒否し、別のKVやメモリへ切り替えない。

## 接続ごとの解除と秘密値更新

- CLIのlogoutは現在のresource・issuer・client IDのrefresh tokenを失効させる。別のAIの接続やGoogleアカウント全体を解除しない。失効応答が不明なら、解除できたと表示しない。
- 紛失した接続はサーバー側でそのgrantを解除する。本人設定や資格情報の漏えい時は、該当環境の既存grantを失効させ、Google／SwitchBot側の資格情報も更新する。
- Google client secretの変更後はその環境のWorker Secretを更新する。MCP用トークンの期限・失効とは別に扱う。SwitchBot資格情報の更新後は読み取り疎通を先に確認する。
- CLIキャッシュは専用ディレクトリ0700・ファイル0600。resource URL・issuer・client IDで分離する。URL変更・別origin redirectで既存資格情報を引き継がない。更新競合を避けるためプロセス間のロックを使用する。
- ログは要求ID・処理種別・所要時間・正規化した分類だけに限定する。トークン・コード・機器ID・名前・状態・本文・引数を記録しない。Workersの自動ログやダッシュボード設定も確認する。

AI側のrefresh tokenを取り出せない場合は、接続を許可するときの同意画面／認可URLからclient_idを非公開に控え、対象環境の `REVOKED_CLIENT_IDS` にそのIDを追加する。例えば本人が `pnpm exec wrangler secret put REVOKED_CLIENT_IDS --env staging` を実行し、JSON配列を非公開で入力する。他の接続元のIDを混ぜない。サーバーは認可開始・更新・MCP要求でこの設定を検査する。設定の反映完了と拒否をstagingで確認し、すでに認可済みの進行中操作まで取り消せるとは扱わない。新しい接続は再登録・本人ログインで作る。公開設定例やPRには実IDを記載しない。

access tokenは5分、refresh tokenは最大30日（スライド延長なし）。クライアント登録は1日で、利用時にライブラリが更新する。長期間利用しない登録の期限切れや、refresh応答喪失では再ログインが必要。期限は設定・依存更新時に再確認する。

## stagingの受け入れ記録

本人ログイン、別ユーザーの拒否、AIとCLIの別トークン、片方だけの解除、再ログイン、コード再使用、同時refresh、refreshと失効の競合、許可本人の変更、保存障害を確認する。拒否ケースではSwitchBot API未呼出しも確認する。

ブラウザの別タブで認可を開始し、callback・同意情報を取り違えた場合に拒否されることを試す。Originなしの正当なOAuth接続は通り、不正Originは403となることを確認する。

自動試験だけではGoogle Consoleの設定や本番のCPU・保存・失効挙動を証明できない。実測日時・対象環境・結果を[実装記録](IMPLEMENTATION.md)へ記入し、未実施のP3-09にはチェックを付けない。
