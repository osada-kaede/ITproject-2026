import { pool } from '../../../../db';
import {
  acquireRoomCreateLock,
  ChatV2RoomPublic,
  closeExpiredRooms,
  countActiveRooms,
  existsActiveRoomWithName,
  forceCloseRoomById,
  insertRoom,
  listActiveRooms,
} from '../models/roomModel';
import { broadcastV2RoomClosed } from '../sockets/chatV2Socket';
import { hashSecret } from '../utils/passwordUtil';

export const MAX_ACTIVE_ROOMS = 5;
export const MAX_ROOM_NAME_LENGTH = 30;
export const MIN_PASSWORD_LENGTH = 4;
export const MAX_PASSWORD_LENGTH = 32;

function countCodePoints(str: string): number {
  return Array.from(str).length;
}

export class DomainError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string
  ) {
    super(message);
  }
}

export async function sweepAndNotifyExpiredRooms(): Promise<string[]> {
  const closedIds = await closeExpiredRooms();
  for (const id of closedIds) {
    broadcastV2RoomClosed(id);
  }
  return closedIds;
}

export async function getActiveRoomList(): Promise<ChatV2RoomPublic[]> {
  await sweepAndNotifyExpiredRooms();
  return listActiveRooms();
}

export async function createNewRoom(rawInput: {
  name?: unknown;
  password?: unknown;
  durationMinutes?: unknown;
}): Promise<ChatV2RoomPublic> {
  if (typeof rawInput.name !== 'string') {
    throw new DomainError(400, 'INVALID_NAME', 'ルーム名を入力してください。');
  }
  const trimmedName = rawInput.name.trim();
  const nameLen = countCodePoints(trimmedName);
  if (nameLen < 1 || nameLen > MAX_ROOM_NAME_LENGTH) {
    throw new DomainError(
      400,
      'INVALID_NAME',
      `ルーム名は前後空白を除いて1〜${MAX_ROOM_NAME_LENGTH}文字以内で入力してください。`
    );
  }

  if (typeof rawInput.password !== 'string') {
    throw new DomainError(400, 'INVALID_PASSWORD', 'パスワードを入力してください。');
  }
  if (rawInput.password.trim().length === 0 || /\s/.test(rawInput.password)) {
    throw new DomainError(
      400,
      'INVALID_PASSWORD',
      'パスワードに空欄やスペースは使用できません。'
    );
  }
  const passLen = countCodePoints(rawInput.password);
  if (passLen < MIN_PASSWORD_LENGTH || passLen > MAX_PASSWORD_LENGTH) {
    throw new DomainError(
      400,
      'INVALID_PASSWORD',
      `パスワードは${MIN_PASSWORD_LENGTH}〜${MAX_PASSWORD_LENGTH}文字で入力してください。`
    );
  }

  const rawDuration = rawInput.durationMinutes;
  const parsedDuration =
    typeof rawDuration === 'number'
      ? rawDuration
      : typeof rawDuration === 'string' && rawDuration.trim() !== ''
        ? Number(rawDuration)
        : NaN;

  if (!Number.isInteger(parsedDuration) || parsedDuration < 1 || parsedDuration > 60) {
    throw new DomainError(
      400,
      'INVALID_DURATION',
      '維持時間は1〜60の整数（分）で指定してください。'
    );
  }

  const passwordHash = await hashSecret(rawInput.password);

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await acquireRoomCreateLock(client);
    const closedIds = await closeExpiredRooms(client);

    const activeCount = await countActiveRooms(client);
    if (activeCount >= MAX_ACTIVE_ROOMS) {
      throw new DomainError(
        409,
        'ROOM_LIMIT_REACHED',
        `開催中のルームが上限（${MAX_ACTIVE_ROOMS}部屋）に達しているため作成できません。`
      );
    }

    const isDuplicate = await existsActiveRoomWithName(client, trimmedName);
    if (isDuplicate) {
      throw new DomainError(
        409,
        'DUPLICATE_ROOM_NAME',
        '同じ名前のルームがすでに開催中です。別のルーム名を指定してください。'
      );
    }

    const created = await insertRoom(client, trimmedName, passwordHash, parsedDuration);
    await client.query('COMMIT');

    for (const id of closedIds) {
      broadcastV2RoomClosed(id);
    }
    return created;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export async function closeRoomByInstructor(roomId: string): Promise<void> {
  const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (!uuidPattern.test(roomId)) {
    throw new DomainError(400, 'INVALID_ROOM_ID', 'ルームIDの形式が不正です。');
  }
  const closed = await forceCloseRoomById(roomId);
  if (!closed) {
    throw new DomainError(404, 'ROOM_NOT_FOUND', '対象のルームはすでに終了しているか存在しません。');
  }
  broadcastV2RoomClosed(roomId);
}