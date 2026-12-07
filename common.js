/* FileRoom 共通ユーティリティ（テーマ / API / トースト / 表示整形） */
(function () {
  'use strict';

  /* ---- テーマ（ブラック / ホワイト） ---- */
  const Theme = {
    apply(theme) {
      document.documentElement.dataset.theme = theme;
      const btn = document.getElementById('themeToggle');
      if (btn) {
        btn.textContent = theme === 'dark' ? '☀️' : '🌙';
        btn.title = theme === 'dark' ? 'ホワイトに切り替え' : 'ブラックに切り替え';
      }
    },
    init() {
      let theme = null;
      try {
        theme = localStorage.getItem('fr_theme');
      } catch (e) {
        /* private mode 等 */
      }
      if (theme !== 'dark' && theme !== 'light') {
        theme =
          window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches
            ? 'dark'
            : 'light';
      }
      Theme.apply(theme);
      const btn = document.getElementById('themeToggle');
      if (btn) {
        btn.addEventListener('click', () => {
          const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
          try {
            localStorage.setItem('fr_theme', next);
          } catch (e) {
            /* noop */
          }
          Theme.apply(next);
        });
      }
    }
  };

  /* ---- トースト ---- */
  let toastTimer = null;
  function toast(message, isError) {
    let el = document.getElementById('toast');
    if (!el) {
      el = document.createElement('div');
      el.id = 'toast';
      document.body.appendChild(el);
    }
    el.textContent = message;
    el.classList.toggle('error', !!isError);
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 2800);
  }

  /* ---- API 呼び出し ---- */
  async function api(path, options) {
    const opts = Object.assign({}, options || {});
    opts.headers = Object.assign({}, (options && options.headers) || {});
    const body = opts.body;
    if (body && !(body instanceof FormData) && typeof body !== 'string') {
      opts.headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(body);
    }
    let res;
    try {
      res = await fetch(path, opts);
    } catch (e) {
      throw new Error('サーバーに接続できません');
    }
    const text = await res.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch (e) {
      data = { error: text || '不正なレスポンスです' };
    }
    if (!res.ok) {
      const err = new Error(
        (data && (data.error || data.message)) || 'エラーが発生しました (' + res.status + ')'
      );
      err.status = res.status;
      throw err;
    }
    return data;
  }

  /* ---- 安全なセッション保存（埋め込み環境では sessionStorage が使えない場合がある） ---- */
  const Store = {
    memory: {},
    get(key) {
      try {
        const v = sessionStorage.getItem(key);
        if (v !== null) return v;
      } catch (e) {
        /* noop */
      }
      return Object.prototype.hasOwnProperty.call(Store.memory, key) ? Store.memory[key] : null;
    },
    set(key, value) {
      const s = String(value);
      Store.memory[key] = s;
      try {
        sessionStorage.setItem(key, s);
      } catch (e) {
        /* noop */
      }
    },
    remove(key) {
      delete Store.memory[key];
      try {
        sessionStorage.removeItem(key);
      } catch (e) {
        /* noop */
      }
    }
  };

  /* ---- トークン付き URL（プロキシにヘッダーを書き換えられても大丈夫な方式） ---- */
  function withToken(url, token) {
    if (!token) return url;
    return url + (url.includes('?') ? '&' : '?') + 'token=' + encodeURIComponent(token);
  }

  /* ---- 表示整形 ---- */
  function formatBytes(n) {
    if (!Number.isFinite(n)) return '-';
    if (n < 1024) return n + ' B';
    const units = ['KB', 'MB', 'GB', 'TB'];
    let value = n / 1024;
    let i = 0;
    while (value >= 1024 && i < units.length - 1) {
      value /= 1024;
      i++;
    }
    return (value >= 10 ? Math.round(value) : value.toFixed(1)) + ' ' + units[i];
  }

  function formatDate(iso) {
    try {
      return new Date(iso).toLocaleString('ja-JP', {
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit'
      });
    } catch (e) {
      return '';
    }
  }

  /* ---- クリップボード ---- */
  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch (e) {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      let ok = false;
      try {
        ok = document.execCommand('copy');
      } catch (e2) {
        ok = false;
      }
      ta.remove();
      return ok;
    }
  }

  window.FR = { Theme, toast, api, formatBytes, formatDate, copyText, Store, withToken };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', Theme.init);
  } else {
    Theme.init();
  }
})();
