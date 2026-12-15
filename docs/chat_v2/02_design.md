# リアルタイムチャット ai/V2 基本・詳細設計書 (`docs/chat_v2/02_design.md`)

## 0. 設計全体像と要件トレーサビリティ

本設計書は、`docs/chat_v2/01_requirements.md` で定義された要件（`REQ-CHAT-V2-001` 〜 `REQ-CHAT-V2-022`）を実現するためのアーキテクチャ、データ管理、排他制御、インフラ構成、セキュリティ、およびモジュール分割を定義する。
※実際のリポジトリやVercel・Neon環境の詳細設定のうち、提供資料から直接確認できない項目は「**要確認**」として明記する。

### 設計ID（DES）と要件ID（REQ）の対応表

| 設計ID | 設計項目名 | 対応する要件ID |
| --- | --- | --- |
| **DES-CHAT-V2-001** | 画面遷移・V1共存・HTTPとSocket.IOの責務・ファイル構成 | `REQ-CHAT-V2-001`, `REQ-CHAT-V2-012`, `REQ-CHAT-V2-015`, `REQ-CHAT-V2-021`, `REQ-CHAT-V2-022` |
| **DES-CHAT-V2-002** | データモデル・入室状態・パスワードハッシュ・再入室情報管理 | `REQ-CHAT-V2-002`, `REQ-CHAT-V2-006`, `REQ-CHAT-V2-007`, `REQ-CHAT-V2-008`, `REQ-CHAT-V2-009`, `REQ-CHAT-V2-017` |
| **DES-CHAT-V2-003** | 上限管理（5部屋・5席）・排他制御・席の保持と解放の順序 | `REQ-CHAT-V2-003`, `REQ-CHAT-V2-004`, `REQ-CHAT-V2-005`, `REQ-CHAT-V2-006`, `REQ-CHAT-V2-010`, `REQ-CHAT-V2-011`, `REQ-CHAT-V2-012`, `REQ-CHAT-V2-016`, `REQ-CHAT-V2-017`, `REQ-CHAT-V2-018` |
| **DES-CHAT-V2-004** | Vercelマルチインスタンス構成（Neon＋Socket.IO Redis Adapter）・障害時挙動・検証方法 | `REQ-CHAT-V2-014`, `REQ-CHAT-V2-016`, `REQ-CHAT-V2-019`, `REQ-CHAT-V2-020` |
| **DES-CHAT-V2-005** | メッセージ永続化・配信順序・履歴20件と新着の重複除去・ルーム移動制御 | `REQ-CHAT-V2-013`, `REQ-CHAT-V2-014`, `REQ-CHAT-V2-015`, `REQ-CHAT-V2-017` |
| **DES-CHAT-V2-006** | パスワード試行制限・画面エスケープ（XSS対策）・秘密情報管理 | `REQ-CHAT-V2-003`, `REQ-CHAT-V2-008`, `REQ-CHAT-V2-009` |
| **DES-CHAT-V2-007** | 責務に基づくモジュール分割（Service・Model・ブラウザ側JS）と処理トレース | `REQ-CHAT-V2-022` |

---

## 1. 画面遷移・V1との共存・通信責務・ファイル構成 (`DES-CHAT-V2-001`)

* **対応要件**: `REQ-CHAT-V2-001`, `REQ-CHAT-V2-012`, `REQ-CHAT-V2-015`, `REQ-CHAT-V2-021`, `REQ-CHAT-V2-022`

### 1.1 画面遷移図

V2は `/chat/v2/` を起点とし、同一URL内での画面状態切り替え（一覧・作成・入室認証モーダル・ルーム会話画面）または `/chat/v2/rooms/:roomId` への遷移を採用する（ここではURL直アクセス時の再入室導線を明確にするため、一覧 `/chat/v2/` とルーム画面 `/chat/v2/rooms/:roomId` の2画面構成を基本とする）。

```
[既存: /chat (V1全体チャット)]  <-- 独立稼働（相互干渉なし）
[既存: TOP / TODO / AI質問 / 404] <-- 独立稼働

====================================================================
[V2 一覧・作成画面: GET /chat/v2/]
  │  ・開催中ルーム一覧表示（最大5部屋・残り時間・空席数）
  │  ・新規ルーム作成フォーム（ルーム名・パスワード・維持時間1〜60分）
  │  ・（検証用）講師向けルーム強制終了操作
  │
  ├──(1) ルーム新規作成 (POST /chat/v2/api/rooms)
  │        └── 成功時：一覧を再取得して最新表示（自動入室はせず一覧から入室）
  │
  ├──(2) 入室申し込み (POST /chat/v2/api/rooms/:roomId/join)
  │        ├── 失敗（パスワード不一致・満席・期限切れ・試行制限中）
  │        │     └── 一覧画面にエラーメッセージ表示
  │        └── 成功（入室トークン発行・着席確定）
  │              ▼
  │   [V2 ルーム会話画面: GET /chat/v2/rooms/:roomId]
  │     │  ・入室資格検証 ＋ 最新20件履歴取得（古い順）
  │     │  ・Socket.IO接続 ＋ ルームチャンネル参加
  │     │  ・メッセージ投稿・新着リアルタイム受信
  │     │
  │     ├──(3) 通信切断・リロード・タブ閉鎖（明示退出なし）
  │     │     └── 席は保持・投稿UI無効化
  │     │     └── 同一タブ復旧時：保持済みトークンで再入室検証 → 同じ席で再開
  │     │
  │     ├──(4) ルーム時間満了 / 講師による強制終了
  │     │     └── 終了通知受信 → 投稿・受信停止 → 一覧画面へ誘導
  │     │
  │     └──(5) 明示的退出ボタン押下 (POST /chat/v2/api/rooms/:roomId/leave)
  │           └── 席を即時解放・トークン破棄 → [V2 一覧・作成画面] へ戻る

```

### 1.2 V1との共存方針

* **ルーティングの分離**: `index.ts` において、既存の `/chat` ルーター（`src/apps/chat/`）には一切変更を加えず、新規に `/chat/v2` ルーター（`src/apps/chat_v2/`）をマウントする。Expressのルーティング順序上、`/chat/v2` を `/chat` より前、または `/chat` ルーターが `/chat` 完全一致・V1専用サブパスのみを扱うように登録する（**要確認**：既存 `index.ts` における `/chat` のマウント方法とワイルドカードの有無）。


