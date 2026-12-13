# 開発と品質チェック

Node.js 24 LTSとnpm 11を使用する。固定版は `.node-version` と `package.json` を参照。秘密値は不要で、通常の検査で家電やGoogle・Cloudflareの実サービスを操作しない。

## ローカル

```sh
npm ci
npm run check
```

`npm ci` のprepareでHuskyを有効にする。`npm run check` はformat・lint・型・単体／Workers試験・ビルドを検査し、WorkerはWranglerのdry-runだけを行う。自動修正は `npm run format` と `npm run lint:fix`。単独実行の一覧は[TODOのnpm scripts](TODO.md#npm-scripts)を参照。

共通パッケージは `contracts` → `core` → `switchbot` の順にビルドし、その後CLIとWorkerをビルドする。公開パッケージ境界はビルド済みの `dist` を参照する。単体テストはソースを参照し、未ステージの修正や古いビルド結果がステージ済みコードの不具合を隠さないようにする。

pre-commitはステージ済みファイルをlint・formatし、コード・依存・テスト設定変更では単体テストを実行する。未選択の変更は退避・復元する。フックの制御設定に未ステージの編集がある場合は、意図した設定をステージするか、その編集を別に保存してから再実行する。フックの退避・部分ステージ・失敗時復元と、各品質ゲートの異常検出は `npm run test:tooling` で一時リポジトリを使って確認する。

通常のローカルWorker開発は `npm run dev -w @switchbot-ai/worker`。デプロイと実機試験は自動検査に含めない。実環境の未完了条件は[実装・検証記録](IMPLEMENTATION.md)を参照。

## GitHub Actionsと必須チェック

`.github/workflows/ci.yml` は `pull_request` で動作し、fork由来PRもSecrets不要・読取権限だけで検査する。`pull_request_target` は使用しない。検査は `quality`、`test`、`build` に分け、集約する `ci` は依存ジョブの失敗・キャンセル・スキップを成功扱いにしない。

リポジトリ管理者はSettings → Rules → Rulesets（またはBranchesの保護ルール）で `main` を対象にRequire status checksを有効にし、GitHub Actions由来の `ci` を必須に設定する。初回のチェック実行後に選択する。レビュー時はPRの最新head SHAに対する `quality`・`test`・`build`・`ci` の成功を確認する。workflowの存在だけで保護ルール設定済みとはみなさない。

2026-12-13のGitHub API確認では `main` のbranch protectionは未設定（404 Branch not protected）。この作業で保護ルール設定済みとは記録しない。PRの検証では上記4ジョブをすべて確認する。

現在の提出先は公開リポジトリ。標準のUbuntu GitHub-hosted runnerを使い、有料のlarger runnerや成果物の長期保存は前提にしない。公開範囲・runner・保存方針を変更したら、[公式課金条件](https://docs.github.com/en/billing/concepts/product-billing/github-actions)を再確認する。
