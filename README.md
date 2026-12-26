# switchbot-ai

自分のCloudflare Workerに導入し、Googleで本人確認して、MCPクライアントやCLIから許可したSwitchBot機器を使う非公式ツールです。利用者ごとに独立して配備します。

1. [導入手順](docs/SETUP.md)でstagingを作り、本人以外が拒否されることを確認します。
2. `list_devices` で許可した別名を照合し、`get_climate` でHub 2／Hub 3の温湿度を読みます。
3. 専用OFFを確認した赤外線照明（Light）だけに `turn_light_off` を使えます。**API受付だけでは消灯を確認できません。** 受付不明時は再送せず、現物を確認してください。

ChatGPTでの接続は成功。Museとスマホは未検証です。Codexの登録例は[接続手順](docs/SETUP.md#クライアント接続)にあります。各サービスの契約、利用上限、課金設定は導入先で確認してください。

開発・更新・失効・切戻しは[開発と運用](docs/DEVELOPMENT.md)、本人登録と認可の詳細は[認証設定](docs/AUTHENTICATION.md)、応答の意味は[結果の契約](docs/CONTRACTS.md)を参照してください。

## 配布とライセンス

自作部分は[MITライセンス](LICENSE)です。公開GitHubのソースから導入します。npmへの公開は行いません。SwitchBotは各権利者の商標であり、このプロジェクトはメーカーの公式製品ではありません。[対応範囲・依存ライセンス・配布検査](docs/RELEASE.md)を参照してください。
