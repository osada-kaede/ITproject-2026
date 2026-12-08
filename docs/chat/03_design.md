# リアルタイムチャット機能 設計書 (`03_design.md`)

## 1. 設計項目と要件の対応一覧

| 設計ID | 対応要件ID | 設計概要 |
| :--- | :--- | :--- |
| **DES-CHAT-001** | `REQ-CHAT-001` | チャット画面のルーティング・EJSテンプレート・静的JS配信構成 |
| **DES-CHAT-002** | `REQ-CHAT-001`, `REQ-CHAT-003` | `index.ts` における `http.createServer(app)` と `Socket.IO` サーバーの統合 |
| **DES-CHAT-003** | `REQ-CHAT-002`, `REQ-CHAT-003`, `REQ-CHAT-009` | HTTP API・Socket.IO イベント仕様（`chat:join`, `chat:send`, `chat:message`, `chat:presence`, `chat:heartbeat`） |
| **DES-CHAT-004** | `REQ-CHAT-004`, `REQ-CHAT-005` | Neon DB テーブル設計（`chat_messages` / `chat_room_members`）および SQL クエリ方針 |
| **DES-CHAT-005** | `REQ-CHAT-003`, `REQ-CHAT-005` | 入室・初期履歴20件取得・新着配信の統合（ID重複排除）および再接続フロー |
| **DES-CHAT-006** | `REQ-CHAT-006`, `REQ-CHAT-007`, `REQ-CHAT-008` | 単一・複数インスタンス対応の共有定員管理（最大5名・排他ロック・ハートビート回収）とDB差分同期設計 |
| **DES-CHAT-007** | `REQ-CHAT-009`, `REQ-CHAT-010` | 入力バリデーション・XSS対策・例外ハンドリング・404影響確認 |

---

## 2. アーキテクチャ・ファイル責務とルーティング構成 (`DES-CHAT-001`, `DES-CHAT-002`)

### 2.1. レイヤー構成と責務（既存 `src/apps/ai/v2/` 踏襲）
本リポジトリでは `local.ts` は使用せず、`index.ts` を単一のサーバー起動エントリーポイントとする。

| ファイルパス | 役割・責務 |
| :--- | :--- |
| `index.ts` | `createServer(app)` で HTTP サーバーを生成し、Socket.IO をアタッチして `PORT`（既定 `3000`）で単一待機する。`/chat` および `/api/chat` ルーターをマウントする。 |
| `src/apps/chat/chatRouter.ts` | 画面表示用 `chatPageRouter`（`GET /chat`, `GET /chat/`）および補助API用 `chatApiRouter`（`GET /api/chat/messages`）のルーティング定義。 |
| `src/apps/chat/chatController.ts` | HTTP リクエストのパラメータ検証、EJS レンダリング、参加資格（`socketId` + `joinToken`）照合付き履歴JSONレスポンス制御。 |
| `src/apps/chat/chatService.ts` | Socket.IO の接続・入室（定員チェック・`joinToken` 発行）・投稿検証・DB保存呼び出し・ルーム配信・切断時の席解放、および複数インスタンス間DBポーリング同期の制御。 |
| `src/apps/chat/chatModel.ts` | `pool`（`db.ts`）を用いた `chat_messages` および `chat_room_members` へのパラメータ化 SQL 実行。 |
| `views/chat/index.ejs` | チャットUI・満席時案内UI・切断ステータス表示の EJS テンプレート。 |
| `public/chat/chat.js` | Socket.IO クライアント接続、入室要求、履歴と新着のID統合描画（`textContent`）、ハートビート送信、再接続制御。 |
| `sql/chat/040_create_chat_messages.sql` | `chat_messages` と `chat_room_members` テーブルおよびインデックス定義。 |

### 2.2. URL・ミドルウェア登録順と 404・既存ルートへの影響
`index.ts` における登録順は以下の通りとする。

