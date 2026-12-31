# 自分の環境への導入

まず新しいstagingで試す。以下はPOSIXシェル用。YOUR_WORKERは自分のWorkerのホスト名に置き換える。実値をチャット、共有端末、録画、ログ、公開設定、PRに残さない。以降、明記しない限りリポジトリ直下で実行する。

## 1. ソースと依存を用意する

Git、Node.js 24.14.0、pnpm 10.34.9を用意する。本人登録の出力先はGitの除外確認が必要なのでクローンを使う。

以下はPR検証用のブランチを指定している。統合後は `--branch next-work` を外し、導入対象のリリースまたは確認済みコミットを選ぶ。

```sh
git clone --branch next-work https://github.com/nonmot/switchbot-ai.git
cd switchbot-ai
node --version
pnpm --version
pnpm install --frozen-lockfile
pnpm run check
(cd apps/worker && pnpm exec wrangler login && pnpm exec wrangler whoami)
```

チェックが成功し、対象のCloudflareアカウントにWorkersとSQLite Durable Objectsの配備権限があることを確認する。複数アカウントなら対象を明示してから進む。

## 2. Workerの配備先を決める

Cloudflareで自分のworkers.devサブドメインを設定する。既存Workerと重複しない名前を選ぶ。別の作業コピーへの混入を防ぐため、次の設定は手元の `apps/worker/wrangler.jsonc` の `env.staging` 内だけで変更する。

1. `name` を例として `my-home-staging` にする。ホスト名は `my-home-staging.YOUR_SUBDOMAIN.workers.dev` となる。
2. `vars.PUBLIC_ORIGIN` を `https://YOUR_WORKER` にする。末尾のスラッシュやパスは付けない。`SERVICE_STAGE` は `staging`、`ALLOWED_ORIGINS` は文字列 `"[]"` で始める。Originを送るクライアントには確認済みの送信元だけをJSON配列で許可する。
3. 初回は `workers_dev:false`、`preview_urls:false` のまま、ルートや独自ドメインも付けずに配備する。既存の互換日と `fetch_redirect_error` を維持する。

```sh
(cd apps/worker && pnpm exec wrangler deploy --env staging)
```

初回配備でmigration `v1` がSQLiteクラス `AuthAuthority` を作る。各Workerの `AUTHORITY` bindingが独立した認証状態を参照し、要求全体を直列化する。OAuth用のKV互換処理はこの中にあるため、**Workers KVの作成は不要**。既存のmigrationやbindingを削除しない。

## 3. Googleで本人を登録する

Google Cloudでstaging専用プロジェクトを作り、Google Auth PlatformでBranding、Audience、Data Access（`openid email`）を設定する。ExternalのTestingなら本人をテストユーザーに追加する。Webアプリ用OAuthクライアントを作り、承認済みリダイレクトURIに次の2件を完全一致で登録する。

- `https://YOUR_WORKER/callback`
- `http://127.0.0.1:42813/callback`（本人登録時だけ）

新規環境で次を実行する。既存ファイルは上書きしない。

```sh
umask 077
install -d -m 700 secrets
cp -n examples/google.example.json secrets/google-staging.json
cp -n examples/devices.example.json secrets/devices-staging.json
chmod 600 secrets/google-staging.json secrets/devices-staging.json
```

非公開のエディタでgoogle-staging.jsonの `clientId` と `clientSecret` を設定する。次のコマンドでブラウザから本人を選ぶ。本人情報はファイルにも保存されるため標準出力を破棄する。

```sh
test ! -e secrets/owner-staging.json && test ! -L secrets/owner-staging.json && \
  node apps/cli/dist/main.js bootstrap-owner --credentials secrets/google-staging.json --output secrets/owner-staging.json >/dev/null
```

既存のownerファイルがある場合は処理を止め、別の未使用の出力先を選ぶ。成功後、GoogleからループバックURIだけを削除する。検証済みの `iss` と `sub` を使う。メールアドレスや公開後の初回ログインで本人を決めない。

