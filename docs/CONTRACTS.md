# 機器と公開結果の契約

初版の候補はHub 2の温湿度と、専用OFFを確認した赤外線照明。2026-12-20に所有機器をHub 2と確認し、従来のHub 3所有との記載を訂正した。Hub 3にも引き続き対応する。2026-12-20に主担当が直接接続CLIでGETのみの実温湿度取得に成功し、機器への操作は行っていない。ケーブル・アプリ表示との比較、照明の専用OFF・実操作は未検証で、P2-05は未完了。公開スキーマは `packages/contracts`、認可と機器照合は `packages/core` を正本とする。

## 許可する入力

`list_devices` と `discover_devices` は空の引数を受け取る。HubとCurtain 3の既存ツールは固定別名と `discover_devices` の公開参照 `dev:…` を受け取る。 `turn_light_off` は固定別名を使う。実ID・Hub ID・任意のAPIコマンド・学習ボタン名は公開引数にしない。

機器設定の例は `examples/devices.example.json`（既定例は `kind: "hub2"`）。Hub 3には `kind: "hub3"` を使い、対応する機器IDを設定する。公開一覧のkindは `hub2`・`hub3`・`curtain3`・`ir-light`。照明の `dedicatedOffConfirmed` は既定でfalse。本人が点灯中・消灯中の両方で専用OFFを確認してから、非公開設定で許可する。トグルや任意の学習信号には置き換えない。確認済みの照明があれば `turn_light_off` を公開する。

一覧・状態・操作前に新しい機器一覧と照合する。Hub 2／Hub 3は物理機器一覧、照明は赤外線一覧で機器種別・ID・親Hubを確認し、重複ID・欠落・種別変更・親の変更を拒否する。固定別名の一覧には、非公開設定で登録した機器だけを含める。照明の状態をHubの測定値から推定しない。

`hub2` は `deviceType: "Hub 2"`、`hub3` は `deviceType: "Hub 3"` と完全一致させる。赤外線照明の親はどちらのHubでもよいが、設定したhubAliasが指す親のID・機種を同じ一覧で再検証する。別の対応Hubへの付け替えも拒否し、照合失敗時に状態取得や操作を送信しない。

## 機器の発見

`discover_devices` は `devices:read` を要求し、SwitchBot APIの最新の物理機器と赤外線リモコンをすべて `discoveredDevices` に返す。各項目は `device`（公開参照）、`source`、`model`、任意の `name`、利用可能なツール名の `capabilities`、`availability` を持つ。機器種別や構成で対応が決まり、操作時には権限と対象を再検証する。未対応機器は `unsupported` と空の能力一覧で表示する。重複IDや公開参照の衝突は `duplicate_device`、公開参照はnullになる。表示名と機種名は上流由来のデータとして扱う。実ID、親Hub ID、CurtainメンバーIDを含む名前は省略し、同条件の機種名は伏せ字にする。

