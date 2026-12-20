/* Camera registration for the collection: point the phone camera at the card number in the
   bottom-right corner (e.g. "DM24-RP1 12/77"); when it is read, that card gets +1 in the collection
   at once (with an undo button). Text recognition runs on the device with Tesseract.js,
   loaded only when the camera screen is first opened.
   The matching part (TCGScanCore) has no DOM use and is tested in tests/scanner-core.test.cjs. */
(function (root) {
  'use strict';

  // ---------- matching: OCR text -> card ----------
  // Letters OCR often confuses with digits are folded the same way on both sides.
  // D is often read as 0 on real cards ("23BD5" -> "23805").
  const FOLD = { O: '0', Q: '0', D: '0', I: '1', L: '1', S: '5', B: '8', Z: '2' };
  const fold = s => s.replace(/[OQDILSBZ]/g, c => FOLD[c]);
  const clean = s => String(s || '').normalize('NFKC').toUpperCase().replace(/[^A-Z0-9/]/g, '');
  function codeOf(name) {
    const m = String(name || '').match(/[(（]([^()（）]*)[)）]\s*$/);
    return m ? m[1].trim() : '';
  }
  // Index: folded number part ("12/77") -> [{ set, num, card }]
  function buildIndex(cards) {
    const byNum = new Map();
    for (const card of cards || []) {
      const code = codeOf(card.name), space = code.indexOf(' ');
      if (space < 0) continue;
      const set = fold(clean(code.slice(0, space))), num = fold(clean(code.slice(space + 1)));
      if (!set || !/\d/.test(num) || !num.includes('/') || num.startsWith('/') || num.endsWith('/')) continue;
      if (!byNum.has(num)) byNum.set(num, []);
      byNum.get(num).push({ set, num, card });
    }
    return byNum;
  }
  // Newer cards print the set without "DM" and with the rarity in between ("26RP2 U 35/77" for
  // DM26RP2 35/77), so the set may be the short form and up to 3 rarity characters may sit between
  // it and the number. Returns the matched length (0 = no match); an exact neighbour counts a bit more.
  function setBefore(before, set) {
    const forms = [set];
    const short = set.replace(/^[D0]M/, ''); // the set is already folded, so DM may read 0M
    // Short forms of 4 characters need a letter (26RP); all-digit ones (23BD5 folds to 23805) need 5.
    if (short !== set && /\d/.test(short) && (short.length >= 5 || (short.length >= 4 && /[A-Z]/.test(short)))) forms.push(short);
    let best = 0;
    for (const form of forms) {
      const at = before.lastIndexOf(form);
      if (at < 0) continue;
      const gap = before.slice(at + form.length);
      // The rarity mark sits in the gap. The boxed letter (Ⓒ, Ⓤ ...) is often read as a digit ("[3" -> "3"),
      // so a gap of 1-2 characters may be anything; 3 characters must include a letter (not "123").
      if (gap.length > 3 || (gap.length === 3 && !/[A-Z]/.test(gap))) continue;
      best = Math.max(best, form.length * 2 + (gap ? 0 : 1));
    }
    return best;
  }
  // Returns { cards: [...] } — one card when the reading is certain, several when it is ambiguous, none otherwise.
  function match(index, text) {
    const lines = String(text || '').split(/\n+/).map(l => fold(clean(l))).filter(l => l.includes('/'));
    const found = new Map();
    for (const line of lines) {
      for (let i = line.indexOf('/'); i >= 0; i = line.indexOf('/', i + 1)) {
        for (let a = 1; a <= 6 && i - a >= 0; a++) {
          for (let b = 1; b <= 6 && i + b < line.length; b++) {
            const num = line.slice(i - a, i + b + 1), hits = index.get(num);
            if (!hits) continue;
            const before = line.slice(0, i - a);
            for (const h of hits) {
              const len = setBefore(before, h.set);
              if (len && (!found.has(h.card.name) || found.get(h.card.name).len < len + num.length)) found.set(h.card.name, { card: h.card, len: len + num.length });
            }
          }
        }
      }
    }
    if (!found.size) return { cards: [] };
    // Prefer the longest code that fits (e.g. "...112/77" over "...12/77" read inside it).
    const best = Math.max(...[...found.values()].map(f => f.len));
    return { cards: [...found.values()].filter(f => f.len === best).map(f => f.card) };
  }
  const core = { buildIndex, match, codeOf, fold, clean };
  root.TCGScanCore = core;
  if (typeof module !== 'undefined' && module.exports) { module.exports = core; return; }
  if (typeof document === 'undefined') return;

  // ---------- camera screen ----------
  const TESSERACT_URL = 'https://cdn.jsdelivr.net/npm/tesseract.js@6.0.1/dist/tesseract.min.js';
  const $ = id => document.getElementById(id);
  let index = null, worker = null, workerPromise = null, stream = null, running = false;
  let recent = [], lastAdded = { name: '', at: 0, cleared: true }, history = [];

  function el(tag, cls, text) { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; }
  function loadScript(src) {
    if (window.Tesseract) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const s = document.createElement('script'); s.src = src; s.async = true;
      s.onload = resolve; s.onerror = () => reject(new Error('文字を読む仕組みを読み込めませんでした。通信環境を確認してください。'));
      document.head.append(s);
    });
  }
  function getWorker() {
    if (!workerPromise) {
      workerPromise = loadScript(TESSERACT_URL).then(async () => {
        const w = await window.Tesseract.createWorker('eng', 1);
        await w.setParameters({ tessedit_char_whitelist: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789/-', tessedit_pageseg_mode: '6' });
        worker = w; return w;
      });
      workerPromise.catch(() => { workerPromise = null; });
    }
    return workerPromise;
  }
  function ensureIndex() {
    if (!index && typeof allCards !== 'undefined' && allCards.length) index = buildIndex(allCards);
    return index;
  }
  document.addEventListener('tcg:cards-loaded', () => { index = null; });

  function overlay() {
    let box = $('scan-overlay');
    if (box) return box;
    box = el('div', 'scan-overlay'); box.id = 'scan-overlay'; box.hidden = true;
    box.setAttribute('role', 'dialog'); box.setAttribute('aria-modal', 'true'); box.setAttribute('aria-label', 'カメラでコレクションに登録');
    const video = el('video', 'scan-video'); video.id = 'scan-video'; video.playsInline = true; video.muted = true; video.setAttribute('playsinline', '');
    const top = el('div', 'scan-top');
    const close = el('button', 'scan-close', '×'); close.type = 'button'; close.setAttribute('aria-label', '閉じる'); close.addEventListener('click', stop);
    const zoomBtn = el('button', 'scan-zoom'); zoomBtn.id = 'scan-zoom'; zoomBtn.type = 'button'; zoomBtn.hidden = true;
    top.append(el('strong', '', 'カメラで登録'), zoomBtn, close);
    const frame = el('div', 'scan-frame'); frame.id = 'scan-frame';
    const help = el('p', 'scan-help', 'カード右下の番号（例：26RP2 U 35/77）を枠に入れてください。ピントが合う距離で大丈夫です。読めたら自動でコレクションに1枚追加します。枚数は上の − ／ ＋ で変えられます。');
    const status = el('p', 'scan-status'); status.id = 'scan-status';
    const result = el('div', 'scan-result'); result.id = 'scan-result';
    const log = el('div', 'scan-log'); log.id = 'scan-log';
    // The card just read is shown at the top, under the title bar, where it is not hidden by the hand
    // holding the phone; the count added on this screen can be changed there with − / ＋.
    const head = el('div', 'scan-head'); head.append(status, result);
    const bottom = el('div', 'scan-bottom'); bottom.append(log);
    box.append(video, frame, top, head, help, bottom);
    document.body.append(box);
    return box;
  }
  function setStatus(text, error) { const s = $('scan-status'); if (s) { s.textContent = text; s.classList.toggle('is-error', Boolean(error)); } }

  async function start() {
    const box = overlay();
    box.hidden = false; document.body.classList.add('scan-open');
    history = []; drawLog(); $('scan-result').replaceChildren();
    recent = []; lastAdded = { name: '', at: 0, cleared: true };
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { setStatus('この端末・ブラウザではカメラを使えません。', true); return; }
    if (!ensureIndex()) { setStatus('カードデータを読み込み中です。少し待ってから開き直してください。', true); return; }
    setStatus('カメラを起動しています…');
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 3840 }, height: { ideal: 2160 } } });
    } catch (e) {
      setStatus(e && e.name === 'NotAllowedError' ? 'カメラの使用が許可されていません。ブラウザの設定でこのサイトのカメラを許可してください。' : 'カメラを起動できませんでした。', true);
      return;
    }
    if (box.hidden) { stopStream(); return; }
    setupZoom();
    const video = $('scan-video'); video.srcObject = stream;
    try { await video.play(); } catch (e) { /* autoplay may need the tap that opened this screen; it already happened */ }
    setStatus('読み取りの準備をしています（初回は数秒かかります）…');
    try { await getWorker(); } catch (e) { setStatus(e.message, true); return; }
    if (box.hidden) return;
    setStatus('型番を枠に合わせてください');
    running = true; loop();
  }
  // Phones focus badly up close, so where the browser offers camera zoom, start at 2x: the card can
  // then be held farther away (in focus) and the number still looks big enough to read.
  function setupZoom() {
    const btn = $('scan-zoom'); btn.hidden = true;
    const track = stream && stream.getVideoTracks()[0];
    const caps = track && track.getCapabilities ? track.getCapabilities() : {};
    if (!caps.zoom || !(caps.zoom.max > 1)) return;
    const levels = [1, 2, 3].filter(z => z >= (caps.zoom.min || 1) && z <= caps.zoom.max);
    if (levels.length < 2) return;
    let level = levels.includes(2) ? 2 : levels[1];
    const apply = () => {
      track.applyConstraints({ advanced: [{ zoom: level }] }).catch(() => {});
      btn.textContent = `ズーム ${level}倍`;
    };
    btn.onclick = () => { level = levels[(levels.indexOf(level) + 1) % levels.length]; apply(); };
    btn.hidden = false; apply();
  }
  function stopStream() { if (stream) stream.getTracks().forEach(t => t.stop()); stream = null; }
  function stop() {
    running = false; stopStream();
    const box = $('scan-overlay'); if (box) box.hidden = true;
    document.body.classList.remove('scan-open');
    if (history.length && typeof renderCollectionCards === 'function' && document.body.classList.contains('collection-mode')) renderCollectionCards();
    window.TCGHome?.render?.();
  }

  // Crops the part of the video under the on-screen frame, enlarged and in gray, for the text reader.
  // Frames alternate between two ways of reading, since small text comes out better one way or the other.
  const PASSES = [{ width: 1000, psm: '6' }, { width: 1800, psm: '11' }];
  let pass = 0;
  function grab(target) {
    const video = $('scan-video'), frame = $('scan-frame');
    const vw = video.videoWidth, vh = video.videoHeight;
    if (!vw || !vh) return null;
    const vr = video.getBoundingClientRect(), fr = frame.getBoundingClientRect();
    const scale = Math.max(vr.width / vw, vr.height / vh); // object-fit: cover
    const ox = (vr.width - vw * scale) / 2, oy = (vr.height - vh * scale) / 2;
    const sx = (fr.left - vr.left - ox) / scale, sy = (fr.top - vr.top - oy) / scale;
    const sw = fr.width / scale, sh = fr.height / scale;
    const zoom = Math.min(4, Math.max(1, target / sw));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(sw * zoom); canvas.height = Math.round(sh * zoom);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.filter = 'grayscale(1) contrast(1.6)';
    ctx.drawImage(video, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
    return canvas;
  }
  async function loop() {
    while (running) {
      const started = Date.now();
      try {
        const p = PASSES[pass++ % PASSES.length];
        const canvas = grab(p.width);
        if (canvas) {
          await worker.setParameters({ tessedit_pageseg_mode: p.psm });
          const { data } = await worker.recognize(canvas); handle(data.text);
        }
      } catch (e) { /* skip this frame */ }
      const wait = Math.max(120, 450 - (Date.now() - started));
      await new Promise(r => setTimeout(r, wait));
    }
  }

  // A card is added once it has been read in 2 of the last 3 frames; the same card is added again
  // only after 3 frames in a row without it (it left the frame), so holding one card still adds it once.
  function handle(text) {
    const { cards } = match(ensureIndex(), text);
    const name = cards.length === 1 ? cards[0].name : '';
    recent.push(name); if (recent.length > 3) recent.shift();
    if (lastAdded.name && !lastAdded.cleared && recent.length === 3 && recent.every(n => n !== lastAdded.name)) lastAdded.cleared = true;
    if (cards.length > 1) { showChoices(cards); return; }
    if (!name || recent.filter(n => n === name).length < 2) return;
    if (name === lastAdded.name && (!lastAdded.cleared || Date.now() - lastAdded.at < 1500)) return;
    add(cards[0], 1);
    lastAdded = { name, at: Date.now(), cleared: false };
  }
  function collection() {
    return typeof userCollection !== 'undefined' && typeof saveCollection === 'function' ? userCollection : null;
  }
  function add(card, delta) {
    const map = collection(); if (!map) { setStatus('コレクションを保存できません。', true); return false; }
    const before = Number(map[card.name]) || 0, n = Math.max(0, Math.min(999, before + delta));
    if (n === 0) delete map[card.name]; else map[card.name] = n;
    try { saveCollection(); }
    catch (e) { if (before) map[card.name] = before; else delete map[card.name]; setStatus('保存できませんでした。' + (e.message || ''), true); return false; }
    if (delta > 0) { history.unshift({ card, at: Date.now() }); navigator.vibrate?.(30); }
    else { const i = history.findIndex(h => h.card.name === card.name); if (i >= 0) history.splice(i, 1); }
    showAdded(card, n, delta);
    drawLog();
    return true;
  }
  function thumb(card) {
    const img = el('img', 'scan-thumb'); img.alt = ''; img.src = card.image_url || '';
    img.addEventListener('error', () => img.removeAttribute('src'), { once: true });
    return img;
  }
  const title = card => String(card.name || '').replace(/[(（][^()（）]*[)）]\s*$/, '').trim();
  // How many of this card were added on this screen (what − can take back).
  const addedHere = card => history.filter(h => h.card.name === card.name).length;
  function showAdded(card, n, delta) {
    const box = $('scan-result'); box.replaceChildren(); box.dataset.choices = '';
    const text = el('div', 'scan-result-text');
    text.append(el('strong', '', title(card)), el('span', '', `${codeOf(card.name)}・コレクション ${n}枚`));
    const added = addedHere(card);
    const step = el('div', 'scan-step'); step.setAttribute('role', 'group'); step.setAttribute('aria-label', '追加する枚数');
    const minus = el('button', 'scan-step-btn', '−'); minus.type = 'button'; minus.disabled = added <= 0;
    minus.setAttribute('aria-label', '1枚減らす');
    minus.addEventListener('click', () => { if (addedHere(card) > 0 && add(card, -1)) setStatus(addedHere(card) ? `${title(card)}：${addedHere(card)}枚追加` : `${title(card)} の追加を取り消しました`); });
    const count = el('output', 'scan-step-count', String(added));
    const plus = el('button', 'scan-step-btn', '＋'); plus.type = 'button'; plus.disabled = n >= 999;
    plus.setAttribute('aria-label', '1枚増やす');
    plus.addEventListener('click', () => { if (add(card, 1)) { lastAdded = { name: card.name, at: Date.now(), cleared: false }; setStatus(`${title(card)}：${addedHere(card)}枚追加`); } });
    step.append(minus, count, plus);
    box.append(thumb(card), text, step);
    if (delta > 0) setStatus(added > 1 ? `${title(card)}：${added}枚追加` : `追加しました：${title(card)}`);
  }
  function showChoices(cards) {
    const box = $('scan-result'); if (box.dataset.choices === cards.map(c => c.name).join('|')) return;
    box.replaceChildren(); box.dataset.choices = cards.map(c => c.name).join('|');
    setStatus('同じ型番のカードが複数あります。登録するカードを選んでください。');
    const list = el('div', 'scan-choices');
    cards.slice(0, 6).forEach(card => {
      const b = el('button', 'scan-choice'); b.type = 'button';
      b.append(thumb(card), el('span', '', title(card)));
      b.addEventListener('click', () => { box.dataset.choices = ''; add(card, 1); lastAdded = { name: card.name, at: Date.now(), cleared: false }; });
      list.append(b);
    });
    box.append(list);
  }
  function drawLog() {
    const log = $('scan-log'); if (!log) return;
    log.replaceChildren();
    if (!history.length) return;
    log.append(el('span', 'scan-log-title', `この画面で追加：${history.length}枚`));
  }

  window.TCGScanner = { open: start, close: stop, _handle: handle, _ocr: async (canvas, psm) => { const w = await getWorker(); if (psm) await w.setParameters({ tessedit_pageseg_mode: psm }); return w.recognize(canvas); } };
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && $('scan-overlay') && !$('scan-overlay').hidden) stop(); });
  function bind() { $('scan-open')?.addEventListener('click', start); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bind); else bind();
})(typeof window !== 'undefined' ? window : globalThis);
