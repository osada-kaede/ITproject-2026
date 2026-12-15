(() => {
  const form = document.getElementById('create-room-form');
  const nameInput = document.getElementById('room-name');
  const passwordInput = document.getElementById('room-password');
  const durationInput = document.getElementById('room-duration');
  const submitBtn = document.getElementById('create-submit-btn');

  const createError = document.getElementById('create-error');
  const createSuccess = document.getElementById('create-success');
  const listError = document.getElementById('list-error');
  const roomCountSpan = document.getElementById('room-count');
  const tbody = document.getElementById('room-list-tbody');
  const refreshBtn = document.getElementById('refresh-rooms-btn');

  // タブ単位の一意IDをsessionStorageに保持（1タブ＝1席の基準）
  function getOrCreateTabId() {
    let tabId = sessionStorage.getItem('chat_v2_tab_id');
    if (!tabId) {
      tabId = (window.crypto && crypto.randomUUID)
        ? crypto.randomUUID()
        : `${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
      sessionStorage.setItem('chat_v2_tab_id', tabId);
    }
    return tabId;
  }

  function showBox(el, msg) {
    el.textContent = msg;
    el.style.display = 'block';
  }

  function hideBox(el) {
    el.textContent = '';
    el.style.display = 'none';
  }

  function formatTime(isoString) {
    const d = new Date(isoString);
    return d.toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  }

  async function handleJoinRoom(room) {
    hideBox(listError);
    const password = window.prompt(`ルーム「${room.name}」のパスワードを入力してください：`);
    if (password === null) {
      return; // キャンセル
    }
    if (password.trim().length === 0) {
      showBox(listError, 'パスワードが未入力のため入室できません。');
      return;
    }

    const tabId = getOrCreateTabId();
    try {
      const res = await fetch(`/chat/v2/api/rooms/${encodeURIComponent(room.id)}/join`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tabId, password }),
      });
      const data = await res.json();
      if (!res.ok) {
        showBox(listError, data.error || '入室に失敗しました。');
        await fetchAndRenderRooms();
        return;
      }

      sessionStorage.setItem(
        'chat_v2_seat',
        JSON.stringify({
          roomId: data.roomId,
          roomName: data.roomName,
          seatNumber: data.seatNumber,
          senderLabel: data.senderLabel,
          seatToken: data.seatToken,
          expiresAt: data.expiresAt,
        })
      );
      window.location.href = `/chat/v2/rooms/${encodeURIComponent(data.roomId)}`;
    } catch (_err) {
      showBox(listError, '入室リクエストの送信中に通信エラーが発生しました。');
    }
  }

  async function fetchAndRenderRooms() {
    hideBox(listError);
    try {
      const res = await fetch('/chat/v2/api/rooms');
      const data = await res.json();
      if (!res.ok) {
        showBox(listError, data.error || '一覧の取得に失敗しました。');
        return;
      }

      const rooms = data.rooms || [];
      roomCountSpan.textContent = String(rooms.length);
      tbody.innerHTML = '';

      if (rooms.length === 0) {
        const tr = document.createElement('tr');
        const td = document.createElement('td');
        td.colSpan = 4;
        td.textContent = '現在開催中のルームはありません。';
        tr.appendChild(td);
        tbody.appendChild(tr);
        return;
      }

      for (const room of rooms) {
        const tr = document.createElement('tr');

        const tdName = document.createElement('td');
        tdName.textContent = room.name;
        tr.appendChild(tdName);

        const tdExpires = document.createElement('td');
        tdExpires.textContent = `${formatTime(room.expires_at)} まで（${room.duration_minutes}分間）`;
        tr.appendChild(tdExpires);

        const tdSeats = document.createElement('td');
        const badge = document.createElement('span');
        badge.className = 'badge';
        const isFull = room.occupied_seats >= 5;
        badge.textContent = isFull ? `満席 (${room.occupied_seats} / 5 席)` : `${room.occupied_seats} / 5 席`;
        tdSeats.appendChild(badge);
        tr.appendChild(tdSeats);

        const tdActions = document.createElement('td');
        const joinBtn = document.createElement('button');
        joinBtn.type = 'button';
        joinBtn.textContent = isFull ? '満席' : '入室する';
        joinBtn.style.marginRight = '8px';
        joinBtn.addEventListener('click', () => void handleJoinRoom(room));
        tdActions.appendChild(joinBtn);

        const closeBtn = document.createElement('button');
        closeBtn.type = 'button';
        closeBtn.textContent = '終了（検証用）';
        closeBtn.addEventListener('click', () => void handleForceClose(room.id, room.name));
        tdActions.appendChild(closeBtn);

        tr.appendChild(tdActions);
        tbody.appendChild(tr);
      }
    } catch (_err) {
      showBox(listError, '通信エラーが発生しました。');
    }
  }

  async function handleForceClose(roomId, roomName) {
    if (!window.confirm(`ルーム「${roomName}」を終了しますか？（残席もすべて解放されます）`)) {
      return;
    }
    try {
      const res = await fetch(`/chat/v2/api/rooms/${encodeURIComponent(roomId)}/close`, {
        method: 'POST',
      });
      const data = await res.json();
      if (!res.ok) {
        showBox(listError, data.error || '終了処理に失敗しました。');
      }
      await fetchAndRenderRooms();
    } catch (_err) {
      showBox(listError, '終了リクエストの送信に失敗しました。');
    }
  }

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    hideBox(createError);
    hideBox(createSuccess);

    const name = nameInput.value;
    const password = passwordInput.value;
    const rawDur = durationInput.value.trim();
    const durationNum = rawDur === '' ? NaN : Number(rawDur);

    if (name.trim().length === 0) {
      showBox(createError, 'ルーム名を入力してください。');
      return;
    }
    if (password.trim().length === 0) {
      showBox(createError, 'パスワードを入力してください。');
      return;
    }
    if (!Number.isInteger(durationNum) || durationNum < 1 || durationNum > 60) {
      showBox(createError, '維持時間は1〜60の整数で入力してください。');
      return;
    }

    submitBtn.disabled = true;
    try {
      const res = await fetch('/chat/v2/api/rooms', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, password, durationMinutes: durationNum }),
      });
      const data = await res.json();
      if (!res.ok) {
        showBox(createError, data.error || 'ルームの作成に失敗しました。');
        return;
      }

      showBox(createSuccess, `ルーム「${data.room.name}」を作成しました。`);
      nameInput.value = '';
      passwordInput.value = '';
      durationInput.value = '30';
      await fetchAndRenderRooms();
    } catch (_err) {
      showBox(createError, 'サーバーとの通信に失敗しました。');
    } finally {
      submitBtn.disabled = false;
    }
  });

  refreshBtn.addEventListener('click', () => {
    void fetchAndRenderRooms();
  });

  getOrCreateTabId();
  void fetchAndRenderRooms();
  setInterval(() => {
    void fetchAndRenderRooms();
  }, 10000);
})();