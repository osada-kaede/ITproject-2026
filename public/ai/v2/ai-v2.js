(() => {
  const SELECTED_CONV_KEY = 'ai_v2_selected_conversation_id';

  const createConvForm = document.getElementById('createConvForm');
  const convTitleInput = document.getElementById('convTitleInput');
  const createConvBtn = document.getElementById('createConvBtn');
  const convListEl = document.getElementById('convList');
  const currentConvTitleEl = document.getElementById('currentConvTitle');
  const statusMsgEl = document.getElementById('statusMsg');
  const turnsBoxEl = document.getElementById('turnsBox');
  const sendPromptForm = document.getElementById('sendPromptForm');
  const promptInput = document.getElementById('promptInput');
  const sendPromptBtn = document.getElementById('sendPromptBtn');

  let conversations = [];
  let selectedConversationId = null;
  let isBusy = false;

  function setStatus(message) {
    statusMsgEl.textContent = message || '';
  }

  function updateControlsState() {
    createConvBtn.disabled = isBusy;
    convTitleInput.disabled = isBusy;

    const hasSelected = selectedConversationId !== null;
    promptInput.disabled = isBusy || !hasSelected;
    sendPromptBtn.disabled = isBusy || !hasSelected;
  }

  function renderConversations() {
    convListEl.textContent = '';

    if (conversations.length === 0) {
      const emptyLi = document.createElement('li');
      emptyLi.className = 'conv-item';
      emptyLi.textContent = 'まだ会話がありません';
      convListEl.appendChild(emptyLi);
      return;
    }

    for (const conv of conversations) {
      const li = document.createElement('li');
      li.className = 'conv-item' + (conv.id === selectedConversationId ? ' active' : '');
      li.textContent = conv.title;
      li.addEventListener('click', () => {
        if (isBusy) return;
        selectConversation(conv.id);
      });
      convListEl.appendChild(li);
    }
  }

  function renderTurns(turns) {
    turnsBoxEl.textContent = '';

    const currentConv = conversations.find((c) => c.id === selectedConversationId);
    if (!currentConv) {
      currentConvTitleEl.textContent = '会話を選択または作成してください';
      const guide = document.createElement('p');
      guide.textContent = '左側から新しい会話を作成するか、既存の会話を選んでください。';
      turnsBoxEl.appendChild(guide);
      return;
    }

    currentConvTitleEl.textContent = currentConv.title;

    if (!turns || turns.length === 0) {
      const emptyMsg = document.createElement('p');
      emptyMsg.textContent = 'この会話の履歴はまだありません（0件）。最初の質問を送ってみましょう。';
      turnsBoxEl.appendChild(emptyMsg);
      return;
    }

    for (const turn of turns) {
      const turnDiv = document.createElement('div');
      turnDiv.className = 'turn';

      const userDiv = document.createElement('div');
      userDiv.className = 'msg-user';
      userDiv.textContent = `あなた: ${turn.prompt}`;

      const aiDiv = document.createElement('div');
      aiDiv.className = 'msg-ai';
      aiDiv.textContent = `AI: ${turn.response_text}`;

      turnDiv.appendChild(userDiv);
      turnDiv.appendChild(aiDiv);
      turnsBoxEl.appendChild(turnDiv);
    }

    turnsBoxEl.scrollTop = turnsBoxEl.scrollHeight;
  }

  async function loadTurns(conversationId) {
    const res = await fetch(`/api/ai/v2/conversations/${conversationId}/turns`);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || '履歴の取得に失敗しました。');
    }
    return Array.isArray(data.items) ? data.items : [];
  }

  async function selectConversation(conversationId) {
    selectedConversationId = conversationId;
    localStorage.setItem(SELECTED_CONV_KEY, String(conversationId));
    renderConversations();
    updateControlsState();
    setStatus('');

    try {
      const turns = await loadTurns(conversationId);
      renderTurns(turns);
    } catch (err) {
      renderTurns([]);
      setStatus(err.message);
    }
  }

  async function init() {
    isBusy = true;
    updateControlsState();
    setStatus('');

    try {
      const res = await fetch('/api/ai/v2/conversations');
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || '会話一覧の取得に失敗しました。');
      }

      conversations = Array.isArray(data.items) ? data.items : [];
      const savedIdRaw = localStorage.getItem(SELECTED_CONV_KEY);
      const savedId = savedIdRaw ? Number(savedIdRaw) : null;

      const matched = conversations.find((c) => c.id === savedId);
      if (matched) {
        selectedConversationId = matched.id;
      } else if (conversations.length > 0) {
        selectedConversationId = conversations[0].id;
        localStorage.setItem(SELECTED_CONV_KEY, String(selectedConversationId));
      } else {
        selectedConversationId = null;
      }

      renderConversations();

      if (selectedConversationId !== null) {
        const turns = await loadTurns(selectedConversationId);
        renderTurns(turns);
      } else {
        renderTurns([]);
      }
    } catch (err) {
      setStatus(err.message);
      renderTurns([]);
    } finally {
      isBusy = false;
      updateControlsState();
    }
  }

  createConvForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (isBusy) return;

    const title = convTitleInput.value.trim();
    if (!title) {
      setStatus('会話名を入力してください。');
      return;
    }

    isBusy = true;
    updateControlsState();
    setStatus('会話を作成中...');

    try {
      const res = await fetch('/api/ai/v2/conversations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.item) {
        throw new Error(data.error || '会話の作成に失敗しました。');
      }

      convTitleInput.value = '';
      conversations.unshift(data.item);
      setStatus('');
      await selectConversation(data.item.id);
    } catch (err) {
      setStatus(err.message);
    } finally {
      isBusy = false;
      updateControlsState();
    }
  });

  sendPromptForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (isBusy || selectedConversationId === null) return;

    const prompt = promptInput.value.trim();
    if (!prompt) {
      setStatus('質問を入力してください。');
      return;
    }

    isBusy = true;
    updateControlsState();
    setStatus('AIに送信中...');

    try {
      const res = await fetch(`/api/ai/v2/conversations/${selectedConversationId}/turns`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.item) {
        throw new Error(data.error || '質問の送信に失敗しました。');
      }

      promptInput.value = '';
      setStatus('');
      const turns = await loadTurns(selectedConversationId);
      renderTurns(turns);
    } catch (err) {
      // 失敗時は入力内容（promptInput.value）を残したまま再操作可能にする
      setStatus(err.message);
    } finally {
      isBusy = false;
      updateControlsState();
      if (!promptInput.disabled) {
        promptInput.focus();
      }
    }
  });

  init();
})();