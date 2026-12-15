import { Server as SocketIOServer, Socket } from 'socket.io';
import {
  ChatV2MessageRow,
  getMaxV2MessageId,
  getNewV2MessagesAfterId,
} from '../models/messageModel';
import { closeExpiredRooms } from '../models/roomModel';
import { verifySeatAccess } from '../services/seatService';

let ioInstance: SocketIOServer | null = null;
let lastBroadcastV2Id = 0;

export function getV2ChannelName(roomId: string): string {
  return `chat_v2:${roomId}`;
}

export function broadcastV2NewMessage(roomId: string, message: ChatV2MessageRow): void {
  if (message.id > lastBroadcastV2Id) {
    lastBroadcastV2Id = message.id;
  }
  if (!ioInstance) return;
  ioInstance.to(getV2ChannelName(roomId)).emit('v2:new_message', {
    roomId,
    message,
  });
}

export function broadcastV2RoomClosed(roomId: string): void {
  if (!ioInstance) return;
  ioInstance.to(getV2ChannelName(roomId)).emit('v2:room_closed', {
    roomId,
    message: 'このルームは終了しました。',
  });
}

export function initChatV2Socket(io: SocketIOServer): void {
  ioInstance = io;
  let isSyncing = false;

  getMaxV2MessageId()
    .then((maxId) => {
      lastBroadcastV2Id = maxId;
    })
    .catch((err) => {
      console.error('V2初期メッセージIDの取得に失敗しました:', err);
    });

  // マルチインスタンス間のメッセージ同期＋期限切れルームの自動終了通知（1.5秒間隔）
  setInterval(async () => {
    if (isSyncing || !ioInstance) return;
    isSyncing = true;
    try {
      const closedIds = await closeExpiredRooms();
      for (const closedId of closedIds) {
        broadcastV2RoomClosed(closedId);
      }

      const items = await getNewV2MessagesAfterId(lastBroadcastV2Id, 50);
      for (const msg of items) {
        if (msg.id > lastBroadcastV2Id) {
          lastBroadcastV2Id = msg.id;
        }
        ioInstance.to(getV2ChannelName(msg.room_id)).emit('v2:new_message', {
          roomId: msg.room_id,
          message: msg,
        });
      }
    } catch (err) {
      console.error('V2インスタンス間同期ポーリングエラー:', err);
    } finally {
      isSyncing = false;
    }
  }, 1500);

  io.on('connection', (socket: Socket) => {
    socket.on(
      'v2:join_channel',
      async (payload: unknown, ack?: (res: Record<string, unknown>) => void) => {
        try {
          const obj = payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : {};
          const roomId = typeof obj.roomId === 'string' ? obj.roomId.trim() : '';
          const seatToken = typeof obj.seatToken === 'string' ? obj.seatToken.trim() : '';

          const seat = await verifySeatAccess(roomId, seatToken);

          const prevChannel = socket.data.v2Channel as string | undefined;
          if (prevChannel && prevChannel !== getV2ChannelName(roomId)) {
            await socket.leave(prevChannel);
          }

          const channel = getV2ChannelName(roomId);
          await socket.join(channel);
          socket.data.v2RoomId = roomId;
          socket.data.v2Channel = channel;
          socket.data.v2SeatId = seat.id;

          ack?.({ ok: true, roomId, seatNumber: seat.seat_number });
        } catch (err) {
          ack?.({
            ok: false,
            error: err instanceof Error ? err.message : 'チャンネル参加に失敗しました。',
          });
        }
      }
    );

    socket.on('v2:leave_channel', async () => {
      const prevChannel = socket.data.v2Channel as string | undefined;
      if (prevChannel) {
        await socket.leave(prevChannel);
        socket.data.v2Channel = undefined;
        socket.data.v2RoomId = undefined;
      }
    });

    // 切断時（disconnect）はDB上の席を解放せず保持する
    socket.on('disconnect', () => {
      // 意図的に席解放を行わない
    });
  });
}