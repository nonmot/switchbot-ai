# 機器と公開結果の契約

初版の候補はHub 2の温湿度と、専用OFFを確認した赤外線照明。2026-12-20に所有機器をHub 2と確認し、従来のHub 3所有との記載を訂正した。Hub 3にも引き続き対応する。2026-12-20に主担当が直接接続CLIでGETのみの実温湿度取得に成功し、機器への操作は行っていない。ケーブル・アプリ表示との比較、照明の専用OFF・実操作は未検証で、P2-05は未完了。公開スキーマは `packages/contracts`、認可と機器照合は `packages/core` を正本とする。

## 許可する入力

`list_devices` は空の引数、`get_climate`、`get_room_light_level`、`get_device_status`、`turn_light_off` は `{"device":"living-hub"}` のような別名だけを受け取る。別名は非公開の機器設定で実IDと対応付ける。任意のAPIコマンド・機器ID・Hub ID・学習ボタン名を公開引数にしない。余分な引数・未登録や重複した別名・能力外操作・スコープ不足は拒否する。

機器設定の例は `examples/devices.example.json`（既定例は `kind: "hub2"`）。Hub 3には `kind: "hub3"` を使い、対応する機器IDを設定する。公開一覧のkindは `hub2`・`hub3`・`curtain3`・`ir-light`。照明の `dedicatedOffConfirmed` は既定でfalse。本人が点灯中・消灯中の両方で専用OFFを確認してから、非公開設定で許可する。トグルや任意の学習信号には置き換えない。確認済みの許可対象がなければ、P3で書込ツールを公開しない。

一覧・状態・操作前に新しい機器一覧と照合する。Hub 2／Hub 3は物理機器一覧、照明は赤外線一覧で機器種別・ID・親Hubを確認し、重複ID・欠落・種別変更・親の変更を拒否する。未登録機器のID・名前・状態は公開結果に含めない。照明の状態をHubの測定値から推定しない。

`hub2` は `deviceType: "Hub 2"`、`hub3` は `deviceType: "Hub 3"` と完全一致させる。赤外線照明の親はどちらのHubでもよいが、設定したhubAliasが指す親のID・機種を同じ一覧で再検証する。別の対応Hubへの付け替えも拒否し、照合失敗時に状態取得や操作を送信しない。

## 状態取得

`get_climate` は温度（celsius）と湿度（percent）、`retrievedAt`、`observedAt` を返す。APIが測定時刻を返さないため `observedAt` はnull。`retrievedAt` を測定時刻と呼ばない。返された機器ID・Hub ID・種別・値の型と範囲を検証し、明示的にオフラインの値は現在の読み取りとして扱わない。

