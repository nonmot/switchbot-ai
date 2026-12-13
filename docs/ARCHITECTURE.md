# アーキテクチャ・技術スタック

決定日: 2026-12-13（日本時間）

**初版はTypeScriptで実装し、Cloudflare Workers上の認証付きMCPとCLIでSwitchBot操作処理を共用する。** 各利用者が自分のCloudflare環境に導入する構成とし、常駐サーバーやアプリケーション用DBは設けない。

要件の正本は[PLAN.md](PLAN.md)。この文書は実装方針の決定を記録する。実装・デプロイ・実機検証は未着手であり、設計の採用は動作保証や初版完了を意味しない。公開仕様の根拠はPLAN.md第6節の調査記録を引き継ぐ。今回は外部サイトに接続できず、最新の仕様・料金・パッケージ互換性は再確認していない。

実装順・タスク別完了条件・品質チェックの実行仕様は[実装TODO](TODO.md)を参照する。

## 1. 決定の範囲

| 区分 | 扱い |
| --- | --- |
| 採用 | TypeScript、Node.js 24 LTS、npm workspaces、Workers、Hono、Streamable HTTP MCP、公式MCP SDK、共通処理を使うCLI |
| 採用方針・実装前の検証が必要 | Googleログイン（OIDC）、MCP向けのCloudflare OAuth ProviderとKV。セキュリティ・クライアント互換性・無料条件を満たさなければ再選定する |
| 実機確認後に確定 | 操作対象、状態取得対象、機器別コマンドとスキーマ |
| 接続検証待ち | Codex・ChatGPT・Museの本人環境での利用、スマホの利用経路、追加費用の有無 |
| 初版では導入しない | 履歴DB、定期実行、Webhook、通知、独自AIクライアント、スマホ用Web画面、ローカルstdio MCP |

最後の行は要求の取り下げではない。スマホやMuseの要求をこの構成で満たせない場合は、代替案・費用を示して計画変更を確認する。Web画面や課金APIを自動的に追加しない。

## 2. 全体構成

```mermaid
flowchart TD
    AI[Codex / 接続可能なChatGPT・Muse] -->|HTTPS・Streamable HTTP・OAuth| MCP
    CLI[CLI: 通常利用] -->|同じMCP・OAuth| MCP
    Browser[認証用ブラウザ] --> Auth
    Auth[Workers: OAuth・本人確認] --> Google[Google OIDC: 本人ログイン]
    Auth --> KV[KV: OAuth状態]
    MCP[Workers: MCPエンドポイント] --> Policy[本人・スコープ・機器・操作の認可]
    Policy --> Core[共通ユースケース]
    Direct[CLI: 初期検証用の直接接続] --> LocalPolicy[ローカルの機器・操作許可設定]
    LocalPolicy --> Core
    Core --> Adapter[SwitchBot APIアダプター]
    Adapter --> API[SwitchBot API v1.1]
    API --> Devices[Hub・対象機器]
```

通常利用の入口はWorkersの`/mcp`に集約する。CLIもMCPクライアントとして同じ入口を使い、独立したREST APIは作らない。スマホ・外出先からの操作に自宅PCの起動を必要としない。

PLAN.mdの実装順に合わせ、Workersの構築前に共通処理と直接接続CLIで実機を検証する。直接接続は明示的な開発モードとし、リモート接続の失敗時に自動で切り替えない。このモードでは端末にSwitchBot資格情報が必要になる。

## 3. 技術スタック

