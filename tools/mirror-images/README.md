# カード画像のコピーを自前で置く

一覧用の縮小版は幅350pxのWebP・画質70（1枚平均36KBくらい、全部で約920MB。2サイトに分けて1つ約460MB）。
コピーが無い・壊れているカードだけは、今まで通り公式サイトから表示する。置き場所は A（GitHub）か B（R2）。


# A. GitHub Pages に一覧用の縮小版を置く（カード登録なし・今使ってる方法）

一覧用の縮小版だけを、GitHub Pages のサイト2つに半分ずつ置く（1サイト1GBまでなので）。
カード詳細の大きい画像は今まで通り公式サイトから出す。

## 1. GitHub でリポジトリを2つ作る（最初の1回だけ）
`tcg_cards_1` と `tcg_cards_2` を **Public**・空っぽ（README なし）で作る。

## 2. 画像をダウンロードして2つに分ける（自分のPCで）
```
git pull
cd tools/mirror-images
npm install
node download.mjs --limit 30 --thumb-only   # まず少しだけ試す
node download.mjs --thumb-only              # 全部（数時間。止めても続きから）
node split.mjs 2                             # out/site-1 と out/site-2 に分ける
```
最後にそれぞれの容量が出る。どちらかが 950MB を超えたら `node split.mjs 3` にしてリポジトリを3つにする。

## 3. それぞれを GitHub に送る
```
cd out/site-1
git init
git add .
git commit -m "card pictures"
git branch -M main
git remote add origin https://github.com/yoanko12356-a11y/tcg_cards_1.git
git push -u origin main
```
`out/site-2` も同じように `tcg_cards_2` へ。
そのあと各リポジトリの Settings → Pages → Source を「Deploy from a branch」「main」「/(root)」にして保存。

## 4. アプリに設定
`image-config.js` の `TCG_IMAGE_THUMB_BASES` に
`['https://yoanko12356-a11y.github.io/tcg_cards_1', 'https://yoanko12356-a11y.github.io/tcg_cards_2']` を入れる。

## 新しい弾が出たら
`all_cards.json` を更新したあと、2（`--thumb-only` と `split.mjs 2`）をもう一度。
増えた分が `out/site-1`・`out/site-2` に入るので、それぞれ `git add . && git commit -m "new cards" && git push`。

---

# B. Cloudflare R2 に縮小版と原寸を置く（カード登録あり）

## 1. Cloudflare 側（最初の1回だけ）
1. Cloudflare に登録して、R2 を有効にする（無料枠でも支払い方法の登録が必要）。
2. R2 でバケットを作る（例：`tcg-cards`）。
3. バケットの「設定」→「パブリックアクセス」→「r2.dev サブドメイン」を許可する。
   出てきた `https://pub-xxxx.r2.dev` がアプリに入れるアドレス（これは公開してOK）。
4. R2 の「API トークンを管理」→ トークンを作る（権限：オブジェクトの読み取りと書き込み、対象：このバケットだけ）。
   表示される **アクセスキー ID** と **シークレットアクセスキー** と **アカウント ID** はメモしておく。
   ⚠ この2つのキーはリポジトリにもチャットにも書かないこと。

## 2. 画像をダウンロード（自分のPCで）
```
git pull
cd tools/mirror-images
npm install
node download.mjs --limit 30   # まず少しだけ試す（out/ に保存される）
node download.mjs              # 全部（数時間かかる。止めても、もう一度実行すれば続きから）
```
公式サイトに負担をかけないよう、4枚ずつゆっくり取ってくる。

## 3. R2 にアップロード
Windows (PowerShell) の例：
```
$env:R2_ACCOUNT_ID="アカウントID"
$env:R2_ACCESS_KEY_ID="アクセスキーID"
$env:R2_SECRET_ACCESS_KEY="シークレットアクセスキー"
$env:R2_BUCKET="tcg-cards"
node upload.mjs
```
Mac / Linux は `export R2_ACCOUNT_ID=...` のように設定する。済んだファイルは飛ばすので、何度実行してもいい。

## 4. アプリに設定
ルートの `image-config.js` の `TCG_IMAGE_THUMB_BASES` に `['https://pub-xxxx.r2.dev']`、`TCG_IMAGE_FULL_BASE` に `'https://pub-xxxx.r2.dev'` を入れる。

## 新しい弾が出たら
`all_cards.json` を更新したあと、2と3をもう一度実行する（新しいカードの分だけ取ってきて送る）。
