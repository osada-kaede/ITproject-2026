import crypto from 'node:crypto';
import { Server as HttpServer } from 'node:http';
import { Server as SocketIOServer, Socket } from 'socket.io';
import { normalizeRoomId } from './chatController';
import {
  ChatMessage,
  cleanupInstanceMembers,
  createChatMessage,
  getMaxChatMessageId,
  getNewMessagesAfterId,
  getRecentChatMessagesAsc,
  getRoomMemberCount,
  leaveRoom,
  touchMemberHeartbeat,
  tryJoinRoomWithLock,
} from './chatModel';

const INSTANCE_ID = `${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
const MAX_ROOM_MEMBERS = 5;
const SYNC_INTERVAL_MS = 1500;

function countCodePoints(str: string): number {
  return Array.from(str).length;
}

function sanitizeDisplayName(raw: unknown): string {
  if (typeof raw !== 'string') return 'ゲスト';
  const trimmed = raw.trim();
  if (!trimmed) return 'ゲスト';
  return Array.from(trimmed).slice(0, 20).join('');
}

function validateMessageInput(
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
  if (userLen < 1 || userLen > 20) {
    return { ok: false, message: 'ユーザー名は前後空白を除いて1〜20文字以内で入力してください。' };
  }

  const commentLen = countCodePoints(trimmedComment);
  if (commentLen < 1 || commentLen > 200) {
    return { ok: false, message: 'コメントは前後空白を除いて1〜200文字以内で入力してください。' };
  }

  return { ok: true, username: trimmedUsername, comment: trimmedComment };
}

export function initChatSocket(httpServer: HttpServer): SocketIOServer {
  const io = new SocketIOServer(httpServer, {
    transports: ['websocket', 'polling'],
  });

  let lastBroadcastId = 0;
  let isSyncing = false;

  // 起動時に現在の最大メッセージIDを取得し、過去データの再配信を防ぐ
  getMaxChatMessageId()
    .then((maxId) => {
      lastBroadcastId = maxId;
    })
    .catch((err) => {
      console.error('初期メッセージIDの取得に失敗しました:', err);
    });

  // 複数インスタンス間の差分同期ポーリング（1.5秒間隔）
  const syncTimer = setInterval(async () => {
    if (isSyncing) return;
    isSyncing = true;
    try {
      const newMessages = await getNewMessagesAfterId(lastBroadcastId, 50);
      for (const item of newMessages) {
        if (item.id > lastBroadcastId) {
          lastBroadcastId = item.id;
        }
        io.to(item.room_id).emit('chat:message', { item });
      }
    } catch (err) {
      console.error('複数インスタンス同期ポーリングに失敗しました:', err);
    } finally {
      isSyncing = false;
    }
  }, SYNC_INTERVAL_MS);

  // プロセス終了時にタイマー停止と自インスタンスの席解放を行う
  const handleShutdown = async () => {
    clearInterval(syncTimer);
    try {
      await cleanupInstanceMembers(INSTANCE_ID);
    } catch (err) {
      console.error('終了時のチャット席クリーンアップに失敗しました:', err);
    }
  };
  process.once('SIGINT', () => {
    void handleShutdown().finally(() => process.exit(0));
  });
  process.once('SIGTERM', () => {
    void handleShutdown().finally(() => process.exit(0));
  });

  // 共通の退室処理
  async function performLeaveRoom(socket: Socket): Promise<void> {
    const prevRoomId = socket.data.joinedRoomId as string | undefined;
    const prevUsername = (socket.data.username as string | undefined) || 'ゲスト';

    socket.data.joinedRoomId = undefined;
    socket.data.joinToken = undefined;

    if (prevRoomId) {
      await socket.leave(prevRoomId);
    }

    const leftRoomId = await leaveRoom(socket.id);
    const targetRoomId = leftRoomId || prevRoomId;
    if (targetRoomId) {
      const memberCount = await getRoomMemberCount(targetRoomId);
      io.to(targetRoomId).emit('chat:presence', {
        roomId: targetRoomId,
        memberCount,
        maxMembers: MAX_ROOM_MEMBERS,
      });
      io.to(targetRoomId).emit('chat:system', {
        roomId: targetRoomId,
        type: 'leave',
        text: `${prevUsername}さんが退出しました`,
        createdAt: new Date().toISOString(),
      });
      socket.to(targetRoomId).emit('chat:typing', {
        roomId: targetRoomId,
        socketId: socket.id,
        username: prevUsername,
        isTyping: false,
      });
    }
  }

  io.on('connection', (socket: Socket) => {
    console.log(`chat connected: ${socket.id} (instance=${INSTANCE_ID})`);

    // ルーム入室要求（定員5名チェック＋履歴20件返却）
    socket.on(
      'chat:join',
      async (
        payload: unknown,
        ack?: (res: Record<string, unknown>) => void
      ) => {
        try {
          const obj = payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : {};
          const roomId = normalizeRoomId(obj.roomId);
          if (!roomId) {
            ack?.({
              ok: false,
              reason: 'ERROR',
              message: 'ルームIDは半角英数字・ハイフン・アンダースコア（1〜50文字）で指定してください。',
            });
            return;
          }

          const displayName = sanitizeDisplayName(obj.username);

          // すでにいずれかのルームに入室済みなら一度退出する
          if (socket.data.joinedRoomId) {
            await performLeaveRoom(socket);
          }

          const joinResult = await tryJoinRoomWithLock(socket.id, roomId, INSTANCE_ID);
          if (!joinResult.ok) {
            ack?.({
              ok: false,
              reason: 'FULL',
              message: `現在満席（最大${MAX_ROOM_MEMBERS}名）のため入室できません。空きが出たら「再入室を試す」を押してください。`,
            });
            return;
          }

          await socket.join(roomId);
          socket.data.joinedRoomId = roomId;
          socket.data.joinToken = joinResult.joinToken;
          socket.data.username = displayName;

          const messages: ChatMessage[] = await getRecentChatMessagesAsc(roomId, 20);

          ack?.({
            ok: true,
            roomId,
            joinToken: joinResult.joinToken,
            messages,
            memberCount: joinResult.memberCount,
            maxMembers: MAX_ROOM_MEMBERS,
          });

          io.to(roomId).emit('chat:presence', {
            roomId,
            memberCount: joinResult.memberCount,
            maxMembers: MAX_ROOM_MEMBERS,
          });

          // 入室システムメッセージを全員に通知
          io.to(roomId).emit('chat:system', {
            roomId,
            type: 'join',
            text: `${displayName}さんが入室しました`,
            createdAt: new Date().toISOString(),
          });
        } catch (err) {
          console.error('chat:join エラー:', err);
          ack?.({
            ok: false,
            reason: 'ERROR',
            message: '入室処理中にサーバーエラーが発生しました。時間をおいて再度お試しください。',
          });
        }
      }
    );

    // 明示的な退室ボタン要求
    socket.on(
      'chat:leave',
      async (ack?: (res: Record<string, unknown>) => void) => {
        try {
          await performLeaveRoom(socket);
          ack?.({ ok: true });
        } catch (err) {
          console.error('chat:leave エラー:', err);
          ack?.({ ok: false, message: '退室処理に失敗しました。' });
        }
      }
    );

    // タイピング中通知
    socket.on('chat:typing', (payload: unknown) => {
      const roomId = socket.data.joinedRoomId as string | undefined;
      if (!roomId || !socket.rooms.has(roomId)) return;

      const obj = payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : {};
      const isTyping = Boolean(obj.isTyping);
      const displayName = sanitizeDisplayName(obj.username ?? socket.data.username);
      socket.data.username = displayName;

      socket.to(roomId).emit('chat:typing', {
        roomId,
        socketId: socket.id,
        username: displayName,
        isTyping,
      });
    });

    // メッセージ投稿要求
    socket.on(
      'chat:send',
      async (
        payload: unknown,
        ack?: (res: Record<string, unknown>) => void
      ) => {
        try {
          const roomId = socket.data.joinedRoomId as string | undefined;
          if (!roomId || !socket.rooms.has(roomId)) {
            ack?.({
              ok: false,
              message: 'チャットルームに入室していないため送信できません。',
            });
            return;
          }

          const validation = validateMessageInput(payload);
          if (!validation.ok) {
            ack?.({ ok: false, message: validation.message });
            return;
          }

          socket.data.username = validation.username;

          const savedItem = await createChatMessage(
            roomId,
            validation.username,
            validation.comment
          );

          if (savedItem.id > lastBroadcastId) {
            lastBroadcastId = savedItem.id;
          }

          // 送信完了したらタイピング表示を解除
          socket.to(roomId).emit('chat:typing', {
            roomId,
            socketId: socket.id,
            username: validation.username,
            isTyping: false,
          });

          // 同一インスタンス内の参加者（送信者本人を含む）へ即時配信
          io.to(roomId).emit('chat:message', { item: savedItem });

          ack?.({ ok: true, item: savedItem });
        } catch (err) {
          console.error('chat:send エラー:', err);
          ack?.({
            ok: false,
            message: 'メッセージの保存に失敗しました。通信状態を確認して再度お試しください。',
          });
        }
      }
    );

    // 生存確認（ハートビート）
    socket.on('chat:heartbeat', async () => {
      try {
        if (socket.data.joinedRoomId) {
          await touchMemberHeartbeat(socket.id);
        }
      } catch (err) {
        console.error('chat:heartbeat エラー:', err);
      }
    });

    // 切断時の席解放
    socket.on('disconnect', async (reason) => {
      console.log(`chat disconnected: ${socket.id} (${reason})`);
      try {
        await performLeaveRoom(socket);
      } catch (err) {
        console.error('disconnect 時の席解放エラー:', err);
      }
    });
  });

  return io;
}