* **DBテーブルの分離**: V1が使用する既存テーブルには触れず、V2専用のテーブル群（`chat_v2_rooms`, `chat_v2_seats`, `chat_v2_messages`）をNeon上に新規作成する。V1の全体チャットはV2の「最大5部屋」のカウント対象に含めない。


* **認証・アクセス制御の引き継ぎ**: 既存アプリ全体にBasic認証やセッション認証等のミドルウェアが設定されている場合、`index.ts` の共通ミドルウェア配下に `/chat/v2` を配置することでそのまま引き継ぐ（**要確認**：既存 `index.ts` に認証ミドルウェアが存在するか否か）。



### 1.3 HTTP（REST API）と Socket.IO の責務分担

永続化・排他制御・認証トークン発行を伴う状態変更は **HTTP** で確実にトランザクション処理し、**Socket.IO** は入室済みクライアントへのリアルタイム通知・配信に責務を限定する。

| 通信方式 | エンドポイント / イベント名 | 責務・役割 |
| --- | --- | --- |
| **HTTP GET** | `/chat/v2/` | 一覧・作成画面のEJSレンダリング（期限切れルームの自動終了処理を含む） |
| **HTTP GET** | `/chat/v2/rooms/:roomId` | ルーム会話画面のEJSレンダリング（初期HTML骨格の返却） |
| **HTTP GET** | `/chat/v2/api/rooms` | 開催中ルーム一覧の最新JSON取得（自動更新・再描画用） |
| **HTTP POST** | `/chat/v2/api/rooms` | ルーム新規作成（入力検証・5部屋上限排他制御・パスワードハッシュ保存） |
| **HTTP POST** | `/chat/v2/api/rooms/:roomId/join` | 入室申し込み（パスワード照合・5席上限排他制御・入室トークン発行） |
| **HTTP POST** | `/chat/v2/api/rooms/:roomId/rejoin` | 再入室検証（タブ保持トークンによる席再利用確認・最新履歴20件返却） |
| **HTTP POST** | `/chat/v2/api/rooms/:roomId/leave` | 明示的退出（席の解放・トークン無効化） |
| **HTTP POST** | `/chat/v2/api/rooms/:roomId/close` | 講師用強制終了（検証環境でのルーム終了・全席解放） |
| **HTTP POST** | `/chat/v2/api/rooms/:roomId/messages` | メッセージ投稿（入室資格検証・DB保存・保存成功後のSocket.IO配信トリガー） |
| **Socket.IO** | `v2:join_channel` (Client → Server) | 入室トークンを提示して対象ルームのSocket.IOルーム（`chat_v2:{roomId}`）へ参加 |
| **Socket.IO** | `v2:new_message` (Server → Client) | DB保存完了済みの新着メッセージ1件を同室クライアントへブロードキャスト |
| **Socket.IO** | `v2:room_closed` (Server → Client) | ルーム終了（時間満了・強制終了）を同室クライアントへ即時通知 |
| **Socket.IO** | `disconnect` (Built-in) | 切断検知のみ（**席は解放せず保持する**） |

### 1.4 新規作成・変更ファイル一覧

| 区分 | ファイルパス | 役割・変更概要 |
| --- | --- | --- |
| **変更** | `index.ts` | `/chat/v2` 用ルーターの登録、Socket.IOサーバーのV2ハンドラ初期化およびRedis Adapter接続の組み込み（**要確認**：既存のSocket.IO初期化箇所） |
| **変更** | `package.json` | `@socket.io/redis-adapter`、`redis`（または `ioredis`）等の依存パッケージ追加 |
| **新規** | `docs/chat_v2/02_design.md` | 本設計書 |
| **新規** | `src/apps/chat_v2/routes/chatV2Router.ts` | V2の画面表示・APIルーティング定義、入力値の一次受付 |
| **新規** | `src/apps/chat_v2/services/roomService.ts` | ルーム一覧取得、作成（5部屋上限）、時間満了・強制終了の業務処理 |
| **新規** | `src/apps/chat_v2/services/seatService.ts` | 入室認証、5席上限管理、再入室検証、明示退出の業務処理 |
| **新規** | `src/apps/chat_v2/services/messageService.ts` | 投稿時の入室資格検証、履歴20件取得、保存後配信の業務処理 |
| **新規** | `src/apps/chat_v2/models/roomModel.ts` | `chat_v2_rooms` テーブルのCRUD・期限切れ更新・ロック用SQL |
| **新規** | `src/apps/chat_v2/models/seatModel.ts` | `chat_v2_seats` テーブルのCRUD・着席数カウント・解放用SQL |
| **新規** | `src/apps/chat_v2/models/messageModel.ts` | `chat_v2_messages` テーブルの挿入・最新20件取得用SQL |
| **新規** | `src/apps/chat_v2/sockets/chatV2Socket.ts` | Socket.IOイベント受信、入室トークン検証、ルームチャンネル参加・配信制御 |
| **新規** | `src/apps/chat_v2/utils/passwordUtil.ts` | パスワードのハッシュ化・照合、試行回数制限の管理 |
| **新規** | `src/views/chat_v2/index.ejs` | V2一覧・作成画面テンプレート（**要確認**：既存EJSディレクトリのパス規約） |
| **新規** | `src/views/chat_v2/room.ejs` | V2ルーム会話画面テンプレート |
| **新規** | `public/js/chat_v2/roomList.js` | ブラウザ側：一覧表示更新、作成フォーム送信、入室パスワード送信処理 |
| **新規** | `public/js/chat_v2/roomChat.js` | ブラウザ側：入室・再入室制御、履歴20件描画、投稿送信、退出処理 |
| **新規** | `public/js/chat_v2/socketClient.js` | ブラウザ側：Socket.IO接続管理、切断検知時のUIロック、自動再接続時の再入室呼び出し |

---

## 2. データモデル・入室状態・認証・再入室管理 (`DES-CHAT-V2-002`)

