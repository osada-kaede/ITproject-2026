# リアルタイムチャット機能 テスト結果記録書 (`06_test_results.md`)

## 1. 検証環境・実施情報

- **実施日**: YYYY-MM-DD
- **実施者**: （氏名・学籍番号を記入）
- **対象ブランチ**: `feature/chat`
- **検証コミットハッシュ**: （`git rev-parse --short HEAD` の結果を記入）
- **実行環境**:
  - OS / Node.js バージョン: （例: Windows 11 / Node.js v20.x）
  - DB環境: Neon（PostgreSQL）検証用ブランチ（環境変数: `DATABASE_URL`）
  - 単一インスタンス起動コマンド: `npm run dev`（`http://localhost:3000`）
  - 複数インスタンス起動コマンド:
    - インスタンスA: `$env:PORT=3000; npm run dev`
    - インスタンスB: `$env:PORT=3001; npm run dev`
  - 検証ブラウザ: （例: Google Chrome 最新版）

---

## 2. テスト実施結果一覧（`TST-CHAT-001` 〜 `TST-CHAT-018`）

※ 判定区分: `合格` / `不合格` / `未実施`（未実行のケースには `未実施` を記載し、実測結果欄はテスト実行後に事実を記録すること）

| テストID | テスト概要 | 検証環境・接続先 | 実測結果 | 判定 | 証跡（スクショ・ログ・SQL結果等） | 未実施理由または修正内容と再検証結果 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **TST-CHAT-001** | チャット画面の初期表示と接続確立 | `localhost:3000` | | 未実施 | | |
| **TST-CHAT-002** | 2タブ間の双方向送受信と二重表示防止 | `localhost:3000` (タブA/B) | | 未実施 | | |
| **TST-CHAT-003** | 21件以上の履歴からの最新20件古い順表示 | `localhost:3000` + Neon DB | | 未実施 | | |
| **TST-CHAT-004** | 履歴取得と新着配信の重複統合 | `localhost:3000` (タブA/B) | | 未実施 | | |
| **TST-CHAT-005** | 複数ルームの分離（`general` / `room2`） | `localhost:3000` (タブA/B) | | 未実施 | | |
| **TST-CHAT-006** | 5接続までの入室許可と6接続目の満席拒否 | `localhost:3000` (タブ1〜6) | | 未実施 | | |
| **TST-CHAT-007** | 席解放後の6人目再試行による入室成功 | `localhost:3000` (タブ2〜6) | | 未実施 | | |
| **TST-CHAT-008** | 未入室・満席状態からのHTTP履歴API不正アクセス拒否 | `localhost:3000` (`GET /api/chat/messages`) | | 未実施 | | |
| **TST-CHAT-009** | 切断中の送信抑止と再接続後の履歴同期・重複防止 | `localhost:3000` (Offline切替) | | 未実施 | | |
| **TST-CHAT-010** | 空文字・空白のみの入力拒否 | `localhost:3000` | | 未実施 | | |
| **TST-CHAT-011** | 文字数境界値（20/200文字・21/201文字）と型不正 | `localhost:3000` | | 未実施 | | |
| **TST-CHAT-012** | XSS対策（スクリプト・HTMLタグ文字列の無害化） | `localhost:3000` | | 未実施 | | |
| **TST-CHAT-013** | DB障害・保存失敗時の安全処理と非配信 | 検証用DB遮断環境 | | 未実施 | | |
| **TST-CHAT-014** | 複数インスタンス間の双方向メッセージ同期 | インスタンスA(`3000`) / B(`3001`) | | 未実施 | | |
| **TST-CHAT-015** | 複数インスタンス合計での5名定員と同時入室競合制御 | インスタンスA(`3000`) / B(`3001`) | | 未実施 | | |
| **TST-CHAT-016** | 既存機能回帰確認：TOP・DB接続確認 | `localhost:3000` (`/`, `/api/db-check`) | | 未実施 | | |
| **TST-CHAT-017** | 既存機能回帰確認：AI質問アプリ V2 | `localhost:3000` (`/ai/v2`) | | 未実施 | | |
| **TST-CHAT-018** | 既存機能回帰確認：404エラー応答 | `localhost:3000` (未定義パス) | | 未実施 | | |

---

## 3. 要望・要件・設計・テストのトレーサビリティ対応表（ステップ5説明用）

| 要望ID | 要件ID | 設計ID | テストID | 実現仕組みの要約 |
| :--- | :--- | :--- | :--- | :--- |
| `WISH-CHAT-001` | `REQ-CHAT-001`<br>`REQ-CHAT-002` | `DES-CHAT-001`<br>`DES-CHAT-002`<br>`DES-CHAT-003` | `TST-CHAT-001`<br>`TST-CHAT-002` | `chatRouter` / `chatController` で `views/chat/index.ejs` を配信し、`public/chat/chat.js` から `chat:send` で送信。 |
| `WISH-CHAT-002` | `REQ-CHAT-003`<br>`REQ-CHAT-004`<br>`REQ-CHAT-005` | `DES-CHAT-003`<br>`DES-CHAT-004`<br>`DES-CHAT-005` | `TST-CHAT-002`<br>`TST-CHAT-003`<br>`TST-CHAT-004`<br>`TST-CHAT-005` | `chatModel` で `chat_messages` へ保存し、`io.to(roomId).emit('chat:message')` で配信。入室時に最新20件を昇順取得し、クライアント側 `Map` でID重複排除。 |
| `WISH-CHAT-003` | `REQ-CHAT-008` | `DES-CHAT-006` | `TST-CHAT-014`<br>`TST-CHAT-015` | 複数プロセス間で共有 Neon DB を参照し、1.5秒間隔の差分ポーリング（`id > lastBroadcastId`）で他インスタンスの投稿を補完配信。 |
| `WISH-CHAT-004` | `REQ-CHAT-006`<br>`REQ-CHAT-007` | `DES-CHAT-003`<br>`DES-CHAT-006` | `TST-CHAT-006`<br>`TST-CHAT-007`<br>`TST-CHAT-008` | `chat_room_members` テーブルと PostgreSQL の `pg_advisory_xact_lock` により全台合計5名までに排他制御し、6人目以降は入室・履歴閲覧・投稿を拒否。 |
| `WISH-CHAT-005` | `REQ-CHAT-009`<br>`REQ-CHAT-010` | `DES-CHAT-007` | `TST-CHAT-009`<br>`TST-CHAT-010`<br>`TST-CHAT-011`<br>`TST-CHAT-012`<br>`TST-CHAT-013`<br>`TST-CHAT-016`〜`018` | サーバー側で型・前後空白トリム・文字数（20/200文字）検証、描画時は `textContent` と `<%= ... %>` でXSS防止。例外捕捉によりサーバー停止を防止。 |

---

## 4. 検証メモ・残課題

- **複数インスタンス検証時の接続先記録**:
  - ブラウザA接続先: `http://localhost:3000/chat`（プロセスPID: ）
  - ブラウザB接続先: `http://localhost:3001/chat`（プロセスPID: ）
- **Vercel 環境デプロイ時の補足**:
  - （必要に応じて Vercel プレビュー環境での動作確認結果または制約事項を記入）