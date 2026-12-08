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
 * チャット画面（EJS）を表示する
 */
export function handleRenderChatPage(req: Request, res: Response): void {
  const roomId = normalizeRoomId(req.query.roomId) ?? 'general';
  res.render('chat/index', {
    roomId,
    maxUsernameLength: 20,
    maxCommentLength: 200,
    maxRoomMembers: 5,
  });
}

/**
 * 入室済みメンバー向けに最新20件履歴を返す補助API
 */
export async function handleGetChatMessages(req: Request, res: Response): Promise<void> {
  const roomId = normalizeRoomId(req.query.roomId);
  const socketId = typeof req.query.socketId === 'string' ? req.query.socketId.trim() : '';
  const joinToken =
    typeof req.headers['x-chat-join-token'] === 'string'
      ? req.headers['x-chat-join-token'].trim()
      : typeof req.query.joinToken === 'string'
        ? req.query.joinToken.trim()
        : '';

  if (!roomId || !socketId || !joinToken) {
    res.status(400).json({ error: 'パラメータ（roomId / socketId / joinToken）が不足または不正です。' });
    return;
  }

  try {
    const isMember = await verifyActiveMember(socketId, roomId, joinToken);
    if (!isMember) {
      res.status(403).json({ error: 'ルームに入室していないため履歴を取得できません。' });
      return;
    }

    const items = await getRecentChatMessagesAsc(roomId, 20);
    res.status(200).json({ items });
  } catch (err) {
    console.error('チャット履歴APIの取得に失敗しました:', err);
    res.status(500).json({ error: 'チャット履歴の取得に失敗しました。時間をおいて再度お試しください。' });
  }
}