1. 共通ミドルウェア（既存通り）:
   - `express.urlencoded({ extended: true })`
   - `express.json({ limit: '16kb' })`
   - `express.static(path.join(process.cwd(), 'public'))` → `/chat/chat.js` を自動配信
   - Socket.IO サーバー初期化時に `/socket.io/socket.io.js` が自動配信される
2. 既存ルート（変更なし）:
   - `app.use('/api/ai/v2', aiV2Router)`
   - `app.get('/', ...)`
   - `app.get('/api/db-check', ...)`
   - `app.get('/ai/v2', ...)` / `app.get('/ai/v2/', ...)`
3. チャットルート追加（既存ルートの後・404処理より前に配置）:
   - `app.use('/chat', chatPageRouter)` → `GET /chat`, `GET /chat/`
   - `app.use('/api/chat', chatApiRouter)` → `GET /api/chat/messages`
4. **404・共通エラーハンドラーへの影響**:
   - 現行 `index.ts` にカスタム404ミドルウェアが未定義の場合は Express 標準の 404 応答が動作し、将来的に末尾へ 404 ハンドラーを追加する場合も `/chat`・`/api/chat` の後に配置されるため干渉しない。
   - `/chat` 配下の存在しないサブパス（例: `GET /chat/unknown`）は `chatPageRouter` に定義がないため自然に 404 へフォールスルーする。
5. **サーバー起動の統合（二重待機防止）**:
   - 従来の `app.listen(port, ...)` を削除し、`const httpServer = createServer(app);` と `initChatSocket(httpServer);` のうえで `httpServer.listen(port, ...)` に一本化する。

---

## 3. HTTP API・Socket.IO イベント仕様 (`DES-CHAT-003`)

### 3.1. HTTP エンドポイント一覧と参加資格検証
| メソッド | パス | 認可・参加資格検証 | 正常応答 | エラー応答 |
| :--- | :--- | :--- | :--- | :--- |
| `GET` | `/chat` (`/` 含む) | なし（画面枠を返却。実データの閲覧・投稿資格は Socket 入室時に判定） | `200 OK` (`views/chat/index.ejs`) | `500`（テンプレートエラー時） |
| `GET` | `/api/chat/messages` | クエリ `roomId`（既定 `'general'`）、`socketId`、および `joinToken`（`chat:join` 成功時に発行されるランダムトークン）を受け取り、DBの `chat_room_members` で `(socket_id, room_id, join_token)` が一致し、かつ `last_seen_at` が有効期限内である場合のみ許可 | `200 OK` `{ items: ChatMessage[] }` | `400`（不正パラメータ）, `403`（未入室・トークン不一致・満席拒否）, `500`（DB障害） |

### 3.2. Socket.IO イベント一覧（接続とルーム参加の分離）
- **接続 (`connection`)**: ブラウザが `io()` で接続した時点では「未入室状態（`socket.data.joinedRoomId = undefined`）」とする。この段階では履歴送信・ルーム配信の対象外であり、投稿も受け付けない。
- **ルーム参加 (`chat:join`)**: クライアントが接続確立後に `chat:join` を送信し、サーバーが `roomId` 検証と定員チェック（最大5名）を通過させた時点ではじめて `socket.join(roomId)` し「入室済み状態」へ遷移する。

| イベント名 | 方向 | Payload 構造 | ack / 応答仕様 | 失敗時の挙動 |
| :--- | :--- | :--- | :--- | :--- |
| `chat:join` | Client → Server | `{ roomId?: string }`（省略時は `'general'`） | ack: `{ ok: true, roomId: string, joinToken: string, messages: ChatMessage[], memberCount: number, maxMembers: 5 }` または `{ ok: false, reason: 'FULL' \| 'INVALID_ROOM' \| 'ERROR', message: string }` | 満席（`FULL`）時は `socket.join` せず履歴も返さない。クライアントは満席UIを表示。 |
| `chat:send` | Client → Server | `{ username: string, comment: string }` | ack: `{ ok: true, item: ChatMessage }` または `{ ok: false, message: string }` | 未入室・検証エラー・DB障害時は DB保存せず `ok: false` を返し、他者へ配信しない。 |
| `chat:message` | Server → Room | `{ item: ChatMessage }` | なし（ブロードキャスト） | ルーム入室済みの全クライアント（送信者本人含む）へ配信。 |
| `chat:presence` | Server → Room | `{ roomId: string, memberCount: number, maxMembers: 5 }` | なし（任意・現在人数表示更新用） | 入室・退出時に同一ルームへ現在人数を通知。 |
| `chat:heartbeat` | Client → Server | `{ roomId: string }` | なし（20秒間隔で送信） | 入室済み接続のみ `chat_room_members.last_seen_at` を更新し、異常終了席の回収を防ぐ。 |