## 4. 許可機器とSecretsを設定する

SwitchBotアプリの開発者向け設定で本人のOpen TokenとSecretを取得する。機器IDが不明なら、本人の非公開端末でAPI v1.1の `GET /v1.1/devices` を使う。次はビルド済みクライアントで一覧をローカルに保存する任意の手順。先に `examples/credentials.example.json` を `secrets/credentials-staging.json` に0600で複製し、tokenとsecretを設定する。

```sh
node --input-type=module <<'JS'
import { readFile, writeFile } from 'node:fs/promises'
import { createSwitchBotClient } from './packages/switchbot/dist/index.js'
const credentials = JSON.parse(await readFile('secrets/credentials-staging.json', 'utf8'))
const inventory = await createSwitchBotClient(credentials).listInventory()
await writeFile('secrets/inventory-staging.json', JSON.stringify(inventory), { mode: 0o600, flag: 'wx' })
JS
```

[機器設定例](../examples/devices.example.json)を複製したdevices-staging.jsonに、許可する機器だけを残す。physicalのHub 2／Hub 3は `hub2`／`hub3`、infraredのLightは `ir-light` とする。各deviceIdを置き換え、LightのhubDeviceIdと一致するHubの別名をhubAliasに指定する。区別できない機器は除く。初回は `dedicatedOffConfirmed:false` のままにする。

`apps/worker` で次を実行し、各プロンプトへ値だけを非公開で入力する。途中で失敗したら公開前に該当項目を再設定する。

```sh
cd apps/worker
pnpm exec wrangler secret put GOOGLE_CLIENT_ID --env staging
pnpm exec wrangler secret put GOOGLE_CLIENT_SECRET --env staging
pnpm exec wrangler secret put OWNER_ISSUER --env staging
pnpm exec wrangler secret put OWNER_SUB --env staging
pnpm exec wrangler secret put SWITCHBOT_TOKEN --env staging
pnpm exec wrangler secret put SWITCHBOT_SECRET --env staging
pnpm exec wrangler secret put DEVICE_CONFIG --env staging < ../../secrets/devices-staging.json
cd ../..
```

上からGoogleのclientId・clientSecret、ownerファイルのiss・sub、SwitchBotのtoken・secretの順。最後は機器JSON全体を標準入力から渡す。任意の `REVOKED_CLIENT_IDS` は未設定なら空配列。不要になったローカルの資格情報・一覧は安全に処分する。

## 5. 公開して入口を確認する

`env.staging.workers_dev` だけを `true` に変更する。プレビューと自動ログは無効のままにする。

```sh
(cd apps/worker && pnpm exec wrangler deploy --env staging)
curl -fsS https://YOUR_WORKER/health
curl -sS -o /dev/null -w '%{http_code}\n' -X POST https://YOUR_WORKER/mcp
```

healthのserviceが `switchbot-ai`、stageが `staging`、未認証POSTが401であることを確認する。異なる場合は接続を止め、配備先とPUBLIC_ORIGINを照合する。

## クライアント接続

各クライアントで認可先、権限、戻り先を確認して本人で同意する。失効に備えclient_idだけを接続ごとに非公開で控える。認可URL全体を保存しない。

### 通常CLI

```sh
node apps/cli/dist/main.js login --server https://YOUR_WORKER/mcp
node apps/cli/dist/main.js list_devices --server https://YOUR_WORKER/mcp --json
node apps/cli/dist/main.js get_climate living-hub --server https://YOUR_WORKER/mcp --json
node apps/cli/dist/main.js get_room_light_level living-hub --server https://YOUR_WORKER/mcp --json
node apps/cli/dist/main.js get_device_status living-curtain --server https://YOUR_WORKER/mcp --json
```

別名は設定に合わせる。unavailableがあればID・型・親Hubを確認する。通常CLIにSwitchBot資格情報は渡さない。

### Codex