* **対応要件**: `REQ-CHAT-V2-002`, `REQ-CHAT-V2-006`, `REQ-CHAT-V2-007`, `REQ-CHAT-V2-008`, `REQ-CHAT-V2-009`, `REQ-CHAT-V2-017`

### 2.1 Neon（PostgreSQL）テーブル構成案

すべての状態はインスタンスのメモリではなくNeon上の3テーブルで一元管理する。

#### ① ルーム管理テーブル (`chat_v2_rooms`)

| カラム名 | データ型 | 制約 | 説明 |
| --- | --- | --- | --- |
| `id` | `UUID` | `PRIMARY KEY` | ルーム一意識別子 |
| `name` | `VARCHAR(30)` | `NOT NULL` | ルーム名（`01_requirements.md` 6.1の判断結果に合わせる） |
| `password_hash` | `TEXT` | `NOT NULL` | ソルト付きパスワードハッシュ（平文は保存しない）

 |
| `duration_minutes` | `INTEGER` | `NOT NULL` | 指定された維持時間（1〜60の整数）

 |
| `created_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` | 作成時刻

 |
| `expires_at` | `TIMESTAMPTZ` | `NOT NULL` | 終了予定時刻（`created_at + duration_minutes分`）

 |
| `status` | `VARCHAR(16)` | `NOT NULL DEFAULT 'active'` | 状態（`'active'`: 開催中, `'closed'`: 終了済み） |
| `closed_at` | `TIMESTAMPTZ` | `NULL` | 実際に終了処理が確定した時刻 |

#### ② 席・入室状態管理テーブル (`chat_v2_seats`)

| カラム名 | データ型 | 制約 | 説明 |
| --- | --- | --- | --- |
| `id` | `UUID` | `PRIMARY KEY` | 席レコードID |
| `room_id` | `UUID` | `NOT NULL REFERENCES chat_v2_rooms(id)` | 所属ルームID |
| `tab_id` | `VARCHAR(64)` | `NOT NULL` | ブラウザのタブ単位で生成される一意ID（`sessionStorage` 保持） |
| `seat_token_hash` | `TEXT` | `NOT NULL UNIQUE` | クライアントへ発行した再入室用トークンのSHA-256ハッシュ |
| `seat_number` | `INTEGER` | `NOT NULL` | 座席番号（1〜5） |
| `status` | `VARCHAR(16)` | `NOT NULL DEFAULT 'occupied'` | 状態（`'occupied'`: 着席中・切断中保持含む, `'released'`: 解放済み） |
| `joined_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` | 初回入室時刻 |
| `last_seen_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` | 最終通信・再入室時刻 |

* **一意制約（Partial Unique Index）**:
* `(room_id, tab_id) WHERE status = 'occupied'`：同一ルーム・同一タブで複数の席を二重確保させない。
* `(room_id, seat_number) WHERE status = 'occupied'`：同一ルーム内で同じ座席番号の重複割り当てを防ぐ。



#### ③ 投稿履歴テーブル (`chat_v2_messages`)

| カラム名 | データ型 | 制約 | 説明 |
| --- | --- | --- | --- |
| `id` | `BIGSERIAL` | `PRIMARY KEY` | 連番メッセージID（順序保証・重複除去の基準） |
| `room_id` | `UUID` | `NOT NULL REFERENCES chat_v2_rooms(id)` | 投稿先ルームID

 |
| `seat_id` | `UUID` | `NOT NULL REFERENCES chat_v2_seats(id)` | 投稿者の席ID |
| `sender_label` | `VARCHAR(32)` | `NOT NULL` | 投稿者表示ラベル（例：`参加者1`〜`参加者5` など席番号に基づく識別名） |
| `content` | `TEXT` | `NOT NULL` | メッセージ本文 |
| `created_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` | 投稿保存時刻 |

### 2.2 各種情報の管理方法

1. **ルームの終了時刻管理**:
* ルーム作成時にDBの現在時刻基準で `expires_at = created_at + make_interval(mins => duration_minutes)` を算出し保存する。


* 「開催中」の判定条件は常に **`status = 'active' AND expires_at > NOW()`** とする。
* 一覧取得・作成・入室・投稿の各処理の冒頭で、`status = 'active' AND expires_at <= NOW()` となっているルームを一括で `status = 'closed'` に更新し、紐づく `chat_v2_seats` を `status = 'released'` に更新する（遅延評価による確実な期限切れ回収）。


2. **パスワードハッシュ管理**:
* Node.js標準の `crypto.scrypt`（ソルト自動生成）または `bcrypt`（ストレッチング係数10以上）を用いてハッシュ化し、`password_hash` カラムに保存する。




3. **入室状態と再入室情報の管理（1タブ＝1席の実現）**:
* ブラウザ側でタブを開いた際、`sessionStorage` に `v2_tab_id`（UUIDv4）を生成・保存する。`sessionStorage` はタブごとに独立し、リロード時は維持され、別タブには共有されないため「1タブ＝1席」の要件に最適である。


* 入室成功時、サーバーはランダムな `seat_token`（32バイトの暗号学的乱数）を発行してクライアントへ返し、クライアントは `sessionStorage` に `{ roomId, tabId, seatToken }` を保存する。
* サーバー側のDBには `seat_token` のハッシュ値（`seat_token_hash`）を保存する。
* **他ルームへの移動時**: クライアントは別ルームへ入室する前に必ず現在のルームの退出API（`/leave`）を呼び出し、`sessionStorage` の入室情報を破棄する。万一退出APIを呼ばずに別ルームの入室APIが呼ばれた場合でも、サーバー側で同一 `tab_id` の既存着席レコードを自動解放してから新ルームに着席させることで、1タブ複数着席を防ぐ。




4. **履歴取得・投稿・Socket.IO接続時の入室資格検証**:
* すべてのルーム内操作（履歴取得、メッセージ投稿、再入室、Socket.IOの `v2:join_channel`）において、リクエストヘッダ（`Authorization: Bearer <seat_token>`）またはSocket.IOの `auth.seatToken` を受け取り、以下の4条件をDBで検証する。
1. `seat_token` のハッシュに一致するレコードが `chat_v2_seats` に存在する。
2. 該当レコードの `status = 'occupied'` である。
3. 該当レコードの `room_id` がリクエスト対象の `roomId` と一致する。
4. 紐づく `chat_v2_rooms` が `status = 'active' AND expires_at > NOW()` である。


