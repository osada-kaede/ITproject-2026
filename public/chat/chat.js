(() => {
  const roomId = document.body.dataset.roomId || 'general';
  const maxMembers = Number(document.body.dataset.maxMembers || '5');
  const maxComment = Number(document.body.dataset.maxComment || '200');
  const baseTitle = `リアルタイムチャット (${roomId})`;
  document.title = baseTitle;

  const statusDotEl = document.getElementById('status-dot');
  const connectionStatusEl = document.getElementById('connection-status');
  const errorBannerEl = document.getElementById('error-banner');
  const fullPanelEl = document.getElementById('full-panel');
  const fullMessageEl = document.getElementById('full-message');
  const retryJoinBtn = document.getElementById('retry-join-btn');
  const leftPanelEl = document.getElementById('left-panel');
  const rejoinBtn = document.getElementById('rejoin-btn');
  const leaveBtn = document.getElementById('leave-btn');
  const chatAreaEl = document.getElementById('chat-area');
  const presenceInfoEl = document.getElementById('presence-info');
  const messageListEl = document.getElementById('message-list');
  const typingBarEl = document.getElementById('typing-bar');
  const chatFormEl = document.getElementById('chat-form');
  const usernameInputEl = document.getElementById('username-input');
  const commentInputEl = document.getElementById('comment-input');
  const charCounterEl = document.getElementById('char-counter');
  const sendBtnEl = document.getElementById('send-btn');
  const soundToggleBtn = document.getElementById('sound-toggle-btn');
  const desktopNotifyBtn = document.getElementById('desktop-notify-btn');

  let isJoined = false;
  let isManuallyLeft = false;
  let isSending = false;
  let unreadCount = 0;
  let soundEnabled = localStorage.getItem('chat_sound_enabled') !== 'false';
  let isCurrentlyTyping = false;
  let typingStopTimer = null;

  const renderedIds = new Set();
  const mySentIds = new Set();
  // socketId -> { username, expiresAt }
  const typingUsers = new Map();

  // 保存されたユーザー名を復元
  const savedUsername = localStorage.getItem('chat_username');
  if (savedUsername) {
    usernameInputEl.value = savedUsername;
  }

  // 通知音ボタンの初期表示
  function updateSoundButtonUI() {
    soundToggleBtn.classList.toggle('active', soundEnabled);
    soundToggleBtn.innerHTML = soundEnabled
      ? '🔔 <span class="btn-label">通知音ON</span>'
      : '🔕 <span class="btn-label">通知音OFF</span>';
  }
  updateSoundButtonUI();

  // デスクトップ通知ボタンの初期表示
  function updateDesktopNotifyUI() {
    if (!('Notification' in window)) {
      desktopNotifyBtn.style.display = 'none';
      return;
    }
    if (Notification.permission === 'granted') {
      desktopNotifyBtn.classList.add('active');
      desktopNotifyBtn.innerHTML = '✅ <span class="btn-label">通知ON</span>';
    } else if (Notification.permission === 'denied') {
      desktopNotifyBtn.classList.remove('active');
      desktopNotifyBtn.innerHTML = '🚫 <span class="btn-label">通知ブロック</span>';
    } else {
      desktopNotifyBtn.classList.remove('active');
      desktopNotifyBtn.innerHTML = '💬 <span class="btn-label">通知許可</span>';
    }
  }
  updateDesktopNotifyUI();

  // Web Audio API で軽やかな通知音を鳴らす
  function playNotificationSound() {
    if (!soundEnabled) return;
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      const now = ctx.currentTime;

      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(880, now);
      osc.frequency.exponentialRampToValueAtTime(1174.66, now + 0.08);

      gain.gain.setValueAtTime(0.08, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.25);

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.26);
    } catch {
      // 自動再生制限時は無視
    }
  }

  // デスクトップ通知を送る
  function sendDesktopNotification(item) {
    if (!('Notification' in window)) return;
    if (Notification.permission !== 'granted') return;
    if (!document.hidden) return;

    try {
      const n = new Notification(`${item.username} (${roomId})`, {
        body: item.comment,
        tag: `chat-${roomId}`,
      });
      n.onclick = () => {
        window.focus();
        n.close();
      };
    } catch {
      // 環境制約時は無視
    }
  }

  // タブがアクティブに戻ったら未読カウントをリセット
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) {
      unreadCount = 0;
      document.title = baseTitle;
    }
  });

  function setStatus(state, text) {
    statusDotEl.className = 'status-dot';
    if (state === 'connected') statusDotEl.classList.add('connected');
    if (state === 'error') statusDotEl.classList.add('error');
    connectionStatusEl.textContent = text;
  }

  function showError(message) {
    errorBannerEl.textContent = message;
    errorBannerEl.style.display = 'block';
  }

  function clearError() {
    errorBannerEl.textContent = '';
    errorBannerEl.style.display = 'none';
  }

  function updatePresence(count, max) {
    presenceInfoEl.textContent = `・参加 ${count} / ${max}名`;
  }

  function formatTime(isoString) {
    const date = new Date(isoString);
    if (Number.isNaN(date.getTime())) return '';
    return date.toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' });
  }

  function updateCharCounter() {
    const len = Array.from(commentInputEl.value).length;
    charCounterEl.textContent = `${len} / ${maxComment}`;
  }
  updateCharCounter();

  // タイピング中表示の再描画
  function renderTypingBar() {
    const now = Date.now();
    for (const [sid, info] of typingUsers.entries()) {
      if (info.expiresAt <= now) {
        typingUsers.delete(sid);
      }
    }

    if (typingUsers.size === 0) {
      typingBarEl.innerHTML = '';
      return;
    }

    const names = Array.from(typingUsers.values()).map((v) => `${v.username}さん`);
    const label =
      names.length <= 2
        ? `${names.join('、')}が入力中`
        : `${names.slice(0, 2).join('、')}ほか${names.length - 2}名が入力中`;

    typingBarEl.innerHTML = '';
    const dots = document.createElement('span');
    dots.className = 'typing-dots';
    dots.innerHTML = '<span></span><span></span><span></span>';

    const textSpan = document.createElement('span');
    textSpan.textContent = label;

    typingBarEl.appendChild(dots);
    typingBarEl.appendChild(textSpan);
  }

  setInterval(renderTypingBar, 1000);

  // 入退室システムメッセージの追加
  function appendSystemMessage(text) {
    if (!text) return;
    const emptyEl = messageListEl.querySelector('.empty-state');
    if (emptyEl) emptyEl.remove();

    const row = document.createElement('div');
    row.className = 'system-row';
    row.textContent = text;
    messageListEl.appendChild(row);

    messageListEl.scrollTop = messageListEl.scrollHeight;
  }

  function appendMessage(item, options = { notify: false }) {
    if (!item || typeof item.id !== 'number') return;
    if (renderedIds.has(item.id)) return;
    renderedIds.add(item.id);

    const emptyEl = messageListEl.querySelector('.empty-state');
    if (emptyEl) emptyEl.remove();

    const currentName = usernameInputEl.value.trim();
    const isMine = mySentIds.has(item.id) || (currentName !== '' && item.username === currentName);

    const row = document.createElement('div');
    row.className = isMine ? 'message-row mine' : 'message-row';

    const meta = document.createElement('div');
    meta.className = 'message-meta';

    const userSpan = document.createElement('span');
    userSpan.className = 'message-user';
    userSpan.textContent = item.username;

    const timeSpan = document.createElement('span');
    timeSpan.textContent = formatTime(item.created_at);

    meta.appendChild(userSpan);
    meta.appendChild(timeSpan);

    const bubble = document.createElement('div');
    bubble.className = 'message-bubble';
    bubble.textContent = item.comment;

    row.appendChild(meta);
    row.appendChild(bubble);
    messageListEl.appendChild(row);

    // 最新20件のみDOM上に保持する
    while (messageListEl.querySelectorAll('.message-row').length > 20) {
      const firstRow = messageListEl.querySelector('.message-row');
      if (firstRow) messageListEl.removeChild(firstRow);
    }

    messageListEl.scrollTop = messageListEl.scrollHeight;

    // 自分以外のリアルタイム新着メッセージなら通知する
    if (options.notify && !isMine) {
      playNotificationSound();
      if (document.hidden) {
        unreadCount += 1;
        document.title = `(${unreadCount}) ${baseTitle}`;
        sendDesktopNotification(item);
      }
    }
  }

  function renderInitialMessages(items) {
    messageListEl.innerHTML = '';
    renderedIds.clear();
    if (!Array.isArray(items) || items.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'empty-state';
      empty.textContent = 'まだメッセージはありません。最初のひとことを送ってみましょう！';
      messageListEl.appendChild(empty);
      return;
    }
    for (const item of items) {
      appendMessage(item, { notify: false });
    }
  }

  const socket = io({
    transports: ['websocket', 'polling'],
  });

  function emitTypingState(isTyping) {
    if (!socket.connected || !isJoined) return;
    if (isCurrentlyTyping === isTyping) return;
    isCurrentlyTyping = isTyping;
    socket.emit('chat:typing', {
      username: usernameInputEl.value.trim() || 'ゲスト',
      isTyping,
    });
  }

  function joinRoom() {
    clearError();
    isManuallyLeft = false;
    leftPanelEl.style.display = 'none';
    setStatus('connecting', '入室処理中...');

    const username = usernameInputEl.value.trim() || 'ゲスト';
    socket.emit('chat:join', { roomId, username }, (res) => {
      if (!res || !res.ok) {
        isJoined = false;
        chatAreaEl.style.display = 'none';
        leaveBtn.style.display = 'none';
        if (res && res.reason === 'FULL') {
          setStatus('error', '満席のため待機中');
          fullMessageEl.textContent =
            res.message || `現在満席（最大${maxMembers}名）のため入室できません。`;
          fullPanelEl.style.display = 'block';
        } else {
          setStatus('error', '入室エラー');
          fullPanelEl.style.display = 'none';
          showError((res && res.message) || '入室に失敗しました。');
        }
        return;
      }

      isJoined = true;
      typingUsers.clear();
      renderTypingBar();
      fullPanelEl.style.display = 'none';
      leftPanelEl.style.display = 'none';
      chatAreaEl.style.display = 'flex';
      leaveBtn.style.display = 'inline-flex';
      sendBtnEl.disabled = false;
      setStatus('connected', '接続中');
      updatePresence(res.memberCount, res.maxMembers);
      renderInitialMessages(res.messages);
    });
  }

  socket.on('connect', () => {
    if (!isManuallyLeft) {
      joinRoom();
    }
  });

  socket.on('disconnect', () => {
    isJoined = false;
    isCurrentlyTyping = false;
    sendBtnEl.disabled = true;
    leaveBtn.style.display = 'none';
    if (!isManuallyLeft) {
      setStatus('error', '切断・再接続中...');
    }
  });

  socket.on('connect_error', () => {
    isJoined = false;
    sendBtnEl.disabled = true;
    setStatus('error', '接続エラー・再試行中...');
  });

  socket.on('chat:presence', (payload) => {
    if (!payload || payload.roomId !== roomId) return;
    updatePresence(payload.memberCount, payload.maxMembers);
  });

  socket.on('chat:system', (payload) => {
    if (!isJoined || !payload || payload.roomId !== roomId) return;
    appendSystemMessage(payload.text);
  });

  socket.on('chat:typing', (payload) => {
    if (!isJoined || !payload || payload.roomId !== roomId) return;
    if (!payload.socketId || payload.socketId === socket.id) return;

    if (payload.isTyping) {
      typingUsers.set(payload.socketId, {
        username: payload.username || 'ゲスト',
        expiresAt: Date.now() + 3500,
      });
    } else {
      typingUsers.delete(payload.socketId);
    }
    renderTypingBar();
  });

  socket.on('chat:message', (payload) => {
    if (!isJoined || !payload || !payload.item) return;
    if (payload.item.room_id !== roomId) return;
    appendMessage(payload.item, { notify: true });
  });

  // 退室ボタン押下
  leaveBtn.addEventListener('click', () => {
    if (!isJoined) return;
    emitTypingState(false);
    isManuallyLeft = true;
    isJoined = false;
    leaveBtn.style.display = 'none';
    chatAreaEl.style.display = 'none';
    fullPanelEl.style.display = 'none';
    leftPanelEl.style.display = 'block';
    typingUsers.clear();
    renderTypingBar();
    setStatus('disconnected', '退室済み');
    presenceInfoEl.textContent = '';

    socket.emit('chat:leave');
  });

  // 再入室ボタン押下
  rejoinBtn.addEventListener('click', () => {
    if (!socket.connected) {
      isManuallyLeft = false;
      socket.connect();
    } else {
      joinRoom();
    }
  });

  soundToggleBtn.addEventListener('click', () => {
    soundEnabled = !soundEnabled;
    localStorage.setItem('chat_sound_enabled', String(soundEnabled));
    updateSoundButtonUI();
    if (soundEnabled) {
      playNotificationSound();
    }
  });

  desktopNotifyBtn.addEventListener('click', async () => {
    if (!('Notification' in window)) return;
    if (Notification.permission === 'default') {
      await Notification.requestPermission();
      updateDesktopNotifyUI();
    } else if (Notification.permission === 'denied') {
      showError('ブラウザの設定から通知がブロックされています。アドレスバー左のアイコンから許可に変更できます。');
    }
  });

  retryJoinBtn.addEventListener('click', () => {
    if (!socket.connected) {
      socket.connect();
    } else {
      joinRoom();
    }
  });

  commentInputEl.addEventListener('input', () => {
    updateCharCounter();

    const hasText = commentInputEl.value.trim().length > 0;
    if (hasText) {
      emitTypingState(true);
      clearTimeout(typingStopTimer);
      typingStopTimer = setTimeout(() => {
        emitTypingState(false);
      }, 2500);
    } else {
      clearTimeout(typingStopTimer);
      emitTypingState(false);
    }
  });

  // Ctrl+Enter / Cmd+Enter で送信
  commentInputEl.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      chatFormEl.requestSubmit();
    }
  });

  chatFormEl.addEventListener('submit', (e) => {
    e.preventDefault();
    if (!isJoined || isSending) return;

    clearError();
    clearTimeout(typingStopTimer);
    emitTypingState(false);

    const username = usernameInputEl.value;
    const comment = commentInputEl.value;

    localStorage.setItem('chat_username', username.trim());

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
        mySentIds.add(res.item.id);
        appendMessage(res.item, { notify: false });
      }
      commentInputEl.value = '';
      updateCharCounter();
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