| 領域 | 採用 | 理由・条件 |
| --- | --- | --- |
| 言語 | TypeScript、strict、ES Modules | CLI・Workers・入出力型を共用する |
| ローカル実行 | Node.js 24 LTS | fetch・Web Cryptoを備えるLTSを固定する。Workersの実行環境はNode.jsではない |
| パッケージ管理 | npm workspaces、package-lock.json | Node.js付属のツールで複数パッケージを管理する |
| サーバー | Cloudflare Workers Free、workers.devのHTTPS | 自宅PC・独自ドメイン・常駐サーバーを不要にする |
| 開発・デプロイ | Wrangler、wrangler.jsonc | ローカル検証・Secrets・環境別設定を管理する |
| MCP | 公式TypeScript SDK `@modelcontextprotocol/sdk`、Streamable HTTP | CLIのクライアントとWorkersのサーバーで公式実装を使う |
| 入出力検証 | Zod | ツール・設定・API応答の境界で検証する。SDKと互換性のある版を選ぶ |
| HTTP・署名 | 標準fetch、Web Crypto | 共通処理にNode.js専用APIや非公式SwitchBot SDKを持ち込まない |
| HTTPルーティング | Hono | URL・HTTPメソッドごとの処理を整理し、経路に応じた認証チェック・ログ・エラー処理をミドルウェアで共通化する |
| MCP向けOAuth | `@cloudflare/workers-oauth-provider` | AIのMCPクライアントと通常のCLI向けにトークンを発行・検証する |
| 本人確認 | Googleログイン（OpenID Connect / OIDC） | GoogleのIDトークンを検証し、許可した本人だけにMCP接続を認可する |
| 認証状態 | Workers KV | OAuth Providerが必要とする状態だけを保存する |
| テスト | Vitest、Workers用テスト環境 | 署名・認可・API異常・結果表現を検証し、Workers固有部分は実行環境でも確認する |
| 静的検査 | tsc --noEmit、ESLint、Prettier | 型・実装上の誤り・書式を確認する |
| pre-commit | Husky、lint-staged | ステージ済みファイルのlint・formatと、コード変更時の単体テストで早期検知する |
| CI | GitHub Actions | 全体の静的検査・単体／Workers結合テスト・ビルドを秘密値なしで実行する。無料条件は導入前に確認する |

具体的な依存バージョンは互換性試験後に固定し、lockfileをコミットする。SDKの未確認の版番号やimportパスは、この段階で確定しない。Wranglerの`compatibility_date`も動作確認した日付で固定する。

HonoはWorkersのHTTPアプリケーションとして使う。MCPのプロトコル処理は公式MCP SDK、OAuthのプロトコル処理はOAuth Providerに任せ、Honoで独自実装しない。OAuth Providerが管理する経路とHonoが担当するログイン・コールバック等の経路を分け、Providerのハンドラーとの接続方法を最小構成で検証する。認証が必要なMCP経路への認証漏れを防ぎ、OAuthメタデータ等の公開経路には一律のログイン要求をかけない。

MCP入口では、SDKまたはHonoのどちらがOriginを検証するか明確にする。Originがある要求は明示した許可リストと照合し、不正なOriginを403で拒否する。OriginのないAI・CLI接続もOAuth認証は必須とする。CORS設定だけで認証・Origin検証を代替しない。

MCPはリクエスト単位で処理するステートレス構成を採用する。永続セッション、サーバーからの通知、常時SSE接続は要求しない。WorkersのWeb標準APIで動くSDKのトランスポートを最初に検証する。互換性のためにアダプターが必要な場合は、PLAN.mdで調査済みの`agents/mcp/server`を比較対象にする。Durable ObjectsやNode.js互換モードは、その必要性を確認するまで有効化しない。

## 4. コードの分割

以下は実装時の配置予定。今回の作業ではコードやパッケージを作成しない。

```text
apps/
  cli/                 CLIの引数・表示・OAuth・リモートMCP接続
  worker/              MCP・OAuth・Googleログイン・リクエスト認可
packages/
  core/                ユースケース・機器能力・許可判定・結果とエラーの型
  switchbot/           API v1.1・署名・HTTP・応答の正規化
  contracts/           MCP入出力スキーマ・CLIと共有する公開結果の型
docs/
  PLAN.md              要件・実装順・調査・完了条件
  ARCHITECTURE.md      構成・技術選定・設計判断
  TODO.md              実装タスク・完了条件・CI／pre-commit計画
```

`core`はWorkers・MCP・CLIに依存せず、SwitchBotへのアクセスをインターフェースとして受け取る。`switchbot`はそのインターフェースを実装する。`contracts`もCLIやWorkersには依存しない。アプリ層が各パッケージを組み合わせる。