* 1つでも満たさない場合は `401 Unauthorized` または `403 Forbidden` を返し、データの閲覧・投稿・チャンネル参加を一切許可しない。





---

## 3. 上限管理・排他制御・席の保持と解放 (`DES-CHAT-V2-003`)

* **対応要件**: `REQ-CHAT-V2-003`, `REQ-CHAT-V2-004`, `REQ-CHAT-V2-005`, `REQ-CHAT-V2-006`, `REQ-CHAT-V2-010`, `REQ-CHAT-V2-011`, `REQ-CHAT-V2-012`, `REQ-CHAT-V2-016`, `REQ-CHAT-V2-017`, `REQ-CHAT-V2-018`

### 3.1 共有状態と排他制御の仕組み

Vercelの複数インスタンスから同時に作成・入室リクエストが到達しても上限（5部屋・5席）を超えないよう、Neon（PostgreSQL）のトランザクションと行ロックを用いる。

* **作成上限の直列化**: PostgreSQLのトランザクション内アドバイザリロック `pg_advisory_xact_lock(hashtext('chat_v2_room_create'))` を取得することで、全インスタンスからのルーム作成処理を直列化する。
* **入室上限の直列化**: 入室対象の `chat_v2_rooms` レコードに対して `SELECT ... FROM chat_v2_rooms WHERE id = $1 FOR UPDATE` を実行し、ルーム単位で行ロックを取得して着席処理を直列化する。

### 3.2 5部屋を守るルーム作成の処理順

1. **入力値検証（アプリ層）**: ルーム名（トリム後空欄不可・文字数制限）、パスワード（空欄不可・文字数制限）、維持時間（`Number.isInteger(d) && d >= 1 && d <= 60`）を検証する。不正な場合は `400 Bad Request` を返す。


2. **パスワードハッシュ生成**: ソルト付きハッシュを生成する。


3. **DBトランザクション開始 (`BEGIN`)**:
1. アドバイザリロック `pg_advisory_xact_lock` を取得（同時作成の片方を待機させる）。
2. 期限切れルームの回収：現在時刻を過ぎた `active` ルームを `closed` に更新し、その席を `released` に更新する。


3. 開催中ルーム数のカウント：`SELECT COUNT(*) FROM chat_v2_rooms WHERE status = 'active' AND expires_at > NOW()` を実行する。


4. **上限判定**: 件数が `5` 以上であれば `ROLLBACK` し、`409 Conflict`（「開催中のルームが上限の5部屋に達しています」）を返す。


5. 同名チェック（`01_requirements.md` 6.3の判断に基づく場合）：開催中ルームに同名が存在すれば `ROLLBACK` し `409 Conflict` を返す。
6. ルーム登録：`chat_v2_rooms` に `INSERT` する。


4. **コミット (`COMMIT`)**: ロックが自動解放され、待機していた2件目の同時リクエストが手順3-3で `5件` を検知して拒否される。



### 3.3 各ルーム5席を守る入室・再入室の厳密な処理順

1. **試行制限チェック**: 対象ルーム・クライアントに対するパスワード連続失敗ロック中でないか確認する（ロック中なら `429 Too Many Requests`）。
2. **DBトランザクション開始 (`BEGIN`)**:
1. 対象ルームのロック取得：`SELECT * FROM chat_v2_rooms WHERE id = $1 FOR UPDATE` を実行する。
2. 期限切れ確認：ルームが存在しない、または `status != 'active'` または `expires_at <= NOW()` の場合、状態を `closed`・席を `released` に更新して `COMMIT` し、`410 Gone`（「このルームは終了しました」）を返す。


3. パスワード照合：入力パスワードと `password_hash` を比較する。不一致なら試行失敗カウントを記録して `ROLLBACK` し、`401 Unauthorized` を返す。


4. **同一タブの既存席確認（二重カウント防止）**:
* 同一 `room_id` かつ同一 `tab_id` で `status = 'occupied'` のレコードが既に存在するか確認する。
* 存在する場合は**新しい席を確保せず**、既存の席レコードの `seat_token_hash` と `last_seen_at` を更新して再利用する（手順6へスキップ）。




5. **空席確認と着席**:
* `SELECT seat_number FROM chat_v2_seats WHERE room_id = $1 AND status = 'occupied'` を取得する。
* 使用中の席数が `5` 以上であれば `ROLLBACK` し、`409 Conflict`（「満席のため入室できません」）を返す。


* `1〜5` のうち未使用の最小の `seat_number` を割り当て、`chat_v2_seats` に `status = 'occupied'` で `INSERT` する。


6. 試行失敗カウントをリセットする。


3. **コミット (`COMMIT`)**: 行ロックが解放され、待機していた同時入室の2件目が手順2-5で `5席` を検知して拒否される。


4. **応答返却**: 発行した `seat_token` と座席番号、最新履歴20件をクライアントへ返す。

### 3.4 席のライフサイクル（保持・再利用・解放条件）

| 状態遷移イベント | DB上の席ステータス (`chat_v2_seats.status`) | 席数カウント | 挙動の詳細 |
| --- | --- | --- | --- |
| **新規入室成功** | `occupied`（新規作成） | `+1` | `1〜5` の空き番号を確保し、`seat_token` を発行する。 |
| **ネットワーク切断・タブ閉鎖** | **`occupied`（そのまま保持）** | **変化なし** | Socket.IOの `disconnect` イベントが発生しても席は解放しない。

 |
| **開催中の再入室（リロード・復帰）** | `occupied`（既存レコード更新） | **変化なし（二重カウントしない）** | `tab_id` と `seat_token` が一致すれば、同じ `seat_number` をそのまま再利用する。

 |
| **明示的退出ボタン押下** | `released` へ更新 | `-1` | 席が即座に空席となり、他のタブが入室可能になる。

 |