公開参照はSwitchBot Secretを鍵としたHMACから生成し、毎回最新の一覧で解決する。名前や一覧の順番が変わっても参照は安定する。Secret変更時と、操作可能なCurtainの構成が変わった場合は再発見が必要。OAuthで認可されたスコープに応じて、API一覧に登録された全機器に機種別の対応を適用する。操作を実行するには `devices:control` が必要。既存の `list_devices` の結果スキーマと固定別名の照合は従来どおり。 [SwitchBot APIの機器一覧](https://github.com/OpenWonderLabs/SwitchBotAPI#get-device-list)

## Plug Mini (JP)

`get_plug_power { device }` は公開参照を受け取り、`devices:read` でAPI報告値 `power: "on" | "off"` を返す。応答の機器ID・機種と状態値を検証する。 `set_plug_power { device, power }` は `devices:control` で `turnOn` または `turnOff` を送信し、`requestedPower` と受付結果を返す。HTTP 2xx、API 100、空の応答bodyを受付と扱う。受付時も `actualState: "unknown"` と `stateVerified: false` を返す。受付不明を含めPOSTの再送は行わない。 [公式Plug Mini (JP)仕様](https://github.com/OpenWonderLabs/SwitchBotAPI/blob/main/devices/plugs-switches/plug-mini-jp.md)

## 状態取得

`get_climate` は温度（celsius）と湿度（percent）、`retrievedAt`、`observedAt` を返す。APIが測定時刻を返さないため `observedAt` はnull。`retrievedAt` を測定時刻と呼ばない。返された機器ID・Hub ID・種別・値の型と範囲を検証し、明示的にオフラインの値は現在の読み取りとして扱わない。

アダプターの `getHubClimate(deviceId, expectedDeviceType)` は期待機種（`Hub 2`／`Hub 3`）を必須とし、未対応の期待機種は通信前に拒否する。アダプターとcoreの両方で応答のID・機種・自身のHub IDを照合し、温度は有限数、湿度は0〜100の整数に制限する。[公式Hub 2仕様（固定コミット）](https://github.com/OpenWonderLabs/SwitchBotAPI/blob/e36d61b7817a87d2561456efda93ed55ec8b6ce3/devices/hubs/hub-2.md)にはonlineStatusがないため、省略を許容する。値が存在する場合はonline／offlineだけを受け付け、offlineを拒否する。`get_climate` の公開結果は温湿度と時刻情報に限る。

`get_room_light_level` は `devices:read` を要求し、Hub 2の別名または公開参照と明るさを `{"device":"living-hub","lightLevel":12}` の形で返す。`lightLevel` はAPIが返す1〜20の整数の段階値で、単位換算は行わない。既存の一覧照合と状態応答の機器照合を適用する。Hub 3や赤外線機器は `unsupported_operation`、値の欠損や不正値は `invalid_response`、明示的なオフラインは `device_offline` となる。`list_devices` の `readable` は従来どおり `climate` を使う。

## 操作結果

| status        | commandAccepted | 意味                                           |
| ------------- | --------------- | ---------------------------------------------- |
| accepted      | true            | APIの有効な受付応答を確認した                  |
| rejected      | false           | APIから明確な拒否の根拠を得た                  |
| unknown       | null            | 送信した可能性があるが受付・拒否を確認できない |
| not_attempted | false           | 認可・設定・対象検査等で操作送信前に止めた     |

赤外線の結果は常に `actualState:"unknown"`、`stateVerified:false`。API受付だけで「送信済み」「消灯済み」と表示しない。操作送信後のタイムアウト・切断・不正JSON・スキーマ違反・矛盾するHTTP/API応答は、確かな拒否が分からなければunknownを保持する。自動再送・別経路への切替を行わない。

専用照明OFFの赤外線コマンドは `{"commandType":"command","command":"turnOff","parameter":"default"}` のみ。[公式APIのInfrared remote device example](https://github.com/OpenWonderLabs/SwitchBotAPI#infrared-remote-device-example)は `statusCode:100` と空の `body:{}` を受付応答としている（2026-12-13確認）。任意のobjectを成功扱いせず、未定義のitems・機器不一致・内側の拒否・不正な応答は受付成功としない。他機種のcommandId応答を赤外線の仕様と混同しない。

HTTPとAPIのstatusCodeを両方評価する。HTTP 401は資格情報の誤りだけでなく日次上限の可能性があるため `access_denied_or_quota` とし、断定しない。429、オフライン、非対応、不正応答は分類するが、上流の本文・ヘッダー・messageを利用者やログへそのまま返さない。

CLIのJSONと人向け表示、MCPのstructuredContentとテキストは同じ検証済み結果から生成する。unknownを通常の失敗や未実行へ変換しない。

## Curtain 3の状態

`get_device_status` は `devices:read` を要求し、固定別名または公開参照でCurtain 3を指定する。毎回取得する物理機器一覧と状態応答の両方で、機器IDと `deviceType: "Curtain3"` を照合する。固定別名で照合できた機器は `list_devices` で `readable: ["status"]` として公開する。

公開結果は `{"device":"living-curtain","openPercent":100,"battery":80}`。APIの `slidePosition` は0〜100の整数または正規の10進整数文字列を受け付け、`100 - slidePosition` で開度に変換する。 `battery` は0〜100の整数の生のAPI報告値で、段階値として報告される場合がある。 `onlineStatus` の欠損は許容し、明示的なオフラインは `device_offline`、状態の照合不一致と不正値は `invalid_response` を返す。

## Curtain 3の開度指定

`set_curtain_position` は `{"device":"living-curtain","openPercent":50}` を受け付ける。開度は0（全閉）〜100（全開）の整数で、`devices:control` が必要。固定別名での操作には非公開設定の `positionControl` も必要。公開参照を使う場合、最新一覧から単体または代表と全構成を導出し、同じ構成・校正検証を適用する。代表の公開参照には並び順によらない構成メンバーIDを結び付けるため、組み替え前の参照で操作を送信できない。操作は `tools/list` で発見できる。 `list_devices.actions` は既存の専用照明OFFのみを扱う。

- 単体モードは一覧と対象の状態で `group: false` を要求する。一覧にグループ所属を示す情報があれば送信前に停止する。
- グループモードは代表機器の設定に、代表を含む全メンバーの実IDを登録する。最新一覧で全員が重複なしの Curtain 3 であり、全員の `group: true` と `curtainDevicesIds` が設定に一致し、指定した代表だけが `master: true` であることを確認する。該当する代表1台にだけ送信する。
- 単体または全グループメンバーの最新状態でID・機種・所属と `calibrate: true` を確認する。明示的なオフラインを拒否する。公式の Curtain 3 状態に `onlineStatus` は定義されておらず、省略を許容する。操作許可や構成、校正を確認できない場合は送信前に停止する。

[公式 Curtain 3 仕様](https://github.com/OpenWonderLabs/SwitchBotAPI/blob/main/devices/curtains-blinds/curtain-3.md)に従い、`setPosition` のパラメーターを `0,ff,<100 - openPercent>` に変換する。開度50のコマンドは `0,ff,50`。操作結果には `action: "set_curtain_position"` と `requestedOpenPercent` を返す。受付成功は HTTP 2xx、API `statusCode: 100`、空の `body: {}` で判定する。実機の応答形式は未検証で、認識できない応答は受付不明として扱う。操作結果の `actualState` は常に `"unknown"`、`stateVerified` は常に `false`。送信後の受付不明は自動再送しない。

### 発見した赤外線照明の電源と明るさ

| ツール                    | 入力                              | 受付結果の要求値     |
| ------------------------- | --------------------------------- | -------------------- |
| `set_light_power`         | `{ device, power: on\|off }`      | `requestedPower`     |
| `adjust_light_brightness` | `{ device, direction: up\|down }` | `requestedDirection` |

`device` には `discover_devices` が返す公開参照を使う。対象は `remoteType: Light` の赤外線項目で、親IDが物理一覧の Hub、Hub Plus、Hub Mini、Hub 2、Hub 3 のいずれか一台に対応するもの。親IDの重複も拒否する。発見時はこの条件を満たす照明に両ツールの能力を表示する。操作時は `devices:control` を要求し、最新一覧から参照と親Hubを再確認する。IR公開参照は機器ID・親Hub ID・赤外線種別を含むHMACから作る。親Hubを変更した場合や種別を変更した場合、旧参照では操作できない。

電源は `turnOn` または `turnOff`、明るさは一段階の `brightnessUp` または `brightnessDown` を送る。いずれも `commandType: command` と `parameter: default` を使う。受付判定は専用OFFと共通で、自動再送は行わない。受付結果は常に `actualState: unknown` と `stateVerified: false` を返す。同じ機器の固定設定に `dedicatedOffConfirmed: false` が適用されている場合は、公開参照からのOFFも送信前に拒否する。この場合もONは利用できるため、発見結果には電源ツールが表示される。固定設定のない通常Lightは標準のOFFを使える。固定別名による専用OFFは引き続き `turn_light_off` と手動確認設定を使う。

[SwitchBot APIの赤外線標準操作](https://github.com/OpenWonderLabs/SwitchBotAPI/blob/main/devices/others/virtual-infrared-remote-devices.md#control-commands)

### 発見した赤外線TVとDIYリモコン

| ツール              | 入力                              | 受付結果の要求値     |
| ------------------- | --------------------------------- | -------------------- |
| `set_tv_power`      | `{ device, power: on\|off }`      | `requestedPower`     |
| `adjust_tv_volume`  | `{ device, direction: up\|down }` | `requestedDirection` |
| `adjust_tv_channel` | `{ device, direction: up\|down }` | `requestedDirection` |
| `set_tv_channel`    | `{ device, channel }`             | `requestedChannel`   |
| `press_diy_button`  | `{ device, button }`              |                      |

TV操作は `remoteType: TV` に対応する。電源には `turnOn` / `turnOff`、音量には `volumeAdd` / `volumeSub`、チャンネル増減には `channelAdd` / `channelSub` を使う。チャンネル指定は正の安全な整数を受け付け、`SetChannel` のパラメーターに10進文字列を送る。操作はすべて `commandType: command` を使う。 [SwitchBot APIの赤外線標準操作](https://github.com/OpenWonderLabs/SwitchBotAPI/blob/main/devices/others/virtual-infrared-remote-devices.md#control-commands)

`discover_devices` は `DIY Light` と `DIY Air Conditioner` を表示する。有効な親Hubと非公開設定に一致するDIYリモコンには、`buttons` と `press_diy_button` を公開する。各ボタンは公開ラベルと参照を持つ。押下時に機器・ラベル・学習名から参照を再計算して照合し、登録済みの学習名を `commandType: customize`、`parameter: default` で送る。押下結果にはラベルや学習名を含めない。設定方法は[手順書](SETUP.md#diy赤外線リモコンのボタンを登録する)を参照。

どの操作も `devices:control` が必要。操作ごとに最新一覧を取得し、機器と親Hubの一意性、赤外線種別、親Hubに結び付いた公開参照を確認する。受付結果は照明と同じ契約を使い、タイムアウトや受付不明時に再送しない。MCP、直接CLI、リモートCLIで同じ入力と結果を使う。

通常の `Air Conditioner` には公式の `setAll` がある。温度の設定範囲と対象機種での動作を確認してから公開契約を決める。
