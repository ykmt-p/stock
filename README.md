# STOCK

家にあるもの（ストック）と、買うもの（お買い物リスト）を結びつけて、買い忘れを防ぐ Web アプリ。
家族で1つのリストを共有し、スマホのホーム画面から使う。

> Java（Servlet・JSP）＋ MySQL で作った最初の版は、ブランチ [`java-legacy`](https://github.com/ykmt-p/stock/tree/java-legacy) にある。

## 使い方

1. 家にある品物は、ストックリストに登録します。
2. 買う必要がある品物は、お買い物リストに登録します。
3. 購入したら、ホームかお買い物リストで「買った」を押します。品物がストックリストに入ります。
4. 使い切ったら、ストックリストで品物をタップします。品物がお買い物リストに入ります。
5. 不要になった品物は、一覧表から削除できます。
6. 品名やお店を直すときは、一覧表で品物の右の鉛筆を押します。
7. 購入できるお店が限られる品物は、お店の名前も登録しておくと便利です。
8. 登録した品物は、家族全員で共有されます。
9. レシピやチラシのスクショは、メモに保存して家族で見られます。

ホームでは、買うものがお店ごとにまとまって表示される。品物を移した直後の5秒間は「元に戻す」で取り消せる。

## 構成

```
スマホのブラウザ
  │
Cloudflare Access … 許可したメールアドレスだけ通す（メールのワンタイムコードでログイン）
  │
Cloudflare Worker（1つ）
  ├─ /       画面（Vite でビルドした静的ファイル。Workers Static Assets で配信）
  └─ /api/*  API（Hono）。Access のトークンを検証し、メールアドレスから家族（世帯）を決める
                │
                D1（SQLite）
```

| 場所 | 中身 |
|------|------|
| `src/worker/` | API、認証、CSRF 対策、DB の操作 |
| `src/web/` | 画面（TypeScript、素の DOM） |
| `src/shared/` | 画面と API で共有する型と入力の上限 |
| `public/` | アイコン、manifest |
| `migrations/` | D1 のスキーマ |
| `test/` | API のテスト（Vitest、Workers の実行環境で動く） |
| `docs/` | プラン、完成イメージ、レビューの記録 |

## 開発

Node.js 22 以降。

```bash
npm install
cp .dev.vars.example .dev.vars
npm run db:migrate:local
npx wrangler d1 execute stock --local --env local --file scripts/seed-local.sql
npm run dev
```

http://localhost:8787 で開く。ローカルでは Access が無いため、`.dev.vars` の `DEV_AUTH_EMAIL` の人としてログインしたことになる。
この仕組みは `ENVIRONMENT=local` のときだけ有効で、本番で `DEV_AUTH_EMAIL` が設定されていると API はエラーを返して動かない。

```bash
npm test          # API のテスト
npm run typecheck # 型チェック
```

## 公開

初回だけ行う。

1. **D1 を作る**

   ```bash
   npx wrangler login
   npx wrangler d1 create stock
   ```

   表示された `database_id` を `wrangler.jsonc` の本番側（上の `d1_databases`）に書く。

   スクショメモの画像を置く R2 のバケットも作る（初めてのときは、Cloudflare の画面で R2 を有効にしておく）。

   ```bash
   npx wrangler r2 bucket create stock-memos
   ```

   バケットは公開しない。画像は API が世帯を確かめてから返す。

2. **スキーマを流して公開する**

   ```bash
   npm run db:migrate:remote
   npm run deploy
   ```

   公開先は `https://stock.<アカウントのサブドメイン>.workers.dev`。

3. **Access を有効にする**（URL を家族に伝える前に必ず行う）
   - Cloudflare のダッシュボード → Workers & Pages → `stock` → Settings → Domains & Routes → `workers.dev` の「Cloudflare Access」を有効にする
   - 作られた Access のアプリケーションの Policy で、許可するメールアドレス（家族全員）を登録する
   - アプリケーションの **Application Audience (AUD) Tag** と、Zero Trust の **チームのドメイン**（`https://<チーム名>.cloudflareaccess.com`）を控え、`wrangler.jsonc` の `ACCESS_AUD` と `ACCESS_TEAM_DOMAIN` に書いて、もう一度 `npm run deploy`
   - 設定が空のままだと、API は 500 を返して誰も使えない（認証なしでは通さない）

4. **家族を登録する**

   ```bash
   npx wrangler d1 execute stock --remote --command \
     "INSERT INTO households (name) VALUES ('わが家');"
   npx wrangler d1 execute stock --remote --command \
     "INSERT INTO members (email, household_id, display_name) VALUES ('taro@example.com', 1, 'たろう');"
   ```

   メールアドレスは小文字で入れる。Access で許可していても、ここに登録が無い人は「家族として登録されていません」と表示される。

以降の更新は `npm run deploy`。スキーマを変えたときは先に `npm run db:migrate:remote`。

### 注意

- iPhone でホーム画面に追加したアプリは、Safari とログインの状態が別になるため、最初に一度ログインし直しが要ることがある
- 電波が無いときは使えない（オフラインには対応していない）

## 画像

画像（イラスト・アイコン）は、すべてこのアプリのために作ったもの。

- イラスト：家族の子どもが鉛筆で描いた動物の絵を、SVG に描き写したもの。`src/web/characters.ts` にまとめている（元の絵を取り込んだものに差し替えるときは、この表だけを替える）
- アイコン：`public/icons/icon.svg`（ホーム画面用）、`public/icons/favicon.svg`（ブラウザのタブ用）。どちらもカモメの絵
- アイコンの PNG は、SVG から書き出す：`node .tools/export-icons.mjs`