| **時間満了・講師による強制終了** | `released` へ一括更新 | `0`（全解放） | ルームの `status` を `closed` にすると同時に、全席を `released` に更新する。

 |

---

## 4. Vercelマルチインスタンス構成・通信・障害対策 (`DES-CHAT-V2-004`)

* **対応要件**: `REQ-CHAT-V2-014`, `REQ-CHAT-V2-016`, `REQ-CHAT-V2-019`, `REQ-CHAT-V2-020`

### 4.1 構成候補の比較と採用方針

Vercel上で複数実行インスタンスをまたいでSocket.IO配信を行う構成として、以下の2案を検討する。

| 比較項目 | 候補A：Neon ＋ Socket.IO Redis Adapter（Upstash等） | 候補B：Neon ＋ Socket.IO Postgres Adapter（Neon共有） |
| --- | --- | --- |
| **仕組み** | Pub/Sub専用の外部Redisを介してインスタンス間のSocket.IOイベントを中継する。 | Neon（PostgreSQL）の `LISTEN/NOTIFY` を利用してインスタンス間のSocket.IOイベントを中継する。 |
| **メリット** | リアルタイム配信のレイテンシが極めて低く、Socket.IO公式の標準構成でスケールしやすい。 | 外部Redisサービスを追加契約せず、既存のNeonのみでインフラを完結できる。 |
| **懸念点・制約** | Redisの接続情報（`REDIS_URL`）の環境変数追加と死活管理が必要になる。 | Neonのコネクションプーリング（PgBouncer経由）では `LISTEN/NOTIFY` が制限される場合があり、ダイレクト接続URLが必要になる。 |
| **採用方針** | **本設計の第一候補として採用**（環境制約でRedisが用意できない場合は候補BまたはDBポーリングフォールバックへ切替）。 | 代替候補（**要確認**：授業用検証環境でRedis利用可否、およびNeonの接続方式）。 |

### 4.2 Vercel上の起動方法とトランスポート設定

* **Vercelでの起動構成（要確認）**:
* **要確認**：現在の `vercel.json` および `index.ts` のエクスポート形式（通常のVercel Serverless Functionsとして `app` をエクスポートしているか、カスタムサーバー／長時間接続対応構成か）。
* Vercelの標準サーバーレス環境ではWebSocketの持続接続に制限（タイムアウト）が生じるため、Socket.IOクライアントおよびサーバーのトランスポート設定は **`transports: ['polling', 'websocket']`**（HTTPロングポーリングを起点とし、可能な環境ではWebSocketへアップグレードする設定）を採用する。これにより、サーバーレス環境やプロキシ配下でも接続断を防ぎつつ、インスタンス間でRedis Adapter経由のメッセージ配信を成立させる。



### 4.3 共有サービス障害時の画面表示と処理

1. **Neon（DB）障害・保存失敗時**:
* **ルーム作成・入室・履歴取得時**: HTTP `503 Service Unavailable` を返し、画面上に「データベースとの通信に失敗しました。しばらく待ってから再試行してください」と赤字のエラーバナーを表示する。
* **メッセージ投稿時**: DBへの `INSERT` が失敗した場合は例外を捕捉し、**Redis Adapterへの配信処理を一切実行しない**。送信元クライアントには HTTP `500` / `503` を返し、画面に「メッセージの保存に失敗したため送信できませんでした」と表示して入力欄の文字を消去せずに保持する（再送できるようにする）。


2. **Redis Adapter（Pub/Sub）障害時**:
* **起動時・再接続時**: Redis接続エラーをサーバーログに記録する。アプリ全体をクラッシュさせず、HTTP API（DB保存・履歴取得）は継続稼働させる。
* **配信失敗時**: メッセージのDB保存が成功していればHTTPレスポンス自体は成功（`201 Created`）としつつ、レスポンスに配信遅延フラグを含めるか、クライアント側で定期的（例：5秒間隔）または再接続時に差分履歴を確認するフェイルセーフを設ける。


3. **クライアント通信切断時（オフライン・サーバー一時応答なし）**:
* Socket.IOの `disconnect` または `connect_error` を検知した瞬間、ブラウザ側JSは画面上部に「通信が切断されました。再接続を試みています…」と表示し、**送信ボタンおよびテキスト入力欄を `disabled` に切り替えて投稿を停止**する。





### 4.4 Vercelプレビューデプロイでの検証方法

1. **複数インスタンス跨ぎの検証**:
* 異なる2種類のブラウザ（例：Chrome通常ウィンドウとシークレットウィンドウ、またはPCとスマートフォン）からVercelのプレビューURL（`https://*-*.vercel.app`）へアクセスする。


* ブラウザ1でルームを作成し、ブラウザ1・ブラウザ2の双方から同一ルームへ入室する。
* ブラウザ1から投稿したメッセージがブラウザ2へリアルタイムに1件届くことを確認する。




2. **上限境界・同時操作の検証**:
* 4部屋作成済みの状態から2ブラウザで同時に作成ボタンを押し、片方のみ成功・片方は上限エラーになることを検証する。


* 4席着席済みの状態から2タブで同時に入室を押し、片方のみ成功・片方は満席エラーになることを検証する。




3. **切断・再入室・終了の検証**:
* 入室済みタブでネットワークを一時オフライン（開発者ツールのOffline設定）にして投稿ボタンが無効化されること、オンライン復帰後にパスワード再入力なしで同じ席へ復帰し履歴が再同期されることを確認する。


* 維持時間1分で作成したルームが1分経過後に一覧から消え、投稿不可になり、新しいルームを作成できることを確認する。





---

## 5. メッセージ保存・配信順序・履歴と新着の分離 (`DES-CHAT-V2-005`)

* **対応要件**: `REQ-CHAT-V2-013`, `REQ-CHAT-V2-014`, `REQ-CHAT-V2-015`, `REQ-CHAT-V2-017`

### 5.1 「保存してから配信する」処理順序

メッセージがDBに永続化される前に他者へ表示される（保存失敗時の不整合）を防ぐため、必ず以下の順序で処理する。

