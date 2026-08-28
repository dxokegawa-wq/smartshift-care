【2026-08-28 ログイン表示修正版】
Firebase設定を埋め込み済み。未ログイン時はログイン画面を自動表示します。

SmartShift Care 複数PCクラウド共有版
更新日: 2026-08-28

【この版でできること】
- 複数PCで同じヘルパー・利用者・シフト・備考を共有
- 変更内容をほぼリアルタイムで他PCへ反映
- Firebase Authentication（メール/パスワード）でログイン
- Firestore Security Rules + 利用許可UIDでアクセス制限
- ネット切断中の変更はローカルに残し、復帰後に再同期を試行
- 同じデータを2台で同時変更した場合は、無条件上書きせず「更新競合」を警告
- 既存のバックアップ/復元機能を維持

【ファイル】
index.html             アプリ本体
app.js                 シフト機能
style.css              画面デザイン
cloud.js               Firebase共有処理
firebase-config.js     Firebaseプロジェクト設定
firestore.rules        Firestoreセキュリティルール
CLOUD_SETUP_GUIDE.html 初期設定手順

【重要】
利用者氏名・住所・入院情報などの実データはGitHubへ保存しません。
GitHub Pagesにはプログラムだけを置き、実データはCloud Firestoreに保存します。

【最初に行うこと】
1. 現在使用中の旧版で「バックアップ」を実行してJSONを保存
2. Firebaseプロジェクトを作成
3. AuthenticationのEmail/Passwordを有効化
4. Firestoreを作成し、firestore.rulesの内容を反映
5. ログイン用ユーザーをFirebase Consoleで作成
6. smartshift_members/{UID} を作成し active=true を設定
7. WebアプリのfirebaseConfigを firebase-config.js に貼り付け
8. GitHub Pagesへこのフォルダーの中身を公開
9. Firebase AuthenticationのAuthorized domainsへGitHub Pagesのドメインを追加
10. GitHub Pages URLを開いてログイン
11. 旧版バックアップJSONを「復元」
12. 初回だけ「このPCのデータを初期登録」を実行
13. 2台目以降は同じURLを開いてログインするだけ

詳細は CLOUD_SETUP_GUIDE.html を開いてください。
