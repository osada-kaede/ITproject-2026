import { Request, Response, Router } from 'express';
import { findActiveRoomPublicById } from '../models/roomModel';
import { fetchRoomHistory, postRoomMessage } from '../services/messageService';
import {
  closeRoomByInstructor,
  createNewRoom,
  DomainError,
  getActiveRoomList,
  MAX_ACTIVE_ROOMS,
  MAX_PASSWORD_LENGTH,
  MAX_ROOM_NAME_LENGTH,
  MIN_PASSWORD_LENGTH,
} from '../services/roomService';
import {
  joinRoomWithPassword,
  leaveRoomExplicitly,
  MAX_SEATS_PER_ROOM,
  rejoinRoomWithSeatToken,
} from '../services/seatService';

export const chatV2Router = Router();

function extractBearerToken(req: Request): string {
  const auth = req.headers.authorization;
  if (typeof auth === 'string' && auth.startsWith('Bearer ')) {
    return auth.slice(7).trim();
  }
  return '';
}

// GET /chat/v2/ （一覧・作成画面）
chatV2Router.get('/', (_req: Request, res: Response): void => {
  res.render('chat_v2/index', {
    maxActiveRooms: MAX_ACTIVE_ROOMS,
    maxRoomNameLength: MAX_ROOM_NAME_LENGTH,
    minPasswordLength: MIN_PASSWORD_LENGTH,
    maxPasswordLength: MAX_PASSWORD_LENGTH,
    maxSeatsPerRoom: MAX_SEATS_PER_ROOM,
  });
});

// GET /chat/v2/rooms/:roomId （ルーム会話画面）
chatV2Router.get('/rooms/:roomId', async (req: Request, res: Response): Promise<void> => {
  const roomId = String(req.params.roomId ?? '');
  const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (!uuidPattern.test(roomId)) {
    res.redirect('/chat/v2/');
    return;
  }

  try {
    const room = await findActiveRoomPublicById(roomId);
    if (!room) {
      res.redirect('/chat/v2/');
      return;
    }
    res.render('chat_v2/room', {
      roomId: room.id,
      roomName: room.name,
      expiresAt: room.expires_at,
      maxSeatsPerRoom: MAX_SEATS_PER_ROOM,
    });
  } catch (err) {
    console.error('V2ルーム画面表示エラー:', err);
    res.redirect('/chat/v2/');
  }
});

// GET /chat/v2/api/rooms （開催中ルーム一覧取得）
chatV2Router.get('/api/rooms', async (_req: Request, res: Response): Promise<void> => {
  try {
    const rooms = await getActiveRoomList();
    res.status(200).json({ rooms, maxRooms: MAX_ACTIVE_ROOMS });
  } catch (err) {
    console.error('V2ルーム一覧の取得に失敗しました:', err);
    res.status(503).json({ error: 'ルーム一覧の取得に失敗しました。' });
  }
});

// POST /chat/v2/api/rooms （新規ルーム作成）
chatV2Router.post('/api/rooms', async (req: Request, res: Response): Promise<void> => {
  try {
    const { name, password, durationMinutes } = (req.body ?? {}) as Record<string, unknown>;
    const room = await createNewRoom({ name, password, durationMinutes });
    res.status(201).json({ room });
  } catch (err) {
    if (err instanceof DomainError) {
      res.status(err.statusCode).json({ error: err.message, code: err.code });
      return;
    }
    console.error('V2ルーム作成に失敗しました:', err);
    res.status(500).json({ error: 'ルームの作成中にサーバーエラーが発生しました。' });
  }
});

// POST /chat/v2/api/rooms/:roomId/join （パスワード照合・席確保）
chatV2Router.post('/api/rooms/:roomId/join', async (req: Request, res: Response): Promise<void> => {
  try {
    const roomId = String(req.params.roomId ?? '');
    const { tabId, password } = (req.body ?? {}) as Record<string, unknown>;
    const clientIp = req.ip || 'unknown';

    const joined = await joinRoomWithPassword({ roomId, tabId, password, clientIp });
    res.status(200).json(joined);
  } catch (err) {
    if (err instanceof DomainError) {
      res.status(err.statusCode).json({ error: err.message, code: err.code });
      return;
    }
    console.error('V2ルーム入室処理に失敗しました:', err);
    res.status(500).json({ error: '入室処理中にサーバーエラーが発生しました。' });
  }
});