```
[クライアント] --(1) POST /api/rooms/:roomId/messages (seatToken, content)--> [サーバー: messageService]
                                                                                  │
                                                   (2) 入室資格検証（seatToken & ルーム有効期限）
                                                   (3) 本文トリム・空文字チェック
                                                   (4) Neon(chat_v2_messages) へ INSERT & COMMIT
                                                        ※失敗時はここで中断しエラー返却（配信しない）
                                                   (5) 保存確定したメッセージオブジェクト（id, sender_label, content, created_at）を生成
                                                   (6) Socket.IO (Redis Adapter) で `chat_v2:{roomId}` へ `v2:new_message` を emit
[クライアント全員] <--(7) v2:new_message 受信・描画 -------------------------------+

```

### 5.2 最新20件の取得と表示順

* **DB取得SQLの順序**:
* 最新20件を漏れなく抽出するため、SQLでは `SELECT * FROM chat_v2_messages WHERE room_id = $1 ORDER BY id DESC LIMIT 20` で新しい順に20件を取得する。


* **表示順への変換**:
* 取得した配列をサーバー側（または描画直前）で昇順（`id ASC` / 時系列の古い順）に反転（`reverse()`）させ、画面上では上から下へ向かって**古い順**に表示する。





### 5.3 履歴と新着の重複除去・順序保証メカニズム

入室直後や再入室直後に「履歴20件の取得レスポンス」と「Socket.IOのリアルタイム新着イベント」が交差した場合でも、メッセージの重複表示や順序逆転を起こさないため、ブラウザ側JavaScriptで以下の制御を行う。

1. **メッセージID集合による重複排除**:
* ブラウザ側で現在画面に描画済みのメッセージIDを `Set<number>`（`renderedMessageIds`）として保持する。
* 履歴20件を描画する際も、Socket.IOで `v2:new_message` を受信した際も、描画前に `renderedMessageIds.has(msg.id)` をチェックし、既に存在するIDであればスキップする。


2. **初期ロード中のイベントバッファリング**:
* 入室／再入室直後、履歴20件の初期描画が完了するまでの間に届いた `v2:new_message` は一時配列（`pendingMessages`）に退避する。
* 履歴20件の描画完了後、`pendingMessages` 内のメッセージを `id` 昇順にソートし、`renderedMessageIds` に未登録のものだけを末尾へ追加描画する。


3. **送信者自身の二重描画防止**:
* 投稿HTTP APIのレスポンス受信時と、Socket.IOの `v2:new_message` 受信時の双方で同じ `msg.id` が渡されるため、`renderedMessageIds` による重複排除により確実に1件のみ表示される。





### 5.4 ルーム移動時の古い履歴・イベントの扱い

* ルームから退出する際、および別ルームへ入室する際は、以下のクリーンアップを必ず実行する。


1. Socket.IOの旧ルームチャンネルからの離脱（またはソケット切断・再接続）。
2. クライアント保持状態のリセット：`currentRoomId` の更新、`renderedMessageIds.clear()`、`pendingMessages` の破棄、DOM上のメッセージ一覧コンテナの初期化（`innerHTML = ''`）。
3. 受信イベントのルームID検証：Socket.IOから受け取る `v2:new_message` および `v2:room_closed` のペイロードに必ず `roomId` を含め、ブラウザ側で `payload.roomId === currentRoomId` と一致しないイベントは破棄する。





---

## 6. セキュリティ設計（試行制限・XSSエスケープ・秘密情報） (`DES-CHAT-V2-006`)

* **対応要件**: `REQ-CHAT-V2-003`, `REQ-CHAT-V2-008`, `REQ-CHAT-V2-009`

### 6.1 パスワード試行制限

`01_requirements.md`（6.4節）の推奨案（連続失敗回数による一時ロック）に基づき、総当たり攻撃を抑止する仕組みを設ける。

* **識別キー**: `room_id` ＋ クライアント識別子（リクエスト元の `tab_id` およびIPアドレスのハッシュ）。
* **制限ルール**: 同一ルームに対して連続 **5回** パスワード照合に失敗した場合、その組み合わせからの入室試行を **60秒間（1分間）** ロックする。
* **実装場所**: Vercelの複数インスタンス間でカウントを共有するため、Neon上に軽量な試行管理テーブル（`chat_v2_auth_attempts`：`attempt_key`, `fail_count`, `locked_until`）を設けるか、RedisのTTL付きカウンター（`INCR` + `EXPIRE 60`）を利用する（Redis採用時はRedisを優先し、未導入時はNeonテーブルで管理）。
* **挙動**:
* ロック期間中のリクエストはパスワード照合を実行せず、`429 Too Many Requests`（「パスワードの入力失敗が続いたため、1分間入室を制限しています」）を返す。
* 正しいパスワードで入室に成功した時点で失敗カウントをリセットする。



### 6.2 画面のエスケープ（XSS対策）

ルーム名およびチャットメッセージ本文には利用者が任意の文字列を入力できるため、以下の2層でスクリプト実行（XSS）を完全に防止する。

1. **EJSテンプレート側**: サーバーサイドで変数を埋め込む際は、非エスケープ出力（`<%- ... %>`）を原則禁止し、必ずHTMLエスケープ出力（**`<%= ... %>`**）を使用する。
2. **ブラウザ側JavaScript（DOM動的生成）**:
* 一覧のルーム名、エラーメッセージ、履歴および新着メッセージの描画において、`innerHTML` や `insertAdjacentHTML` へユーザー入力文字列を直接連結することを禁止する。
* 必ず `document.createElement` で要素を生成し、テキストの挿入には **`element.textContent = ...`** を使用する。



### 6.3 秘密情報の扱い

1. **パスワードの平文排除**:
* パスワードはHTTPの `POST` リクエストボディ（HTTPS通信）でのみ送信し、URLのクエリパラメータ（`?password=...`）やパスには絶対に含めない。


* DBにはソルト付きハッシュ（`password_hash`）のみを保存し、ルーム一覧取得APIやルーム詳細APIのレスポンスJSONに `password_hash` カラムを含めない（SQLの `SELECT` 句で明示的に除外する）。




