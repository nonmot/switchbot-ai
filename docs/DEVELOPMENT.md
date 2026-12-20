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
node apps/cli/dist/main.js --direct get_climate living-hub --json
```

設定場所を変える場合は `SWITCHBOT_AI_CONFIG_DIR` または `--config <devices.jsonのパス>`・`--credentials <credentials.jsonのパス>` を使う。資格情報の値や実IDを引数に渡さない。`--json` はstdoutに共有契約の1結果を出し、人向け表示はstderrに出す。

実機操作は、対象の別名と専用OFFを本人が確認した後に `--direct turn_light_off living-light` を明示して行う。確認前の `dedicatedOffConfirmed:false` では実行しない。API受付を実状態の確認とみなさず、受付不明なら物理的に確認してから次の要求を判断する。[結果の契約](CONTRACTS.md)も参照。

終了コードは、0が正常読取またはAPI受付、2が引数／設定不良、3が認可／許可対象／能力の拒否、4が上流の読取失敗・明確な拒否等、5が操作の受付不明。直接モードは必ず `--direct` で選び、リモート障害時の代替経路にはしない。

## GitHub Actionsと必須チェック

`.github/workflows/ci.yml` は `pull_request` で動作し、fork由来PRもSecrets不要・読取権限だけで検査する。`pull_request_target` は使用しない。検査は `quality`、`test`、`build` に分け、集約する `ci` は依存ジョブの失敗・キャンセル・スキップを成功扱いにしない。

リポジトリ管理者はSettings → Rules → Rulesets（またはBranchesの保護ルール）で `main` を対象にRequire status checksを有効にし、GitHub Actions由来の `ci` を必須に設定する。初回のチェック実行後に選択する。レビュー時はPRの最新head SHAに対する `quality`・`test`・`build`・`ci` の成功を確認する。workflowの存在だけで保護ルール設定済みとはみなさない。

2026-12-13のGitHub API確認では `main` のbranch protectionは未設定（404 Branch not protected）。この作業で保護ルール設定済みとは記録しない。PRの検証では上記4ジョブをすべて確認する。

現在の提出先は公開リポジトリ。標準のUbuntu GitHub-hosted runnerを使い、有料のlarger runnerや成果物の長期保存は前提にしない。公開範囲・runner・保存方針を変更したら、[公式課金条件](https://docs.github.com/en/billing/concepts/product-billing/github-actions)を再確認する。