機器の能力判定・許可判定・操作結果の意味は共通処理に置く。CLIとMCPで、許可された操作や「成功」の意味が変わらないようにする。ユーザー認証は入口で行い、認証済みの主体・権限を共通処理へ渡す。直接接続CLIはローカル専用の主体を使う。

## 5. 認証・認可・秘密値

### 認証方式

**MCP向けOAuthと、人間の本人確認に使うGoogle OIDCを分ける。** AIのMCPクライアントと通常のCLIは、同じWorkersのOAuth・Googleログインを利用する。接続元ごとに別のMCP用トークンを発行し、GoogleのトークンをMCPやSwitchBot APIへの認証には使わない。Cloudflare Accessを必須の入口にはせず、固定Bearerトークンを通常のログイン方式にはしない。

1. MCPクライアントは保護リソース・認可サーバーのメタデータからOAuthを開始する。
2. ブラウザでGoogleにログインする。IDトークンを検証し、検証済みのissuer（`iss`）とユーザー識別子（`sub`）をサーバーの許可設定と照合する。メールアドレスや表示名だけでは許可しない。
3. 対象クライアント・要求権限を表示し、本人が承認する。Googleの要求スコープは`openid email`とし、Gmail・Drive等へのアクセス権限は要求しない。
4. 認可コード＋PKCE S256でMCP用トークンを発行する。API呼び出しごとにトークンと権限を検証する。

メタデータ、リソース／audienceの拘束、redirect URIの検証、state・CSRF対策、認可コードの単回使用、期限・失効・refresh tokenの扱いは、採用ライブラリと対象クライアントで確認する。クライアント登録は対象AIの要件を満たす方式を選び、DCRを使う場合も登録だけで操作権限を与えない。CLIではループバックredirectと外部ブラウザによるログインを想定し、利用可能なSDKのフローで試験する。

Google側の認可フローでもstate・nonce・PKCEを適用し、IDトークンの署名・issuer・audience・有効期限・nonceを検証する。署名検証は実績のあるOIDC/JWTライブラリを使い、独自の暗号処理で実装しない。許可する本人の識別子は導入時の信頼できる手順で登録し、公開エンドポイントの最初のログインを無条件に管理者として登録しない。

Google認証トランザクションは、ブラウザのセッションと元のMCP認可要求（client ID・redirect URI・scope・resource・PKCE challenge）に結び付け、期限付きで管理する。同意画面とコード発行では同じ要求を参照し、クエリ等からの差し替えや別タブ間の取り違えを拒否する。両段のstateを個別検証するだけで完了としない。

各導入者が自分のGoogle CloudプロジェクトでOAuthクライアント・同意画面・WorkersのコールバックURLを設定する。Google側の公開状態・テストユーザー・審査要否・利用条件を導入前に確認する。Googleログインへの変更で、MCP向けOAuth状態の保存が不要になるわけではない。

**KVは結果整合であり、単回使用・即時失効・重複排除をKV単体で保証しない。** ライブラリが認可コード再利用やトークン更新の競合をどう防ぐかを実装前に確認する。要件を満たせなければ認証部分を公開せず、強い整合性を持つ保存先や認証基盤への変更を判断・記録する。自作の簡易OAuthで代替しない。

### 認可と機器設定

OAuthのスコープは`devices:read`と`devices:control`を基本とし、本人限定の判定に加えて機器・操作の許可リストを適用する。スコープがあっても、未登録の機器や操作は拒否する。AIの指示や機器名は許可リストを変更できない。

サーバー側の非公開設定で、安定した別名から実際のdeviceId・Hubとの関係・取得可能な状態・許可操作へ対応付ける。機器一覧には許可済み機器だけを返す。AIには別名を渡し、実IDやSwitchBotの任意コマンドを引数として受け付けない。同名・曖昧な指定は実行せず選び直しを求める。

### 秘密値と環境

| 場所 | 保存するもの |
| --- | --- |
| Workers Secrets | SwitchBot Token・Secret、Google OAuth client secret、認証ライブラリが要求する秘密値、個人の機器対応表 |
| サーバー設定 | Google OAuth client ID、許可するGoogleのissuer・subなど。個人用の値は公開設定例に含めない |
| OAuth KV | 認可・トークン等、ライブラリが必要とする認証状態。必要最小限にし、有効期限を設定する |
| CLI端末 | 通常利用はMCP用トークンのみ。直接接続時だけSwitchBot資格情報も必要 |
| リポジトリ | ダミー値の設定例・スキーマ・ソース。秘密値・実ID・個人の表示名は含めない |