2. **入室トークン（`seat_token`）の扱い**:
* サーバー発行の `seat_token` はタブ限定の `sessionStorage` に保存し、`localStorage` やURLには保存しない。DBにはハッシュ値（`seat_token_hash`）のみを保存し、万一DBが閲覧されても有効なトークンを復元できないようにする。


3. **ログ出力のマスキング**:
* サーバー側のアクセスログ・エラーログ出力ミドルウェアにおいて、`password` および `seatToken` フィールドは出力対象から除外（または `***` にマスク）し、コンソールやVercelのログ画面に平文が出力されないようにする。





---

## 7. モジュール分割と処理トレース (`DES-CHAT-V2-007`)

* **対応要件**: `REQ-CHAT-V2-022`

### 7.1 責務分割の理由

既存V1の設計思想を継承しつつ、V2で追加される複雑な状態管理（5部屋・5席の上限排他制御、期限切れ判定、切断中の席保持と再入室、DB保存後のインスタンス間配信）を安全に保守・テストできるよう、**Router（入口）— Service（業務論理）— Model（DB操作）— Browser JS（UI・通信）** の4層に責務を明確に分離する。

* **Service層を独立させる理由**: 「5部屋上限」「5席上限」「期限切れ」「再入室可否」といった業務ルールとトランザクション境界を1箇所に集約し、HTTPルートやSocket.IOハンドラの双方から同じ業務ロジックを再利用できるようにするため。
* **Model層を独立させる理由**: SQL文や行ロック（`FOR UPDATE`）・アドバイザリロックの詳細をDB操作専用ファイルに閉じ込め、業務ロジック側がSQL構文に依存しないようにするため。
* **ブラウザ側JSを機能別に分割する理由**: 「一覧・作成画面の操作」「ルーム内の会話・履歴描画」「Socket.IOの接続・切断監視」というライフサイクルの異なる処理を分離し、履歴描画と新着受信の競合や画面遷移時の状態リークを防ぐため。

### 7.2 ファイル構成と各ファイルの責務・参照関係

#### サーバー側ファイル（計9ファイル）

| レイヤー | ファイル名 | 主な責務 | 参照先（依存方向） |
| --- | --- | --- | --- |
| **Router / Socket** | `src/apps/chat_v2/routes/chatV2Router.ts` | HTTPリクエストの受付、パラメータ抽出、Service呼び出し、HTTPステータス・JSON/EJS応答の返却 | `roomService`, `seatService`, `messageService` |
| **Router / Socket** | `src/apps/chat_v2/sockets/chatV2Socket.ts` | Socket.IO接続受付、`v2:join_channel` 時のトークン検証、ルームチャンネル参加・ブロードキャスト送信 | `seatService` |
| **Service** | `src/apps/chat_v2/services/roomService.ts` | 開催中一覧取得、作成バリデーション、5部屋上限トランザクション制御、時間満了・強制終了処理 | `roomModel`, `seatModel`, `passwordUtil`, `db.ts` |
| **Service** | `src/apps/chat_v2/services/seatService.ts` | 入室認証、試行制限確認、5席上限トランザクション制御、再入室検証、明示退出処理 | `roomModel`, `seatModel`, `passwordUtil`, `db.ts` |
| **Service** | `src/apps/chat_v2/services/messageService.ts` | 投稿時の入室資格検証、DB保存後のSocket.IO配信指示、最新20件履歴取得（古い順整形） | `roomModel`, `seatModel`, `messageModel`, `chatV2Socket` |
| **Model** | `src/apps/chat_v2/models/roomModel.ts` | `chat_v2_rooms` のCRUD、期限切れ一括更新、アドバイザリロック・行ロックSQL発行 | `db.ts`（コネクション/クライアント） |
| **Model** | `src/apps/chat_v2/models/seatModel.ts` | `chat_v2_seats` のCRUD、着席数カウント、同一タブ検索、席解放SQL発行 | `db.ts` |
| **Model** | `src/apps/chat_v2/models/messageModel.ts` | `chat_v2_messages` のINSERT、指定ルーム最新20件SELECT SQL発行 | `db.ts` |
| **Utility** | `src/apps/chat_v2/utils/passwordUtil.ts` | パスワード・トークンのハッシュ化・照合、パスワード試行回数制限チェック | Node.js `crypto` / `db.ts` |

#### ブラウザ側JavaScriptファイル（計3ファイル）

| ファイル名 | 主な責務 | 参照先・連携関係 |
| --- | --- | --- |
| `public/js/chat_v2/roomList.js` | `/chat/v2/` 画面担当。一覧の定期更新描画、新規作成フォームバリデーション・送信、入室パスワードモーダル制御、`sessionStorage` への入室情報保存、ルーム画面への遷移 | HTTP API (`/api/rooms`, `/join`, `/close`) |
| `public/js/chat_v2/roomChat.js` | `/chat/v2/rooms/:roomId` 画面担当。初期入室・再入室API呼び出し、最新20件履歴描画（古い順）、`renderedMessageIds` による重複除去付き新着追加、投稿送信、明示退出処理、終了通知時の画面ロック | `socketClient.js`, HTTP API (`/rejoin`, `/messages`, `/leave`) |
| `public/js/chat_v2/socketClient.js` | Socket.IO通信専門。ソケット接続・`v2:join_channel` 送信、`v2:new_message` / `v2:room_closed` の受信コールバック通知、切断検知時の入力UI無効化・自動再接続トリガー | `roomChat.js`（イベント通知） |

### 7.3 参照関係図（依存の方向）

```
[ブラウザ側JS]
  roomList.js ──────────────────────────────────────────┐ (HTTP fetch)
  roomChat.js <──(イベント通知)──> socketClient.js ─────┼─┐ (HTTP / Socket.IO)
                                                        ▼ ▼
================================================================================
[サーバー側: 入口層]
  chatV2Router.ts (HTTP)                  chatV2Socket.ts (Socket.IO)
       │         │         │                     │
       ▼         ▼         ▼                     │
[サーバー側: Service層]                          │
  roomService   seatService   messageService ────┘ (保存後配信呼び出し)
       │  │      │   │  │       │   │   │
       │  └──────┼───┼──┼───────┘   │   │
       ▼         ▼   │  ▼           ▼   ▼
[サーバー側: Model / Util層]
  roomModel     seatModel     messageModel     passwordUtil
       │             │             │                │
       └─────────────┴─────────────┴────────────────┘
                                   ▼
                         [db.ts / Neon PostgreSQL]

```

