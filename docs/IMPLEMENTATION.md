# P1〜P3 実装・検証記録

確認日: 2026-12-13（日本時間）。P1基盤のローカル検証と独立レビューを完了し、PR・CIを確認中。タスクの正本は[TODO.md](TODO.md)。

## 提出先と担当

- 本人が既存の `origin`（`nonmot/switchbot-ai`）、現在の公開範囲、`main` を承認。GitHub APIで公開リポジトリ・ADMIN権限を確認した。
- 既存リモートに参照がないことを `git ls-remote origin` で確認後、ローカルの文書履歴を保持して `main` をpushした。pushの秘密値検査は成功。比較先は `1b38afc466317f5782c43f6083caf14e104890fc`。
- stacked PRの順序は `main` → `p1-foundation` → `p2-direct-cli` → `p3-auth-mcp-cli`。PR URLと最新CIは作成後に記録する。
- Herdrの実プロセスとこの会話の親プロセスを照合し、確認したworkspace内で計画・実装・独立レビューの担当を別ペインで起動した。Codexは `--no-daemon` を使用。

## 本人環境の確認状況

| TODO  | 確認済み                                    | 残る条件                                                                   |
| ----- | ------------------------------------------- | -------------------------------------------------------------------------- |
| P1-01 | 本人がHub 3所有と回答                       | ケーブル・台数・操作対象・専用OFF・アプリ設定                              |
| P1-02 | 既存の公式仕様・無料枠調査はPLAN第6節に記録 | 本人のAI契約・スマホ経路・実CPU時間・無料枠内の運用                        |
| P2-05 | 実機・資格情報は未設定との本人回答          | 非公開ローカル設定後、一覧・状態を先に確認し、明示した操作を試験           |
| P3-09 | Google stagingは未設定との本人回答          | 環境を分離して設定し、本人ログイン・別人拒否・個別失効・競合を実環境で確認 |

実機やGoogle設定の結果をモック結果から推測しない。P2-05・P3-09の完了には本人環境の準備と実測が必要であり、未設定のままP1〜P3全体を完了扱いにしない。秘密値をチャット・コミット・PRへ貼らない。

## 自動検証とレビュー

P1でクリーンな `npm ci` と `npm run check` が終了コード0。Node単体1件、Workers結合5件、フック等のtooling回帰6件が成功した。format・lint・型・coverage・依存順ビルド・Wrangler dry-runを含む。主担当も `git diff --check` と `npm run format:check` を確認した。

独立レビューで、未追跡ファイルの隔離、フック設定を退避前に読み込む問題、ルートのTypeScript設定の検査漏れを修正した。`--hide-all`、フック制御設定の未ステージ編集の拒否、tooling tsconfigを追加し、再レビューで追加指摘なし。フックの回帰試験は一時Gitリポジトリで部分ステージ・失敗時復元・設定による検査抑制・品質ゲートの意図的失敗を検証する。

固定した主要依存はHono 4.13.26、MCP SDK 1.32.2、OAuth Provider 1.4.2、Zod 4.6.7、jose 6.3.1、Wrangler 4.173.1、Workers Vitest plugin 1.11.3、Vitest 4.1.12、TypeScript 5.9.3。`compatibility_date` は2026-12-08。SDK公式の `CfWorkerJsonSchemaValidator` と `@cfworker/json-schema` 4.1.8を使い、`nodejs_compat`・unsafe-evalなしでWorkers試験とビルドを通した。OAuth発行はP1で閉じ、認証付き本機能の証明はP3へ残す。

PRの最新コミットに対するCIは、PR作成後に確認して追記する。ローカル成功だけでTODOのPR完了条件を満たしたとは扱わない。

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

1. Hub 3のセンサーケーブルと、操作候補の機器・専用OFFを確認する。個人用設定はGit除外ファイルに保存する。
2. 直接接続CLIで一覧と状態を取得する。記録には別名と検証結果だけを残し、実ID・状態値・資格情報を公開しない。
3. 対象と操作を本人が確認したうえで実機操作を試す。照明OFFは点灯中・消灯中の両方を確認し、API受付と実状態を分けて記録する。
4. stagingのWorker・OAuth保存先・Secrets・Googleクライアントをproductionと分離して設定する。本人と別ユーザー、接続ごとの解除と再ログイン、コード再利用と同時更新を確認する。
5. 無料プランのままCPU・要求・保存・ログ量を測定する。未達の条件を記録し、公開前に設計を再評価する。