---

## 4. データベース設計 (`DES-CHAT-004`)

### 4.1. テーブル定義 (`sql/chat/040_create_chat_messages.sql`)

#### ① `chat_messages`（チャット履歴テーブル）
| 列名 | 型 | 制約 | 説明 |
| :--- | :--- | :--- | :--- |
| `id` | `BIGSERIAL` | `PRIMARY KEY` | 投稿ID（時系列順序の確定および重複排除に使用） |
| `room_id` | `VARCHAR(50)` | `NOT NULL DEFAULT 'general'` | ルーム識別子 |
| `username` | `VARCHAR(20)` | `NOT NULL` | 投稿者名（1〜20文字） |
| `comment` | `VARCHAR(200)` | `NOT NULL` | コメント本文（1〜200文字） |
| `created_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` | 投稿日時 |
- **インデックス**: `CREATE INDEX idx_chat_messages_room_id_id ON chat_messages (room_id, id DESC);`

#### ② `chat_room_members`（共有定員・入室資格管理テーブル）
複数インスタンス（複数プロセス）間で「1ルーム最大5名」を厳密に守り、かつ HTTP 履歴取得APIの参加資格を検証するための共有管理テーブル。
| 列名 | 型 | 制約 | 説明 |
| :--- | :--- | :--- | :--- |
| `socket_id` | `VARCHAR(64)` | `PRIMARY KEY` | Socket.IO の接続ID |
| `room_id` | `VARCHAR(50)` | `NOT NULL DEFAULT 'general'` | 参加中ルームID |
| `join_token` | `VARCHAR(64)` | `NOT NULL` | 入室許可時に発行する一時検証トークン |
| `instance_id` | `VARCHAR(64)` | `NOT NULL` | 接続を受け持っているサーバープロセス識別子 |
| `joined_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` | 入室日時 |
| `last_seen_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` | 最終生存確認日時（ハートビート更新用） |
- **インデックス**: `CREATE INDEX idx_chat_room_members_room_id ON chat_room_members (room_id);`

### 4.2. SQL クエリ方針（パラメータ化と最新20件の昇順取得）
すべてのクエリでプレースホルダ（`$1`, `$2`...）を使用し、SQLインジェクションを防止する。
- **最新20件の古い順取得**（`aiV2Model.ts` と同じサブクエリ方式）:
  ```sql
  SELECT id::int, room_id, username, comment, created_at
  FROM (
    SELECT id, room_id, username, comment, created_at
    FROM chat_messages
    WHERE room_id = $1
    ORDER BY id DESC
    LIMIT 20
  ) sub
  ORDER BY id ASC;
  ```
- **差分同期用取得（複数インスタンス間）**:
  ```sql
  SELECT id::int, room_id, username, comment, created_at
  FROM chat_messages
  WHERE room_id = $1 AND id > $2
  ORDER BY id ASC
  LIMIT 50;
  ```

---

## 5. シーケンス・クライアント状態管理 (`DES-CHAT-005`)

