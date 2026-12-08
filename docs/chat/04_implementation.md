# リアルタイムチャット機能 実装手順書 (`04_implementation.md`)

## 0. 全体構成と実装の進め方

本手順書は、`02_requirements.md`（要件定義書）および `03_design.md`（設計書）に基づき、既存の Express / TypeScript / EJS / Neon（PostgreSQL）アプリケーションへリアルタイムチャット機能（`/chat`）を追加するための実装手順書である。

### 0.1. 既存プロジェクト前提（確認済み事項）
- **起動エントリーポイント**: `index.ts`（`local.ts` は存在しない）
- **npm スクリプト** (`package.json`):
  - 開発サーバー起動: `npm run dev`（`tsx watch ./index.ts`）
  - TypeScript ビルド: `npm run build`（`tsc`）
  - 本番ビルド起動: `npm start`（`node ./dist/index.js`）
- **DB接続共通モジュール**: `db.ts` の `export const pool`（環境変数 `DATABASE_URL` を使用）
- **チャット機能で新規作成・変更するファイル一覧**:
  1. `sql/chat/040_create_chat_messages.sql`（新規：テーブル・インデックス定義）
  2. `src/apps/chat/chatModel.ts`（新規：DB保存・最新20件取得・原子的定員管理・差分取得）
  3. `src/apps/chat/chatController.ts`（新規：`/chat` 画面描画・`/api/chat/messages` 参加資格検証付き履歴取得）
  4. `src/apps/chat/chatRouter.ts`（新規：画面用・API用ルーター定義）
  5. `src/apps/chat/chatService.ts`（新規：Socket.IO 制御・入力検証・配信・DB同期・終了時クリーンアップ）
  6. `views/chat/index.ejs`（新規：チャット画面・満席制限画面・エラーバナー）
  7. `public/chat/chat.js`（新規：Socket.IO クライアント・ID重複排除描画・ハートビート・再接続同期）
  8. `index.ts`（変更：`/chat` と `/api/chat` マウント、`createServer(app)` と Socket.IO 統合）

### 0.2. 実装工程（A〜E の5段階）
- **工程A**: 既存アプリの動作確認、作業ブランチ作成、`socket.io` の追加、`/chat` と接続ログの確認
- **工程B**: 検証用 Neon への SQL 適用、`chatModel.ts` の実装とビルド確認
- **工程C**: `chatRouter.ts`・`chatController.ts`・`chatService.ts`・`index.ejs`・`chat.js` の基本実装と2タブ双方向送受信の確認
- **工程D**: 1ルーム5名定員制限・6人目拒否・切断時の席解放・再入室同期・異常系表示の確認
- **工程E**: 複数インスタンス（2プロセス別ポート起動）同期・同時入室競合テスト・既存機能の回帰確認

---

## 工程A: 既存アプリの動作確認・環境準備・Socket.IO 接続確認

### 1. 目的と対応ID
- **目的**: 作業用ブランチで `socket.io` パッケージを導入し、`index.ts` の HTTP サーバーと Socket.IO を統合したうえで、`/chat` の初期表示と Socket 接続確立を確認する。
- **対応ID**: `REQ-CHAT-001` / `DES-CHAT-001`, `DES-CHAT-002`

### 2. 対象ファイル
- `package.json` / `package-lock.json`（更新）
- `src/apps/chat/chatRouter.ts`（新規作成）
- `src/apps/chat/chatController.ts`（新規作成）
- `src/apps/chat/chatService.ts`（新規作成：接続確認用最小版）
- `views/chat/index.ejs`（新規作成：接続確認用最小版）
- `public/chat/chat.js`（新規作成：接続確認用最小版）
- `index.ts`（変更）

### 3. コマンドと実行場所
プロジェクトルート（`package.json` があるディレクトリ）のターミナルで実行する。

```bash
# 1. 作業用ブランチが feature/chat であることを確認（未作成なら git checkout -b feature/chat）
git branch

# 2. socket.io をインストール（v4系は TypeScript 型定義を内蔵）
npm install socket.io

# 3. インストールされたバージョン確認
npm list socket.io
```

### 4. 最小確認用コード

#### ① `views/chat/index.ejs`（工程A確認用）
```html
<!DOCTYPE html>
<html lang="ja">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>リアルタイムチャット（接続確認）</title>
</head>
<body>
  <h1>リアルタイムチャット</h1>
  <p id="connectionStatus">接続確認中...</p>
  <p><a href="/">TOPへ戻る</a></p>

  <script src="/socket.io/socket.io.js"></script>
  <script src="/chat/chat.js"></script>
</body>
</html>
```

#### ② `public/chat/chat.js`（工程A確認用）
```javascript
const statusEl = document.getElementById('connectionStatus');
const socket = io();

socket.on('connect', () => {
  console.log('Socket connected:', socket.id);
  if (statusEl) {
    statusEl.textContent = `接続完了 (Socket ID: ${socket.id})`;
  }
});

socket.on('connect_error', (err) => {
  console.error('Socket connect_error:', err);
  if (statusEl) {
    statusEl.textContent = '接続に失敗しました。';
  }
});
```

#### ③ `src/apps/chat/chatController.ts`（工程A確認用）
```typescript
import { Request, Response } from 'express';

export function renderChatPage(req: Request, res: Response): void {
  const rawRoom = typeof req.query.room === 'string' ? req.query.room.trim() : '';
  const roomId = /^[a-zA-Z0-9_-]{1,50}$/.test(rawRoom) ? rawRoom : 'general';
  res.render('chat/index', { roomId });
}
```

#### ④ `src/apps/chat/chatRouter.ts`（工程A確認用）
```typescript
import { Router } from 'express';
import { renderChatPage } from './chatController';

export const chatPageRouter = Router();

chatPageRouter.get('/', renderChatPage);
```

