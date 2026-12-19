/* Icons for groups and for yourself (one per account, shown in every group).
   The picture is cropped to a square and shrunk to 256×256 JPEG on the device, then uploaded to
   the Supabase Storage bucket "icons" (see supabase/004_icons.sql):
     users/<user id>/<random>.jpg  and  groups/<group id>/<random>.jpg */
(function () {
  'use strict';
  const SIZE = 256, BUCKET = 'icons', MARK = '/storage/v1/object/public/' + BUCKET + '/';

  // Opens the file chooser and resolves with a square JPEG Blob, or null when nothing was chosen.
  function pick() {
    return new Promise((resolve, reject) => {
      const input = document.createElement('input');
      input.type = 'file'; input.accept = 'image/*'; input.hidden = true;
      input.addEventListener('change', () => {
        const file = input.files && input.files[0]; input.remove();
        if (!file) { resolve(null); return; }
        shrink(file).then(resolve, reject);
      }, { once: true });
      input.addEventListener('cancel', () => { input.remove(); resolve(null); }, { once: true });
      document.body.append(input); input.click();
    });
  }
  function shrink(file) {
    return new Promise((resolve, reject) => {
      if (!/^image\//.test(file.type || 'image/')) { reject(new Error('画像ファイルを選んでください。')); return; }
      const url = URL.createObjectURL(file), img = new Image();
      img.onload = () => {
        URL.revokeObjectURL(url);
        const side = Math.min(img.naturalWidth, img.naturalHeight);
        if (!side) { reject(new Error('画像を読み込めませんでした。')); return; }
        const canvas = document.createElement('canvas'); canvas.width = canvas.height = SIZE;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, SIZE, SIZE); // transparent parts become white in JPEG
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(img, (img.naturalWidth - side) / 2, (img.naturalHeight - side) / 2, side, side, 0, 0, SIZE, SIZE);
        canvas.toBlob(b => (b ? resolve(b) : reject(new Error('画像を変換できませんでした。'))), 'image/jpeg', 0.86);
      };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('この画像は読み込めませんでした。JPEGかPNGの画像を選んでください。')); };
      img.src = url;
    });
  }
  function randomName() {
    const a = new Uint8Array(12); crypto.getRandomValues(a);
    return Array.from(a, b => b.toString(16).padStart(2, '0')).join('') + '.jpg';
  }
  // Uploads to "<folder>/<random>.jpg" and resolves with the public URL.
  async function upload(folder, blob) {
    const c = await window.TCGCloud.client();
    const path = folder + '/' + randomName();
    const { error } = await c.storage.from(BUCKET).upload(path, blob, { contentType: 'image/jpeg', upsert: false, cacheControl: '31536000' });
    if (error) throw friendlyError(error);
    return c.storage.from(BUCKET).getPublicUrl(path).data.publicUrl;
  }
  // Removes an earlier upload (best effort: a leftover file only takes a little space).
  async function remove(url) {
    const i = String(url || '').indexOf(MARK); if (i < 0) return;
    try { const c = await window.TCGCloud.client(); await c.storage.from(BUCKET).remove([decodeURIComponent(url.slice(i + MARK.length))]); } catch (e) { /* ignore */ }
  }
  const isUploaded = url => String(url || '').includes(MARK);
  function friendlyError(error) {
    const text = String((error && error.message) || error || '');
    if (/bucket not found|not found/i.test(text)) return new Error('アイコン機能の準備ができていません（データベースの初期設定待ち）。');
    if (/row-level security|unauthorized|403/i.test(text)) return new Error('この画像を設定する権限がありません。');
    if (/size|too large|413/i.test(text)) return new Error('画像が大きすぎます。');
    if (/fetch|network/i.test(text)) return new Error('通信できませんでした。電波のよい所で、もう一度お試しください。');
    return new Error(text || 'アップロードできませんでした。');
  }
  window.TCGIcons = { pick, shrink, upload, remove, isUploaded };
})();
