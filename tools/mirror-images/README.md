# カード画像のコピーを Cloudflare R2 に置く

一覧用の縮小版（幅350pxのWebP、画質60。1枚平均33KBくらい）と原寸（公式と同じJPG）を R2 に置いて、アプリはそこから表示する。
コピーが無い・壊れているカードだけは、今まで通り公式サイトから表示する。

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
ルートの `image-config.js` の `window.TCG_IMAGE_BASE = ''` に、手順1-3の `https://pub-xxxx.r2.dev` を入れる。

## 新しい弾が出たら
`all_cards.json` を更新したあと、2と3をもう一度実行する（新しいカードの分だけ取ってきて送る）。
