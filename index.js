/* トップページ（部屋の作成 / 入室） */
(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);

  /* パスワード表示チェックボックス */
  document.querySelectorAll('[data-show-password]').forEach((checkbox) => {
    const card = checkbox.closest('form');
    checkbox.addEventListener('change', () => {
      card.querySelectorAll('input[type="password"], input[data-shown]').forEach((input) => {
        input.type = checkbox.checked ? 'text' : 'password';
        if (checkbox.checked) input.setAttribute('data-shown', '');
        else input.removeAttribute('data-shown');
      });
    });
  });

  /* 入力から部屋IDを取り出す（リンク貼り付け対応） */
  function extractRoomId(raw) {
    const s = String(raw || '').trim();
    if (!s) return '';
    if (/^https?:\/\//i.test(s)) {
      try {
        const u = new URL(s);
        return (u.searchParams.get('id') || '').trim();
      } catch (e) {
        /* fallthrough */
      }
    }
    return s;
  }

  function roomUrl(roomId) {
    return new URL('room.html?id=' + encodeURIComponent(roomId), location.href).href;
  }

  /* ---- 部屋を作成 ---- */
  $('createForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = $('roomName').value.trim();
    const password = $('newPassword').value;
    const password2 = $('newPassword2').value;

    if (password.length < 1 || password.length > 200) {
      FR.toast('パスワードは1〜200文字で入力してください', true);
      return;
    }
    if (password !== password2) {
      FR.toast('パスワード（確認）が一致しません', true);
      return;
    }

    const btn = $('createBtn');
    btn.disabled = true;
    btn.textContent = '作成中…';
    try {
      const data = await FR.api('/api/rooms', {
        method: 'POST',
        body: { name: name, password: password }
      });
      // 作成者をそのまま入室させる（パスワード再入力なし）
      FR.Store.set('fr_token_' + data.id, data.token);
      $('resultId').value = data.id;
      $('resultUrl').value = roomUrl(data.id);
      $('createdPanel').classList.remove('hidden');
      $('createdPanel').scrollIntoView({ behavior: 'smooth', block: 'center' });
      FR.toast('部屋を作成しました');
    } catch (err) {
      FR.toast(err.message, true);
    } finally {
      btn.disabled = false;
      btn.textContent = '部屋を作成する';
    }
  });

  $('copyIdBtn').addEventListener('click', async () => {
    if (await FR.copyText($('resultId').value)) FR.toast('部屋IDをコピーしました');
  });

  $('copyUrlBtn').addEventListener('click', async () => {
    if (await FR.copyText($('resultUrl').value)) FR.toast('リンクをコピーしました');
  });

  $('openRoomBtn').addEventListener('click', () => {
    location.href = $('resultUrl').value;
  });

  /* ---- 部屋に入る ---- */
  $('joinForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const roomId = extractRoomId($('joinRoomId').value);
    const password = $('joinPassword').value;

    if (!roomId) {
      FR.toast('部屋IDまたは部屋名を入力してください', true);
      return;
    }

    const btn = $('joinBtn');
    btn.disabled = true;
    btn.textContent = '確認中…';
    try {
      await FR.api('/api/rooms/' + encodeURIComponent(roomId)); // 部屋の存在確認
      const data = await FR.api('/api/rooms/' + encodeURIComponent(roomId) + '/auth', {
        method: 'POST',
        body: { password: password }
      });
      FR.Store.set('fr_token_' + roomId, data.token);
      location.href = 'room.html?id=' + encodeURIComponent(roomId);
    } catch (err) {
      FR.toast(err.message, true);
      btn.disabled = false;
      btn.textContent = '入室する';
    }
  });
})();