CLIのトークンキャッシュはGit管理外のユーザー設定ディレクトリに保存し、macOS/Linuxではディレクトリ0700・ファイル0600を適用する。Windowsは権限制限を検証してから対応済みとする。ブラウザにSwitchBot資格情報を渡さない。GoogleのIDトークン・アクセストークンは本人確認後に保持せず、Googleのrefresh tokenも要求しない。MCP用のトークン管理とは分離する。

CLIのキャッシュはMCP resource URL・認可サーバーissuer・client ID単位で分離する。アクセストークンは結び付いたMCP resourceに、refresh tokenは検証済みの認可サーバーのtoken endpointにだけ送る。サーバーURL変更や別originへのリダイレクトで既存の資格情報を引き継がず、新しい接続として検証する。

stagingとproductionはWorker・KV・Secrets・Google OAuthクライアントを分離する。Wranglerのローカル秘密値ファイル、個人用機器設定、CLIキャッシュをGit除外し、設定例だけを共有する。

## 6. ツールと結果の契約

| 機能 | 方針 |
| --- | --- |
| `list_devices` | 許可済み機器の別名・種別・取得可能な状態・許可操作を返す |
| 状態取得ツール | 機器に対応した値・単位・取得時刻を返す。具体名・項目は所有機器を確認して確定する |
| 操作ツール | 専用OFFなど確認済みの操作だけを個別公開する。任意コマンド送信ツールは設けない |
| MCPのメタデータ | 入出力スキーマを定義し、読み取りと書き込みを区別する。ツールのヒントは認可の代わりにしない |
| MCPとCLIの出力 | MCPのstructuredContentとテキストは同じ結果を表し、CLIは人向け表示とJSON出力に対応する |

操作結果には少なくとも`commandAccepted`、`actualState`、`stateVerified`を持たせる。赤外線操作でAPIが成功しても、原則として`commandAccepted: true`、`actualState: "unknown"`、`stateVerified: false`とする。API受付だけを根拠に「送信済み」「消灯済み」としない。

操作要求を送信した可能性があり、受付／拒否の確かな応答を得られない場合は`commandAccepted: null`で表す。タイムアウトだけでなく接続切断・不正JSON・スキーマ違反等も含み、失敗・未実行と断定しない。実行前の認可拒否や、APIから明確な拒否を得た場合は区別する。状態取得は`retrievedAt`と`observedAt`を分け、APIに観測時刻がなければ`observedAt: null`とする。操作対象と取得した状態の対応が確認できるときだけ、実状態を確認したと返す。

HTTPステータスとSwitchBot応答内の`statusCode`を両方評価し、非対応・機器／Hubオフライン・認証／制限の疑い・通信失敗・不正応答を区別する。上流の本文・ヘッダー・秘密値をそのままユーザーやログへ返さない。

## 7. 通信・保存・運用

1. **通信:** 外部通信にはタイムアウトを設ける。初版ではSwitchBotへの自動再試行を行わない。操作はタイムアウト後も届いている可能性があり、自動再送・別経路への自動切り替えをしない。
2. **重複:** MCPリクエストIDを実機操作の冪等キーとみなさない。操作ツールの`idempotentHint`は、保証を確認するまでfalseとする。初版は厳密な重複排除を保証せず、必要になれば強い整合性を持つ保存先を検討する。
3. **保存:** 業務データのDB・状態キャッシュ・操作履歴は持たない。OAuth状態と非公開の機器設定だけを保持する。状態は要求された時点でAPIから取得する。
4. **ログ:** リクエストID・処理種別・所要時間・正規化したエラー分類に限定する。トークン、認可コード、機器ID、名前、状態値、ツール引数・応答本文は記録しない。自動収集ログも確認する。
5. **費用:** Workers Free・KV無料枠を前提に、認証込みのCPU時間・読み書き・ログ利用量を測定する。課金必須のAI APIは組み込まず、無料枠で成立しなければ構成を見直す。

