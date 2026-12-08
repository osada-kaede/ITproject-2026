(() => {
  const roomId = document.body.dataset.roomId || 'general';
  const maxMembers = Number(document.body.dataset.maxMembers || '5');

  const connectionStatusEl = document.getElementById('connection-status');
  const errorBannerEl = document.getElementById('error-banner');
  const fullPanelEl = document.getElementById('full-panel');
  const fullMessageEl = document.getElementById('full-message');
  const retryJoinBtn = document.getElementById('retry-join-btn');
  const chatAreaEl = document.getElementById('chat-area');
  const presenceInfoEl = document.getElementById('presence-info');
  const messageListEl = document.getElementById('message-list');
  const chatFormEl = document.getElementById('chat-form');
  const usernameInputEl = document.getElementById('username-input');
  const commentInputEl = document.getElementById('comment-input');
  const sendBtnEl = document.getElementById('send-btn');

  let isJoined = false;
  let isSending = false;
  const renderedIds = new Set();

  function showError(message) {
    errorBannerEl.textContent = message;
    errorBannerEl.style.display = 'block';
  }

  function clearError() {
    errorBannerEl.textContent = '';
    errorBannerEl.style.display = 'none';
  }

  function updatePresence(count, max) {
    presenceInfoEl.textContent = `参加人数: ${count} / ${max} 名`;
  }

  function formatDateTime(isoString) {
    const date = new Date(isoString);
    if (Number.isNaN(date.getTime())) {
      return '';
    }
    return date.toLocaleString('ja-JP');
  }

  function appendMessage(item) {
    if (!item || typeof item.id !== 'number') return;
    if (renderedIds.has(item.id)) return;
    renderedIds.add(item.id);

    const row = document.createElement('div');
    row.className = 'message-item';

    const meta = document.createElement('div');
    meta.className = 'message-meta';

    const userSpan = document.createElement('span');
    userSpan.className = 'message-user';
    userSpan.textContent = item.username;

    const timeSpan = document.createElement('span');
    timeSpan.textContent = formatDateTime(item.created_at);

    meta.appendChild(userSpan);
    meta.appendChild(timeSpan);

    const commentDiv = document.createElement('div');
    commentDiv.className = 'message-comment';
    commentDiv.textContent = item.comment;

    row.appendChild(meta);
    row.appendChild(commentDiv);
    messageListEl.appendChild(row);

    // 最新20件のみDOM上に保持する
    while (messageListEl.children.length > 20) {
      messageListEl.removeChild(messageListEl.firstElementChild);
    }

    messageListEl.scrollTop = messageListEl.scrollHeight;
  }

  function renderInitialMessages(items) {
    messageListEl.innerHTML = '';
    renderedIds.clear();
    if (!Array.isArray(items)) return;
    for (const item of items) {
      appendMessage(item);
    }
  }

  const socket = io({
    transports: ['websocket', 'polling'],
  });

  function joinRoom() {
    clearError();
    connectionStatusEl.textContent = '入室処理中...';
    socket.emit('chat:join', { roomId }, (res) => {
      if (!res || !res.ok) {
        isJoined = false;
        chatAreaEl.style.display = 'none';
        if (res && res.reason === 'FULL') {
          connectionStatusEl.textContent = '満席のため待機中';
          fullMessageEl.textContent = res.message || `現在満席（最大${maxMembers}名）のため入室できません。`;
          fullPanelEl.style.display = 'block';
        } else {
          connectionStatusEl.textContent = '入室エラー';
          fullPanelEl.style.display = 'none';
          showError((res && res.message) || '入室に失敗しました。');
        }
        return;
      }

      isJoined = true;
      fullPanelEl.style.display = 'none';
      chatAreaEl.style.display = 'block';
      sendBtnEl.disabled = false;
      connectionStatusEl.textContent = `接続中（ルーム: ${res.roomId}）`;
      updatePresence(res.memberCount, res.maxMembers);
      renderInitialMessages(res.messages);
    });
  }

  socket.on('connect', () => {
    joinRoom();
  });

  socket.on('disconnect', () => {
    isJoined = false;
    sendBtnEl.disabled = true;
    connectionStatusEl.textContent = 'サーバーとの接続が切れました。再接続を試みています...';
  });

  socket.on('connect_error', () => {
    isJoined = false;
    sendBtnEl.disabled = true;
    connectionStatusEl.textContent = '接続エラーが発生しました。再接続を試みています...';
  });

  socket.on('chat:presence', (payload) => {
    if (!payload || payload.roomId !== roomId) return;
    updatePresence(payload.memberCount, payload.maxMembers);
  });

  socket.on('chat:message', (payload) => {
    if (!isJoined || !payload || !payload.item) return;
    if (payload.item.room_id !== roomId) return;
    appendMessage(payload.item);
  });

  retryJoinBtn.addEventListener('click', () => {
    if (!socket.connected) {
      socket.connect();
    } else {
      joinRoom();
    }
  });

  chatFormEl.addEventListener('submit', (e) => {
    e.preventDefault();
    if (!isJoined || isSending) return;

    clearError();
    const username = usernameInputEl.value;
    const comment = commentInputEl.value;

    isSending = true;
    sendBtnEl.disabled = true;

    socket.emit('chat:send', { username, comment }, (res) => {
      isSending = false;
      sendBtnEl.disabled = !isJoined;

      if (!res || !res.ok) {
        showError((res && res.message) || '送信に失敗しました。');
        return;
      }

      if (res.item) {
        appendMessage(res.item);
      }
      commentInputEl.value = '';
      commentInputEl.focus();
    });
  });

  // 25秒ごとに生存確認（ハートビート）を送信
  setInterval(() => {
    if (socket.connected && isJoined) {
      socket.emit('chat:heartbeat');
    }
  }, 25000);
})();