# 機器と公開結果の契約

初版の候補はHub 3の温湿度と、専用OFFを確認した赤外線照明。Hub 3の所有以外は実機未検証であり、実際の対象・ケーブル・API応答はP2-05で確認する。公開スキーマは `packages/contracts`、認可と機器照合は `packages/core` を正本とする。

## 許可する入力

`list_devices` は空の引数、`get_climate` と `turn_light_off` は `{"device":"living-hub"}` のような別名だけを受け取る。別名は非公開の機器設定で実IDと対応付ける。任意のAPIコマンド・機器ID・Hub ID・学習ボタン名を公開引数にしない。余分な引数・未登録や重複した別名・能力外操作・スコープ不足は拒否する。

機器設定の例は `examples/devices.example.json`。照明の `dedicatedOffConfirmed` は既定でfalse。本人が点灯中・消灯中の両方で専用OFFを確認してから、非公開設定で許可する。トグルや任意の学習信号には置き換えない。確認済みの許可対象がなければ、P3で書込ツールを公開しない。

一覧・状態・操作前に新しい機器一覧と照合する。Hub 3は物理機器一覧、照明は赤外線一覧で機器種別・ID・親Hubを確認し、重複ID・欠落・種別変更・親の変更を拒否する。未登録機器のID・名前・状態は公開結果に含めない。照明の状態をHubの測定値から推定しない。

## 状態取得

`get_climate` は温度（celsius）と湿度（percent）、`retrievedAt`、`observedAt` を返す。APIが測定時刻を返さないため `observedAt` はnull。`retrievedAt` を測定時刻と呼ばない。返された機器ID・Hub ID・種別・値の型と範囲を検証し、明示的にオフラインの値は現在の読み取りとして扱わない。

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