#### ⑤ `src/apps/chat/chatService.ts`（工程A確認用）
```typescript
import { Server as HttpServer } from 'node:http';
import { Server } from 'socket.io';

export function initChatSocket(httpServer: HttpServer): Server {
  const io = new Server(httpServer);

  io.on('connection', (socket) => {
    console.log('chat connected:', socket.id);
    socket.on('disconnect', (reason) => {
      console.log('chat disconnected:', socket.id, reason);
    });
  });

  return io;
}
```

#### ⑥ `index.ts`（HTTPサーバーと Socket.IO の統合）
従来の `app.listen(...)` を削除し、`createServer(app)` に一本化する。
```typescript
import express, { Request, Response } from 'express';
import { createServer } from 'node:http';
import path from 'path';
import { pool } from './db';
import { aiV2Router } from './src/apps/ai/v2/aiV2Router';
import { chatPageRouter } from './src/apps/chat/chatRouter';
import { initChatSocket } from './src/apps/chat/chatService';

const app = express();
const port: number = Number(process.env.PORT) || 3000;

// ------------------------------
// Expressの基本設定
// ------------------------------
app.use(express.urlencoded({ extended: true }));
app.use(express.json({ limit: '16kb' }));
app.use(express.static(path.join(process.cwd(), 'public')));
app.use('/api/ai/v2', aiV2Router);
app.set('view engine', 'ejs');
app.set('views', path.join(process.cwd(), 'views'));

// ------------------------------
// ルーティング
// ------------------------------
app.get('/', (req: Request, res: Response): void => {
  res.send('20261208 Hello World! test');
});

app.get('/api/db-check', async (_req, res) => {
  try {
    const result = await pool.query('SELECT 1 AS connection_test');
    res.json({
      status: 'ok',
      database: result.rows[0].connection_test === 1 ? 'connected' : 'error',
    });
  } catch (error) {
    console.error('DB接続確認に失敗しました', error);
    res.status(503).json({ status: 'error', database: 'unavailable' });
  }
});

app.get('/ai/v2', (_req: Request, res: Response): void => {
  res.render('ai/v2/index');
});
app.get('/ai/v2/', (_req: Request, res: Response): void => {
  res.render('ai/v2/index');
});

// チャット画面ルーティング
app.use('/chat', chatPageRouter);

// ------------------------------
// サーバー起動（HTTP + Socket.IO 単一待機）
// ------------------------------
const httpServer = createServer(app);
initChatSocket(httpServer);

httpServer.listen(port, (): void => {
  console.log(`Server started: http://localhost:${port}`);
});
```

### 5. 確認操作と期待結果
- **コマンド**: `npm run dev` を実行し、ブラウザで `http://localhost:3000/chat` を開く。
- **期待結果**:
  1. 画面に「リアルタイムチャット」と「接続完了 (Socket ID: ...)」が表示される。
  2. サーバー側ターミナルに `chat connected: <socket.id>` が表示される。
  3. ブラウザの開発者ツール → Network タブで `/socket.io/?EIO=4&transport=polling...` および `websocket`（101 Switching Protocols）が成功している。
  4. タブを閉じるとターミナルに `chat disconnected: <socket.id> transport close` が表示される。

### 6. つまずいたときの切り分け
- **`/chat` が 404 になる**: `index.ts` に `app.use('/chat', chatPageRouter)` が保存されているか確認する。
- **`io is not defined` になる**: `views/chat/index.ejs` で `<script src="/socket.io/socket.io.js"></script>` が `chat.js` より先に読み込まれているか確認する。
- **`EADDRINUSE` が出る**: `index.ts` に古い `app.listen` が残っていないか確認する。

---

## 工程B: 検証用 Neon への SQL 適用と `chatModel.ts` の実装

### 1. 目的と対応ID
- **目的**: 検証用 Neon（PostgreSQL）にチャット履歴テーブル（`chat_messages`）と共有定員・入室資格テーブル（`chat_room_members`）を作成し、DB操作を担う `src/apps/chat/chatModel.ts` を完成させる。
- **対応ID**: `REQ-CHAT-004`, `REQ-CHAT-005`, `REQ-CHAT-006`, `REQ-CHAT-008` / `DES-CHAT-004`, `DES-CHAT-006`

### 2. 新規作成ファイル
- `sql/chat/040_create_chat_messages.sql`
- `src/apps/chat/chatModel.ts`

### 3. SQL ファイル定義と Neon への適用手順
1. プロジェクト内に `sql/chat/040_create_chat_messages.sql` を以下の内容で保存する。
2. Neon の管理画面（SQL Editor）を開き、`.env` の `DATABASE_URL` に対応する検証用ブランチを選択して SQL 全文を貼り付けて **Run** を実行する。

#### `sql/chat/040_create_chat_messages.sql`
```sql
-- チャットメッセージ履歴テーブル
CREATE TABLE IF NOT EXISTS chat_messages (
  id BIGSERIAL PRIMARY KEY,
  room_id VARCHAR(50) NOT NULL DEFAULT 'general',
  username VARCHAR(20) NOT NULL,
  comment VARCHAR(200) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_chat_messages_room_id_id
  ON chat_messages (room_id, id DESC);

-- ルーム同時参加定員（最大5名）および入室資格管理テーブル
CREATE TABLE IF NOT EXISTS chat_room_members (
  socket_id VARCHAR(64) PRIMARY KEY,
  room_id VARCHAR(50) NOT NULL DEFAULT 'general',
  join_token VARCHAR(64) NOT NULL,
  instance_id VARCHAR(64) NOT NULL,
  joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_chat_room_members_room_id
  ON chat_room_members (room_id);
```

### 4. `src/apps/chat/chatModel.ts`（完成版コード）
既存の `db.ts` から `pool` をインポートし、トランザクション・排他ロック（`pg_advisory_xact_lock`）による原子的定員管理と、パラメータ化クエリによるメッセージ保存・取得を実装する。