### 5.1. 入室〜履歴表示〜投稿〜配信の順序
1. **入室**: ブラウザ接続後、`socket.emit('chat:join', { roomId }, callback)` を実行。
2. **サーバー席確保・履歴返却**: サーバーがDBトランザクションで定員枠（最大5）を確保し、`joinToken` と最新20件を取得して `ack` で返す。
3. **二重表示・欠落防止（ID統合ロジック）**:
   - クライアント側は受信済みメッセージIDを `Set<number>`（`renderedIds`）およびメッセージ配列（`messagesStore`）で管理する。
   - 初期履歴（`messages`）、送信成功時の `ack.item`、および `chat:message` で届いた新着はすべて共通の描画関数 `upsertMessages(items)` を通す。
   - `renderedIds.has(item.id)` が `true` の場合はスキップし、`false` の場合のみ追加して `id` 昇順で描画する。これにより「履歴取得と同時刻に届いた新着の重複」「送信者本人の二重表示」「複数インスタンスポーリングによる再受信」のすべてで1件のみ表示される。
4. **切断と再入室（リスナー重複防止）**:
   - イベントリスナー（`socket.on('connect', ...)`, `socket.on('disconnect', ...)`, `socket.on('chat:message', ...)`, `socket.on('chat:presence', ...)`）は画面初期化時に**1回だけ**登録し、`connect` ハンドラ内ではリスナー再登録を行わない。
   - `disconnect` 時は送信ボタン・入力欄を `disabled` にし、「サーバーから切断されました。再接続中...」を表示する。
   - 自動再接続（`connect` 再発火）時に再度 `chat:join` を実行し、入室許可されれば最新20件を再取得して `upsertMessages` で反映する。満席になっていた場合は満席画面へ切り替える。

---

## 6. 単一・複数インスタンスの定員管理と同期 (`DES-CHAT-006`)

### 6.1. 原子的（アトミック）な定員チェックと席の確保
複数プロセス（例: ポート `3000` と `3001`）へ同時に入室要求が来ても6人目が入れないよう、PostgreSQL のトランザクションとアドバイザリロック（`pg_advisory_xact_lock`）を使用する。
1. `BEGIN`
2. `SELECT pg_advisory_xact_lock(hashtext($1));`（`room_id` 単位で排他ロックを取得し、同時入室判定を直列化）
3. 期限切れセッションの回収: `DELETE FROM chat_room_members WHERE room_id = $1 AND last_seen_at < NOW() - INTERVAL '60 seconds';`
4. 同一 `socket_id` の既存行があれば削除（再入室時の重複防止）: `DELETE FROM chat_room_members WHERE socket_id = $2;`
5. 現在人数カウント: `SELECT COUNT(*)::int AS cnt FROM chat_room_members WHERE room_id = $1;`
6. `cnt >= 5` の場合は `ROLLBACK` して `{ ok: false, reason: 'FULL' }` を返却。
7. `cnt < 5` の場合は `INSERT INTO chat_room_members (socket_id, room_id, join_token, instance_id) VALUES ($1, $2, $3, $4);` を実行して `COMMIT` し、更新後の参加人数（`cnt + 1`）を返す。

### 6.2. 席の解放と異常終了時の回収
- **正常切断 (`disconnect`)**: `DELETE FROM chat_room_members WHERE socket_id = $1;` を即座に実行し、残存人数をルームへ通知する。
- **プロセス異常終了・強制切断**: クライアントが20秒ごとに `chat:heartbeat` を送り、`last_seen_at` を更新する。60秒以上更新がないレコードは次回の入室判定時に自動回収される。また、サーバーの正常終了シグナル（`SIGINT` / `SIGTERM`）受信時には `DELETE FROM chat_room_members WHERE instance_id = $1;` で自インスタンスの席を一括解放する。
- **DB障害時**: 定員確認クエリが失敗した場合は安全側（フェイルクローズ）に倒し、入室を許可せずエラーメッセージを返す。

