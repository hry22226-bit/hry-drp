const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const os = require('os');

const PORT = Number(process.env.PORT) || 3000;
const MAX_FILE_BYTES = (Number(process.env.MAX_FILE_MB) || 500) * 1024 * 1024;
const ROOM_TTL_MS = (Number(process.env.ROOM_TTL_HOURS) || 24) * 60 * 60 * 1000;
const DATA_DIR = process.env.DATA_DIR || path.join(os.tmpdir(), 'simple-room-share');
const ROOMS_DIR = path.join(DATA_DIR, 'rooms');
const SECRET_FILE = path.join(DATA_DIR, '.secret');
const INDEX_HTML = path.join(__dirname, 'index.html');

fs.mkdirSync(ROOMS_DIR, { recursive: true });

// サーバー秘密鍵（再起動しても同じディスク上ならトークンを維持）
let SERVER_SECRET;
if (fs.existsSync(SECRET_FILE)) {
  SERVER_SECRET = fs.readFileSync(SECRET_FILE, 'utf8').trim();
} else {
  SERVER_SECRET = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(SECRET_FILE, SERVER_SECRET, { mode: 0o600 });
}

function passwordToToken(password) {
  return crypto.createHmac('sha256', SERVER_SECRET).update(String(password), 'utf8').digest('hex');
}

function tokenToRoomId(token) {
  if (typeof token !== 'string' || !/^[0-9a-f]{64}$/.test(token)) return null;
  return crypto.createHash('sha256').update('room:' + token, 'utf8').digest('hex');
}

function getRoomPaths(roomId) {
  const dir = path.join(ROOMS_DIR, roomId);
  return {
    dir,
    filesDir: path.join(dir, 'files'),
    metaPath: path.join(dir, 'meta.json')
  };
}

function readMeta(roomId) {
  const { metaPath } = getRoomPaths(roomId);
  if (!fs.existsSync(metaPath)) return null;
  try {
    return JSON.parse(fs.readFileSync(metaPath, 'utf8'));
  } catch {
    return null;
  }
}

