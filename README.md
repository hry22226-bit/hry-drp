# FileRoom — パスワード付きかんたんファイル共有

部屋を作ってパスワードを設定し、ファイルをアップロード。**パスワードを入力して入った人だけ**がファイルを受け取れる（ダウンロードできる）シンプルな Web アプリです。

- ✅ アカウント登録は不要
- ✅ パスワードは **英字だけ・数字だけ・記号だけ・混在、なんでも OK**（1〜200文字）
- ✅ ファイルのアップロード / ダウンロード / 削除
- ✅ テーマは **ブラック / ホワイト** をワンタップで切り替え（端末に保存される）
- ✅ 依存は express と multer の 2 つだけのシンプル構成

---

## 1. ローカルで動かす

```bash
npm install
npm start
# → http://localhost:3000
```

## 2. GitHub + Render で公開する

### 手順（Blueprint 方式・かんたん）

1. このフォルダ一式を GitHub リポジトリに push する

   ```bash
   git init
   git add .
   git commit -m "Initial commit"
   git branch -M main
   git remote add origin https://github.com/<あなたのユーザー名>/<リポジトリ名>.git
   git push -u origin main
   ```

2. [Render](https://render.com/) にログイン → **New** → **Blueprint**
3. 公開した GitHub リポジトリを選ぶ（`render.yaml` が自動で認識されます）
4. **Apply** を押すだけ。ビルドコマンド `npm install` / 起動コマンド `npm start` は設定済み
5. 発行された URL（例: `https://file-room-xxxx.onrender.com`）で完成 🎉

### 手順（手動で Web Service を作る場合）

1. Render で **New** → **Web Service** を選択し、GitHub リポジトリを接続
2. 次のとおり設定する

   | 項目 | 値 |
   |---|---|
   | Runtime | Node |
   | Build Command | `npm install` |
   | Start Command | `npm start` |
   | Health Check Path | `/api/health` |

3. **Environment** で環境変数を設定（任意。未設定でも動作します）
4. **Deploy Web Service** をクリック

## 3. 使い方

1. トップページで **部屋名（任意）** と **パスワード** を決めて「部屋を作成する」
2. 表示された **部屋のリンク** と **パスワード** を、受け取ってほしい相手に伝える
3. 部屋のページでファイルをドラッグ＆ドロップ（または選択）してアップロード
4. 相手はリンクを開いて **パスワードを入力** → ファイル一覧からダウンロード

入室は **部屋ID・部屋名・部屋のリンクのどれでもOK** です（部屋名は完全一致。同名の部屋が複数ある場合は部屋IDかリンクを使ってください）。作成した本人は、作成直後からパスワードの再入力なしで入れます。

> ⚠️ パスワードはあとから確認できません。作成時に控えておいてください。

## 4. 環境変数

| 変数 | デフォルト | 説明 |
|---|---|---|
| `PORT` | `3000` | 待受ポート（Render は自動設定） |
| `DATA_DIR` | `data` | 部屋データとファイルの保存先 |
| `SESSION_SECRET` | 起動ごとにランダム | 入室トークンの署名鍵（**本番では必ず設定推奨**。`render.yaml` は自動生成設定済み） |
| `TOKEN_TTL_HOURS` | `24` | 入室トークンの有効期限（時間） |
| `MAX_FILE_MB` | `200` | 1ファイルの最大サイズ（MB） |

## 5. データの保存について（重要）

- 部屋の情報は `data/rooms.json`、ファイル本体は `data/uploads/` に保存されます
- **Render の無料プランは再デプロイ・再起動でデータが消えます**（ステートレスなため）
- データを残したい場合はどちらか：
  1. **有料プラン + Persistent Disk** を追加する（`render.yaml` のコメントを参照。`DATA_DIR` を `/var/data` に変更）
  2. 少しの間だけ使ったあとは消える前提で使う（配布・一時共有など）

## 6. セキュリティについて

- パスワードは **scrypt + ソルト** でハッシュ化して保存しています（平文では保存しません）
- 入室後は HMAC 署名つきトークン（有効期限あり）でファイル操作を行います
- これは「知り合いにファイルを渡す」ためのシンプルなツールです。次の場面では使わないでください：
  - 機密性の高い情報の保管
  - 攻撃対象になりうる重要サービスの代替
- 部屋の URL とパスワードを知っている人は誰でもファイルを見られます。**強力なパスワード**を設定し、共有先は慎重に選んでください

## 7. API 一覧

| メソッド | パス | 説明 |
|---|---|---|
| GET | `/api/health` | ヘルスチェック |
| POST | `/api/rooms` | 部屋を作成 `{ name, password }` → `{ id, name, token }` |
| GET | `/api/rooms/:idOrName` | 部屋の情報（名前・ファイル数） |
| POST | `/api/rooms/:idOrName/auth` | パスワード確認 → 入室トークン発行 |
| GET | `/api/rooms/:idOrName/files` | ファイル一覧（要トークン） |
| POST | `/api/rooms/:idOrName/files` | アップロード form-data `files`（要トークン・複数可） |
| GET | `/api/rooms/:idOrName/files/:fileId/download` | ダウンロード（要トークン） |
| DELETE | `/api/rooms/:idOrName/files/:fileId` | 削除（要トークン） |

※ `:idOrName` は部屋ID・部屋名のどちらでも指定できます（部屋名は完全一致・同名が複数ある場合は 409）
※「要トークン」の渡し方（どれでもOK）: `?token=<token>` クエリ ／ `X-FileRoom-Token: <token>` ヘッダー ／ `Authorization: Bearer <token>` ヘッダー（プレビュー等のプロキシ環境でも動くよう、フロントはクエリ＋独自ヘッダーで送信しています）