アダプターの `getHubClimate(deviceId, expectedDeviceType)` は期待機種（`Hub 2`／`Hub 3`）を必須とし、未対応の期待機種は通信前に拒否する。アダプターとcoreの両方で応答のID・機種・自身のHub IDを照合し、温度は有限数、湿度は0〜100の整数に制限する。[公式Hub 2仕様（固定コミット）](https://github.com/OpenWonderLabs/SwitchBotAPI/blob/e36d61b7817a87d2561456efda93ed55ec8b6ce3/devices/hubs/hub-2.md)にはonlineStatusがないため、省略を許容する。値が存在する場合はonline／offlineだけを受け付け、offlineを拒否する。`get_climate` の公開結果は温湿度と時刻情報に限る。

`get_room_light_level` は `devices:read` を要求し、許可リスト上のHub 2の別名と明るさを `{"device":"living-hub","lightLevel":12}` の形で返す。`lightLevel` はAPIが返す1〜20の整数の段階値で、単位換算は行わない。既存の一覧照合と状態応答の機器照合を適用する。Hub 3や赤外線機器は `unsupported_operation`、値の欠損や不正値は `invalid_response`、明示的なオフラインは `device_offline` となる。`list_devices` の `readable` は従来どおり `climate` を使う。

## 操作結果

| status        | commandAccepted | 意味                                           |
| ------------- | --------------- | ---------------------------------------------- |
| accepted      | true            | APIの有効な受付応答を確認した                  |
| rejected      | false           | APIから明確な拒否の根拠を得た                  |
| unknown       | null            | 送信した可能性があるが受付・拒否を確認できない |
| not_attempted | false           | 認可・設定・対象検査等で操作送信前に止めた     |

赤外線の結果は常に `actualState:"unknown"`、`stateVerified:false`。API受付だけで「送信済み」「消灯済み」と表示しない。操作送信後のタイムアウト・切断・不正JSON・スキーマ違反・矛盾するHTTP/API応答は、確かな拒否が分からなければunknownを保持する。自動再送・別経路への切替を行わない。

対応する赤外線コマンドは `{"commandType":"command","command":"turnOff","parameter":"default"}` のみ。[公式APIのInfrared remote device example](https://github.com/OpenWonderLabs/SwitchBotAPI#infrared-remote-device-example)は `statusCode:100` と空の `body:{}` を受付応答としている（2026-12-13確認）。任意のobjectを成功扱いせず、未定義のitems・機器不一致・内側の拒否・不正な応答は受付成功としない。他機種のcommandId応答を赤外線の仕様と混同しない。

HTTPとAPIのstatusCodeを両方評価する。HTTP 401は資格情報の誤りだけでなく日次上限の可能性があるため `access_denied_or_quota` とし、断定しない。429、オフライン、非対応、不正応答は分類するが、上流の本文・ヘッダー・messageを利用者やログへそのまま返さない。

CLIのJSONと人向け表示、MCPのstructuredContentとテキストは同じ検証済み結果から生成する。unknownを通常の失敗や未実行へ変換しない。

## Curtain 3の状態

`get_device_status` は `devices:read` を要求し、非公開設定の `kind: "curtain3"` で登録した機器だけを対象とする。毎回取得する物理機器一覧と状態応答の両方で、機器IDと `deviceType: "Curtain3"` を照合する。一覧で照合できた機器は `readable: ["status"]` として公開する。

公開結果は `{"device":"living-curtain","openPercent":100,"battery":80}`。APIの `slidePosition` は0〜100の整数または正規の10進整数文字列を受け付け、`100 - slidePosition` で開度に変換する。 `battery` は0〜100の整数の生のAPI報告値で、段階値として報告される場合がある。 `onlineStatus` の欠損は許容し、明示的なオフラインは `device_offline`、状態の照合不一致と不正値は `invalid_response` を返す。

## Curtain 3の開度指定

`set_curtain_position` は `{"device":"living-curtain","openPercent":50}` を受け付ける。開度は0（全閉）〜100（全開）の整数で、`devices:control` と非公開設定の `positionControl` が必要。設定のある機器が存在すれば MCP ツールを公開する。操作は `tools/list` で発見できる。 `list_devices.actions` は既存の専用照明OFFのみを扱う。

- 単体モードは一覧と対象の状態で `group: false` を要求する。一覧にグループ所属を示す情報があれば送信前に停止する。
- グループモードは代表機器の設定に、代表を含む全メンバーの実IDを登録する。最新一覧で全員が重複なしの Curtain 3 であり、全員の `group: true` と `curtainDevicesIds` が設定に一致し、指定した代表だけが `master: true` であることを確認する。該当する代表1台にだけ送信する。
- 単体または全グループメンバーの最新状態でID・機種・所属と `calibrate: true` を確認する。明示的なオフラインを拒否する。公式の Curtain 3 状態に `onlineStatus` は定義されておらず、省略を許容する。操作許可や構成、校正を確認できない場合は送信前に停止する。

[公式 Curtain 3 仕様](https://github.com/OpenWonderLabs/SwitchBotAPI/blob/main/devices/curtains-blinds/curtain-3.md)に従い、`setPosition` のパラメーターを `0,ff,<100 - openPercent>` に変換する。開度50のコマンドは `0,ff,50`。操作結果には `action: "set_curtain_position"` と `requestedOpenPercent` を返す。受付成功は HTTP 2xx、API `statusCode: 100`、空の `body: {}` で判定する。実機の応答形式は未検証で、認識できない応答は受付不明として扱う。操作結果の `actualState` は常に `"unknown"`、`stateVerified` は常に `false`。送信後の受付不明は自動再送しない。
