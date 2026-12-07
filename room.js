/* 部屋ページ（パスワード入室 / アップロード / ダウンロード） */
(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);

  const roomId = (new URLSearchParams(location.search).get('id') || '').trim();
  if (!roomId) {
    location.replace('index.html');
    return;
  }

  const tokenKey = 'fr_token_' + roomId;
  let token = FR.Store.get(tokenKey) || '';
  let canonicalId = roomId; // 部屋名で入った場合、表示・リンクは実際の部屋IDを使う

  // トークンは「?token= クエリ」+「X-FileRoom-Token ヘッダー」で送る。
  // Authorization ヘッダーはプレビュー等のプロキシに書き換えられることがあるため使わない。
  function authHeaders() {
    return { 'X-FileRoom-Token': token };
  }

  function apiPath(suffix) {
    return FR.withToken('/api/rooms/' + encodeURIComponent(roomId) + (suffix || ''), token);
  }

  /* ---- 画面切り替え ---- */
  function showLogin() {
    $('roomView').classList.add('hidden');
    $('loginView').classList.remove('hidden');
    $('roomPassword').value = '';
    $('roomPassword').focus();
  }

  function showRoom() {
    $('loginView').classList.add('hidden');
    $('roomView').classList.remove('hidden');
  }

  function lock() {
    token = '';
    FR.Store.remove(tokenKey);
    showLogin();
  }

  /* ---- ファイル一覧の描画 ---- */
  function renderFiles(files, maxFileMb) {
    const list = $('fileList');
    const empty = $('emptyState');
    list.innerHTML = '';

    if (!files || files.length === 0) {
      list.classList.add('hidden');
      empty.classList.remove('hidden');
    } else {
      empty.classList.add('hidden');
      list.classList.remove('hidden');
      files.forEach((f) => {
        const li = document.createElement('li');
        li.className = 'file-item';

        const main = document.createElement('div');
        main.className = 'file-main';

        const a = document.createElement('a');
        a.className = 'file-name';
        a.href = apiPath('/files/' + encodeURIComponent(f.id) + '/download');
        a.textContent = f.name;
        a.title = f.name;

        const meta = document.createElement('span');
        meta.className = 'file-meta';
        meta.textContent = FR.formatBytes(f.size) + ' ・ ' + FR.formatDate(f.uploadedAt);

        main.appendChild(a);
        main.appendChild(meta);

        const del = document.createElement('button');
        del.className = 'btn btn-danger btn-small';
        del.type = 'button';
        del.textContent = '削除';
        del.addEventListener('click', () => deleteFile(f));

        li.appendChild(main);
        li.appendChild(del);
        list.appendChild(li);
      });
    }

    if (maxFileMb) {
      $('uploadHint').textContent = '1ファイル最大 ' + maxFileMb + 'MB まで';
    }
  }

  async function loadFiles() {
    const data = await FR.api(apiPath('/files'), { headers: authHeaders() });
    renderFiles(data.files, data.maxFileMb);
    return data;
  }

  /* ---- パスワード入室 ---- */
  $('showPassword').addEventListener('change', (e) => {
    $('roomPassword').type = e.target.checked ? 'text' : 'password';
  });

  $('loginForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = $('loginBtn');
    btn.disabled = true;
    btn.textContent = '確認中…';
    try {
      const data = await FR.api('/api/rooms/' + encodeURIComponent(roomId) + '/auth', {
        method: 'POST',
        body: { password: $('roomPassword').value }
      });
      token = data.token;
      FR.Store.set(tokenKey, token);
      $('roomTitle').textContent = data.name;
      document.title = data.name + ' — FileRoom';
      showRoom(); // 認証できたらまず部屋を表示（一覧取得に失敗しても入れたまま）
      try {
        await loadFiles();
      } catch (e2) {
        FR.toast('ファイル一覧の取得に失敗しました。「更新」で再試行できます', true);
      }
    } catch (err) {
      FR.toast(err.message, true);
    } finally {
      btn.disabled = false;
      btn.textContent = '開く';
    }
  });

  /* ---- アップロード ---- */
  const dropZone = $('dropZone');
  const fileInput = $('fileInput');

  dropZone.addEventListener('click', () => fileInput.click());

  ['dragover', 'dragenter'].forEach((type) => {
    dropZone.addEventListener(type, (e) => {
      e.preventDefault();
      dropZone.classList.add('dragover');
    });
  });

  ['dragleave', 'drop'].forEach((type) => {
    dropZone.addEventListener(type, (e) => {
      e.preventDefault();
      dropZone.classList.remove('dragover');
    });
  });

  dropZone.addEventListener('drop', (e) => {
    if (e.dataTransfer && e.dataTransfer.files.length) {
      uploadFiles(e.dataTransfer.files);
    }
  });

  fileInput.addEventListener('change', () => {
    if (fileInput.files.length) uploadFiles(fileInput.files);
    fileInput.value = '';
  });

  async function uploadFiles(fileList) {
    const files = Array.from(fileList);
    if (!files.length) return;
    const fd = new FormData();
    files.forEach((f) => fd.append('files', f));
    FR.toast('アップロード中…');
    try {
      const data = await FR.api(apiPath('/files'), {
        method: 'POST',
        body: fd,
        headers: authHeaders()
      });
      renderFiles(data.files);
      FR.toast(files.length + ' 件のファイルをアップロードしました');
    } catch (err) {
      if (err.status === 401) {
        lock();
        FR.toast('セッションが切れました。もう一度パスワードを入力してください', true);
        return;
      }
      FR.toast(err.message, true);
    }
  }

  /* ---- 削除 ---- */
  async function deleteFile(f) {
    if (!confirm('「' + f.name + '」を削除しますか？')) return;
    try {
      const data = await FR.api(apiPath('/files/' + encodeURIComponent(f.id)), {
        method: 'DELETE',
        headers: authHeaders()
      });
      renderFiles(data.files);
      FR.toast('削除しました');
    } catch (err) {
      if (err.status === 401) {
        lock();
        return;
      }
      FR.toast(err.message, true);
    }
  }

  /* ---- その他 ---- */
  $('refreshBtn').addEventListener('click', async () => {
    try {
      await loadFiles();
      FR.toast('一覧を更新しました');
    } catch (err) {
      if (err.status === 401) lock();
      else FR.toast(err.message, true);
    }
  });

  $('logoutBtn').addEventListener('click', () => {
    lock();
    FR.toast('退出しました');
  });

  $('copyLinkBtn').addEventListener('click', async () => {
    const url = new URL('room.html?id=' + encodeURIComponent(canonicalId), location.href).href;
    if (await FR.copyText(url)) FR.toast('リンクをコピーしました');
  });

  /* ---- 初期化 ---- */
  (async function init() {
    try {
      const info = await FR.api('/api/rooms/' + encodeURIComponent(roomId));
      canonicalId = info.id || roomId;
      $('roomIdLabel').textContent = canonicalId;
      $('roomTitle').textContent = info.name;
      $('loginRoomName').textContent = '「' + info.name + '」にアクセスします';
      document.title = info.name + ' — FileRoom';
    } catch (err) {
      FR.toast(err.message, true);
      setTimeout(() => (location.href = 'index.html'), 1500);
      return;
    }

    if (token) {
      try {
        await loadFiles();
        showRoom();
      } catch (err) {
        if (err.status === 401) {
          lock(); // トークンが無効（サーバー再起動など）→ パスワードを再入力
        } else {
          showRoom();
          FR.toast('ファイル一覧の取得に失敗しました。「更新」で再試行できます', true);
        }
      }
      return;
    }
    showLogin();
  })();
})();