### 7.4 主要4機能の処理トレース（入口から処理の終わりまで）

#### ① ルーム作成の処理トレース

1. **[ブラウザ] `roomList.js**`: 作成フォームの送信イベントを検知し、クライアント側で空欄・1〜60分整数の一次チェック後、`POST /chat/v2/api/rooms` を送信する。
2. **[入口] `chatV2Router.ts**`: リクエストボディを受け取り、`roomService.createRoom(name, password, duration)` を呼び出す。
3. **[業務] `roomService.ts**`:
* 厳密な入力検証（文字数・トリム・整数判定）を実施。
* `passwordUtil.hashPassword(password)` でハッシュを生成。
* トランザクションを開始し、`roomModel.acquireCreateLock()` で排他ロックを取得。
* `roomModel.closeExpiredRooms()` と `seatModel.releaseSeatsOfClosedRooms()` で期限切れを回収。
* `roomModel.countActiveRooms()` が5未満であることを確認し、`roomModel.insertRoom()` で作成・コミット。


4. **[応答] `chatV2Router.ts` → `roomList.js**`: `201 Created`（作成されたルーム情報）を返し、`roomList.js` が一覧を再描画して完了する。

#### ② 入室（および再入室）の処理トレース

1. **[ブラウザ] `roomList.js**`: 一覧からルーム選択後、パスワードを入力し `sessionStorage` の `v2_tab_id` と共に `POST /chat/v2/api/rooms/:roomId/join` を送信する。
2. **[入口] `chatV2Router.ts**`: `seatService.joinRoom(roomId, tabId, password)` を呼び出す。
3. **[業務] `seatService.ts**`:
* `passwordUtil.checkAttemptLimit()` で試行制限中でないか確認。
* トランザクション開始後、`roomModel.findRoomByIdForUpdate(roomId)` でルーム行をロックし、開催中であることを確認。
* `passwordUtil.verifyPassword()` でパスワードを照合。
* `seatModel.findOccupiedSeatByTab(roomId, tabId)` を確認し、未着席なら `seatModel.countOccupiedSeats(roomId)` が5未満であることを確認の上、`seatModel.insertSeat()` で着席を確保・コミット。


4. **[画面遷移] `roomList.js` → `roomChat.js**`: 返却された `seatToken` を `sessionStorage` に保存し、`/chat/v2/rooms/:roomId` へ遷移する。
5. **[ルーム初期化] `roomChat.js` → `chatV2Router.ts` → `messageService.ts` & `socketClient.js**`:
* `roomChat.js` が `POST /rejoin` を呼び出して最新20件履歴を取得・描画し、同時に `socketClient.js` が `v2:join_channel` を送信して `chatV2Socket.ts`（内部で `seatService.verifySeatToken()` を実行）経由でSocket.IOチャンネルに参加完了する。



#### ③ メッセージ投稿の処理トレース

1. **[ブラウザ] `roomChat.js**`: 投稿フォーム送信時、空文字チェック後に `seatToken` をヘッダに付与して `POST /chat/v2/api/rooms/:roomId/messages` を送信する。
2. **[入口] `chatV2Router.ts**`: `messageService.postMessage(roomId, seatToken, content)` を呼び出す。
3. **[業務] `messageService.ts**`:
* `seatService.verifyActiveSeat(roomId, seatToken)` で入室資格とルーム有効期限を検証。
* `messageModel.insertMessage(roomId, seat.id, seat.senderLabel, content)` でNeonへ永続化。
* 保存成功後、`chatV2Socket.broadcastNewMessage(roomId, savedMessage)` を呼び出し、Redis Adapter経由で `chat_v2:{roomId}` 全員へ `v2:new_message` を配信する。


4. **[受信描画] `socketClient.js` → `roomChat.js**`: `v2:new_message` を受け取り、`roomChat.js` が `renderedMessageIds` で重複確認のうえ画面末尾へ1件追加して完了する。

#### ④ 明示的退出の処理トレース

1. **[ブラウザ] `roomChat.js**`: 「退出する」ボタン押下時、`seatToken` を付与して `POST /chat/v2/api/rooms/:roomId/leave` を送信する。
2. **[入口] `chatV2Router.ts**`: `seatService.leaveRoom(roomId, seatToken)` を呼び出す。
3. **[業務] `seatService.ts**`: `seatModel.releaseSeatByTokenHash(roomId, tokenHash)` を実行し、該当席の `status` を `'released'` に更新する（即座に空席が1つ増える）。
4. **[終了処理] `roomChat.js` & `socketClient.js**`: 応答受信後、`socketClient.js` の接続を切断し、`sessionStorage` の `seatToken` と画面の履歴メモリを破棄して一覧画面 `/chat/v2/` へ遷移完了する。

---

## 8. 確認事項一覧（実装着手前の確認リスト）

既存リポジトリおよび環境設定から読み取れなかった以下の項目は、実装開始前に確認して確定する。

1. **要確認（ルーティング）**: `index.ts` における既存 `/chat` のルーター登録方法（`/chat` 以下のサブパスがワイルドカードで捕捉されていないか、`express.Router()` のマウント順序）。
2. **要確認（認証）**: 既存アプリ全体に認証ミドルウェア（Basic認証・ログインセッション等）が導入されているか否か。
3. **要確認（EJS・静的ファイル構成）**: 既存EJSテンプレートの配置ディレクトリ（`views/` または `src/views/`）と、`express.static` の公開ディレクトリパス（`public/` 等）。
4. **要確認（DB接続モジュール）**: `db.ts` がエクスポートしているオブジェクトの形式（`pg.Pool` インスタンスか、クエリ実行ヘルパー関数か、トランザクション用 `pool.connect()` が利用可能か）。
5. **要確認（Vercel・Redis環境）**: `vercel.json` のビルド・ルーティング設定、既存のSocket.IOの初期化位置、および検証環境でRedis（Upstash等）の接続URLを発行可能か否か。