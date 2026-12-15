import { pool } from '../../../../db';

export interface ChatV2MessageRow {
  id: number;
  room_id: string;
  seat_id: string;
  sender_label: string;
  content: string;
  created_at: string;
}

/**
 * 起動時やポーリング基準用の最大メッセージIDを取得する
 */
export async function getMaxV2MessageId(): Promise<number> {
  const res = await pool.query<{ max_id: number }>(
    `SELECT COALESCE(MAX(id), 0)::int AS max_id FROM chat_v2_messages`
  );
  return res.rows[0]?.max_id ?? 0;
}

/**
 * メッセージをDBに保存する
 */
export async function insertV2Message(
  roomId: string,
  seatId: string,
  senderLabel: string,
  content: string
): Promise<ChatV2MessageRow> {
  const res = await pool.query<ChatV2MessageRow>(
    `INSERT INTO chat_v2_messages (room_id, seat_id, sender_label, content)
     VALUES ($1, $2, $3, $4)
     RETURNING id::int AS id, room_id, seat_id, sender_label, content, created_at`,
    [roomId, seatId, senderLabel, content]
  );
  return res.rows[0];
}

/**
 * 指定ルームの最新20件を古い順（昇順）で取得する
 */
export async function getRecentV2MessagesAsc(
  roomId: string,
  limit = 20
): Promise<ChatV2MessageRow[]> {
  const res = await pool.query<ChatV2MessageRow>(
    `SELECT id::int AS id, room_id, seat_id, sender_label, content, created_at
     FROM (
       SELECT id, room_id, seat_id, sender_label, content, created_at
       FROM chat_v2_messages
       WHERE room_id = $1
       ORDER BY id DESC
       LIMIT $2
     ) sub
     ORDER BY id ASC`,
    [roomId, limit]
  );
  return res.rows;
}

/**
 * 指定IDより新しいメッセージを取得する（マルチインスタンス間の差分同期用）
 */
export async function getNewV2MessagesAfterId(
  afterId: number,
  limit = 50
): Promise<ChatV2MessageRow[]> {
  const res = await pool.query<ChatV2MessageRow>(
    `SELECT id::int AS id, room_id, seat_id, sender_label, content, created_at
     FROM chat_v2_messages
     WHERE id > $1
     ORDER BY id ASC
     LIMIT $2`,
    [afterId, limit]
  );
  return res.rows;
}