```typescript
import { pool } from '../../../db';

export const MAX_ROOM_MEMBERS = 5;

export interface ChatMessage {
  id: number;
  room_id: string;
  username: string;
  comment: string;
  created_at: string;
}

export type JoinRoomResult =
  | { ok: true; memberCount: number }
  | { ok: false; reason: 'FULL' };

/**
 * メッセージを1件保存し、DB確定後のレコードを返す
 */
export async function createChatMessage(
  roomId: string,
  username: string,
  comment: string
): Promise<ChatMessage> {
  const result = await pool.query<ChatMessage>(
    `INSERT INTO chat_messages (room_id, username, comment)
     VALUES ($1, $2, $3)
     RETURNING id::int AS id, room_id, username, comment, created_at`,
    [roomId, username, comment]
  );
  return result.rows[0];
}

/**
 * 指定ルームの最新N件（既定20件）を取得し、古い順（id ASC）に並べて返す
 */
export async function getRecentChatMessagesAsc(
  roomId: string,
  limit = 20
): Promise<ChatMessage[]> {
  const result = await pool.query<ChatMessage>(
    `SELECT id::int AS id, room_id, username, comment, created_at
     FROM (
       SELECT id, room_id, username, comment, created_at
       FROM chat_messages
       WHERE room_id = $1
       ORDER BY id DESC
       LIMIT $2
     ) sub
     ORDER BY id ASC`,
    [roomId, limit]
  );
  return result.rows;
}

/**
 * 複数インスタンス同期用：指定IDより新しいメッセージを取得する
 */
export async function getMessagesAfterId(
  roomId: string,
  afterId: number,
  limit = 50
): Promise<ChatMessage[]> {
  const result = await pool.query<ChatMessage>(
    `SELECT id::int AS id, room_id, username, comment, created_at
     FROM chat_messages
     WHERE room_id = $1 AND id > $2
     ORDER BY id ASC
     LIMIT $3`,
    [roomId, afterId, limit]
  );
  return result.rows;
}

/**
 * サーバー起動時用：現在の最大メッセージIDを取得する
 */
export async function getMaxChatMessageId(): Promise<number> {
  const result = await pool.query<{ max_id: number }>(
    `SELECT COALESCE(MAX(id), 0)::int AS max_id FROM chat_messages`
  );
  return result.rows[0]?.max_id ?? 0;
}

/**
 * ルーム単位のトランザクション排他ロックを使い、定員（最大5名）を確認して席を確保する
 */
export async function tryJoinRoomWithLock(
  socketId: string,
  roomId: string,
  joinToken: string,
  instanceId: string
): Promise<JoinRoomResult> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // ルームIDごとのアドバイザリロックで同時入室判定を直列化
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [roomId]);

    // 60秒以上ハートビートがない幽霊セッションを回収
    await client.query(
      `DELETE FROM chat_room_members
       WHERE room_id = $1
         AND last_seen_at < NOW() - INTERVAL '60 seconds'`,
      [roomId]
    );

    // 同一 socket_id の既存レコードがあれば一度削除（再入室時の重複防止）
    await client.query(
      `DELETE FROM chat_room_members WHERE socket_id = $1`,
      [socketId]
    );

    const countRes = await client.query<{ cnt: number }>(
      `SELECT COUNT(*)::int AS cnt
       FROM chat_room_members
       WHERE room_id = $1`,
      [roomId]
    );
    const currentCount = countRes.rows[0]?.cnt ?? 0;

    if (currentCount >= MAX_ROOM_MEMBERS) {
      await client.query('ROLLBACK');
      return { ok: false, reason: 'FULL' };
    }

    await client.query(
      `INSERT INTO chat_room_members (socket_id, room_id, join_token, instance_id)
       VALUES ($1, $2, $3, $4)`,
      [socketId, roomId, joinToken, instanceId]
    );

    await client.query('COMMIT');
    return { ok: true, memberCount: currentCount + 1 };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

/**
 * 切断時に該当ソケットの席を解放し、解放後のルーム参加人数を返す
 */
export async function leaveRoom(socketId: string): Promise<{ roomId: string; memberCount: number } | null> {
  const delRes = await pool.query<{ room_id: string }>(
    `DELETE FROM chat_room_members
     WHERE socket_id = $1
     RETURNING room_id`,
    [socketId]
  );

  const roomId = delRes.rows[0]?.room_id;
  if (!roomId) {
    return null;
  }

  const countRes = await pool.query<{ cnt: number }>(
    `SELECT COUNT(*)::int AS cnt
     FROM chat_room_members
     WHERE room_id = $1`,
    [roomId]
  );
  return {
    roomId,
    memberCount: countRes.rows[0]?.cnt ?? 0,
  };
}

/**
 * ハートビート受信時に最終生存時刻を更新する
 */
export async function touchMemberHeartbeat(socketId: string, roomId: string): Promise<void> {
  await pool.query(
    `UPDATE chat_room_members
     SET last_seen_at = NOW()
     WHERE socket_id = $1 AND room_id = $2`,
    [socketId, roomId]
  );
}

/**
 * HTTP履歴API用：要求元が有効な入室メンバーであるかを検証する
 */
export async function verifyActiveMember(
  socketId: string,
  roomId: string,
  joinToken: string
): Promise<boolean> {
  const result = await pool.query<{ exists: boolean }>(
    `SELECT EXISTS (
       SELECT 1
       FROM chat_room_members
       WHERE socket_id = $1
         AND room_id = $2
         AND join_token = $3
         AND last_seen_at >= NOW() - INTERVAL '60 seconds'
     ) AS exists`,
    [socketId, roomId, joinToken]
  );
  return Boolean(result.rows[0]?.exists);
}

/**
 * サーバー終了時用：自インスタンスが保持していた席を一括解放する
 */
export async function cleanupInstanceMembers(instanceId: string): Promise<void> {
  await pool.query(
    `DELETE FROM chat_room_members WHERE instance_id = $1`,
    [instanceId]
  );
}
```

### 5. 確認操作と期待結果
- **コマンド**: プロジェクトルートで TypeScript の型チェック・ビルドを実行する。
```bash
npm run build
```
- **期待結果**:
  - Neon SQL Editor で `chat_messages` と `chat_room_members` の2テーブルが作成されている。
  - `npm run build` が型エラーなしで終了コード 0 で完了する。

