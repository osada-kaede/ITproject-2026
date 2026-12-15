(() => {
  const roomId = document.body.dataset.roomId || '';
  const seatLabelEl = document.getElementById('my-seat-label');
  const leaveBtn = document.getElementById('leave-room-btn');
  const statusBanner = document.getElementById('status-banner');
  const errorBanner = document.getElementById('error-banner');
  const messageListEl = document.getElementById('message-list');
  const sendForm = document.getElementById('send-message-form');
  const messageInput = document.getElementById('message-input');
  const sendBtn = document.getElementById('send-message-btn');

  const tabId = sessionStorage.getItem('chat_v2_tab_id') || '';
  let seatInfo = null;
  try {
    const raw = sessionStorage.getItem('chat_v2_seat');
    if (raw) {
      seatInfo = JSON.parse(raw);
    }
  } catch (_err) {
    seatInfo = null;
  }

  if (!tabId || !seatInfo || seatInfo.roomId !== roomId || !seatInfo.seatToken) {
    window.alert('このルームの入室資格がありません。一覧からパスワードを入力して入室してください。');
    window.location.href = '/chat/v2/';
    return;
  }

  seatLabelEl.textContent = `${seatInfo.senderLabel}（座席番号: ${seatInfo.seatNumber}）`;

  const renderedMessageIds = new Set();
  let isLoadingHistory = true;
  let pendingMessages = [];
  let isRoomClosed = false;

  function showBanner(el, msg) {
    el.textContent = msg;
    el.style.display = 'block';
  }

  function hideBanner(el) {
    el.textContent = '';
    el.style.display = 'none';
  }

  function setInputEnabled(enabled) {
    messageInput.disabled = !enabled || isRoomClosed;
    sendBtn.disabled = !enabled || isRoomClosed;
  }

  function formatTime(isoString) {
    const d = new Date(isoString);
    return d.toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  }

  function appendMessageElement(msg) {
    if (msg.room_id !== roomId) return;
    if (renderedMessageIds.has(msg.id)) return;
    renderedMessageIds.add(msg.id);

    const item = document.createElement('div');
    item.className = 'msg-item';

    const head = document.createElement('div');
    head.className = 'msg-head';
    head.textContent = `${msg.sender_label} ・ ${formatTime(msg.created_at)}`;

    const body = document.createElement('div');
    body.className = 'msg-body';
    body.textContent = msg.content;

    item.appendChild(head);
    item.appendChild(body);
    messageListEl.appendChild(item);
    messageListEl.scrollTop = messageListEl.scrollHeight;
  }

  function handleSessionInvalid(reasonText) {
    if (isRoomClosed) return;
    isRoomClosed = true;
    setInputEnabled(false);
    sessionStorage.removeItem('chat_v2_seat');
    window.ChatV2SocketClient.disconnect();
    hideBanner(statusBanner);
    // 終了後は履歴閲覧・新規受信も終了する
    messageListEl.innerHTML = '';
    showBanner(errorBanner, `${reasonText}（「退出する（一覧へ戻る）」から一覧に戻ってください）`);
  }

  async function verifyRejoinAndLoadHistory() {
    isLoadingHistory = true;
    pendingMessages = [];
    try {
      const rejoinRes = await fetch(`/chat/v2/api/rooms/${encodeURIComponent(roomId)}/rejoin`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${seatInfo.seatToken}`,
        },
        body: JSON.stringify({ tabId }),
      });
      const rejoinData = await rejoinRes.json();
      if (!rejoinRes.ok) {
        handleSessionInvalid(rejoinData.error || 'ルームが終了したため再入室できません。');
        return;
      }

      seatLabelEl.textContent = `${rejoinData.senderLabel}（座席番号: ${rejoinData.seatNumber}）`;

      const res = await fetch(`/chat/v2/api/rooms/${encodeURIComponent(roomId)}/messages`, {
        headers: {
          Authorization: `Bearer ${seatInfo.seatToken}`,
        },
      });
      const data = await res.json();
      if (!res.ok) {
        if (res.status === 401 || res.status === 403) {
          handleSessionInvalid(data.error || 'ルームが終了したか、入室資格が無効です。');
          return;
        }
        showBanner(errorBanner, data.error || '履歴の読み込みに失敗しました。');
        return;
      }

      renderedMessageIds.clear();
      messageListEl.innerHTML = '';
      const messages = data.messages || [];
      if (messages.length === 0 && pendingMessages.length === 0) {
        const emptyHint = document.createElement('div');
        emptyHint.id = 'empty-history-hint';
        emptyHint.style.color = '#777';
        emptyHint.textContent = 'まだメッセージはありません。最初のメッセージを送ってみましょう。';
        messageListEl.appendChild(emptyHint);
      } else {
        for (const msg of messages) {
          appendMessageElement(msg);
        }
      }

      isLoadingHistory = false;
      pendingMessages.sort((a, b) => a.id - b.id);
      for (const pMsg of pendingMessages) {
        const hint = document.getElementById('empty-history-hint');
        if (hint) hint.remove();
        appendMessageElement(pMsg);
      }
      pendingMessages = [];
    } catch (_err) {
      showBanner(errorBanner, '再入室・履歴取得中に通信エラーが発生しました。');
      isLoadingHistory = false;
    }
  }

  function handleIncomingNewMessage(msg) {
    if (isRoomClosed || msg.room_id !== roomId) return;
    if (isLoadingHistory) {
      pendingMessages.push(msg);
      return;
    }
    const hint = document.getElementById('empty-history-hint');
    if (hint) hint.remove();
    appendMessageElement(msg);
  }

  window.ChatV2SocketClient.connect({
    roomId,
    seatToken: seatInfo.seatToken,
    onNewMessage: handleIncomingNewMessage,
    onRoomClosed: (msg) => {
      handleSessionInvalid(msg);
    },
    onDisconnect: () => {
      if (!isRoomClosed) {
        setInputEnabled(false);
        showBanner(statusBanner, '通信が切断されました（席は保持されています）。再接続を待っています...');
      }
    },
    onReconnect: () => {
      if (!isRoomClosed) {
        hideBanner(statusBanner);
        setInputEnabled(true);
        void verifyRejoinAndLoadHistory();
      }
    },
    onAuthError: (errMsg) => {
      handleSessionInvalid(errMsg);
    },
  });

  sendForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    hideBanner(errorBanner);
    if (isRoomClosed) return;

    const content = messageInput.value;
    if (content.trim().length === 0) {
      showBanner(errorBanner, 'メッセージを入力してください。');
      return;
    }

    setInputEnabled(false);
    try {
      const res = await fetch(`/chat/v2/api/rooms/${encodeURIComponent(roomId)}/messages`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${seatInfo.seatToken}`,
        },
        body: JSON.stringify({ content }),
      });
      const data = await res.json();
      if (!res.ok) {
        if (res.status === 401 || res.status === 403) {
          handleSessionInvalid(data.error || 'ルームが終了したため投稿できません。');
          return;
        }
        showBanner(errorBanner, data.error || 'メッセージの送信に失敗しました。');
        return;
      }

      messageInput.value = '';
      const hint = document.getElementById('empty-history-hint');
      if (hint) hint.remove();
      appendMessageElement(data.message);
    } catch (_err) {
      showBanner(errorBanner, '通信エラーのためメッセージを保存できませんでした。');
    } finally {
      if (!isRoomClosed) {
        setInputEnabled(true);
        messageInput.focus();
      }
    }
  });

  leaveBtn.addEventListener('click', async () => {
    leaveBtn.disabled = true;
    window.ChatV2SocketClient.disconnect();
    try {
      await fetch(`/chat/v2/api/rooms/${encodeURIComponent(roomId)}/leave`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${seatInfo.seatToken}`,
        },
      });
    } catch (_err) {
      // ignore
    } finally {
      renderedMessageIds.clear();
      pendingMessages = [];
      sessionStorage.removeItem('chat_v2_seat');
      window.location.href = '/chat/v2/';
    }
  });

  // 初回表示時にも有効な席か検証して履歴を読み込む
  void verifyRejoinAndLoadHistory();
})();