Cloudflare側の入口制限と、本人・クライアントごとの要求制限は実装時に検証する。複数のWorkerインスタンスをまたぐ上限をメモリ内カウンターだけで保証しない。無料条件内で利用できる制限機能と設定を確認し、不足時は公開前に構成を再検討する。OAuth開始・登録・コールバックの無認証経路も対象にする。

## 8. 実装前後の確認条件

| 順番 | 確認すること | 通過条件 |
| --- | --- | --- |
| 1 | Hono・SDK・Workersの最小構成 | 固定した依存版でビルド・型検査・ステートレスMCP通信が成立する。HonoとMCP・OAuthのハンドラー接続、Node.js専用依存と無料CPU枠への影響を確認する |
| 2 | 認証の最小構成 | Google IDトークンの検証と本人以外の拒否、PKCE・redirect・コード再利用・期限・失効・権限不足を検証する。AIとCLIの共通ログイン・個別トークン発行と、KVの整合性に依存する安全性を評価する |
| 3 | 所有機器と共通処理 | 署名の固定ベクター、異常応答、未許可操作の拒否、受付不明の表現をテストする。直接接続CLIで状態1件・操作1件を実機確認する |
| 4 | 接続先と利用場所 | Codex・ChatGPT・Museそれぞれの本人環境を確認し、読み取り・書き込み・スマホ・外出先・PC停止時の結果を記録する |
| 5 | 無料運用と配布 | 通常利用・認証更新を含む利用量と超過時動作を測定する。Secrets分離・ログ・導入手順・依存ライセンスを確認する |

この表は設計の検証観点であり、実装順はPLAN.md第3節に従う。互換性を調べる最小構成にはSwitchBot資格情報を入れず、家電操作を行わない。外部公開・実機操作はそれぞれの対象と手順を明確にして行う。

本人確認はユーザーが選択したGoogleログインを採用する。Google側のクライアント設定・公開条件と本人環境での動作は認証実装時に確認する。ChatGPT・Museの登録条件、既存AI契約の無料条件上の扱い、スマホ経路、所有機器、ライセンス・配布先は引き続き未確認／未決定とする。

## 9. 今回採用しなかった選択肢

| 選択肢 | 今回の判断 |
| --- | --- |
| 自宅PCの常駐サーバー・ローカルMCP中心 | PC停止中・外出先からの要件を満たす入口として採用しない |
| Python・非公式SwitchBot SDK | WorkersとCLIの共通化を優先し、公式HTTP仕様を小さなアダプターで実装する |
| 独自REST APIの併設 | 初版ではMCPと機能・認可を二重管理する必要がない |
| D1・Durable Objects・履歴DB | 現時点の業務要件には不要。認証の整合性や重複排除で必要と分かれば判断を更新する |
| 独自AIクライアント・モデルAPI | 無料条件・本人環境との適合が未確認で、UI・APIキー・利用量管理も増えるため保留する |

判断を変更するときは、変更日・理由・PLAN.mdへの影響・検証結果をこの文書に記録する。実測に基づく完了チェックはPLAN.md側で管理する。

## 10. 決定の更新

- 2026-12-13: ユーザーの指定によりHTTPルーティングにHonoを採用。Workersのfetchハンドラーに直接ルーティングを書く方針から変更した。MCP・ログイン・認可の経路整理と共通処理の集約を理由とする。PLAN.md第4節にも反映済み。依存導入・実装・互換性検証は未着手。
- 2026-12-13: ユーザーの指定により本人確認をGitHub OAuthからGoogle OIDCに変更。AIのMCPクライアントと通常のCLIで共通利用する。構成図・資格情報・本人の許可判定・導入条件を更新し、PLAN.md第4節にも反映した。MCP向けOAuthとKV、SwitchBotのToken・Secret方式は継続する。Google側の設定・実装・接続検証は未着手。
- 2026-12-13: CI・pre-commit・テストを含む実装計画をTODO.mdに追加。pre-commitはHusky＋lint-staged、CIはGitHub Actionsを採用方針とし、実機・実認証の手動試験を通常の自動テストから分離する。設定の実装・実行は未着手。