### 6. つまずいたときの切り分け
- **SQL実行後にアプリから「relation "chat_messages" does not exist」が出る**: `.env` の `DATABASE_URL` の接続先ホスト・DB名と、Neon コンソールで SQL を実行したブランチが一致しているか確認する。

---

## 工程C・D・E: サーバー・画面・クライアントの本実装と段階検証

ここから Controller / Router / Service / EJS / クライアントJS を完成版へ更新し、工程C（2タブ送受信）・工程D（5人定員・6人目拒否・切断復帰）・工程E（複数インスタンス同期・回帰確認）を順に検証する。

### 1. `src/apps/chat/chatController.ts`（完成版）
```typescript
import { Request, Response } from 'express';
import { getRecentChatMessagesAsc, verifyActiveMember } from './chatModel';

const ROOM_ID_PATTERN = /^[a-zA-Z0-9_-]{1,50}$/;

export function normalizeRoomId(raw: unknown): string | null {
  if (raw === undefined || raw === null || raw === '') {
    return 'general';
  }
  if (typeof raw !== 'string') {
    return null;
  }
  const trimmed = raw.trim();
  if (!ROOM_ID_PATTERN.test(trimmed)) {
    return null;
  }
  return trimmed;
}

/**
 * GET /chat : チャット画面のレンダリング
 */
export function renderChatPage(req: Request, res: Response): void {
  const roomId = normalizeRoomId(req.query.room) ?? 'general';
  res.render('chat/index', { roomId });
}

/**
 * GET /api/chat/messages : 入室済みメンバー限定の最新20件履歴取得API
 */
export async function handleGetChatMessages(req: Request, res: Response): Promise<void> {
  const roomId = normalizeRoomId(req.query.roomId);
  const socketId = typeof req.query.socketId === 'string' ? req.query.socketId.trim() : '';
  const joinToken = typeof req.query.joinToken === 'string' ? req.query.joinToken.trim() : '';

  if (!roomId || !socketId || !joinToken) {
    res.status(400).json({ error: 'roomId, socketId, joinToken の指定が必要です。' });
    return;
  }

  try {
    const isMember = await verifyActiveMember(socketId, roomId, joinToken);
    if (!isMember) {
      res.status(403).json({ error: 'チャットルームへの入室資格が確認できません。' });
      return;
    }

    const items = await getRecentChatMessagesAsc(roomId, 20);
    res.status(200).json({ items });
  } catch (error) {
    console.error('チャット履歴の取得に失敗しました:', error);
    res.status(500).json({ error: '履歴の取得に失敗しました。時間をおいて再度お試しください。' });
  }
}
```

### 2. `src/apps/chat/chatRouter.ts`（完成版）
```typescript
import { Router } from 'express';
import { handleGetChatMessages, renderChatPage } from './chatController';

export const chatPageRouter = Router();
export const chatApiRouter = Router();

chatPageRouter.get('/', renderChatPage);
chatApiRouter.get('/messages', handleGetChatMessages);
```

