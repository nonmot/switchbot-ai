# SwitchBot AI操作・状態確認ツール 計画書

**2026-12-25の判定** 本人のstagingで温湿度取得と消灯を確認。初版全体の判定は[第5節](#5-初版の完了チェック)、配布条件は[配布判定](RELEASE.md)を参照。

作成・調査日: 2026-12-13（日本時間）

所有機器はHub 2。Hub 3はモックでの対応を維持する。Museとスマホ・外出先・PC停止の検証は本人の希望で見送り、別環境での導入再現は後回しとした。

設計の決定と採用条件は[アーキテクチャ・技術スタック](ARCHITECTURE.md)に記録する。要件・調査結果・完了判定はこの計画書で管理する。

実装タスク・完了条件・CI／pre-commitの品質チェック計画は[実装TODO](TODO.md)で管理する。計画の作成は実装の完了を意味しない。

## 1. 初版でできるようにすること

**自宅の家電操作1件と状態確認1件を、AIへの自然言語指示とCLIの両方で実行する。**

初版の対象はHub 2の温湿度取得と配下の赤外線照明の専用OFF。外出先での接続は未検証。

| 項目           | 合意済みの方針                                                                                                                                           |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 利用者・公開   | 初版は認証付きの自分専用。自宅で実証後、各利用者が自分の認証情報で導入できるソフトウェアとして公開する。複数家庭の認証情報を預かるサービスは初版の対象外 |
| 操作のきっかけ | 指示されたときに操作し、聞かれたときに状態を確認する。常時監視・条件による自動操作・通知・履歴保存は後続段階                                             |
| 接続先・場所   | Codex・ChatGPT・MetaのMuseを対象に、PC・スマホ・外出先から使う。Museは公式アプリ優先で、別画面・別クライアントも許容                                     |
| 提供形態・基盤 | CLIとMCPでSwitchBot操作処理を共用する。Cloudflare Workersが第一候補。自宅PCの起動に依存しない構成を目指す                                                |
| 費用           | 無料枠内が初版の条件。収まらなければ、有料化より先に機能・構成を見直す。既存AI契約の扱いは要確認                                                         |

**3つのAIへの接続と無料運用は要求であり、検証済みの成果ではない。** ライセンス・配布先も未決定。

## 2. まず確認する3つのこと

検証状況は次のとおり。

| 順番 | 確認すること                 | 現状・判断条件                                                               |
| ---- | ---------------------------- | ---------------------------------------------------------------------------- |
| 1    | 所有機器で何ができるか       | Hub 2でアプリ表示と温湿度を照合。赤外線照明で点灯中・消灯中の専用OFFを確認。 |
| 2    | 本人のAI環境から接続できるか | CodexとChatGPTで読み取り・消灯成功。Museは見送り。                           |
| 3    | 無料条件と利用場所           | stagingの使用量は第5節参照。契約条件とスマホ経路の受け入れは未確定。         |

全接続先を実現できない場合は、根拠と代替案を示して計画変更をユーザーに確認する。追加費用が必要なら、まず無料の代替構成を再検討する。

## 3. 実装・確認の順番

以下は導入・再検証の順序。最新の試験結果は第5節を参照。

### 1. 実現条件と所有機器を確かめる（本人環境の手動確認待ち）

1. 第2節の接続・費用条件を確認し、実装の阻害要因と必要なユーザー判断を記録する。
2. SwitchBotアプリと公式仕様で、型番・付属ケーブル・登録方式を確認して機器表の候補を更新する。未確認の能力は断定しない。
3. 操作対象1台と状態確認1項目の候補を選び、API取得・操作の検証手順を決める。
4. APIによる一覧・状態取得と実機操作は、ステップ2で直接接続CLIを用意してから実施する。秘密値をチャットや公開ファイルに貼らない。

**完了条件:** 実装を左右する仕様・料金に根拠があり、残る未知事項は実機試験に限定されている。所有機器の初版候補と検証手順が具体化している。APIでの対応確認と対象の最終確定はステップ2で行う。

### 2. 共通処理とCLIを作る（コード・CI完了、実機確認待ち）

1. 認証・署名・APIエラー処理を実装する。
2. 機器一覧・状態取得・選定した操作をCLIから呼べるようにする。
3. 署名、異常応答、操作の重複、実状態未確認の表現を必要な範囲で検証する。
4. 本人環境で資格情報を設定し、読み取りだけで機器一覧・状態を取得する。付属ケーブルによる室温取得等を確認し、機器表と初版対象を確定する。
5. 対象と操作内容を明確にして実機試験を行う。照明は点灯中・消灯中の両方で専用OFFの挙動を確認する。

**完了条件:** CLIで操作1件・状態確認1件が成立し、結果の意味を正しく表示できる。

### 3. Workersに認証とMCPを載せる（コード・PR・CI完了、staging受け入れ待ち）

1. 無料条件を満たすWorkers構成に、本人認証・機器別認可を実装する。
2. 共通処理をMCPツールから呼び出す。
3. 未認証・別ユーザーのアクセスを拒否し、資格情報が漏れないことを確認する。
4. ステージングと本番で秘密値を分ける構成・手順を用意する。

**完了条件:** 認証された自分だけがHTTPS MCP経由で初版機能を使える。

### 4. AI・スマホ・外出先から試す

1. Codex・ChatGPT・Museそれぞれで接続とツール呼び出しを試し、利用形態ごとに結果を記録する。
2. スマホ・外出先から、自宅PCを停止して操作・状態確認を試す。
3. 曖昧な機器指定で誤操作しないことと、受付・送信・実状態確認の違いがAIの返答に残ることを確認する。
4. CPU時間・利用量・認証・ログを含む費用を確認し、第5節で初版を判定する。

**完了条件:** 接続先ごとに操作・状態確認・スマホ利用の可否が記録され、未対応を対応済みとして扱っていない。

### 5. 他の人が導入できる形に整える

1. 導入・Cloudflare設定・認証・機器設定・AI接続を文書化する。
2. 対応機器・クライアント・既知の制限・無料枠の前提と確認日を記載する。
3. 秘密値や個人の機器情報を含まない設定例を用意する。
4. ライセンス・配布先・公開範囲を決め、他の利用者が自分の環境で導入できるか検証する。

**完了条件:** 他の利用者が自分の認証情報で導入できる。実際の公開操作は、この計画書の書き換えには含めない。

## 4. 構成案と実装上の約束

### 採用アーキテクチャ（検証前）

TypeScript、Node.js 24 LTS、pnpm workspaces、標準fetch・Web Cryptoを採用し、CLIとWorkersで共通処理を使う。WorkersのHTTPルーティングと共通ミドルウェアにはHonoを採用する。MCPのプロトコル処理は公式TypeScript SDK、OAuthのプロトコル処理はOAuth Providerが担当する。MCPはステートレスなStreamable HTTPとし、通常のCLIもMCP経由で接続する。初期の実機検証には明示的な直接接続モードを用いる。

本人確認はGoogleログイン（OIDC）、MCP向け認証はCloudflare OAuth Providerを採用し、P1調査で判明したKVの競合を避けるため、P3の認証状態をSQLite Durable Objectと要求直列化で管理する。AIのMCPクライアントと通常のCLIで同じログイン方式を使い、接続元ごとにMCP用トークンを発行する。SDKのWorkers互換性、OAuthの単回使用・失効・競合時の安全性、各導入者によるGoogle OAuthクライアント設定・公開条件、無料条件は実装前に検証する。詳細と通過条件は[設計記録](ARCHITECTURE.md)を参照。スマホ用Web画面・Muse別クライアントは、必要性と費用の確認まで保留する。

```text
Codex / 接続可能なChatGPT・Muse / 通常のCLI
                         │ HTTPS MCP・OAuth
                         ↓
       Workers（Google本人確認・機器別認可）── SQLite Durable Object（OAuth状態・直列化）
                         ↓
                      共通処理 ← 初期検証用の直接接続CLI
                         ↓
                SwitchBot API → Hub・対象機器
```

1. **接続経路:** Muse公式アプリは私用接続条件の確認後に判断する。スマホ用Web画面の成立だけで、公式AIアプリ内の操作を検証済みにしない。
2. **CLI・MCP:** 通常のCLIはWorkersのMCPへ接続し、端末には専用認証だけを置く。初期検証は明示的な直接接続モードを使い、その場合だけ端末にSwitchBot資格情報を置く。ローカルstdio MCPは初版では導入しない。
3. **保存:** ステートレスな処理を優先し、常駐プロセスや履歴DBは設けない。OAuth状態は強い整合性のあるSQLite Durable Objectに保存し、Providerの要求全体を直列化する。KV互換アダプターを使うが、結果整合のリモートKVには切り替えない。
4. **秘密値・権限:** SwitchBot資格情報はサーバー側Secrets等で管理し、ツール引数・応答・公開リポジトリに含めない。初版は許可した本人だけが使える構成にする。

### 初版で公開する機能

| 機能     | 返すもの・制限                                                                    |
| -------- | --------------------------------------------------------------------------------- |
| 機器一覧 | 表示名・種別・操作と状態取得の対応状況                                            |
| 状態取得 | 指定した状態の値・単位・取得時刻・観測時刻の有無                                  |
| 家電操作 | 選定した機器の明示的な操作と、その結果。任意のAPIコマンドは無条件にAIへ開放しない |

具体的なコマンド名・引数は機器別の公式仕様を確認してから決める。

### 結果の伝え方

1. **操作:** 「APIが受け付けた」「送信した」「実機の状態を確認した」を区別する。赤外線送信だけで消灯済みと返さない。
2. **状態:** APIに観測時刻がなければ、問い合わせ時刻を観測時刻として扱わない。物理操作後の赤外線機器の状態も推定しない。
3. **受付不明:** タイムアウト・接続切断・不正応答などで操作の受付／拒否を確認できなければ、届いた可能性を残す。安全性が確認できない操作を自動再送しない。
4. **エラー:** 非対応・オフライン・認証失敗・回数制限を判別できる範囲で区別する。Unauthorizedだけで認証不良と断定しない。

## 5. 初版の完了チェック

チェックを付けるのは、実際の検証結果があるときだけ。公開仕様の確認だけでは完了にしない。

### 機能と利用場所

- [x] 所有機器で、選定した操作1件ができる。
- [x] 所有機器で、状態1項目を確認できる。
- [x] CLIからも同じ機能を使える。
- [ ] スマホ・外出先から、自宅PCの起動に依存せず使える。
- [ ] Codex・ChatGPT・Museそれぞれの実現方法と検証結果が明確である。

### 認証・結果・費用

- [x] 未認証・許可されていない利用者から操作できない。
- [x] 操作送信と実際の状態を混同しない。
- [ ] 無料枠内で必要機能が成立し、有料の必須依存がない。モデル等で既存契約が必要なら条件を明記して合意を取る。
- [ ] 認証情報・個人の機器情報が公開成果物やログに露出しない。

満たせない要求は黙って外さず、根拠・代替案・ユーザー判断を記録する。

### 2026-12-25の実機記録

| 経路             | 取得                                              | 操作・認証                                                                                                                                                              |
| ---------------- | ------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 直接CLI          | Hub 2の温湿度を本人がアプリと照合                 | 点灯中に消灯し、消灯中にもう一度OFFを送って消灯維持を目視                                                                                                               |
| stagingの通常CLI | 認証後と再ログイン後に取得                        | Google本人認証、MCP消灯を目視。ログアウト後はCLIが拒否。別アカウントの試行で本人が access_denied を確認。拒否理由の内部判定や旧トークン失効は実環境で独立検証していない |
| Codex            | MCPで取得、接続解除後は接続失敗、再認証で取得再開 | MCPによる消灯を本人が目視。再接続は[導入手順](SETUP.md)参照                                                                                                             |
| ChatGPT          | 本人が温湿度取得を確認                            | 本人が消灯を確認。検証条件はPlus・日本（本人申告）                                                                                                                      |

表示名は例。点灯は試験準備で公式APIから直接実施し、MCPの対応操作には含めない。各消灯の受付と目視結果を分け、受付だけから状態を推定しない。誤操作・障害はモックで試験し、実機障害は発生させていない。

### 費用と公開の判断

**実測** 2026-12-25 15:00以上22:30未満（日本時間）。Cloudflare GraphQLでstagingのスクリプトと認証用namespaceに限定した集計値。認証・更新・通常利用・診断を含む時間帯で、処理ごとの内訳は取得していない。

| データセット                                                                              | 観測値                                                                             |
| ----------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| workersInvocationsAdaptive                                                                | requests 221、errors 0、cpuTimeP50 540、cpuTimeP99 1368（APIの生値）               |
| durableObjectsInvocationsAdaptiveGroups                                                   | requests 549、errors 0                                                             |
| durableObjectsPeriodicGroups                                                              | sum.cpuTime 841635、sum.duration 約3.315（APIの生値）                              |
| [GitHub Actionsの直前PR](https://github.com/nonmot/switchbot-ai/actions/runs/50634641191) | quality 38秒、test 62秒、build 30秒、ci 3秒。合計133ジョブ秒。課金分数とは区別する |

**試算** 第6節の想定280リクエスト/日はWorkers日枠の0.28%。観測比率549/221で単純換算するとDOは約696件/日。外部Workers KVは使わずSQLite DOに保存する。Workerのobservabilityは無効。ログ保存量やSQLite行数をゼロとは仮定しない。

**無料枠の判定** [Workers Free](https://developers.cloudflare.com/workers/platform/limits/) は日10万件、CPU 10ms/回。[SQLite DOのFree枠](https://developers.cloudflare.com/durable-objects/platform/pricing/)は日10万件、13,000 GB秒、読取500万行、書込10万行。上記の件数試算は両方の日枠内。ChatGPTは既存のPlus契約を使用した。

**判定保留** 認証・更新・通常操作個別のCPUピーク、SQLite読書き行数と保存量、ログ実量、AI契約の追加費用、無料枠超過時の実環境動作は未確定。負荷をかけて枠を消費しない。制限応答・タイムアウトはモックで検証し、結果不明の操作を再送しない。無料条件が成立しなければ操作頻度と構成を見直し、有料化・本番公開は保留する。計測元は[Workers](https://developers.cloudflare.com/workers/observability/metrics-and-analytics/)と[Durable Objects](https://developers.cloudflare.com/durable-objects/observability/metrics-and-analytics/)。

## 6. 調査記録（必要なときに開く）

**以下は2026-12-13時点の既存の調査記録。今回の設計選定では再調査していない。** 「文書・試算で確認」は公開仕様または試算の確認を表し、本人の契約・実機・接続の検証を意味しない。調査当時の設計案・未確認事項も残している。現在の採用方針は第4節と[設計記録](ARCHITECTURE.md)を参照し、方針決定と実機検証を区別する。

<details>
<summary>A. SwitchBot API</summary>

#### 文書・試算で確認

- [公式READMEのIntroduction・Getting Started・Authentication](https://github.com/OpenWonderLabs/SwitchBotAPI#introduction)によると、日本の個人利用は「追加の申請なし」。必須有料契約の記載なし。商用・大規模利用は事前相談。推奨はv1.1で、v1.0への新製品追加は停止。
- アプリV9.0以降はログイン後、Profile → Preferences → About → App Versionを10回タップ → Developer Options → Get Token。Secret取得にはV6.14以降が必要。秘密値は共有しない。
- 公式Python 3・JavaScript例では、AuthorizationにOpen Token、tに13桁のUnixミリ秒、nonceに毎回異なるUUID、signに下記の値を入れる。本文の大文字化の説明と実装例に相違があるため、Base64の大小文字を保つ実装例を採用候補とする。

```text
https://api.switch-bot.com/v1.1
GET  /devices                    → body.deviceList, body.infraredRemoteList
GET  /devices/{deviceId}/status  → bodyに機器別の値
POST /devices/{deviceId}/commands
Content-Type: application/json
{"command":"turnOff","parameter":"default","commandType":"command"}

sign = Base64(HMAC-SHA256(secret, token + t + nonce))
```

- HTTPとJSONの statusCode・message・body を併せて評価する。100はAPI成功。151は種別不正、152は機器なし、160は未対応、161は機器オフライン、171はHubオフライン、190は同期不良・形式異常など。
- [Request limit](https://github.com/OpenWonderLabs/SwitchBotAPI#request-limit)は「10000」回／日。超過時も「Unauthorized」が返るため、認証不良と断定しない。

#### 未確認

- v1.0廃止日、地域・アカウント差、資格情報の期限・更新・失効、機器別スコープ、非公式配布条件、署名の許容時刻差と実機疎通。
- 短時間制限、日次の集計単位・リセット時刻、状態の更新間隔・キャッシュ、操作成功の保証範囲、冪等性・重複排除・推奨再試行条件。確認までは対象機器と操作をサーバーで限定し、操作タイムアウト時は自動再送しない。

</details>

<details>
<summary>B. ハブ3・赤外線機器</summary>

#### 文書・試算で確認

- 所有機器はHub 2（2026-12-20訂正）。[公式Hub 2仕様（固定コミット）](https://github.com/OpenWonderLabs/SwitchBotAPI/blob/e36d61b7817a87d2561456efda93ed55ec8b6ce3/devices/hubs/hub-2.md)の `deviceType` は `Hub 2`、`hubDeviceId` は自身の `deviceId` と同一。temperatureは℃、humidityは整数の百分率。lightLevelは1〜20、versionも返り得るが初版の公開結果には含めない。onlineStatusのない応答を許容し、明示的なofflineは拒否する。通常の状態応答には測定時刻がない。
- 設定の `hub2` は `Hub 2`、`hub3` は `Hub 3` に完全一致させる。同じIDでも機種を相互に代用しない。以下のHub 3仕様調査は対応維持の根拠として残し、所有の証拠とは扱わない。
- [機器対応表](https://github.com/OpenWonderLabs/SwitchBotAPI)と[Hub 3仕様](https://github.com/OpenWonderLabs/SwitchBotAPI/blob/main/devices/hubs/hub-3.md)に掲載の型番は W7202100、deviceType は `Hub 3`。一覧・状態・Webhookに対応。本体への直接コマンドは対応表にない。
- 状態は temperature（℃）、humidity（%）、lightLevel（1〜10）、moveDetected（真偽）、onlineStatus、version、deviceId、deviceType、hubDeviceId。通常の状態応答には観測時刻がない。[日本製品ページ](https://www.switchbot.jp/products/switchbot-hub3)には「付属のケーブルには温湿度センサーを搭載」とある。追加購入前に付属品で試す。
- [赤外線仕様](https://github.com/OpenWonderLabs/SwitchBotAPI/blob/main/devices/others/virtual-infrared-remote-devices.md)では infraredRemoteList の hubDeviceId が親Hub、deviceId が操作先。deviceName と remoteType も取得可能。通常は turnOn / turnOff、学習ボタンは commandType を customize、command を登録ボタン名、parameter を default にする。赤外線定義の状態取得は非対応。物理操作後の状態も推定しない。
- [クラウド設定](https://support.switch-bot.com/hc/en-us/articles/7257579858455)はアプリV9.0以降で Third-party Services 表示へ変更。旧手順を前提にしない。

#### 未確認

- 実際の型番・台数・最低対応ファームウェア、一覧への出現、必要な設定、付属ケーブル、外部計器表示時の観測元、精度・更新間隔、他機器の対応Hub・Bluetooth到達範囲と物理操作の反映。
- 照明の登録方式、学習ボタンの対応範囲、専用OFF信号の有無。点灯中と消灯中の両方で確認し、トグルしかない場合は確実な消灯の対象から外して代替機器を選ぶ。

機器表（候補。実機確認後に更新し、個人のIDは記入しない）

| 表示名             | 種別       | Hubとの関係 | 読める状態 | 使える操作 | 状態の確実性                       | 初版対象       |
| ------------------ | ---------- | ----------- | ---------- | ---------- | ---------------------------------- | -------------- |
| living-hub（例）   | Hub 2      | 本体        | 温湿度     | なし       | 観測時刻不明、ケーブル現物記録なし | アプリ照合済み |
| living-light（例） | 赤外線照明 | Hub 2配下   | なし       | 専用OFF    | API受付後も実状態不明              | 目視で消灯確認 |

</details>

<details>
<summary>C. ChatGPT</summary>

#### 文書・試算で確認

- [公式ヘルプのAvailability・FAQ](https://help.openai.com/en/articles/12584461-developer-mode-and-mcp-apps-in-chatgpt-beta)はBusiness・Enterprise/EduのWeb版を明記。Businessは管理者・所有者、Enterprise/Eduは権限設定を確認。モバイル接続への回答は「No - web only.」。
- [登録手順](https://developers.openai.com/api/docs/guides/custom-mcp-server)はWebのPlugins → ＋ → Add custom MCP server → 名前・URL・認証 → 警告確認 → Create as a plugin → インストール。Developer Modeの事前有効化は不要。権限内の非公開テストと組織・一般向け公開を区別する。書き込みは既定で確認あり。承認を会話中に記憶できるためサーバーでも認可する。
- SSE・Streamable HTTP、OAuth・認証なし・混合認証に対応。今回はHTTPSと[OAuth](https://developers.openai.com/plugins/build/auth)を候補にする。保護リソースと認可サーバーのメタデータ、認可コード、PKCE S256、トークン検証を用意。クライアント登録には事前登録、CIMD、DCRの選択肢がある。

#### 未確認

- 本人の地域・契約（Free／Plus／Proを含む）・組織権限、私用登録と公開審査の境界、デスクトップ・スマホブラウザ・登録済み接続のアプリ内利用、タイムアウト・セッション、実際の確認UIと応答表現。OpenAI APIの対応だけでは判定しない。

</details>

<details>
<summary>D. Meta Muse</summary>

#### 文書・試算で確認

- **別クライアントなら技術的に可能**。[Muse](https://muse.ai/)は個人向けエージェント。[Meta Model API](https://dev.meta.ai/docs)ではWonder、Spark、Ember等を提供。[Tool Calling](https://dev.meta.ai/docs/tool-calling)はResponses・Chat Completionsに対応。独自クライアントがモデルの要求を検証し、許可済みツールを共通MCP経由で呼ぶ案。スマホ画面、認証、APIキー管理、利用量管理の保守が増える。
- [Muse Connector Guidelinesの§3・5・6](https://platform.muse.ai/docs)にはAPI・MCP資料、OAuth権限、提出・審査がある。[Meta AI Connectors](https://dev.meta.ai/products/connectors)は選考制の早期アクセス。いずれも個人が任意URLを直接追加できる根拠にはならない。
- [Standard料金](https://dev.meta.ai/docs/pricing-rate-limits)と試算。1日20件×30日、1件合計で入力2,000・出力300トークン、キャッシュ割引なし。Contributorは学習利用への許可を伴う。

| モデル              | 入力／出力（米ドル、各100万トークン） | 月額概算（米ドル） |
| ------------------- | ------------------------------------- | -----------------: |
| Wonder 1.0          | 4.00 / 20.00                          |               8.40 |
| Spark 1.3・1.2・1.1 | 1.25 / 4.25                           |               2.27 |
| Ember 1.1           | 0.07 / 0.35                           |              0.147 |

Ember 1.1の無料期間は2026-12-15 23:59（米国太平洋時間）まで。表は終了後の単価。恒久無料の根拠には含めない。

#### 未確認

- 日本の本人アカウントでの公式Web・アプリの私用MCP登録、必要プラン、認証・通信方式、書き込み制限、審査条件、個人API利用資格、別クライアントの実動作と費用合意。無料条件を満たすまで課金経路は採用しない。

</details>

<details>
<summary>E. Cloudflare無料枠と認証</summary>

#### 文書・試算で確認

- [Workers Freeの制限](https://github.com/cloudflare/cloudflare-docs/blob/production/src/content/docs/workers/platform/limits.mdx)は10万リクエスト／日（UTC 0時更新）、CPU 10ms／回、128MB、外部サブリクエスト50回／実行、応答ヘッダー待ち同時6接続、非圧縮64MiB。外部API待機は原則CPU時間に含まれない。無料枠超過時は停止する設定を選ぶ（Fail closedでは1027）。有料移行を前提にしない。
- workers.dev のHTTPSを候補にすれば独自ドメイン・自宅PCは不要。[Secrets](https://developers.cloudflare.com/workers/configuration/secrets/)は通常変数と計64個、各5KB。wrangler secret put でTokenとSecretを個別登録する案。[Web Crypto](https://developers.cloudflare.com/workers/runtime-apis/web-crypto/)のHMAC、UUIDとミリ秒時刻で署名可能。
- [Agents SDK](https://github.com/cloudflare/agents/blob/main/packages/agents/src/mcp/index.ts)にステートレス用 agents/mcp/server がある。要求単位のStreamable HTTPならDurable Objectsは必須ではない。[OAuth Provider](https://github.com/cloudflare/workers-oauth-provider)の認可サーバーには OAUTH_KV が必要。ログインと本人限定の認可は別に実装する。
- [KV](https://developers.cloudflare.com/kv/platform/limits/)は読み取り10万回／日、異なるキーへの書き込み1,000回／日、同一キー毎秒1回、1GB。[Durable Objects](https://developers.cloudflare.com/durable-objects/platform/pricing/)は10万件／日、13,000 GB秒／日、SQLite読取500万行・書込10万行／日、計5GB。強い整合性が必要な重複排除などで検討する。
- [Builds](https://developers.cloudflare.com/workers/ci-cd/builds/limits-and-pricing/)は月3,000分。日次試算は依頼30件×MCP関連5回＋認証30回＋画面50回＋再試行等50回＝280回（0.28%）。SwitchBotは90回（0.9%）、KV読取300回・書込30回と仮定。実測値ではない。

#### 未確認

- SDKのバージョン・Node.js依存、CPU時間とバンドル実測、外部通信・各クライアントの時間制限、セッション保存の要否、workers.devの接続受入、Cloudflare Accessと各クライアントの互換性、本人認証・デプロイ・[ログ](https://developers.cloudflare.com/observability/pricing/)の料金、超過時の挙動と自動課金設定。ログは2026-12-01以降の共通料金を確認する。AI側の既存契約・追加費用も別途判定する。

</details>

<details>
<summary>F. Codex・CLI・公開</summary>

#### 文書・試算で確認

- [Codex MCP](https://developers.openai.com/codex/mcp/)はstdio、Streamable HTTP、Bearer、OAuthに対応。設定の mcp_servers.switchbot に url を登録し、OAuthなら `codex mcp login switchbot`、Bearerなら bearer_token_env_var で環境変数名を指定する。ブラウザなしでは --no-browser が候補。
- [MCP Tools仕様](https://modelcontextprotocol.io/specification/latest/server/tools)では名前は1〜128文字を推奨。inputSchema と outputSchema を定義し、structuredContent と本文で同じ結果を返す。list_devices、get_room_climate、get_device_status は readOnlyHint=true、turn_light_on / turn_light_off は false。赤外線受付例は `{"commandAccepted":true,"actualState":"unknown","stateVerified":false}`。
- 直接接続CLIは端末にSwitchBot資格情報が必要。Workers経由なら端末には専用認証のみで済み、権限管理も集約できる。TypeScript、Node.js LTS、fetch、Web Cryptoを共通化する案。

#### 未確認

- 本人のCodex環境・料金・接続、CLI方式、Windows／macOS／Linux対応、npm配布、設定場所、表示名とIDの非公開対応表、同名機器の扱い、スキーマ・権限の実装試験。
- 自作部分のMIT／Apache-2.0選定、依存版ごとのライセンス（[Agents SDK](https://github.com/cloudflare/agents/blob/main/packages/agents/package.json)はMIT）、商標・ロゴ・非公式表記・公開条件。各自のアカウントでソース取得 → 依存導入 → Cloudflareログイン → KV作成 → Secrets登録 → 本人・機器許可設定 → デプロイ → AI登録の手順を検証する。

</details>

<details>
<summary>G. 将来の監視・通知（初版の対象外）</summary>

#### 文書・試算で確認

- [Webhook](https://github.com/OpenWonderLabs/SwitchBotAPI#webhook)はv1.1の /webhook/ 配下に setupWebhook、queryWebhook、updateWebhook、deleteWebhook（すべてPOST）。Hub 3の changeReport は温湿度、単位、照度、人感、機器識別情報などを含む。timeOfSample は説明上イベント送信時刻。測定時刻と断定しない。
- Workers FreeのCronはアカウントあたり5個。1台1回の照会なら5分間隔で288回／日、15分で96回／日。5台なら各1,440回、480回。将来はWebhookと低頻度の補完照会を検討する。

#### 未確認

- 機器別イベント・間隔、送信元認証、再送・重複・順序・欠落対策、補完対象、保存・通知先の無料枠、履歴保持期間、通知条件、自動操作の許可範囲。

</details>

### 調査結果を追加するときのテンプレート

未解決項目を更新するときは、根拠・確認日・適用対象を残す。記録先を分けるなら `docs/FACT_CHECK.md` を候補とする（現時点では未作成）。

```markdown
### 調査項目ID・題名

- 調査日:
- 結論: 対応 / 条件付き対応 / 非対応 / 未確認
- 検証段階: 公式文書確認 / アカウント確認 / 実機確認
- 公式URL:
- 該当節・短い抜粋:
- 適用条件: プラン、地域、機種、バージョンなど
- 計画への影響:
- 必要な追加作業:
- ユーザーへの追加質問:
```

### Curtain 3の読み取りと移行

- `get_device_status` は登録済みの Curtain 3 の開度と電池残量を返す。 `list_devices` で `kind: "curtain3"` と `readable: ["status"]` を公開する。
- リモート CLI を先に更新し、その後で Worker の非公開機器設定に `curtain3` を追加する。旧 CLI の厳格なスキーマは Curtain 3 が一覧に出ると一覧全体を拒否する。既存機器のみの設定では従来どおり一覧を取得できる。
- `battery` は生のAPI報告値を返す。公式の Curtain 3 仕様では電池残量が段階値として報告される場合がある。 [SwitchBot APIのCurtain 3仕様](https://github.com/OpenWonderLabs/SwitchBotAPI/blob/main/devices/curtains-blinds/curtain-3.md#device-status)