// POST /chat/v2/api/rooms/:roomId/rejoin （切断復旧・リロード時の同一席再入室）
chatV2Router.post('/api/rooms/:roomId/rejoin', async (req: Request, res: Response): Promise<void> => {
  try {
    const roomId = String(req.params.roomId ?? '');
    const seatToken = extractBearerToken(req);
    const { tabId } = (req.body ?? {}) as Record<string, unknown>;

    const rejoined = await rejoinRoomWithSeatToken({ roomId, tabId, rawSeatToken: seatToken });
    res.status(200).json(rejoined);
  } catch (err) {
    if (err instanceof DomainError) {
      res.status(err.statusCode).json({ error: err.message, code: err.code });
      return;
    }
    console.error('V2再入室処理に失敗しました:', err);
    res.status(500).json({ error: '再入室の確認中にサーバーエラーが発生しました。' });
  }
});

// GET /chat/v2/api/rooms/:roomId/messages （入室済みメンバー向け最新20件履歴取得）
chatV2Router.get('/api/rooms/:roomId/messages', async (req: Request, res: Response): Promise<void> => {
  try {
    const roomId = String(req.params.roomId ?? '');
    const seatToken = extractBearerToken(req);
    const messages = await fetchRoomHistory(roomId, seatToken);
    res.status(200).json({ messages });
  } catch (err) {
    if (err instanceof DomainError) {
      res.status(err.statusCode).json({ error: err.message, code: err.code });
      return;
    }
    console.error('V2履歴取得に失敗しました:', err);
    res.status(500).json({ error: 'メッセージ履歴の取得に失敗しました。' });
  }
});

// POST /chat/v2/api/rooms/:roomId/messages （メッセージ投稿・DB保存後配信）
chatV2Router.post('/api/rooms/:roomId/messages', async (req: Request, res: Response): Promise<void> => {
  try {
    const roomId = String(req.params.roomId ?? '');
    const seatToken = extractBearerToken(req);
    const { content } = (req.body ?? {}) as Record<string, unknown>;

    const message = await postRoomMessage({ roomId, rawSeatToken: seatToken, rawContent: content });
    res.status(201).json({ message });
  } catch (err) {
    if (err instanceof DomainError) {
      res.status(err.statusCode).json({ error: err.message, code: err.code });
      return;
    }
    console.error('V2メッセージ投稿に失敗しました:', err);
    res.status(503).json({ error: 'メッセージの保存に失敗しました。時間をおいて再度お試しください。' });
  }
});

// POST /chat/v2/api/rooms/:roomId/leave （明示的退出・席解放）
chatV2Router.post('/api/rooms/:roomId/leave', async (req: Request, res: Response): Promise<void> => {
  try {
    const roomId = String(req.params.roomId ?? '');
    const seatToken = extractBearerToken(req);
    await leaveRoomExplicitly(roomId, seatToken);
    res.status(200).json({ ok: true });
  } catch (err) {
    console.error('V2ルーム退出処理に失敗しました:', err);
    res.status(500).json({ error: '退出処理中にエラーが発生しました。' });
  }
});

// POST /chat/v2/api/rooms/:roomId/close （講師用・検証用ルーム強制終了）
chatV2Router.post('/api/rooms/:roomId/close', async (req: Request, res: Response): Promise<void> => {
  try {
    const roomId = String(req.params.roomId ?? '');
    await closeRoomByInstructor(roomId);
    res.status(200).json({ ok: true });
  } catch (err) {
    if (err instanceof DomainError) {
      res.status(err.statusCode).json({ error: err.message, code: err.code });
      return;
    }
    console.error('V2ルーム終了処理に失敗しました:', err);
    res.status(500).json({ error: 'ルームの終了処理に失敗しました。' });
  }
});