### 3. `src/apps/chat/chatService.ts`（完成版：定員5名・検証・配信・複数インスタンスDB同期）
```typescript
import { randomBytes, randomUUID } from 'node:crypto';
import { Server as HttpServer } from 'node:http';
import { Server, Socket } from 'socket.io';
import { normalizeRoomId } from './chatController';
import {
  ChatMessage,
  cleanupInstanceMembers,
  createChatMessage,
  getMaxChatMessageId,
  getMessagesAfterId,
  getRecentChatMessagesAsc,
  leaveRoom,
  MAX_ROOM_MEMBERS,
  touchMemberHeartbeat,
  tryJoinRoomWithLock,
} from './chatModel';

const USERNAME_MIN = 1;
const USERNAME_MAX = 20;
const COMMENT_MIN = 1;
const COMMENT_MAX = 200;
const SYNC_INTERVAL_MS = 1500;

interface SocketSessionData {
  joinedRoomId?: string;
  joinToken?: string;
}

function countCodePoints(str: string): number {
  return Array.from(str).length;
}

function validateSendPayload(
  payload: unknown
): { ok: true; username: string; comment: string } | { ok: false; message: string } {
  if (!payload || typeof payload !== 'object') {
    return { ok: false, message: '送信データの形式が不正です。' };
  }
  const { username, comment } = payload as Record<string, unknown>;

  if (typeof username !== 'string' || typeof comment !== 'string') {
    return { ok: false, message: 'ユーザー名とコメントは文字列で入力してください。' };
  }

  const trimmedUsername = username.trim();
  const trimmedComment = comment.trim();

  const userLen = countCodePoints(trimmedUsername);
  if (userLen < USERNAME_MIN || userLen > USERNAME_MAX) {
    return {
      ok: false,
      message: `ユーザー名は前後空白を除いて${USERNAME_MIN}〜${USERNAME_MAX}文字以内で入力してください。`,
    };
  }

  const commentLen = countCodePoints(trimmedComment);
  if (commentLen < COMMENT_MIN || commentLen > COMMENT_MAX) {
    return {
      ok: false,
      message: `コメントは前後空白を除いて${COMMENT_MIN}〜${COMMENT_MAX}文字以内で入力してください。`,
    };
  }

  return { ok: true, username: trimmedUsername, comment: trimmedComment };
}

export function initChatSocket(httpServer: HttpServer): Server {
  const io = new Server(httpServer);
  const instanceId = `inst-${process.pid}-${randomUUID().slice(0, 8)}`;
  let lastBroadcastId = 0;
  let isSyncRunning = false;

  // 起動時点の最新メッセージIDを取得
  getMaxChatMessageId()
    .then((maxId) => {
      lastBroadcastId = maxId;
    })
    .catch((err) => {
      console.error('初期最大メッセージIDの取得に失敗しました:', err);
    });

  // 複数インスタンス同期用：他プロセスが保存した新着メッセージを1.5秒間隔で差分取得して配信
  const syncTimer = setInterval(async () => {
    if (isSyncRunning) return;
    isSyncRunning = true;

    try {
      // 自インスタンスで現在誰かが入室しているルーム一覧を抽出
      const activeRooms = new Set<string>();
      for (const [, socket] of io.sockets.sockets) {
        const data = socket.data as SocketSessionData;
        if (data.joinedRoomId) {
          activeRooms.add(data.joinedRoomId);
        }
      }

      if (activeRooms.size === 0) {
        return;
      }

      for (const roomId of activeRooms) {
        const newItems = await getMessagesAfterId(roomId, lastBroadcastId, 50);
        for (const item of newItems) {
          if (item.id > lastBroadcastId) {
            lastBroadcastId = item.id;
          }
          io.to(roomId).emit('chat:message', { item });
        }
      }
    } catch (error) {
      console.error('複数インスタンス同期ポーリングエラー:', error);
    } finally {
      isSyncRunning = false;
    }
  }, SYNC_INTERVAL_MS);

  // プロセス終了時のクリーンアップ（タイマー停止 & 自インスタンスの席解放）
  const handleShutdown = async () => {
    clearInterval(syncTimer);
    try {
      await cleanupInstanceMembers(instanceId);
    } catch (err) {
      console.error('終了時の席解放に失敗しました:', err);
    }
  };
  process.once('SIGINT', () => {
    void handleShutdown().finally(() => process.exit(0));
  });
  process.once('SIGTERM', () => {
    void handleShutdown().finally(() => process.exit(0));
  });

  io.on('connection', (socket: Socket) => {
    console.log(`[${instanceId}] chat connected:`, socket.id);

    // 1. ルーム入室要求（席の確保と最新20件の取得）
    socket.on('chat:join', async (payload: unknown, ack?: (res: unknown) => void) => {
      const reply = typeof ack === 'function' ? ack : () => {};

      try {
        const rawRoom =
          payload && typeof payload === 'object'
            ? (payload as Record<string, unknown>).roomId
            : undefined;
        const roomId = normalizeRoomId(rawRoom);

        if (!roomId) {
          reply({
            ok: false,
            reason: 'INVALID_ROOM',
            message: 'ルームIDは半角英数字・ハイフン・アンダースコア（1〜50文字）で指定してください。',
          });
          return;
        }

        const data = socket.data as SocketSessionData;
        // すでに別ルームに入室していた場合は一旦退出
        if (data.joinedRoomId && data.joinedRoomId !== roomId) {
          await socket.leave(data.joinedRoomId);
          const prevLeft = await leaveRoom(socket.id);
          if (prevLeft) {
            io.to(prevLeft.roomId).emit('chat:presence', {
              roomId: prevLeft.roomId,
              memberCount: prevLeft.memberCount,
              maxMembers: MAX_ROOM_MEMBERS,
            });
          }
          data.joinedRoomId = undefined;
          data.joinToken = undefined;
        }

        const joinToken = randomBytes(24).toString('hex');
        const joinResult = await tryJoinRoomWithLock(socket.id, roomId, joinToken, instanceId);

        if (!joinResult.ok) {
          reply({
            ok: false,
            reason: 'FULL',
            message: `現在満席（最大${MAX_ROOM_MEMBERS}名）のため入室できません。空きが出るまでお待ちください。`,
          });
          return;
        }

        const messages: ChatMessage[] = await getRecentChatMessagesAsc(roomId, 20);
        if (messages.length > 0) {
          const latestInHistory = messages[messages.length - 1].id;
          if (latestInHistory > lastBroadcastId) {
            lastBroadcastId = latestInHistory;
          }
        }

        await socket.join(roomId);
        data.joinedRoomId = roomId;
        data.joinToken = joinToken;

        reply({
          ok: true,
          roomId,
          joinToken,
          messages,
          memberCount: joinResult.memberCount,
          maxMembers: MAX_ROOM_MEMBERS,
        });

        io.to(roomId).emit('chat:presence', {
          roomId,
          memberCount: joinResult.memberCount,
          maxMembers: MAX_ROOM_MEMBERS,
        });
      } catch (error) {
        console.error('chat:join 処理エラー:', error);
        reply({
          ok: false,
          reason: 'ERROR',
          message: '入室処理中にサーバーエラーが発生しました。時間をおいて再度お試しください。',
        });
      }
    });

    // 2. メッセージ投稿要求（検証・DB保存・同一ルーム配信）
    socket.on('chat:send', async (payload: unknown, ack?: (res: unknown) => void) => {
      const reply = typeof ack === 'function' ? ack : () => {};

      try {
        const data = socket.data as SocketSessionData;
        const roomId = data.joinedRoomId;
        if (!roomId) {
          reply({
            ok: false,
            message: 'チャットルームに入室していないため送信できません。',
          });
          return;
        }

        const validation = validateSendPayload(payload);
        if (!validation.ok) {
          reply({ ok: false, message: validation.message });
          return;
        }

        const savedItem = await createChatMessage(
          roomId,
          validation.username,
          validation.comment
        );

        if (savedItem.id > lastBroadcastId) {
          lastBroadcastId = savedItem.id;
        }

        // 送信者本人を含む同一ルーム全クライアントへ配信
        io.to(roomId).emit('chat:message', { item: savedItem });
        reply({ ok: true, item: savedItem });
      } catch (error) {
        console.error('chat:send 処理エラー:', error);
        reply({
          ok: false,
          message: 'メッセージの保存または送信に失敗しました。接続状態を確認し、履歴を再確認してください。',
        });
      }
    });

    // 3. ハートビート（生存確認）
    socket.on('chat:heartbeat', async () => {
      try {
        const data = socket.data as SocketSessionData;
        if (data.joinedRoomId) {
          await touchMemberHeartbeat(socket.id, data.joinedRoomId);
        }
      } catch (error) {
        console.error('chat:heartbeat 更新エラー:', error);
      }
    });

    // 4. 切断時の席解放
    socket.on('disconnect', async (reason) => {
      console.log(`[${instanceId}] chat disconnected:`, socket.id, reason);
      try {
        const leftInfo = await leaveRoom(socket.id);
        if (leftInfo) {
          io.to(leftInfo.roomId).emit('chat:presence', {
            roomId: leftInfo.roomId,
            memberCount: leftInfo.memberCount,
            maxMembers: MAX_ROOM_MEMBERS,
          });
        }
      } catch (error) {
        console.error('disconnect 時の席解放エラー:', error);
      }
    });
  });

  return io;
}
```

