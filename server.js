'use strict';

/**
 * FileRoom — パスワード付きかんたんファイル共有
 * 依存パッケージ: express / multer のみ
 *
 * 動き:
 *   1. 部屋を作成（パスワードは英字・数字・記号なんでもOK / ハッシュ化して保存）
 *   2. 部屋にファイルをアップロード
 *   3. パスワードを入力して入った人だけが一覧・ダウンロードできる
 */

const express = require('express');
const multer = require('multer');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

/* ---------------- 設定（環境変数で変更可） ---------------- */
const PORT = Number(process.env.PORT || 3000);
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(__dirname, 'data'));
const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
const DB_FILE = path.join(DATA_DIR, 'rooms.json');
const SESSION_SECRET = process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');
const TOKEN_TTL_HOURS = Number(process.env.TOKEN_TTL_HOURS || 24);
const MAX_FILE_MB = Number(process.env.MAX_FILE_MB || 200);

fs.mkdirSync(UPLOAD_DIR, { recursive: true });

/* ---------------- JSON データ保存 ---------------- */
let db = { rooms: {} };
if (fs.existsSync(DB_FILE)) {
  try {
    const parsed = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
    if (parsed && typeof parsed === 'object' && parsed.rooms && typeof parsed.rooms === 'object') {
      db = parsed;
    }
  } catch (err) {
    console.error('rooms.json を読み込めませんでした。空の状態で開始します:', err.message);
  }
}

function saveDb() {
  const tmp = DB_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
  fs.renameSync(tmp, DB_FILE);
}

/* ---------------- パスワード（ハッシュ化して保存） ---------------- */
function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 32).toString('hex');
  return `scrypt:${salt}:${hash}`;
}

function verifyPassword(password, stored) {
  const parts = String(stored || '').split(':');
  if (parts.length !== 3) return false;
  const [, salt, expected] = parts;
  const actual = crypto.scryptSync(password, salt, 32);
  const expectedBuf = Buffer.from(expected, 'hex');
  return expectedBuf.length === actual.length && crypto.timingSafeEqual(expectedBuf, actual);
}

/* ---------------- 入室トークン（HMAC 署名つき・有効期限あり） ---------------- */
function makeToken(roomId) {
  const exp = Date.now() + TOKEN_TTL_HOURS * 3600 * 1000;
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(`${roomId}.${exp}`).digest('hex');
  return `${exp}.${sig}`;
}

