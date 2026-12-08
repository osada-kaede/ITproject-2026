import crypto from 'node:crypto';
import { pool } from '../../../db';

export interface ChatMessage {
  id: number;
  room_id: string;
  username: string;
  comment: string;
  created_at: string;
}

export type JoinRoomResult =
  | { ok: true; memberCount: number; joinToken: string }
  | { ok: false; reason: 'FULL' };

const MAX_ROOM_MEMBERS = 5;
const SESSION_TIMEOUT_SECONDS = 60;

/**
 * サーバー起動時の最大メッセージIDを取得する
 */
export async function getMaxChatMessageId(): Promise<number> {
  const result = await pool.query<{ max_id: number }>(
    `SELECT COALESCE(MAX(id), 0)::int AS max_id FROM chat_messages`
  );
  return result.rows[0]?.max_id ?? 0;
}

/**
 * メッセージをDBに保存する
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
 * 指定ルームの最新20件を古い順（昇順）で取得する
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
 * 指定IDより新しいメッセージを取得する（複数インスタンス間の差分同期用）
 */
export async function getNewMessagesAfterId(
  afterId: number,
  limit = 50
): Promise<ChatMessage[]> {
  const result = await pool.query<ChatMessage>(
    `SELECT id::int AS id, room_id, username, comment, created_at
     FROM chat_messages
     WHERE id > $1
     ORDER BY id ASC
     LIMIT $2`,
    [afterId, limit]
  );
  return result.rows;
}

/**
 * アドバイザリロックを用いて原子的（アトミック）に定員5名チェックと席確保を行う
 */
export async function tryJoinRoomWithLock(
  socketId: string,
  roomId: string,
  instanceId: string
): Promise<JoinRoomResult> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // ルームID単位でトランザクション排他ロックを取得し、同時入室競合を防ぐ
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [roomId]);

    // 60秒以上ハートビートがない幽霊セッションを回収
    await client.query(
      `DELETE FROM chat_room_members
       WHERE room_id = $1
         AND last_seen_at < NOW() - ($2 || ' seconds')::interval`,
      [roomId, String(SESSION_TIMEOUT_SECONDS)]
    );

    // 既存の同一socket_idがあれば一度掃除（再入室時の冪等性確保）
    await client.query(`DELETE FROM chat_room_members WHERE socket_id = $1`, [socketId]);

    // 現在の参加人数を確認
    const countRes = await client.query<{ cnt: number }>(
      `SELECT COUNT(*)::int AS cnt FROM chat_room_members WHERE room_id = $1`,
      [roomId]
    );
    const currentCount = countRes.rows[0]?.cnt ?? 0;

    if (currentCount >= MAX_ROOM_MEMBERS) {
      await client.query('ROLLBACK');
      return { ok: false, reason: 'FULL' };
    }

    const joinToken = crypto.randomBytes(24).toString('hex');
    await client.query(
      `INSERT INTO chat_room_members (socket_id, room_id, instance_id, join_token)
       VALUES ($1, $2, $3, $4)`,
      [socketId, roomId, instanceId, joinToken]
    );

    await client.query('COMMIT');
    return { ok: true, memberCount: currentCount + 1, joinToken };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/**
 * 退出・切断時に席を解放する
 */
export async function leaveRoom(socketId: string): Promise<string | null> {
  const result = await pool.query<{ room_id: string }>(
    `DELETE FROM chat_room_members
     WHERE socket_id = $1
     RETURNING room_id`,
    [socketId]
  );
  return result.rows[0]?.room_id ?? null;
}

/**
 * 生存確認（ハートビート）時刻を更新する
 */
export async function touchMemberHeartbeat(socketId: string): Promise<void> {
  await pool.query(
    `UPDATE chat_room_members
     SET last_seen_at = NOW()
     WHERE socket_id = $1`,
    [socketId]
  );
}

/**
 * 指定ルームの現在参加人数を取得する
 */
export async function getRoomMemberCount(roomId: string): Promise<number> {
  const result = await pool.query<{ cnt: number }>(
    `SELECT COUNT(*)::int AS cnt FROM chat_room_members WHERE room_id = $1`,
    [roomId]
  );
  return result.rows[0]?.cnt ?? 0;
}

/**
 * HTTP APIからの履歴取得要求に対し、有効な入室メンバーか検証する
 */
export async function verifyActiveMember(
  socketId: string,
  roomId: string,
  joinToken: string
): Promise<boolean> {
  const result = await pool.query<{ exists_flag: number }>(
    `SELECT 1 AS exists_flag
     FROM chat_room_members
     WHERE socket_id = $1
       AND room_id = $2
       AND join_token = $3
       AND last_seen_at >= NOW() - ($4 || ' seconds')::interval`,
    [socketId, roomId, joinToken, String(SESSION_TIMEOUT_SECONDS)]
  );
  return (result.rowCount ?? 0) > 0;
}

/**
 * プロセス終了時に自インスタンスが保持していた席をすべて解放する
 */
export async function cleanupInstanceMembers(instanceId: string): Promise<void> {
  await pool.query(`DELETE FROM chat_room_members WHERE instance_id = $1`, [instanceId]);
}