### 4. `index.ts`（完成版：`/api/chat` もマウント）
```typescript
import express, { Request, Response } from 'express';
import { createServer } from 'node:http';
import path from 'path';
import { pool } from './db';
import { aiV2Router } from './src/apps/ai/v2/aiV2Router';
import { chatApiRouter, chatPageRouter } from './src/apps/chat/chatRouter';
import { initChatSocket } from './src/apps/chat/chatService';

const app = express();
const port: number = Number(process.env.PORT) || 3000;

// ------------------------------
// Expressの基本設定
// ------------------------------
app.use(express.urlencoded({ extended: true }));
app.use(express.json({ limit: '16kb' }));
app.use(express.static(path.join(process.cwd(), 'public')));
app.use('/api/ai/v2', aiV2Router);
app.set('view engine', 'ejs');
app.set('views', path.join(process.cwd(), 'views'));

// ------------------------------
// ルーティング
// ------------------------------
app.get('/', (req: Request, res: Response): void => {
  res.send('20261208 Hello World! test');
});

app.get('/api/db-check', async (_req, res) => {
  try {
    const result = await pool.query('SELECT 1 AS connection_test');
    res.json({
      status: 'ok',
      database: result.rows[0].connection_test === 1 ? 'connected' : 'error',
    });
  } catch (error) {
    console.error('DB接続確認に失敗しました', error);
    res.status(503).json({ status: 'error', database: 'unavailable' });
  }
});

app.get('/ai/v2', (_req: Request, res: Response): void => {
  res.render('ai/v2/index');
});
app.get('/ai/v2/', (_req: Request, res: Response): void => {
  res.render('ai/v2/index');
});

// チャット機能ルーティング
app.use('/chat', chatPageRouter);
app.use('/api/chat', chatApiRouter);

// ------------------------------
// サーバー起動
// ------------------------------
const httpServer = createServer(app);
initChatSocket(httpServer);

httpServer.listen(port, (): void => {
  console.log(`Server started: http://localhost:${port}`);
});
```

### 5. `views/chat/index.ejs`（完成版：XSS防止・満席制限UI・状態バナー）
```html
<!DOCTYPE html>
<html lang="ja">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>リアルタイムチャット - <%= roomId %></title>
  <style>
    body {
      font-family: system-ui, -apple-system, sans-serif;
      max-width: 760px;
      margin: 24px auto;
      padding: 0 16px;
      background-color: #f8fafc;
      color: #1e293b;
    }
    header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      margin-bottom: 16px;
    }
    .nav-links a {
      margin-left: 12px;
      color: #2563eb;
      text-decoration: none;
    }
    .status-bar {
      background: #e2e8f0;
      padding: 10px 14px;
      border-radius: 6px;
      margin-bottom: 16px;
      display: flex;
      justify-content: space-between;
      font-size: 0.9rem;
    }
    .alert-box {
      padding: 12px 16px;
      border-radius: 6px;
      margin-bottom: 16px;
      display: none;
    }
    .alert-error {
      background: #fee2e2;
      color: #991b1b;
      border: 1px solid #fca5a5;
    }
    .alert-full {
      background: #fef3c7;
      color: #92400e;
      border: 1px solid #fcd34d;
      text-align: center;
      padding: 24px;
    }
    .chat-messages {
      background: #ffffff;
      border: 1px solid #cbd5e1;
      border-radius: 8px;
      height: 380px;
      overflow-y: auto;
      padding: 16px;
      margin-bottom: 16px;
      list-style: none;
    }
    .message-item {
      border-bottom: 1px solid #f1f5f9;
      padding: 8px 0;
    }
    .message-item:last-child {
      border-bottom: none;
    }
    .message-meta {
      font-size: 0.82rem;
      color: #64748b;
      margin-bottom: 4px;
    }
    .message-username {
      font-weight: bold;
      color: #0f172a;
      margin-right: 8px;
    }
    .message-comment {
      white-space: pre-wrap;
      word-break: break-word;
    }
    .chat-form {
      background: #ffffff;
      border: 1px solid #cbd5e1;
      border-radius: 8px;
      padding: 16px;
      display: grid;
      gap: 12px;
    }
    .form-row {
      display: flex;
      flex-direction: column;
      gap: 4px;
    }
    input[type="text"], textarea {
      padding: 8px 10px;
      border: 1px solid #94a3b8;
      border-radius: 4px;
      font-size: 1rem;
    }
    button {
      padding: 10px 16px;
      background: #2563eb;
      color: #ffffff;
      border: none;
      border-radius: 4px;
      font-size: 1rem;
      cursor: pointer;
    }
    button:disabled {
      background: #94a3b8;
      cursor: not-allowed;
    }
    .hidden {
      display: none !important;
    }
  </style>
