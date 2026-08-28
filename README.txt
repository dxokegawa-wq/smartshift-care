SmartShift Care クラウド共有版（2026-08-28）

この版は複数PCで同じシフトデータを共有するための版です。
GitHub Pages + Firebase Authentication + Cloud Firestore を前提にしています。

【主な変更】
- ヘルパー、利用者、シフト、本日の備考をクラウド共有
- 他PCの変更をリアルタイム反映
- メールアドレス/パスワードによるログイン
- smartshift_members のUID許可制
- 同時編集時は無条件上書きを防ぐ競合検知
- オフライン時のローカル保持とオンライン復帰時の再同期
- バックアップJSONに日別備考も含める
- 既存機能（固定担当、6連勤警告、休止、キャンセル、利用終了、スポット、新規相談AI等）を維持
- 印刷・画像の時間軸も 7:30〜18:30 に統一

【重要】
firebase-config.js は初期状態では空欄です。
Firebase ConsoleでWebアプリを作成後、firebaseConfigを設定してください。
詳しい手順は CLOUD_SETUP_GUIDE.html を参照してください。

【GitHubについて】
GitHubへ置くのは、このフォルダー内のアプリファイルだけです。
利用者氏名・住所・入院情報などの実データはFirestoreに保存され、GitHubへ保存しません。

【最初のデータ移行】
旧版でバックアップJSONを保存 → GitHub Pagesのクラウド版で復元 →
クラウド画面の「このPCのデータを初期登録」を最初の1台だけ実行してください。
