# 開発と品質チェック

Node.js 24 LTSとpnpm 10.34.9を使用する。固定版は `.node-version` と `package.json` を参照。秘密値は不要で、通常の検査で家電やGoogle・Cloudflareの実サービスを操作しない。

## ローカル

既存のバージョン管理ツールでNode.js 24.14.0とpnpm 10.34.9を用意する。miseを利用済みなら `mise use -g pnpm@10.34.9` でpnpmを固定できる。Node.js 24にはCorepackが同梱されない。Corepackを別途インストール済みの場合だけ、リポジトリ直下で `corepack enable pnpm` と `corepack install` を実行する方法も使える。`node --version` が `v24.14.0`、`pnpm --version` が `10.34.9` であることを確認してから、次を実行する。

```sh
pnpm install --frozen-lockfile
pnpm run check
```

`pnpm install --frozen-lockfile` のprepareでHuskyを有効にする。`pnpm run check` はformat・lint・型・単体／Workers試験・ビルドを検査し、WorkerはWranglerのdry-runだけを行う。自動修正は `pnpm run format` と `pnpm run lint:fix`。単独実行の一覧は[TODOのpnpm scripts](TODO.md#pnpm-scripts)を参照。

P3の `pnpm run test:integration` は、Workersテストプロジェクトと、Node CLIからMiniflare上の実Workerへ接続するプロジェクトの両方を実行する。個別には `pnpm run test:integration:worker` と `pnpm run test:integration:cli`。後者もGoogle・SwitchBotへの外部通信は明示的なモックのみで、通常の単体テスト・pre-commitには含めない。

共通パッケージは `contracts` → `core` → `switchbot` の順にビルドし、その後CLIとWorkerをビルドする。公開パッケージ境界はビルド済みの `dist` を参照する。単体テストはソースを参照し、未ステージの修正や古いビルド結果がステージ済みコードの不具合を隠さないようにする。

pre-commitはステージ済みファイルをlint・formatし、コード・依存・テスト設定変更では単体テストを実行する。未選択の変更は退避・復元する。フックの制御設定に未ステージの編集がある場合は、意図した設定をステージするか、その編集を別に保存してから再実行する。フックの退避・部分ステージ・失敗時復元と、各品質ゲートの異常検出は `pnpm run test:tooling` で一時リポジトリを使って確認する。

通常のローカルWorker開発は `pnpm --filter @switchbot-ai/worker run dev`。デプロイと実機試験は自動検査に含めない。実環境の未完了条件は[実装・検証記録](IMPLEMENTATION.md)を参照。

workspaceの範囲と依存ビルド許可は `pnpm-workspace.yaml`、解決結果は `pnpm-lock.yaml` に固定し、ローカル・CIとも `pnpm install --frozen-lockfile` で再現する。依存更新時だけ通常の `pnpm install` でlockfileを更新する。

依存のインストールスクリプトは `esbuild` と `workerd` だけを許可し、任意依存 `fsevents` のビルドは明示的に無効にする。新たなビルド許可が必要な依存は個別に確認して設定を更新する。workspace間の依存は `workspace:*` を使い、未宣言の依存をhoistで補わない。pnpmのscript引数は `pnpm run test:unit --coverage` のように直接渡す。

pre-commitは `.npmrc`・`pnpm-workspace.yaml`・`pnpm-lock.yaml` を含む制御ファイルの未ステージ／未追跡変更を拒否する。これらの依存設定だけをステージした場合も単体テストを実行する。

## 直接接続CLIの準備

次は本人が実機試験を始めるときの手順。設定例はダミー値で、そのまま実機へは接続できない。通常の自動検査では実行しない。

```sh
install -d -m 700 "$HOME/.config/switchbot-ai"
cp examples/devices.example.json "$HOME/.config/switchbot-ai/devices.json"
cp examples/credentials.example.json "$HOME/.config/switchbot-ai/credentials.json"
chmod 600 "$HOME/.config/switchbot-ai/devices.json" "$HOME/.config/switchbot-ai/credentials.json"
```

本人の端末だけで、credentials.jsonのToken・Secretとdevices.jsonの実機対応を編集する。値をチャット・ログ・Gitへ貼らない。専用ディレクトリ0700・ファイル0600が必要で、緩い権限やシンボリックリンクの秘密値ファイルをCLIは拒否する。

```sh
pnpm run build
node apps/cli/dist/main.js --direct list_devices --json
node apps/cli/dist/main.js --direct discover_devices --json
node apps/cli/dist/main.js --direct get_climate living-hub --json
node apps/cli/dist/main.js --direct get_room_light_level living-hub --json
node apps/cli/dist/main.js --direct get_device_status living-curtain --json
```

動的機器だけを使う場合、既定の `devices.json` は省略できる。 `discover_devices` で取得したPlug Mini (JP)の公開参照を `get_plug_power REF` または `set_plug_power REF on` に渡す。OFFは `off` を指定する。リモートCLIでも同じ引数を使い、接続先は `--server` または接続設定で指定する。

設定場所を変える場合は `SWITCHBOT_AI_CONFIG_DIR` または `--config <devices.jsonのパス>`・`--credentials <credentials.jsonのパス>` を使う。資格情報の値や実IDを引数に渡さない。`--json` はstdoutに共有契約の1結果を出し、人向け表示はstderrに出す。

IR照明は、`discover_devices` の能力欄と公開参照を確認して `set_light_power REF on` または `adjust_light_brightness REF down` を使う。直接接続とリモート接続で引数は共通。逆方向はそれぞれ `off` と `up` を指定する。

実機操作は、対象の別名と専用OFFを本人が確認した後に `--direct turn_light_off living-light` を明示して行う。確認前の `dedicatedOffConfirmed:false` では実行しない。API受付を実状態の確認とみなさず、受付不明なら物理的に確認してから次の要求を判断する。[結果の契約](CONTRACTS.md)も参照。

終了コードは、0が正常読取またはAPI受付、2が引数／設定不良、3が認可／許可対象／能力の拒否、4が上流の読取失敗・明確な拒否等、5が操作の受付不明。直接モードは必ず `--direct` で選び、リモート障害時の代替経路にはしない。

## GitHub Actionsと必須チェック

`.github/workflows/ci.yml` は `pull_request` で動作し、fork由来PRもSecrets不要・読取権限だけで検査する。`pull_request_target` は使用しない。検査は `quality`、`test`、`build` に分け、集約する `ci` は依存ジョブの失敗・キャンセル・スキップを成功扱いにしない。

リポジトリ管理者はSettings → Rules → Rulesets（またはBranchesの保護ルール）で `main` を対象にRequire status checksを有効にし、GitHub Actions由来の `ci` を必須に設定する。初回のチェック実行後に選択する。レビュー時はPRの最新head SHAに対する `quality`・`test`・`build`・`ci` の成功を確認する。workflowの存在だけで保護ルール設定済みとはみなさない。

2026-12-25に `main` の必須チェックをルールセットで設定し、適用ルールAPIで確認した。積み上げPRの扱いは[マージ前の確認](RELEASE.md#マージ前の確認)を参照。

現在の提出先は公開リポジトリ。標準のUbuntu GitHub-hosted runnerを使い、有料のlarger runnerや成果物の長期保存は前提にしない。公開範囲・runner・保存方針を変更したら、[公式課金条件](https://docs.github.com/en/billing/concepts/product-billing/github-actions)を再確認する。

## CIと同じ検査

新規環境では上記の固定版で依存導入後、ルートで `pnpm run check` を実行する。失敗した箇所だけを再現する場合は次の順で切り分ける。

| CIジョブ | コマンド                                                             |
| -------- | -------------------------------------------------------------------- |
| quality  | `pnpm run format:check` → `pnpm run lint` → `pnpm run typecheck`     |
| test     | `pnpm run test:coverage` → `pnpm run test:tooling`                   |
| build    | `pnpm run build`（Workerは3環境ともdry-run） → `pnpm run pack:check` |

カバレッジなしで単体と結合を通すには `pnpm test`、個別には `pnpm run test:unit` と `pnpm run test:integration` を使う。実際のGoogle・SwitchBotへの通信や家電操作はフック・CIに追加しない。

## 環境分離と更新

| 環境        | 配置と認証                                                                                                                         |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| development | Wranglerのトップレベル。ローカルの模擬データを使う。必要なら `apps/worker/.dev.vars.example` を同じ場所の `.dev.vars` に複製する。 |
| staging     | 本人の検証用Worker。新しい版、失効、許可変更を先に試す。                                                                           |
| production  | 本番専用Worker。検証済みの版と本番用の設定だけを配備する。                                                                         |

1. [導入手順](SETUP.md)のstagingを環境名、ファイル名、接続名、全コマンドの `--env` まで対象環境に置き換える。Worker名、HTTPS origin、Googleプロジェクト・クライアント・callback、本人登録、Secrets、機器許可表、失効リストを分ける。SQLite DOは各Worker内に作る。別環境のDOを参照しない。
2. CLIのキャッシュはresource・issuer・client IDで分離される。環境間でコピーしない。SwitchBotの同じ実機を許可すればstagingからも操作できる。検証用の許可表は最小にし、通常は専用OFFを無効にする。
3. 更新前にCloudflareの対象WorkerのDeploymentsで稼働中の版IDを非公開で控える。公開経路、設定、Secretsの改訂番号、DO migrationの互換性を確認する。復旧用の値は本人の秘密管理先で管理する。
4. 更新版で依存を固定導入し、`pnpm run check` を通す。`apps/worker` で `pnpm exec wrangler deploy --env staging` を実行し、health、未認証401、本人以外の拒否、本人の一覧・温湿度を確認する。
5. 同じ版でproductionの設定を照合し、`pnpm exec wrangler deploy --env production` を実行する。本番URLで同じ読取・拒否確認を行う。失敗したら操作を止め、切戻しに進む。

## 実機試験

本人が安全に目視できるstagingだけで行う。AI、通常CLI、直接CLIから同じ操作を重ねない。

1. 通常CLIで一覧と温湿度を確認する。対象の照明、親Hub、別名を照合する。リモコンがトグル式なら中止する。
2. 専用OFFを本人が確認した照明だけ、非公開JSONの `dedicatedOffConfirmed` を `true` にする。ルートで次を実行し、一覧を再確認する。AIでは必要に応じてツール一覧を更新する。

   ```sh
   (cd apps/worker && pnpm exec wrangler secret put DEVICE_CONFIG --env staging < ../../secrets/devices-staging.json)
   node apps/cli/dist/main.js list_devices --server https://YOUR_WORKER/mcp --json
   ```

3. 点灯と周囲の安全を確認し、次を1回だけ実行する。

   ```sh
   node apps/cli/dist/main.js turn_light_off living-light --server https://YOUR_WORKER/mcp --json
   ```

4. API受付分類と目視結果を分ける。`accepted` でも消灯は未確認。`unknown` や切断時は再送せず現物を確認する。試験後は照明を安全な状態に戻し、試験用の許可をfalseに戻して手順2の設定を再投入する。

## 失効と資格情報の更新

- 通常CLIはルートで `node apps/cli/dist/main.js logout --server https://YOUR_WORKER/mcp` を実行する。応答不明なら失効未確認としてキャッシュを保持し、疎通回復後にlogoutを再試行する。
- AI接続の解除・端末紛失時は、対象環境の既存の拒否リストに対象client IDを追加する。`apps/worker` で `pnpm exec wrangler secret put REVOKED_CLIENT_IDS --env staging` を実行し、配列全体（例 `["EXAMPLE_REVOKED_CLIENT"]`）を入力する。既存項目を消さない。反映後、対象の読取拒否と別接続の読取成功を確認し、AI側でも接続を削除する。再接続は新規登録から行う。
- 漏えい時は公開経路を止め、影響する接続を失効させる。Google／SwitchBot側で該当資格情報を更新し、[Secretsの投入手順](SETUP.md)で対象環境を更新する。旧資格情報を無効化し、本人変更時はbootstrapもやり直す。外部資格情報の変更だけではMCP接続は失効しない。対象を特定できない間は公開を再開しない。

## 切戻し

1. 認可の異常、別環境への接続、読取不能があれば操作を停止する。必要ならCloudflare上で対象Workerのworkers.devとルートを無効にする。進行中の操作は取り消せない。
2. 前版が現在のDOデータ・bindingと互換で、古いSecretsや許可設定を復活させないことを確認する。対象WorkerのDeploymentsで控えた正常版を選び、Rollbackを実行する。DOの保存内容は巻き戻らない。migrationで切戻せない場合は公開停止を維持し、現行スキーマに対応する修正版をstagingから再配備する。DOを削除しない。
3. PUBLIC_ORIGIN、公開経路、本人、機器許可、失効リスト、現行Secretsを再照合する。必要な設定を再投入し、対象経路を戻す。health、未認証401、失効済み接続と別人の拒否、本人の読取を確認してから操作を再開する。拒否確認に失敗したら再び公開を止める。