</head>
<body data-room-id="<%= roomId %>">
  <header>
    <h1>リアルタイムチャット</h1>
    <nav class="nav-links">
      <a href="/">TOP</a>
      <a href="/ai/v2">AI質問</a>
    </nav>
  </header>

  <div class="status-bar">
    <span>ルーム: <strong id="roomLabel"><%= roomId %></strong></span>
    <span id="connectionStatus">接続中...</span>
    <span id="memberCountLabel">参加人数: - / 5</span>
  </div>

  <!-- 満席時に表示する専用パネル（履歴・フォームは非表示にする） -->
  <div id="fullNoticePanel" class="alert-box alert-full">
    <p id="fullNoticeMessage">現在満席（最大5名）のため入室できません。</p>
    <button type="button" id="retryJoinBtn">再入室を試す</button>
  </div>

  <!-- エラー・切断通知バナー -->
  <div id="errorBanner" class="alert-box alert-error"></div>

  <!-- チャット本体エリア（入室許可時のみ表示） -->
  <main id="chatRoomContainer" class="hidden">
    <ul id="messageList" class="chat-messages" aria-live="polite"></ul>

    <form id="chatForm" class="chat-form">
      <div class="form-row">
        <label for="usernameInput">ユーザー名（1〜20文字）</label>
        <input
          type="text"
          id="usernameInput"
          name="username"
          maxlength="20"
          placeholder="例: 山田太郎"
          required
        />
      </div>
      <div class="form-row">
        <label for="commentInput">コメント（1〜200文字）</label>
        <textarea
          id="commentInput"
          name="comment"
          rows="3"
          maxlength="200"
          placeholder="メッセージを入力してください"
          required
        ></textarea>
      </div>
      <div>
        <button type="submit" id="sendButton" disabled>送信する</button>
        <button type="button" id="reloadHistoryBtn" style="background:#475569; margin-left:8px;">履歴を再確認</button>
      </div>
    </form>
  </main>

  <script src="/socket.io/socket.io.js"></script>
  <script src="/chat/chat.js"></script>