function writeMeta(roomId, meta) {
  const { dir, metaPath } = getRoomPaths(roomId);
  if (!fs.existsSync(dir)) return false;
  meta.updatedAt = Date.now();
  const tmpPath = `${metaPath}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(meta), 'utf8');
  fs.renameSync(tmpPath, metaPath);
  return true;
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

function readJsonBody(req, maxBytes = 256 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(Object.assign(new Error('Payload too large'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(Object.assign(new Error('Invalid JSON'), { status: 400 }));
      }
    });
    req.on('error', reject);
  });
}

function safeDecode(val, fallback = '') {
  if (!val) return fallback;
  try {
    return decodeURIComponent(String(val));
  } catch {
    return fallback;
  }
}

function sanitizeFileName(name) {
  const cleaned = String(name || 'file')
    .replace(/[\r\n\0]/g, '')
    .replace(/[\\/]/g, '_')
    .trim();
  return cleaned.slice(0, 255) || 'file';
}

// 古い部屋の自動クリーンアップ
function cleanupExpiredRooms() {
  try {
    const now = Date.now();
    for (const entry of fs.readdirSync(ROOMS_DIR)) {
      const roomDir = path.join(ROOMS_DIR, entry);
      const metaPath = path.join(roomDir, 'meta.json');
      try {
        const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
        if (now - (meta.updatedAt || meta.createdAt || 0) > ROOM_TTL_MS) {
          fs.rmSync(roomDir, { recursive: true, force: true });
        }
      } catch {
        const stat = fs.statSync(roomDir);
        if (now - stat.mtimeMs > ROOM_TTL_MS) {
          fs.rmSync(roomDir, { recursive: true, force: true });
        }
      }
    }
  } catch {
    // ignore cleanup errors
  }
}
setInterval(cleanupExpiredRooms, 30 * 60 * 1000).unref();

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const pathname = url.pathname;
    const method = req.method;

    // ヘルスチェック
    if (method === 'GET' && pathname === '/healthz') {
      return sendJson(res, 200, { ok: true });
    }

    // フロントエンド配信
    if (method === 'GET' && (pathname === '/' || pathname === '/index.html')) {
      const html = fs.readFileSync(INDEX_HTML, 'utf8');
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-cache'
      });
      return res.end(html);
    }

    // 部屋を作成
    if (method === 'POST' && pathname === '/api/rooms/create') {
      const body = await readJsonBody(req);
      const password = typeof body.password === 'string' ? body.password : '';
      if (password.length < 1 || password.length > 500) {
        return sendJson(res, 400, { error: 'パスワードを1文字以上入力してください。' });
      }
      const token = passwordToToken(password);
      const roomId = tokenToRoomId(token);
      const { dir, filesDir } = getRoomPaths(roomId);

      if (readMeta(roomId)) {
        return sendJson(res, 409, {
          error: 'そのパスワードの部屋は既に存在します。「部屋に入る」を押すか、別のパスワードにしてください。'
        });
      }

      fs.mkdirSync(filesDir, { recursive: true });
      const now = Date.now();
      const meta = { createdAt: now, updatedAt: now, items: [] };
      writeMeta(roomId, meta);
      return sendJson(res, 201, { token, room: meta });
    }

    // 部屋に入る
    if (method === 'POST' && pathname === '/api/rooms/enter') {
      const body = await readJsonBody(req);
      const password = typeof body.password === 'string' ? body.password : '';
      if (password.length < 1 || password.length > 500) {
        return sendJson(res, 400, { error: 'パスワードを入力してください。' });
      }
      const token = passwordToToken(password);
      const roomId = tokenToRoomId(token);
      const meta = readMeta(roomId);
      if (!meta) {
        return sendJson(res, 404, {
          error: 'そのパスワードの部屋は見つかりません。新しく作る場合は「部屋を作成」を押してください。'
        });
      }
      return sendJson(res, 200, { token, room: meta });
    }

    // 部屋情報を取得
    if (method === 'GET' && pathname === '/api/rooms') {
      const roomId = tokenToRoomId(req.headers['x-room-token']);
      if (!roomId) return sendJson(res, 401, { error: '認証トークンが無効です。' });
      const meta = readMeta(roomId);
      if (!meta) return sendJson(res, 404, { error: '部屋が見つかりません（削除または期限切れ）。' });
      return sendJson(res, 200, { room: meta });
    }

    // 部屋ごと削除
    if (method === 'DELETE' && pathname === '/api/rooms') {
      const roomId = tokenToRoomId(req.headers['x-room-token']);
      if (!roomId) return sendJson(res, 401, { error: '認証トークンが無効です。' });
      const { dir } = getRoomPaths(roomId);
      if (fs.existsSync(dir)) {
        fs.rmSync(dir, { recursive: true, force: true });
      }
      return sendJson(res, 200, { ok: true });
    }

    // ファイルをアップロード（バイナリストリーム）
    if (method === 'POST' && pathname === '/api/files') {
      const roomId = tokenToRoomId(req.headers['x-room-token']);
      if (!roomId) return sendJson(res, 401, { error: '認証トークンが無効です。' });
      if (!readMeta(roomId)) {
        req.resume();
        return sendJson(res, 404, { error: '部屋が見つかりません。' });
      }

      const contentLength = Number(req.headers['content-length'] || 0);
      if (contentLength > MAX_FILE_BYTES) {
        req.resume();
        return sendJson(res, 413, { error: `ファイルサイズ上限（${Math.round(MAX_FILE_BYTES / 1024 / 1024)}MB）を超えています。` });
      }

      const rawName = safeDecode(req.headers['x-file-name'], 'file');
      const fileName = sanitizeFileName(rawName);
      const mimeType = safeDecode(req.headers['x-file-type'], 'application/octet-stream') || 'application/octet-stream';
      const itemId = crypto.randomBytes(12).toString('hex');
      const { filesDir } = getRoomPaths(roomId);
      fs.mkdirSync(filesDir, { recursive: true });
      const filePath = path.join(filesDir, itemId);

      let size = 0;
      let aborted = false;

      await new Promise((resolve, reject) => {
        const out = fs.createWriteStream(filePath);
        req.on('data', (chunk) => {
          size += chunk.length;
          if (size > MAX_FILE_BYTES && !aborted) {
            aborted = true;
            out.destroy();
            fs.rmSync(filePath, { force: true });
            reject(Object.assign(new Error(`ファイルサイズ上限を超えています。`), { status: 413 }));
            req.destroy();
          }
        });
        req.on('aborted', () => {
          aborted = true;
          out.destroy();
          fs.rmSync(filePath, { force: true });
          reject(Object.assign(new Error('アップロードが中断されました。'), { status: 499 }));
        });
        req.on('error', (err) => {
          out.destroy();
          fs.rmSync(filePath, { force: true });
          reject(err);
        });
        out.on('error', (err) => {
          fs.rmSync(filePath, { force: true });
          reject(err);
        });
        out.on('finish', resolve);
        req.pipe(out);
      });

      const currentMeta = readMeta(roomId);
      if (!currentMeta) {
        fs.rmSync(filePath, { force: true });
        return sendJson(res, 404, { error: '部屋が見つかりません。' });
      }

      const item = {
        id: itemId,
        kind: 'file',
        name: fileName,
        size,
        mimeType,
        createdAt: Date.now()
      };
      currentMeta.items.unshift(item);
      writeMeta(roomId, currentMeta);
      return sendJson(res, 201, { item });
    }

    // テキスト・メモを共有
    if (method === 'POST' && pathname === '/api/notes') {
      const roomId = tokenToRoomId(req.headers['x-room-token']);
      if (!roomId) return sendJson(res, 401, { error: '認証トークンが無効です。' });
      const body = await readJsonBody(req);
      const text = typeof body.text === 'string' ? body.text.trim() : '';
      if (!text) return sendJson(res, 400, { error: 'テキストを入力してください。' });
      if (text.length > 50000) return sendJson(res, 413, { error: 'テキストは50,000文字以内にしてください。' });

      const currentMeta = readMeta(roomId);
      if (!currentMeta) return sendJson(res, 404, { error: '部屋が見つかりません。' });

      const item = {
        id: crypto.randomBytes(12).toString('hex'),
        kind: 'note',
        text,
        createdAt: Date.now()
      };
      currentMeta.items.unshift(item);
      writeMeta(roomId, currentMeta);
      return sendJson(res, 201, { item });
    }

    // ファイルをダウンロード
    const fileMatch = pathname.match(/^\/api\/files\/([0-9a-f]{24})$/);
    if (method === 'GET' && fileMatch) {
      const itemId = fileMatch[1];
      const token = url.searchParams.get('token') || req.headers['x-room-token'];
      const roomId = tokenToRoomId(token);
      if (!roomId) return sendJson(res, 401, { error: '認証トークンが無効です。' });

      const meta = readMeta(roomId);
      if (!meta) return sendJson(res, 404, { error: '部屋が見つかりません。' });

      const item = meta.items.find((i) => i.id === itemId && i.kind === 'file');
      if (!item) return sendJson(res, 404, { error: 'ファイルが見つかりません。' });

      const { filesDir } = getRoomPaths(roomId);
      const filePath = path.join(filesDir, itemId);
      if (!fs.existsSync(filePath)) return sendJson(res, 404, { error: 'ファイル実体が見つかりません。' });

      const stat = fs.statSync(filePath);
      const asciiFallback = item.name.replace(/[^\x20-\x7E]/g, '_').replace(/"/g, '');
      const encodedName = encodeURIComponent(item.name);

      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Length': stat.size,
        'Content-Disposition': `attachment; filename="${asciiFallback || 'download'}"; filename*=UTF-8''${encodedName}`,
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'no-store'
      });

      const stream = fs.createReadStream(filePath);
      stream.on('error', () => res.destroy());
      return stream.pipe(res);
    }

    // アイテム（ファイルまたはテキスト）を削除
    const itemMatch = pathname.match(/^\/api\/items\/([0-9a-f]{24})$/);
    if (method === 'DELETE' && itemMatch) {
      const itemId = itemMatch[1];
      const roomId = tokenToRoomId(req.headers['x-room-token']);
      if (!roomId) return sendJson(res, 401, { error: '認証トークンが無効です。' });

      const meta = readMeta(roomId);
      if (!meta) return sendJson(res, 404, { error: '部屋が見つかりません。' });

      const idx = meta.items.findIndex((i) => i.id === itemId);
      if (idx === -1) return sendJson(res, 404, { error: '対象が見つかりません。' });

      const [removed] = meta.items.splice(idx, 1);
      if (removed.kind === 'file') {
        const { filesDir } = getRoomPaths(roomId);
        fs.rmSync(path.join(filesDir, itemId), { force: true });
      }
      writeMeta(roomId, meta);
      return sendJson(res, 200, { ok: true });
    }

    sendJson(res, 404, { error: 'Not Found' });
  } catch (err) {
    if (!res.headersSent) {
      sendJson(res, err.status || 500, { error: err.message || 'サーバーエラーが発生しました。' });
    } else {
      res.end();
    }
  }
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Server listening on http://0.0.0.0:${PORT}`);
});