### 6.3. 複数インスタンス間のメッセージ同期
- サーバー起動時に `SELECT COALESCE(MAX(id), 0)::int AS max_id FROM chat_messages` を取得し、インスタンス内の `lastBroadcastId` を初期化する。
- 同一インスタンス内の参加者へは `chat:send` 保存直後に `io.to(roomId).emit('chat:message', { item })` で即時配信し、`lastBroadcastId = Math.max(lastBroadcastId, item.id)` を更新する。
- 別インスタンス（別プロセス）に接続している参加者へも届くよう、各インスタンスは **1.5秒間隔** で `chat_messages` から自インスタンスに現在入室中のルームの差分レコード（`id > lastBroadcastId`）をポーリング取得し、`io.to(roomId).emit('chat:message', { item })` で配信する。
- **複数台検証手順**: `PORT=3000 npm run dev` と `PORT=3001 npm run dev` を別ターミナルで同時起動し、同じ `DATABASE_URL` を向けて2つのブラウザから接続・検証する。

---

## 7. セキュリティ・入力検証・エラーハンドリング (`DES-CHAT-007`)

### 7.1. 入力検証ルール（サーバー側 `chatService.ts`）
`aiV2Controller.ts` と同様に `Array.from(str).length` で Unicode コードポイント数を計測する。
1. **ルームID検証 (`chat:join`)**:
   - 未指定時は `'general'` とする。指定された場合は文字列かつ `/^[a-zA-Z0-9_-]{1,50}$/` に一致することを検証し、不一致なら `{ ok: false, reason: 'INVALID_ROOM', message: 'ルームIDは半角英数字・ハイフン・アンダースコア（1〜50文字）で指定してください。' }` を返す。
2. **投稿入力検証 (`chat:send`)**:
   - `socket.data.joinedRoomId` が存在すること（未入室送信の拒否）。
   - `payload` がオブジェクトであり、`typeof payload.username === 'string'` かつ `typeof payload.comment === 'string'` であること。
   - `const username = payload.username.trim()` の長さが `1` 以上 `20` 以下であること。
   - `const comment = payload.comment.trim()` の長さが `1` 以上 `200` 以下であること。

### 7.2. XSS対策・秘密情報管理
- **EJS**: 初期値や固定文言の出力は `<%= ... %>` を使用し、`<%- ... %>`（非エスケープ出力）は使用しない。
- **ブラウザJS (`public/chat/chat.js`)**: ユーザー名・日時・コメントの描画にはすべて `element.textContent = ...` を使用する。`<script>alert(1)</script>` 等のHTMLタグ風文字列もそのままテキストとして描画される。
- **環境変数**: `DATABASE_URL` や `PORT` はサーバー側でのみ参照し、クライアントへ渡さない。

### 7.3. エラー処理方針
- **HTTPルート**: `try / catch` で捕捉し、HTML画面エラー時はステータス `500` でエラー表示、APIエラー時は `{ error: string }` の JSON を返却する。
- **Socket.IO イベント**: 各イベントハンドラ全体を `try / catch` で囲み、エラー発生時は `console.error` に詳細を出力したうえで、プロセスを落とさずに `ack({ ok: false, message: 'サーバーエラーが発生しました。時間をおいて再度お試しください。' })` をクライアントへ返す。

---

## 8. 前提・配置環境に関する制約事項
- **前提1（人数カウント）**: 本アプリケーションは認証機能を持たないため、同時参加上限5名は「1 Socket接続 ＝ 1席」として管理する。
- **前提2（Vercel サーバーレス環境の制約と切り分け）**:
  - クライアント側 `io()` は既定の `transports: ['polling', 'websocket']` を維持し、プロキシ環境等でも接続できるよう配慮する。
  - ただし、Vercel Functions は常時稼働の WebSocket サーバーを保持できず、また複数サーバーレス関数間で HTTP long-polling のインメモリセッションが共有されない制約がある。そのため、リアルタイムチャットの本検証は **ローカル環境および常時稼働 Node.js プロセス（別ポートでの2プロセス並列起動含む）** で実施し、Vercel 環境へ配置する場合は「WebSocket / Stateful Polling 非対応による制限」として切り分ける。