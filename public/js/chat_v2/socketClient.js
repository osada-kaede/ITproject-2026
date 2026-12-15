window.ChatV2SocketClient = (() => {
  let socket = null;
  let activeRoomId = '';
  let activeSeatToken = '';

  function connect(params) {
    const {
      roomId,
      seatToken,
      onNewMessage,
      onRoomClosed,
      onDisconnect,
      onReconnect,
      onAuthError,
    } = params;

    activeRoomId = roomId;
    activeSeatToken = seatToken;

    if (socket) {
      socket.disconnect();
    }

    socket = io({
      transports: ['polling', 'websocket'],
    });

    const joinChannel = (isReconnection) => {
      socket.emit(
        'v2:join_channel',
        { roomId: activeRoomId, seatToken: activeSeatToken },
        (res) => {
          if (!res || !res.ok) {
            onAuthError?.((res && res.error) || '入室認証に失敗しました。');
            return;
          }
          if (isReconnection) {
            onReconnect?.();
          }
        }
      );
    };

    let hasConnectedOnce = false;

    socket.on('connect', () => {
      const isReconnection = hasConnectedOnce;
      hasConnectedOnce = true;
      joinChannel(isReconnection);
    });

    socket.on('v2:new_message', (payload) => {
      if (!payload || payload.roomId !== activeRoomId || !payload.message) return;
      onNewMessage?.(payload.message);
    });

    socket.on('v2:room_closed', (payload) => {
      if (!payload || payload.roomId !== activeRoomId) return;
      onRoomClosed?.(payload.message || 'このルームは終了しました。');
    });

    socket.on('disconnect', () => {
      onDisconnect?.();
    });

    socket.on('connect_error', () => {
      onDisconnect?.();
    });
  }

  function disconnect() {
    if (socket) {
      socket.emit('v2:leave_channel');
      socket.disconnect();
      socket = null;
    }
    activeRoomId = '';
    activeSeatToken = '';
  }

  return {
    connect,
    disconnect,
  };
})();