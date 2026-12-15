import crypto from 'node:crypto';
import { PoolClient } from 'pg';
import { pool } from '../../../../db';

export interface ChatV2SeatRow {
  id: string;
  room_id: string;
  tab_id: string;
  seat_token_hash: string;
  seat_number: number;
  status: 'occupied' | 'released';
  joined_at: string;
  last_seen_at: string;
}

/**
 * 同一タブが別ルームに保持している古い着席レコードを解放する（1タブ1ルームの保証）
 */
export async function releaseOtherRoomSeatsForTab(
  client: PoolClient,
  tabId: string,
  keepRoomId: string
): Promise<void> {
  await client.query(
    `UPDATE chat_v2_seats
     SET status = 'released'
     WHERE tab_id = $1 AND room_id <> $2 AND status = 'occupied'`,
    [tabId, keepRoomId]
  );
}

/**
 * 同一ルーム・同一タブですでに着席中のレコードがあるか探す
 */
export async function findOccupiedSeatByRoomAndTab(
  client: PoolClient,
  roomId: string,
  tabId: string
): Promise<ChatV2SeatRow | null> {
  const res = await client.query<ChatV2SeatRow>(
    `SELECT id, room_id, tab_id, seat_token_hash, seat_number, status, joined_at, last_seen_at
     FROM chat_v2_seats
     WHERE room_id = $1 AND tab_id = $2 AND status = 'occupied'
     LIMIT 1`,
    [roomId, tabId]
  );
  return res.rows[0] ?? null;
}

/**
 * 既存席のトークンと最終確認時刻を更新して再利用する
 */
export async function refreshOccupiedSeatToken(
  client: PoolClient,
  seatId: string,
  newTokenHash: string
): Promise<void> {
  await client.query(
    `UPDATE chat_v2_seats
     SET seat_token_hash = $1, last_seen_at = NOW()
     WHERE id = $2`,
    [newTokenHash, seatId]
  );
}

/**
 * 指定ルームで現在使用中の座席番号一覧（1〜5）を取得する
 */
export async function getOccupiedSeatNumbers(
  client: PoolClient,
  roomId: string
): Promise<number[]> {
  const res = await client.query<{ seat_number: number }>(
    `SELECT seat_number
     FROM chat_v2_seats
     WHERE room_id = $1 AND status = 'occupied'
     ORDER BY seat_number ASC`,
    [roomId]
  );
  return res.rows.map((r) => r.seat_number);
}

/**
 * 新しく席を確保してDBに保存する
 */
export async function insertOccupiedSeat(
  client: PoolClient,
  roomId: string,
  tabId: string,
  seatTokenHash: string,
  seatNumber: number
): Promise<ChatV2SeatRow> {
  const id = crypto.randomUUID();
  const res = await client.query<ChatV2SeatRow>(
    `INSERT INTO chat_v2_seats (id, room_id, tab_id, seat_token_hash, seat_number, status, joined_at, last_seen_at)
     VALUES ($1, $2, $3, $4, $5, 'occupied', NOW(), NOW())
     RETURNING id, room_id, tab_id, seat_token_hash, seat_number, status, joined_at, last_seen_at`,
    [id, roomId, tabId, seatTokenHash, seatNumber]
  );
  return res.rows[0];
}

/**
 * トークンハッシュにより有効な着席レコードを検証・取得する（開催中ルーム限定）
 */
export async function findValidOccupiedSeatByTokenHash(
  roomId: string,
  seatTokenHash: string
): Promise<ChatV2SeatRow | null> {
  const res = await pool.query<ChatV2SeatRow>(
    `SELECT s.id, s.room_id, s.tab_id, s.seat_token_hash, s.seat_number, s.status, s.joined_at, s.last_seen_at
     FROM chat_v2_seats s
     INNER JOIN chat_v2_rooms r ON s.room_id = r.id
     WHERE s.room_id = $1
       AND s.seat_token_hash = $2
       AND s.status = 'occupied'
       AND r.status = 'active'
       AND r.expires_at > NOW()
     LIMIT 1`,
    [roomId, seatTokenHash]
  );
  return res.rows[0] ?? null;
}

/**
 * 明示退出時に該当トークンの席を解放する
 */
export async function releaseSeatByTokenHash(
  roomId: string,
  seatTokenHash: string
): Promise<boolean> {
  const res = await pool.query(
    `UPDATE chat_v2_seats
     SET status = 'released'
     WHERE room_id = $1 AND seat_token_hash = $2 AND status = 'occupied'`,
    [roomId, seatTokenHash]
  );
  return (res.rowCount ?? 0) > 0;
}