```sh
codex mcp add switchbot-staging --url https://YOUR_WORKER/mcp
codex mcp login switchbot-staging --scopes devices:read,devices:control --oauth-client-registration dcr
```

resourceはURLから決まる。`--oauth-resource` を重ねて指定しない。新しいセッションで一覧の取得だけを依頼し、許可した別名と照合する。

### ChatGPT

接続成功済み。開発者モードで新しいMCPアプリを作成し、サーバーURLに `https://YOUR_WORKER/mcp`、認証にOAuthを指定する。Googleで本人確認し、会話でアプリを選び「機器一覧だけを取得して」と依頼する。Museとスマホは未検証。

## P5-05 別環境での再現チェックリスト

既存の設定・キャッシュを引き継がない別環境で実施する。以下は未実施の記録欄。

- [ ] 新規取得から本人の資格情報で配備し、healthと未認証401を確認した。
- [ ] 別ブラウザで本人以外のGoogleアカウントを使い、Workerが拒否しトークンを発行しなかった。Googleのテストユーザー制限だけで止まった場合は判定保留とした。
- [ ] 本人でログインし、許可一覧とHubの温湿度1件を確認した。
- [ ] [実機試験](DEVELOPMENT.md#実機試験)で専用OFFを1件試し、API結果と目視結果を別々に記録した。
- [ ] [PLANの配布準備](PLAN.md)に日時、対象版、OS、クライアント、各項目の合否・未検証理由を匿名で記録した。実値や応答本文は含めない。

productionは[環境分離と更新](DEVELOPMENT.md#環境分離と更新)に従い、新しい配備先で同じ手順を行う。

## Curtain 3を追加する順序

1. リモート CLI を `get_device_status` 対応版へ更新する。
2. Worker の非公開機器設定に `kind: "curtain3"`、任意の別名、対象の実機IDを追加する。例では別名を `living-curtain` とする。

旧リモート CLI の厳格な結果スキーマは、Curtain 3 が `list_devices` に出ると一覧全体を拒否する。既存機器のみの設定では旧 CLI からも従来どおり一覧を取得できる。 `get_device_status` の `battery` は生のAPI報告値で、段階値の場合がある。

### 開度指定を有効にする

1. Worker の非公開 `DEVICE_CONFIG` または直接CLIの非公開 `devices.json` で、対象の Curtain 3 に `positionControl` を設定する。単体には `{"mode":"standalone"}` を使用する。グループでは代表機器の項目に `{"mode":"group","memberDeviceIds":["MASTER_ID","MEMBER_ID"]}` を設定する。配列には代表を含む全メンバーの実IDを設定する。
2. Worker の非公開設定を適用する。開度指定を CLI から使う場合は対応版を使用する。MCP では `tools/list` から開度指定を発見できる。
3. リモート CLI は `set_curtain_position living-curtain 50 --server https://YOUR_WORKER/mcp`、直接 CLI は `--direct set_curtain_position living-curtain 50`。API受付と現在の開度は [公開結果の契約](CONTRACTS.md#curtain-3の開度指定)で確認する。

## DIY赤外線リモコンのボタンを登録する

### 直接CLIで対話登録する

1. SwitchBotアプリで、対象リモコンの学習済みボタンの正確な名前を確認する。
2. 端末で `switchbot-ai --direct register_diy_button` を実行する。検出された `DIY Light` または `DIY Air Conditioner` を番号で選ぶ。名前が同じ場合は表示された公開参照で識別し、判断できなければ Ctrl+C で取り消す。
3. 公開ラベルと学習名を入力する。公開ラベルは小文字の英字で始め、半角小文字・数字・ハイフン・アンダースコアで48文字以内にする。学習名の入力は画面に表示されない。Enterで確定する。空入力または Ctrl+C で取り消せる。
4. `switchbot-ai --direct discover_devices --json` で対象に `press_diy_button` と公開ラベルが表示されることを確認する。操作時は `switchbot-ai --direct press_diy_button REF BUTTON_REF` に機器参照とボタン参照を指定する。

保存先は既定の `~/.config/switchbot-ai/devices.json` で、`--config PATH` で変更できる。`--credentials PATH` で使用する資格情報ファイルを選べる。設定ファイルがなければ権限 `0600` で作成する。親ディレクトリは所有者専用の `0700` を使用する。登録前に他のCLI登録や手動編集が設定を変更した場合は、内容を確認してから再実行する。登録は機器一覧の読み取りだけで確認する。CLIの登録同士はロックで直列化し、既存ファイルは置換直前に再確認する。外部エディターは同じロックを使わないため、再確認から置換までの間に行われる外部編集との競合は防げない。登録中の手動編集は避ける。

### 環境別の設定をCLIでWorkerに適用する

1. 対象環境の全機器と既存ボタンを含む完全な正本を用意する。stagingとproductionは別ファイルで管理する。対象Workerと同じSwitchBot資格情報を用い、`--direct register_diy_button --config PATH` で対象環境の正本に追記する。ファイルは `0600`、親ディレクトリは `0700` とする。
2. 対象アカウントでWorkers Scripts Write権限を持つAPIトークンを環境変数 `CLOUDFLARE_API_TOKEN` に設定する。
3. デプロイ済みの具体的なWorker名と正本を確認し、`--apply` を指定して適用する。

```sh
switchbot-ai apply_device_config --account-id YOUR_ACCOUNT_ID \
  --worker switchbot-ai-staging --environment staging \
  --config secrets/devices-staging.json --apply
```

Worker名は指定環境と一致する `-staging` または `-production` で終わる必要がある。API上の対象は `--account-id` と `--worker` の組み合わせで決まる。CLIは送信前に対象と機器・DIYリモコン・DIYボタンの件数および全文置換を表示する。DIYリモコンがないファイルは適用できない。APIは新しいWorkerバージョンを作成し、設定変更を直ちに反映する。[Cloudflare Secret更新API](https://developers.cloudflare.com/api/workers/secrets/methods/update/) · [Workers Secrets](https://developers.cloudflare.com/workers/configuration/secrets/)

`DEVICE_CONFIG` は正本の全文で置き換わる。Secret値は書き込み専用で、CLIは正本が古いか、一部の設定が欠けているかを検出できない。既存項目を保持するには、適用前に正本にすべて含まれていることを確認する。API受付後は対象Workerの `discover_devices` で公開ラベルを確認する。切断などで結果が `unknown` の場合、CLIは再送しない。対象Workerのデプロイ履歴と公開結果を確認してから再適用を判断する。

### Workerの非公開設定に手動で登録する

1. Workerと同じSwitchBot資格情報を使って `switchbot-ai discover_devices --server https://WORKER/mcp --json` または `switchbot-ai --direct discover_devices --json` を実行する。名前と `model` で対象を特定し、対象の `device`（`dev:…`）をコピーする。
2. [設定例](../examples/devices.example.json) の `diyRemotes` をWorkerのSecret `DEVICE_CONFIG` のルートに追加する。`device` と `remoteType` に検出結果の参照と種別を入れ、`buttons` の `label` と `command` に公開ラベルとSwitchBotアプリで確認した学習名を入れる。
3. `discover_devices` を再実行し、対象に `press_diy_button` と公開ラベルが表示されることを確認する。学習名を変更した場合は、新しいボタン参照を一覧から取得する。

公開参照は資格情報のシークレット、機器、親Hub、赤外線種別に結び付く。親Hubや種別の変更、シークレットの更新後は、検出をやり直して新しい参照で登録する。学習名は非公開設定に保存し、公開ラベルには操作内容を表す別名を付ける。

機器自動検出を先行導入した場合は、先にCLIを最新のスタックの版に更新し、その後でWorkerを同じ版に更新する。旧版の `discover_devices` は追加された操作やボタン情報を含む結果を拒否する場合がある。従来の `list_devices` は維持する。
