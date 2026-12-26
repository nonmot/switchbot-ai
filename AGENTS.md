# Repository Guidelines

## プロジェクト構成

P1〜P3を実装中。[docs/PLAN.md](docs/PLAN.md)で要件、[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)で設計、[docs/TODO.md](docs/TODO.md)でタスクと完了条件、[docs/IMPLEMENTATION.md](docs/IMPLEMENTATION.md)で検証の証跡と未完了条件を確認する。

pnpm workspacesの配置:

- `apps/cli`: 開発用の直接接続とリモートMCP接続を行うCLI。
- `apps/worker`: Cloudflare Workers・Hono・MCP・Google OIDC・OAuth。
- `packages/core`: 共通ユースケースと認可。実行環境に依存させない。
- `packages/switchbot`: API v1.1の通信と署名。
- `packages/contracts`: 共通スキーマと公開結果の型。

テストは対象モジュールの近くに配置する。

## ビルド・テスト・開発コマンド

Node.js 24.14.0とpnpm 10.34.9を使用する。workspace範囲と依存ビルド許可は`pnpm-workspace.yaml`で管理し、内部依存は`workspace:*`を使う。以下のコマンドはTODOのP1で整備済み。実行結果は実装・検証記録を参照する。

既存のバージョン管理ツールで上記の固定版を用意し、`node --version` と`pnpm --version`を確認する。miseを利用済みなら`mise use -g pnpm@10.34.9`を使える。Node.js 24にCorepackは同梱されない。別途インストール済みの場合だけ、リポジトリ直下で`corepack enable pnpm`・`corepack install`を使ってもよい。

- `pnpm install --frozen-lockfile`: lockfileに固定した依存をインストールする。
- `pnpm run lint` / `pnpm run format:check`: ESLint・Prettierで検査する。整形は`pnpm run format`。
- `pnpm run typecheck`: 各workspaceの型を検査する。
- `pnpm test`: 単体・Workers結合テストを実行する。個別実行は`pnpm run test:unit` / `pnpm run test:integration`。
- `pnpm run check`: `pnpm run build`を含む全チェックを実行する。WorkerのビルドはWranglerのdry-runで、デプロイは行わない。

設定後のローカル開発では、`apps/worker`で`pnpm exec wrangler dev`を実行する。

## コーディング規約・命名

TypeScriptのstrict・ES Modules・スペース2個のインデント・Prettierを使用する。関数と変数はcamelCase、型はPascalCase、ファイル名はkebab-caseとする。共通処理では標準`fetch`とWeb Cryptoを優先し、MCP・OAuthのプロトコル処理は各ライブラリに任せる。

## テスト方針

Vitestと`*.test.ts`を使用し、Workers用テストプロジェクトを分ける。署名の固定ベクター、認可失敗、APIエラー、操作結果が不明な場合を検証する。外部サービスはモック化し、CIやフックで実機を操作しない。カバレッジはレビューの参考とし、数値の下限は設けていない。

Husky・lint-stagedでステージ済みファイルのlint・formatを行い、コード変更時は単体テストも実行する。GitHub Actionsでは全体の検査・結合テスト・ビルドを再実行する。

## コミット・プルリクエスト

件名は`Add SwitchBot signature validation`のように、変更内容を簡潔な命令形で書く。PRには動作の変更、関連TODO ID・Issue、検証結果を記載し、関連文書も更新する。モックでの結果と実機検証は区別する。

開発タスクの完了条件は、変更に必要な検証とサブエージェントによるレビューを終え、指摘に対応し、リモートにブランチをpushしてPRを作成し、最新コミットに対する必須CIの成功を確認すること。完了報告にはPRのURL・検証結果・CI結果・残る制約を記載する。PR作成やCI確認ができない場合は阻害要因を報告し、タスクを完了扱いにしない。

初回開発前に、提出先・公開範囲・権限とベースブランチを確認する。履歴がない場合は秘密値の除外を確認した初期文書のベースコミットを用意し、比較先ブランチをリモートに作成してから作業ブランチを切る。自動修正フックはベースコミット作成後に導入する。

## セキュリティ・設定

利用者ごとに独立してデプロイする。SwitchBot資格情報はWorkers Secrets、OAuth状態はKV互換アダプターを介して認証専用SQLite Durable Objectに保存し、要求全体を直列化する（P1調査による保存先の再選定）。資格情報・機器ID・トークンキャッシュをコミットしない。API受付を実機状態の確認とみなさず、タイムアウトした操作を自動再送しない。

## エージェント向け指示

1. 開発開始時に`herdr --skill`を実行し、表示された手順に従ってHerdrからサブエージェントを起動する。
2. 機能・作業スコープごとにタブを作成し、タブ名で対象が分かるようにする。
3. 各タブ内で責務ごとにペインを分け、実装の計画・実装・レビューをそれぞれ別のサブエージェントに割り当てる。担当範囲・成果物・完了条件を明示する。
4. 計画の成果を実装担当へ渡し、実装後は別のレビュー担当が変更と検証結果を確認する。並行作業では担当ファイルを調整し、変更の競合を防ぐ。
5. 主担当は成果の統合・レビュー指摘への対応・検証を管理し、PRの作成とURLの報告まで進める。
6. 作業が終わったら作成したタブとペインは閉じる。

Herdr内でCodexを起動・再開するときは、ユーザーの別指定がなければ`--no-daemon`を付ける。ペイン配置の変更前に、継承した`HERDR_*`をライブのペイン情報・この会話のセッション情報と照合する。作業ディレクトリやフォーカスだけでは特定しない。確認できた明示的なIDを使い、特定できなければ配置先をユーザーに確認する。

直接起動は`codex --no-daemon`、再開は`codex resume --no-daemon <session-id>`を使う。Herdr経由の起動は`herdr agent start <name> --kind codex --pane <pane-id> -- --no-daemon`とし、ほかのCodex引数も`--`の後に渡す。
