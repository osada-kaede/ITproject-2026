import crypto from 'node:crypto';
import { PoolClient } from 'pg';
import { pool } from '../../../../db';

export interface ChatV2RoomPublic {
  id: string;
  name: string;
  duration_minutes: number;
  created_at: string;
  expires_at: string;
  occupied_seats: number;
}

export interface ChatV2RoomRow {
  id: string;
  name: string;
  password_hash: string;
  duration_minutes: number;
  created_at: string;
  expires_at: string;
  status: 'active' | 'closed';
  closed_at: string | null;
}

/**
 * ルーム作成時の直列化ロックを取得する
 */
export async function acquireRoomCreateLock(client: PoolClient): Promise<void> {
  await client.query(`SELECT pg_advisory_xact_lock(hashtext('chat_v2_room_create'))`);
}

/**
 * 終了時刻を過ぎた開催中ルームを終了状態にし、紐づく席も解放する
 */
export async function closeExpiredRooms(client?: PoolClient): Promise<string[]> {
  const db = client ?? pool;
  const expiredRes = await db.query<{ id: string }>(
    `UPDATE chat_v2_rooms
     SET status = 'closed', closed_at = NOW()
     WHERE status = 'active' AND expires_at <= NOW()
     RETURNING id`
  );
  const closedIds = expiredRes.rows.map((r) => r.id);
  if (closedIds.length > 0) {
    await db.query(
      `UPDATE chat_v2_seats
       SET status = 'released'
       WHERE room_id = ANY($1::uuid[]) AND status = 'occupied'`,
      [closedIds]
    );
  }
  return closedIds;
}

/**
 * 現在開催中の部屋数を数える（参加者0人の部屋も含む）
 */
export async function countActiveRooms(client: PoolClient): Promise<number> {
  const res = await client.query<{ cnt: number }>(
    `SELECT COUNT(*)::int AS cnt
     FROM chat_v2_rooms
     WHERE status = 'active' AND expires_at > NOW()`
  );
  return res.rows[0]?.cnt ?? 0;
}

/**
 * 開催中ルームに同名の部屋が存在するか確認する
 */
export async function existsActiveRoomWithName(client: PoolClient, name: string): Promise<boolean> {
  const res = await client.query<{ exists_flag: number }>(
    `SELECT 1 AS exists_flag
     FROM chat_v2_rooms
     WHERE status = 'active' AND expires_at > NOW() AND name = $1
     LIMIT 1`,
    [name]
  );
  return (res.rowCount ?? 0) > 0;
}

/**
 * 新規ルームをDBに登録する
 */
export async function insertRoom(
  client: PoolClient,
  name: string,
  passwordHash: string,
  durationMinutes: number
): Promise<ChatV2RoomPublic> {
  const id = crypto.randomUUID();
  const res = await client.query<Omit<ChatV2RoomPublic, 'occupied_seats'>>(
    `INSERT INTO chat_v2_rooms (id, name, password_hash, duration_minutes, created_at, expires_at, status)
     VALUES ($1, $2, $3, $4, NOW(), NOW() + make_interval(mins => $4), 'active')
     RETURNING id, name, duration_minutes, created_at, expires_at`,
    [id, name, passwordHash, durationMinutes]
  );
  return { ...res.rows[0], occupied_seats: 0 };
}

/**
 * 開催中のルーム一覧を取得する（パスワードハッシュは絶対に返さない）
 */
export async function listActiveRooms(): Promise<ChatV2RoomPublic[]> {
  const res = await pool.query<ChatV2RoomPublic>(
    `SELECT
       r.id,
       r.name,
       r.duration_minutes,
       r.created_at,
       r.expires_at,
       COALESCE(s.occupied_cnt, 0)::int AS occupied_seats
     FROM chat_v2_rooms r
     LEFT JOIN (
       SELECT room_id, COUNT(*)::int AS occupied_cnt
       FROM chat_v2_seats
       WHERE status = 'occupied'
       GROUP BY room_id
     ) s ON r.id = s.room_id
     WHERE r.status = 'active' AND r.expires_at > NOW()
     ORDER BY r.created_at ASC`
  );
  return res.rows;
}

/**
 * 講師操作などにより指定ルームを強制終了し、残席をすべて解放する
 */
export async function forceCloseRoomById(roomId: string): Promise<boolean> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const res = await client.query<{ id: string }>(
      `UPDATE chat_v2_rooms
       SET status = 'closed', closed_at = NOW()
       WHERE id = $1 AND status = 'active'
       RETURNING id`,
      [roomId]
    );
    if ((res.rowCount ?? 0) === 0) {
      await client.query('ROLLBACK');
      return false;
    }
    await client.query(
      `UPDATE chat_v2_seats
       SET status = 'released'
       WHERE room_id = $1 AND status = 'occupied'`,
      [roomId]
    );
    await client.query('COMMIT');
    return true;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

// ※既存の import と関数はそのまま残し、以下をファイル末尾に追加してください

/**
 * 入室処理用にルームの行ロック（FOR UPDATE）を取得する
 */
export async function findRoomByIdForUpdate(
  client: PoolClient,
  roomId: string
): Promise<ChatV2RoomRow | null> {
  const res = await client.query<ChatV2RoomRow>(
    `SELECT id, name, password_hash, duration_minutes, created_at, expires_at, status, closed_at
     FROM chat_v2_rooms
     WHERE id = $1
     FOR UPDATE`,
    [roomId]
  );
  return res.rows[0] ?? null;
}

/**
 * ルーム画面表示用の公開情報（パスワード除く）を取得する
 */
export async function findActiveRoomPublicById(roomId: string): Promise<ChatV2RoomPublic | null> {
  const res = await pool.query<ChatV2RoomPublic>(
    `SELECT
       r.id,
       r.name,
       r.duration_minutes,
       r.created_at,
       r.expires_at,
       COALESCE(s.occupied_cnt, 0)::int AS occupied_seats
     FROM chat_v2_rooms r
     LEFT JOIN (
       SELECT room_id, COUNT(*)::int AS occupied_cnt
       FROM chat_v2_seats
       WHERE status = 'occupied'
       GROUP BY room_id
     ) s ON r.id = s.room_id
     WHERE r.id = $1 AND r.status = 'active' AND r.expires_at > NOW()`,
    [roomId]
  );
  return res.rows[0] ?? null;
}