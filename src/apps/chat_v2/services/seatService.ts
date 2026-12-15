import crypto from 'node:crypto';
import { pool } from '../../../../db';
import { findRoomByIdForUpdate } from '../models/roomModel';
import {
  ChatV2SeatRow,
  findOccupiedSeatByRoomAndTab,
  findValidOccupiedSeatByTokenHash,
  getOccupiedSeatNumbers,
  insertOccupiedSeat,
  refreshOccupiedSeatToken,
  releaseOtherRoomSeatsForTab,
  releaseSeatByTokenHash,
} from '../models/seatModel';
import {
  checkAuthAttemptLocked,
  clearAuthFailures,
  recordAuthFailure,
  sha256Hex,
  verifySecret,
} from '../utils/passwordUtil';
import { DomainError } from './roomService';

export const MAX_SEATS_PER_ROOM = 5;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface JoinSeatOutput {
  roomId: string;
  roomName: string;
  seatNumber: number;
  senderLabel: string;
  seatToken: string;
  expiresAt: string;
}

export async function joinRoomWithPassword(params: {
  roomId: string;
  tabId: unknown;
  password: unknown;
  clientIp: string;
}): Promise<JoinSeatOutput> {
  const { roomId, tabId, password, clientIp } = params;

  if (!UUID_PATTERN.test(roomId)) {
    throw new DomainError(400, 'INVALID_ROOM_ID', 'ルームIDの形式が不正です。');
  }
  if (typeof tabId !== 'string' || tabId.trim().length < 8 || tabId.trim().length > 64) {
    throw new DomainError(400, 'INVALID_TAB_ID', 'タブ識別情報が不正です。画面を再読み込みしてください。');
  }
  if (typeof password !== 'string' || password.trim().length === 0) {
    throw new DomainError(400, 'PASSWORD_REQUIRED', 'パスワードを入力してください。');
  }

  const normalizedTabId = tabId.trim();
  const attemptKey = sha256Hex(`${roomId}:${normalizedTabId}:${clientIp}`);

  const lockedSec = await checkAuthAttemptLocked(attemptKey);
  if (lockedSec > 0) {
    throw new DomainError(
      429,
      'TOO_MANY_ATTEMPTS',
      `パスワードの入力失敗が続いたため、あと${lockedSec}秒間入室を制限しています。`
    );
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const room = await findRoomByIdForUpdate(client, roomId);
    if (!room) {
      await client.query('ROLLBACK');
      throw new DomainError(404, 'ROOM_NOT_FOUND', '指定されたルームが見つかりません。');
    }

    const isExpired = room.status !== 'active' || new Date(room.expires_at).getTime() <= Date.now();
    if (isExpired) {
      await client.query(
        `UPDATE chat_v2_rooms SET status = 'closed', closed_at = COALESCE(closed_at, NOW()) WHERE id = $1`,
        [roomId]
      );
      await client.query(
        `UPDATE chat_v2_seats SET status = 'released' WHERE room_id = $1 AND status = 'occupied'`,
        [roomId]
      );
      await client.query('COMMIT');
      throw new DomainError(410, 'ROOM_CLOSED', 'このルームはすでに終了しています。');
    }

    const isMatch = await verifySecret(password, room.password_hash);
    if (!isMatch) {
      await client.query('ROLLBACK');
      await recordAuthFailure(attemptKey);
      throw new DomainError(401, 'INVALID_PASSWORD', 'パスワードが一致しません。');
    }

    // 1タブ1ルームの原則：他ルームに古い席があれば解放する
    await releaseOtherRoomSeatsForTab(client, normalizedTabId, roomId);

    const rawSeatToken = crypto.randomBytes(32).toString('hex');
    const seatTokenHash = sha256Hex(rawSeatToken);

    // 同一ルーム・同一タブで既に着席中なら同じ席を再利用（二重カウントしない）
    const existingSeat = await findOccupiedSeatByRoomAndTab(client, roomId, normalizedTabId);
    let assignedSeatNumber: number;

    if (existingSeat) {
      await refreshOccupiedSeatToken(client, existingSeat.id, seatTokenHash);
      assignedSeatNumber = existingSeat.seat_number;
    } else {
      const occupiedNumbers = await getOccupiedSeatNumbers(client, roomId);
      if (occupiedNumbers.length >= MAX_SEATS_PER_ROOM) {
        await client.query('ROLLBACK');
        throw new DomainError(
          409,
          'ROOM_FULL',
          `現在満席（最大${MAX_SEATS_PER_ROOM}名）のため入室できません。`
        );
      }

      let freeNumber = 1;
      while (occupiedNumbers.includes(freeNumber) && freeNumber <= MAX_SEATS_PER_ROOM) {
        freeNumber += 1;
      }

      const inserted = await insertOccupiedSeat(
        client,
        roomId,
        normalizedTabId,
        seatTokenHash,
        freeNumber
      );
      assignedSeatNumber = inserted.seat_number;
    }

    await client.query('COMMIT');
    await clearAuthFailures(attemptKey);

    return {
      roomId: room.id,
      roomName: room.name,
      seatNumber: assignedSeatNumber,
      senderLabel: `参加者${assignedSeatNumber}`,
      seatToken: rawSeatToken,
      expiresAt: room.expires_at,
    };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export async function verifySeatAccess(roomId: string, rawSeatToken: string): Promise<ChatV2SeatRow> {
  if (!UUID_PATTERN.test(roomId) || !rawSeatToken || rawSeatToken.trim().length === 0) {
    throw new DomainError(401, 'UNAUTHORIZED', '入室資格が確認できません。一覧から入室してください。');
  }
  const tokenHash = sha256Hex(rawSeatToken.trim());
  const seat = await findValidOccupiedSeatByTokenHash(roomId, tokenHash);
  if (!seat) {
    throw new DomainError(403, 'FORBIDDEN', '入室資格が無効、またはルームが終了しています。');
  }
  return seat;
}

export async function leaveRoomExplicitly(roomId: string, rawSeatToken: string): Promise<void> {
  if (!UUID_PATTERN.test(roomId) || !rawSeatToken || rawSeatToken.trim().length === 0) {
    return;
  }
  const tokenHash = sha256Hex(rawSeatToken.trim());
  await releaseSeatByTokenHash(roomId, tokenHash);
}
// ※既存の import と関数はそのまま残し、以下をファイル末尾に追加してください

/**
 * 切断復旧やリロード時に、同じタブの有効な入室情報で同じ席を再利用する（席は二重に数えない）
 */
export async function rejoinRoomWithSeatToken(params: {
  roomId: string;
  tabId: unknown;
  rawSeatToken: string;
}): Promise<{
  roomId: string;
  seatNumber: number;
  senderLabel: string;
  expiresAt: string;
}> {
  const { roomId, tabId, rawSeatToken } = params;

  if (!UUID_PATTERN.test(roomId)) {
    throw new DomainError(400, 'INVALID_ROOM_ID', 'ルームIDの形式が不正です。');
  }
  if (typeof tabId !== 'string' || tabId.trim().length < 8) {
    throw new DomainError(401, 'UNAUTHORIZED', 'タブ識別情報が確認できません。一覧から入室してください。');
  }
  if (!rawSeatToken || rawSeatToken.trim().length === 0) {
    throw new DomainError(401, 'UNAUTHORIZED', '入室資格が確認できません。一覧から入室してください。');
  }

  const tokenHash = sha256Hex(rawSeatToken.trim());
  const normalizedTabId = tabId.trim();

  const res = await pool.query<{
    id: string;
    seat_number: number;
    expires_at: string;
  }>(
    `UPDATE chat_v2_seats s
     SET last_seen_at = NOW()
     FROM chat_v2_rooms r
     WHERE s.room_id = r.id
       AND s.room_id = $1
       AND s.tab_id = $2
       AND s.seat_token_hash = $3
       AND s.status = 'occupied'
       AND r.status = 'active'
       AND r.expires_at > NOW()
     RETURNING s.id, s.seat_number, r.expires_at`,
    [roomId, normalizedTabId, tokenHash]
  );

  const row = res.rows[0];
  if (!row) {
    throw new DomainError(
      403,
      'SESSION_EXPIRED_OR_CLOSED',
      'ルームが終了したか、入室情報が無効になっています。'
    );
  }

  return {
    roomId,
    seatNumber: row.seat_number,
    senderLabel: `参加者${row.seat_number}`,
    expiresAt: row.expires_at,
  };
}