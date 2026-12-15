import {
  ChatV2MessageRow,
  getRecentV2MessagesAsc,
  insertV2Message,
} from '../models/messageModel';
import { broadcastV2NewMessage } from '../sockets/chatV2Socket';
import { DomainError } from './roomService';
import { verifySeatAccess } from './seatService';

export const MAX_V2_MESSAGE_LENGTH = 500;

function countCodePoints(str: string): number {
  return Array.from(str).length;
}

/**
 * 入室資格を検証した上で、対象ルームの最新20件履歴を古い順で取得する
 */
export async function fetchRoomHistory(
  roomId: string,
  rawSeatToken: string
): Promise<ChatV2MessageRow[]> {
  await verifySeatAccess(roomId, rawSeatToken);
  return getRecentV2MessagesAsc(roomId, 20);
}

/**
 * 入室資格を検証した上で、DBに保存し、成功後に同室参加者へ配信する
 */
export async function postRoomMessage(params: {
  roomId: string;
  rawSeatToken: string;
  rawContent: unknown;
}): Promise<ChatV2MessageRow> {
  const { roomId, rawSeatToken, rawContent } = params;

  const seat = await verifySeatAccess(roomId, rawSeatToken);

  if (typeof rawContent !== 'string') {
    throw new DomainError(400, 'INVALID_CONTENT', 'メッセージは文字列で入力してください。');
  }
  const trimmed = rawContent.trim();
  const len = countCodePoints(trimmed);
  if (len < 1 || len > MAX_V2_MESSAGE_LENGTH) {
    throw new DomainError(
      400,
      'INVALID_CONTENT',
      `メッセージは前後空白を除いて1〜${MAX_V2_MESSAGE_LENGTH}文字以内で入力してください。`
    );
  }

  const senderLabel = `参加者${seat.seat_number}`;

  // 先にDBへ永続化する（失敗時は例外となり配信は実行されない）
  const saved = await insertV2Message(roomId, seat.id, senderLabel, trimmed);

  // 保存成功後にのみ同室クライアントへリアルタイム配信
  broadcastV2NewMessage(roomId, saved);

  return saved;
}