</body>
</html>
```

### 6. `public/chat/chat.js`（完成版：ID重複排除・XSS対策・再接続同期）
```javascript
(() => {
  const roomId = document.body.dataset.roomId || 'general';
  const connectionStatusEl = document.getElementById('connectionStatus');
  const memberCountLabelEl = document.getElementById('memberCountLabel');
  const fullNoticePanelEl = document.getElementById('fullNoticePanel');
  const fullNoticeMessageEl = document.getElementById('fullNoticeMessage');
  const retryJoinBtn = document.getElementById('retryJoinBtn');
  const errorBannerEl = document.getElementById('errorBanner');
  const chatRoomContainerEl = document.getElementById('chatRoomContainer');
  const messageListEl = document.getElementById('messageList');
  const chatFormEl = document.getElementById('chatForm');
  const usernameInputEl = document.getElementById('usernameInput');
  const commentInputEl = document.getElementById('commentInput');
  const sendButtonEl = document.getElementById('sendButton');
  const reloadHistoryBtn = document.getElementById('reloadHistoryBtn');

  // 状態管理
  let isJoined = false;
  let isSending = false;
  let currentJoinToken = '';
  const messagesById = new Map();

  // Socket.IO 接続（リスナーはトップレベルで1回だけ登録し重複防止）
  const socket = io();

  function showError(msg) {
    if (!errorBannerEl) return;
    errorBannerEl.textContent = msg;
    errorBannerEl.style.display = 'block';
  }

  function clearError() {
    if (!errorBannerEl) return;
    errorBannerEl.textContent = '';
    errorBannerEl.style.display = 'none';
  }

  function updateFormAvailability() {
    const canSend = socket.connected && isJoined && !isSending;
    if (sendButtonEl) {
      sendButtonEl.disabled = !canSend;
    }
  }

  function formatDateTime(isoString) {
    const date = new Date(isoString);
    if (Number.isNaN(date.getTime())) return '';
    return date.toLocaleString('ja-JP', {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  }

  /**
   * 受信したメッセージを ID 重複排除のうえ id 昇順で描画する（XSS対策で textContent のみ使用）
   */
  function upsertAndRenderMessages(items) {
    if (!Array.isArray(items) || !messageListEl) return;

    let added = false;
    for (const item of items) {
      if (!item || typeof item.id !== 'number') continue;
      if (!messagesById.has(item.id)) {
        messagesById.set(item.id, item);
        added = true;
      }
    }

    if (!added && messageListEl.children.length > 0) {
      return;
    }

    const sorted = Array.from(messagesById.values()).sort((a, b) => a.id - b.id);
    // 直近20件を超えた分は古い順から表示枠を整理
    const displayItems = sorted.slice(-20);

    messageListEl.textContent = '';
    for (const msg of displayItems) {
      const li = document.createElement('li');
      li.className = 'message-item';

      const metaDiv = document.createElement('div');
      metaDiv.className = 'message-meta';

      const userSpan = document.createElement('span');
      userSpan.className = 'message-username';
      userSpan.textContent = msg.username;

      const timeSpan = document.createElement('span');
      timeSpan.textContent = formatDateTime(msg.created_at);

      metaDiv.appendChild(userSpan);
      metaDiv.appendChild(timeSpan);

      const commentDiv = document.createElement('div');
      commentDiv.className = 'message-comment';
      commentDiv.textContent = msg.comment;

      li.appendChild(metaDiv);
      li.appendChild(commentDiv);
      messageListEl.appendChild(li);
    }

    messageListEl.scrollTop = messageListEl.scrollHeight;
  }

  function showFullState(message) {
    isJoined = false;
    currentJoinToken = '';
    messagesById.clear();
    if (messageListEl) messageListEl.textContent = '';
    if (chatRoomContainerEl) chatRoomContainerEl.classList.add('hidden');
    if (fullNoticeMessageEl) {
      fullNoticeMessageEl.textContent =
        message || '現在満席（最大5名）のため入室できません。';
    }
    if (fullNoticePanelEl) fullNoticePanelEl.style.display = 'block';
    updateFormAvailability();
  }

  function showJoinedState() {
    isJoined = true;
    if (fullNoticePanelEl) fullNoticePanelEl.style.display = 'none';
    if (chatRoomContainerEl) chatRoomContainerEl.classList.remove('hidden');
    updateFormAvailability();
  }

  function requestJoinRoom() {
    if (!socket.connected) return;
    clearError();

    socket.emit('chat:join', { roomId }, (res) => {
      if (!res || !res.ok) {
        if (res && res.reason === 'FULL') {
          showFullState(res.message);
        } else {
          isJoined = false;
          updateFormAvailability();
          showError((res && res.message) || '入室に失敗しました。');
        }
        return;
      }

      currentJoinToken = res.joinToken || '';
      showJoinedState();
      if (memberCountLabelEl && typeof res.memberCount === 'number') {
        memberCountLabelEl.textContent = `参加人数: ${res.memberCount} / ${res.maxMembers || 5}`;
      }
      upsertAndRenderMessages(res.messages || []);
    });
  }

  // Socket イベント登録（1回のみ）
  socket.on('connect', () => {
    if (connectionStatusEl) {
      connectionStatusEl.textContent = 'オンライン';
    }
    requestJoinRoom();
  });

  socket.on('disconnect', () => {
    isJoined = false;
    if (connectionStatusEl) {
      connectionStatusEl.textContent = '切断中（再接続待機）';
    }
    showError('サーバーとの通信が切断されました。自動再接続を待っています...');
    updateFormAvailability();
  });

  socket.on('connect_error', () => {
    isJoined = false;
    if (connectionStatusEl) {
      connectionStatusEl.textContent = '接続エラー';
    }
    showError('サーバーへの接続に失敗しました。ネットワーク状態を確認してください。');
    updateFormAvailability();
  });

  socket.on('chat:message', (payload) => {
    if (!isJoined || !payload || !payload.item) return;
    upsertAndRenderMessages([payload.item]);
  });

  socket.on('chat:presence', (payload) => {
    if (!payload || payload.roomId !== roomId) return;
    if (memberCountLabelEl && typeof payload.memberCount === 'number') {
      memberCountLabelEl.textContent = `参加人数: ${payload.memberCount} / ${payload.maxMembers || 5}`;
    }
  });

  // 20秒ごとのハートビート送信
  setInterval(() => {
    if (socket.connected && isJoined) {
      socket.emit('chat:heartbeat', { roomId });
    }
  }, 20000);

  // 投稿フォーム送信
  if (chatFormEl) {
    chatFormEl.addEventListener('submit', (e) => {
      e.preventDefault();
      if (!socket.connected || !isJoined || isSending) return;

      const username = usernameInputEl ? usernameInputEl.value : '';
      const comment = commentInputEl ? commentInputEl.value : '';

      if (!username.trim() || !comment.trim()) {
        showError('ユーザー名とコメントを入力してください（空白のみは不可）。');
        return;
      }

      clearError();
      isSending = true;
      updateFormAvailability();

      socket.emit('chat:send', { username, comment }, (res) => {
        isSending = false;
        updateFormAvailability();

        if (!res || !res.ok) {
          showError((res && res.message) || '送信に失敗しました。');
          return;
        }

        if (commentInputEl) {
          commentInputEl.value = '';
          commentInputEl.focus();
        }
        if (res.item) {
          upsertAndRenderMessages([res.item]);
        }
      });
    });
  }

  // 満席時の再入室ボタン
  if (retryJoinBtn) {
    retryJoinBtn.addEventListener('click', () => {
      requestJoinRoom();
    });
  }

  // HTTP API を使った履歴再確認ボタン
  if (reloadHistoryBtn) {
    reloadHistoryBtn.addEventListener('click', async () => {
      if (!socket.id || !currentJoinToken) {
        requestJoinRoom();
        return;
      }
      clearError();
      try {
        const params = new URLSearchParams({
          roomId,
          socketId: socket.id,
          joinToken: currentJoinToken,
        });
        const response = await fetch(`/api/chat/messages?${params.toString()}`);
        const data = await response.json();
        if (!response.ok) {
          showError(data.error || '履歴の再取得に失敗しました。');
          return;
        }
        upsertAndRenderMessages(data.items || []);
      } catch (err) {
        console.error('履歴再取得エラー:', err);
        showError('履歴の再取得中に通信エラーが発生しました。');
      }
    });
  }
})();
```

---

## 検証チェックリスト（工程C・D・E 動作確認手順）

### 工程C 確認（2タブ送受信・履歴・バリデーション）
1. `npm run dev` でサーバーを起動し、ブラウザで `http://localhost:3000/chat` を **2タブ（タブA・タブB）** 開く。
2. タブAからユーザー名・コメントを送信し、タブA・タブBの両方に **1件ずつ** 即座に表示されることを確認する。
3. ページをリロードし、Neon DB に保存された最新20件が古い順（上から下）で再表示されることを確認する。
4. 空白のみの入力、21文字以上のユーザー名、201文字以上のコメントを送り、エラー表示されて DB 保存されないことを確認する。

### 工程D 確認（5人定員・6人目拒否・切断復帰）
1. `/chat` を **6タブ（タブ1〜6）** 順番に開く。
2. タブ1〜5は「参加人数: 1/5 〜 5/5」で入室でき、**タブ6は満席案内が表示されて履歴・フォームが非表示**になることを確認する。
3. タブ1〜5から投稿してもタブ6には届かないことを確認したあと、タブ1を閉じる。
4. タブ6で「再入室を試す」ボタンを押すと入室でき、最新履歴が表示されることを確認する。
5. 開発者ツール（Network → Offline）で片方のタブを切断すると「切断中」となり送信ボタンが無効化され、オンライン復帰後に自動再入室して切断中の投稿も履歴に補完されることを確認する。

### 工程E 確認（複数インスタンス同期・同時入室競合・既存機能回帰）
1. 2つのターミナルを開き、別ポートで2プロセスを同時起動する（同じ `.env` を使用）。
   ```powershell
   # ターミナル1
   $env:PORT=3000; npm run dev

   # ターミナル2
   $env:PORT=3001; npm run dev
   ```
2. `http://localhost:3000/chat` と `http://localhost:3001/chat` をそれぞれブラウザで開き、片方から送信したメッセージが約1.5秒以内にもう片方の画面へ1件だけ届くことを確認する。
3. 3000番と3001番合わせて4接続入室済みの状態から、両ポートへ同時に5人目・6人目のアクセスを行い、どちらか1つだけが入室成功し合計5名を超えないことを確認する。
4. 既存機能（`GET /`, `GET /api/db-check`, `GET /ai/v2`, 存在しないURLでの404応答）がすべて正常に動作することを確認する。