function isValidToken(roomId, token) {
  const [expStr, sig] = String(token || '').split('.');
  const exp = Number(expStr);
  if (!Number.isFinite(exp) || exp < Date.now() || !sig) return false;
  const expect = crypto.createHmac('sha256', SESSION_SECRET).update(`${roomId}.${exp}`).digest('hex');
  const a = Buffer.from(sig);
  const b = Buffer.from(expect);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/* ---------------- ユーティリティ ---------------- */
const ROOM_ID_ALPHABET = 'abcdefghijkmnpqrstuvwxyz23456789'; // 1/l/0/o など紛らわしい文字を除外

function makeRoomId(len = 8) {
  const bytes = crypto.randomBytes(len);
  let id = '';
  for (let i = 0; i < len; i++) id += ROOM_ID_ALPHABET[bytes[i] % ROOM_ID_ALPHABET.length];
  return id;
}

function fixFileName(name) {
  let s = String(name || '');
  // ブラウザによっては UTF-8 のファイル名が latin1 で届くため復元を試みる
  const codePoints = Array.from(s);
  const looksMangled =
    codePoints.some((c) => c.codePointAt(0) >= 0x80 && c.codePointAt(0) <= 0xff) &&
    codePoints.every((c) => c.codePointAt(0) <= 0xff);
  if (looksMangled) {
    const decoded = Buffer.from(s, 'latin1').toString('utf8');
    if (!decoded.includes('\uFFFD')) s = decoded;
  }
  // 制御文字を除去（改行・タブ等）
  s = s.replace(/[\x00-\x1f\x7f]/g, '').trim();
  return s.slice(0, 200) || 'file';
}

/* ---------------- アプリ ---------------- */
const app = express();
app.disable('x-powered-by');

app.use(express.json({ limit: '20kb' }));
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  // 埋め込み・プロキシ環境（プレビュー等）でも動くように CORS を許可（Cookie は使わない）
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, X-FileRoom-Token');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

// 部屋の存在確認（部屋ID・部屋名のどちらでも指定できる）
function requireRoom(req, res, next) {
  const key = String(req.params.id || '').trim();
  let room = key ? db.rooms[key] : undefined;
  if (!room && key) {
    // ID で見つからない場合は部屋名で完全一致検索
    const matches = Object.values(db.rooms).filter((r) => r.name === key);
    if (matches.length === 1) {
      room = matches[0];
    } else if (matches.length > 1) {
      return res
        .status(409)
        .json({ error: '同じ名前の部屋が複数あります。部屋IDまたはリンクで入室してください' });
    }
  }
  if (!room) {
    return res.status(404).json({ error: '部屋が見つかりません。部屋ID・部屋名・リンクを確認してください' });
  }
  req.room = room;
  next();
}

// 入室済みか確認
// トークンの受け取り方（どれでもOK）:
//   1) ?token= クエリ（プロキシ・埋め込み環境に強い）
//   2) X-FileRoom-Token ヘッダー
//   3) Authorization: Bearer（API 直接利用向け）
function requireAuth(req, res, next) {
  const header = String(req.headers.authorization || '');
  const custom = String(req.headers['x-fileroom-token'] || '');
  const token = header.startsWith('Bearer ') ? header.slice(7) : custom || req.query.token;
  if (!isValidToken(req.room.id, token)) {
    return res.status(401).json({ error: '部屋のパスワードを入力してください' });
  }
  next();
}

app.get('/api/health', (req, res) => res.json({ ok: true }));

// 部屋を作成
app.post('/api/rooms', (req, res) => {
  const body = req.body || {};
  const name = String(body.name || '').trim().slice(0, 50) || '無題の部屋';
  const password = body.password;
  // パスワードは英字だけ・数字だけ・記号だけ・混在、なんでもOK（1〜200文字）
  if (typeof password !== 'string' || password.length < 1 || password.length > 200) {
    return res
      .status(400)
      .json({ error: 'パスワードは1〜200文字で入力してください（英字・数字・記号なんでもOK）' });
  }
  const id = makeRoomId();
  db.rooms[id] = {
    id,
    name,
    password: hashPassword(password),
    createdAt: new Date().toISOString(),
    files: []
  };
  saveDb();
  // 作成者をそのまま入室させるトークンも返す
  res.status(201).json({ id, name, token: makeToken(id) });
});

// 部屋の情報（名前とファイル数だけ・鍵なしで見える）
app.get('/api/rooms/:id', requireRoom, (req, res) => {
  res.json({
    id: req.room.id,
    name: req.room.name,
    fileCount: req.room.files.length,
    createdAt: req.room.createdAt
  });
});

// パスワードを確認して入室トークンを発行
app.post('/api/rooms/:id/auth', requireRoom, (req, res) => {
  const password = req.body ? req.body.password : undefined;
  if (typeof password !== 'string' || !verifyPassword(password, req.room.password)) {
    return res.status(403).json({ error: 'パスワードが違います' });
  }
  res.json({ token: makeToken(req.room.id), name: req.room.name });
});

/* ---------------- ファイル ---------------- */
const uploadsByRequest = new WeakMap();

const storage = multer.diskStorage({
  destination(req, file, cb) {
    const dir = path.join(UPLOAD_DIR, req.room.id);
    fs.mkdirSync(dir, { recursive: true });
    cb(null, dir);
  },
  filename(req, file, cb) {
    const id = crypto.randomBytes(8).toString('hex');
    const list = uploadsByRequest.get(req) || [];
    list.push({ id, name: fixFileName(file.originalname) });
    uploadsByRequest.set(req, list);
    cb(null, id);
  }
});

const upload = multer({
  storage,
  limits: { fileSize: MAX_FILE_MB * 1024 * 1024, files: 20, fields: 5 }
});

// ファイル一覧
app.get('/api/rooms/:id/files', requireRoom, requireAuth, (req, res) => {
  res.json({ files: req.room.files, maxFileMb: MAX_FILE_MB });
});

// アップロード（form-data フィールド名: files / 複数可）
app.post('/api/rooms/:id/files', requireRoom, requireAuth, (req, res, next) => {
  upload.array('files', 20)(req, res, (err) => {
    if (err) return next(err);
    try {
      const stored = uploadsByRequest.get(req) || [];
      const saved = (req.files || []).map((f) => {
        const meta = stored.find((u) => u.id === f.filename) || { id: f.filename, name: 'file' };
        return {
          id: meta.id,
          name: meta.name,
          size: f.size,
          uploadedAt: new Date().toISOString()
        };
      });
      if (!saved.length) {
        return res.status(400).json({ error: 'ファイルが選ばれていません' });
      }
      req.room.files.push(...saved);
      saveDb();
      res.status(201).json({ files: req.room.files });
    } catch (e) {
      next(e);
    }
  });
});

// ダウンロード
app.get('/api/rooms/:id/files/:fileId/download', requireRoom, requireAuth, (req, res) => {
  const entry = req.room.files.find((f) => f.id === req.params.fileId);
  if (!entry) return res.status(404).json({ error: 'ファイルが見つかりません' });
  const filePath = path.join(UPLOAD_DIR, req.room.id, entry.id);
  if (!fs.existsSync(filePath)) return res.status(404).json({ error: 'ファイル本体が見つかりません' });
  res.download(filePath, entry.name);
});

// 削除
app.delete('/api/rooms/:id/files/:fileId', requireRoom, requireAuth, (req, res) => {
  const idx = req.room.files.findIndex((f) => f.id === req.params.fileId);
  if (idx === -1) return res.status(404).json({ error: 'ファイルが見つかりません' });
  const removed = req.room.files.splice(idx, 1)[0];
  saveDb();
  try {
    fs.unlinkSync(path.join(UPLOAD_DIR, req.room.id, removed.id));
  } catch (e) {
    /* 本体が既に無ければ無視 */
  }
  res.json({ files: req.room.files });
});

/* ---------------- 静的ファイル（フロント） ---------------- */
app.use(
  express.static(path.join(__dirname, 'public'), {
    setHeaders: (res) => {
      // 更新がすぐ反映されるようにキャッシュさせない
      res.setHeader('Cache-Control', 'no-cache');
    }
  })
);

app.use('/api', (req, res) => res.status(404).json({ error: 'API が見つかりません' }));

/* ---------------- エラーハンドラ ---------------- */
app.use((err, req, res, next) => {
  if (err instanceof multer.MulterError) {
    const message =
      err.code === 'LIMIT_FILE_SIZE'
        ? `ファイルサイズは ${MAX_FILE_MB}MB までです`
        : `アップロードに失敗しました (${err.code})`;
    return res.status(err.code === 'LIMIT_FILE_SIZE' ? 413 : 400).json({ error: message });
  }
  console.error(err);
  res.status(500).json({ error: 'サーバーエラーが発生しました' });
});

app.listen(PORT, () => {
  console.log(`FileRoom 起動: http://localhost:${PORT}  (DATA_DIR=${DATA_DIR})`);
});
