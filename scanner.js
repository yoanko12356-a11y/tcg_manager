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
  // secrets (data/secrets.json, optional): { "DMRP14": { total: 15, cards: ["official name", ...] } } —
  // the secret versions the official list lacks; "㊙12/㊙15" is read as the card it is a version of.
  function buildIndex(cards, secrets) {
    const byNum = new Map();
    if (secrets && typeof secrets === 'object') {
      const byName = new Map((cards || []).map(card => [card.name, card]));
      for (const [code, entry] of Object.entries(secrets)) {
        const set = fold(clean(code)), list = (entry && entry.cards) || [];
        list.forEach((name, i) => {
          const card = byName.get(name);
          if (!card || !set) return;
          const num = (i + 1) + '/' + list.length;
          if (!byNum.has(num)) byNum.set(num, []);
          byNum.get(num).push({ set, num, card, pre: true, secret: true });
        });
      }
    }
    for (const card of cards || []) {
      const code = codeOf(card.name), space = code.indexOf(' ');
      if (space < 0) continue;
      const set = fold(clean(code.slice(0, space))), num = fold(clean(code.slice(space + 1)));
      if (!set || !/\d/.test(num) || !num.includes('/') || num.startsWith('/') || num.endsWith('/')) continue;
      if (!byNum.has(num)) byNum.set(num, []);
      const h = { set, num, card };
      // "超37/超47", "㊙2/㊙24": a mark the reader cannot read sits in front of the numbers and comes out
      // as 1-2 stray characters ("E37/E47", "837/3347"), so those may be skipped for these cards.
      if (/[^\sA-Z0-9/]/.test(code.slice(space + 1).normalize('NFKC').toUpperCase())) h.pre = true;
      const m = String(card.detail_url || '').match(/[?&]id=[a-z0-9]+-([a-z])\d/i);
      if (m) h.letter = fold(m[1].toUpperCase());
      byNum.get(num).push(h);
    }
    // Some products hold several decks that reuse the same numbers (DM26SD1 2F/11 is in decks O, Y and G).
    // The card prints the deck letter after the set ("26SD1K"); the official data has it only in the
    // card's address (…?id=dm26sd1-k002F). Where a set and number are shared, that letter is used too.
    for (const hits of byNum.values()) {
      const bySet = new Map();
      for (const h of hits) { if (!bySet.has(h.set)) bySet.set(h.set, []); bySet.get(h.set).push(h); }
      for (const same of bySet.values()) {
        if (same.length < 2) continue;
        for (const h of same) if (h.letter) h.sub = h.letter;
      }
    }
    return byNum;
  }
  // Newer cards print the set without "DM" and with the rarity in between ("26RP2 U 35/77" for
  // DM26RP2 35/77), so the set may be the short form and up to 3 rarity characters may sit between
  // it and the number. Returns the matched length (0 = no match); an exact neighbour counts a bit more.
  function setForms(set, sub) {
    const forms = [set];
    const short = set.replace(/^[D0]M/, ''); // the set is already folded, so DM may read 0M
    if (sub) forms.push(set + sub, short + sub); // the deck letter, when it was read, wins over the bare set
    // Short forms of 4 characters need a letter (26RP); all-digit ones (23BD5 folds to 23805) need 5.
    if (short !== set && /\d/.test(short) && (short.length >= 5 || (short.length >= 4 && /[A-Z]/.test(short)))) forms.push(short);
    return forms;
  }
  function setBefore(before, set, sub, out) {
    const forms = setForms(set, sub);
    let best = 0;
    for (const form of forms) {
      const at = before.lastIndexOf(form);
      if (at < 0) continue;
      const gap = before.slice(at + form.length);
      // The rarity mark sits in the gap. The boxed letter (Ⓒ, Ⓤ ...) is often read as a digit ("[3" -> "3"),
      // so a gap of 1-2 characters may be anything; 3 characters must include a letter (not "123").
      if (gap.length > 3 || (gap.length === 3 && !/[A-Z]/.test(gap))) continue;
      const score = form.length * 2 + (gap ? 0 : 1);
      if (score > best) { best = score; if (out) out.gap = gap; }
    }
    return best;
  }
  // Lines that hold a number ("…/…"). Reading word by word can put the set on the line above
  // ("26SD1" then "2F/10"), so each such line is also tried with the line before it in front.
  function codeLines(text) {
    const all = String(text || '').split(/\n+/).map(l => fold(clean(l))).filter(Boolean), out = [];
    all.forEach((l, i) => {
      if (!l.includes('/')) return;
      out.push(l);
      if (i > 0 && !all[i - 1].includes('/') && all[i - 1].length <= 16) out.push(all[i - 1] + l);
    });
    return out;
  }
  // Returns { cards: [...] } — one card when the reading is certain, several when it is ambiguous, none otherwise.
  function match(index, text) {
    const lines = codeLines(text);
    const found = new Map();
    for (const line of lines) {
      for (let i = line.indexOf('/'); i >= 0; i = line.indexOf('/', i + 1)) {
        for (let a = 1; a <= 6 && i - a >= 0; a++) {
          for (let b = 1; b <= 6 && i + b < line.length; b++) {
            const num = line.slice(i - a, i + b + 1), hits = index.get(num);
            if (!hits) continue;
            const before = line.slice(0, i - a);
            for (const h of hits) {
              const out = {}, len = setBefore(before, h.set, h.sub, out);
              if (len && (!found.has(h.card.name) || found.get(h.card.name).len < len + num.length)) found.set(h.card.name, { card: h.card, len: len + num.length, set: h.set, num, gap: out.gap || '' });
            }
          }
        }
      }
    }
    // numbers with an unreadable mark in front: skip 1-2 stray characters after "/" and before the number
    for (const line of lines) {
      for (let i = line.indexOf('/'); i >= 0; i = line.indexOf('/', i + 1)) {
        for (let a = 1; a <= 4 && i - a >= 0; a++) {
          for (let k = 1; k <= 2; k++) {
            for (let b = 1; b <= 4 && i + k + b < line.length + 1; b++) {
              const right = line.slice(i + 1 + k, i + 1 + k + b);
              if (right.length < b || !/^\d/.test(right)) continue;
              const num = line.slice(i - a, i) + '/' + right, hits = index.get(num);
              if (!hits) continue;
              for (const h of hits) {
                if (!h.pre) continue;
                let len = 0;
                for (let j = 0; j <= 2 && j <= i - a; j++) len = Math.max(len, setBefore(line.slice(0, i - a - j), h.set, h.sub));
                if (len && (!found.has(h.card.name) || found.get(h.card.name).len < len + num.length)) found.set(h.card.name, { card: h.card, len: len + num.length });
              }
            }
          }
        }
      }
    }
    if (!found.size) return secretVariant(index, lines);
    // Prefer the longest code that fits (e.g. "...112/77" over "...12/77" read inside it).
    const best = Math.max(...[...found.values()].map(f => f.len));
    const top = [...found.values()].filter(f => f.len === best);
    // A boxed rarity read as digits ("RP01 VR 8/93" -> "RP01118/93") makes the longer number doubtful:
    // when only digits sit between the set and the number and the last of them is glued to it (no space,
    // unlike "23805 [3 57/60"), a shorter number of the same set read in the same place is offered too,
    // and the card is picked by tap.
    const spaced = fold(String(text || '').normalize('NFKC').toUpperCase().replace(/[^A-Z0-9/\s]/g, ''));
    if (top.length === 1 && /^\d+$/.test(top[0].gap) && spaced.includes(top[0].gap.slice(-1) + top[0].num)) {
      const t = top[0], [left, right] = t.num.split('/');
      for (const f of found.values()) {
        if (f === t || f.set !== t.set || !f.num) continue;
        const [l2, r2] = f.num.split('/');
        if (r2 === right && l2.length < left.length && left.endsWith(l2) && /^\d+$/.test(f.gap) && f.gap === t.gap + left.slice(0, left.length - l2.length)) top.push(f);
      }
    }
    return { cards: top.map(f => f.card) };
  }
  // Secret versions such as "M1㊙2/M1" are not in the official data, which lists only "M1/M1".
  // When nothing else fits, a lettered number followed by 1-3 stray characters before "/" is read as
  // that card ("RP06 M12/M1" -> DMRP06 M1/M1).
  function secretVariant(index, lines) {
    const found = new Map();
    for (const line of lines) {
      for (let i = line.indexOf('/'); i >= 0; i = line.indexOf('/', i + 1)) {
        for (let k = 1; k <= 3; k++) {
          for (let a = 2; a <= 4 && i - k - a >= 0; a++) {
            const left = line.slice(i - k - a, i - k);
            if (!/^[A-Z]+\d+$/.test(left)) continue;
            for (let b = 2; b <= 4 && i + b < line.length; b++) {
              const hits = index.get(left + '/' + line.slice(i + 1, i + b + 1));
              if (!hits) continue;
              for (const h of hits) {
                const len = setBefore(line.slice(0, i - k - a), h.set, h.sub);
                if (len && (!found.has(h.card.name) || found.get(h.card.name).len < len)) found.set(h.card.name, { card: h.card, len });
              }
            }
          }
        }
      }
    }
    if (!found.size) return { cards: [] };
    const best = Math.max(...[...found.values()].map(f => f.len));
    return { cards: [...found.values()].filter(f => f.len === best).map(f => f.card) };
  }
  // Set and number read in different frames ("23RP18UB/" in one, "7X4T7/T10" in the next): the number
  // of the newest frame that has one is paired with a set read anywhere in the given frames.
  // texts: oldest first; the last one is the current frame.
  function matchAcross(index, texts) {
    const flat = t => String(t || '').split(/\n+/).map(l => fold(clean(l))).join('|');
    const all = texts.map(flat).join('|'), newest = flat(texts[texts.length - 1]);
    const found = new Map();
    for (let n = texts.length - 1; n >= 0 && !found.size; n--) for (const line of codeLines(texts[n])) {
      for (let i = line.indexOf('/'); i >= 0; i = line.indexOf('/', i + 1)) {
        for (let a = 1; a <= 6 && i - a >= 0; a++) {
          for (let b = 1; b <= 6 && i + b < line.length; b++) {
            const num = line.slice(i - a, i + b + 1), hits = index.get(num);
            if (!hits) continue;
            for (const h of hits) {
              const form = setForms(h.set, h.sub).filter(f => all.includes(f)).sort((x, y) => y.length - x.length)[0];
              // the newest frame must hold the number or the set, so older frames alone pair nothing
              if (!form || (n !== texts.length - 1 && !newest.includes(form))) continue;
              const len = form.length + num.length;
              if (!found.has(h.card.name) || found.get(h.card.name).len < len) found.set(h.card.name, { card: h.card, len });
            }
          }
        }
      }
    }
    if (!found.size) return { cards: [] };
    const best = Math.max(...[...found.values()].map(f => f.len));
    return { cards: [...found.values()].filter(f => f.len === best).map(f => f.card) };
  }
  // ---------- best guesses from a partial reading ----------
  // When no card matches exactly, cards are scored from what was read: the number (exact, or one
  // character off) and how much of the set code appears before it. The camera screen adds the scores
  // of the last frames and offers the best ones to tap; nothing is added without a tap.
  function lcsub(a, b) { // length of the longest common substring
    let best = 0; const prev = new Array(b.length + 1).fill(0);
    for (let i = 1; i <= a.length; i++) {
      let diag = 0;
      for (let j = 1; j <= b.length; j++) { const tmp = prev[j]; prev[j] = a[i - 1] === b[j - 1] ? diag + 1 : 0; if (prev[j] > best) best = prev[j]; diag = tmp; }
    }
    return best;
  }
  function oneOff(a, b) { // edit distance is exactly 1
    if (a === b || Math.abs(a.length - b.length) > 1) return false;
    let i = 0, j = 0, diff = 0;
    while (i < a.length && j < b.length) {
      if (a[i] === b[j]) { i++; j++; continue; }
      if (++diff > 1) return false;
      if (a.length > b.length) i++; else if (b.length > a.length) j++; else { i++; j++; }
    }
    return diff + (a.length - i) + (b.length - j) === 1;
  }
  const keyCache = new WeakMap();
  function keysOf(index) { let k = keyCache.get(index); if (!k) { k = [...index.keys()]; keyCache.set(index, k); } return k; }
  function guess(index, text, limit = 5) {
    const scores = new Map(), keys = keysOf(index);
    const lines = codeLines(text);
    for (const line of lines) {
      for (let i = line.indexOf('/'); i >= 0; i = line.indexOf('/', i + 1)) {
        const seen = new Set();
        for (let a = 1; a <= 4 && i - a >= 0; a++) {
          for (let b = 1; b <= 4 && i + b < line.length; b++) {
            const num = line.slice(i - a, i + b + 1), before = line.slice(Math.max(0, i - a - 12), i - a);
            const nums = index.has(num) ? [[num, 2]] : [];
            if (num.length >= 4) for (const k of keys) if (oneOff(num, k)) nums.push([k, 1]);
            for (const [k, w] of nums) {
              for (const h of index.get(k)) {
                const id = h.card.name + '|' + num; if (seen.has(id)) continue; seen.add(id);
                const short = h.set.replace(/^[D0]M/, '');
                let set = 0;
                for (const f of [h.set, short]) { const l = lcsub(before, f); if (l >= 3) set = Math.max(set, l / f.length); }
                // the deck letter printed after the set ("26SD1K") points at one deck even when the number is misread
                const deck = h.letter && short.length >= 4 && before.includes(short + h.letter) ? 1.5 : 0;
                const score = w + set * 2 + deck;
                if (!set || score < 2) continue; // a number alone is too common to guess from
                const prev = scores.get(h.card.name);
                if (!prev || prev.score < score) scores.set(h.card.name, { card: h.card, score });
              }
            }
          }
        }
      }
    }
    return [...scores.values()].sort((x, y) => y.score - x.score).slice(0, limit);
  }

  // ---------- advice when nothing is read ----------
  // m: measurements of the last frames (see measure() below):
  //   mean 0-255 brightness, glare = share of blown-out pixels, sharp = edge strength,
  //   charH = median letter height / frame height (0 when no letters), edge = letters cut by the frame edge,
  //   numberOnly = "57/60" was read but not the set code before it.
  // Returns { key, text } for the most useful thing to change, in order of what blocks reading most.
  const ADVICE = {
    dark: '暗すぎます。明るい場所で読み取るか、照明の下にカードを置いてください。',
    glare: '光が反射しています。カードを少し傾けて、型番に光が当たらないようにしてください。',
    none: '型番が見つかりません。カード右下の番号（例：26RP2 U 35/77）を枠の中に入れてください。',
    small: '文字が小さすぎます。もう少し近づけるか、右上のズームを上げてください。',
    big: '近すぎます。もう少し離して、型番全体を枠に入れてください。',
    cut: '型番が枠からはみ出しています。カードを少し動かして、番号全体を枠に入れてください。',
    blur: 'ピントが合っていません。もう少し離して、カードと手を止めてください。',
    setPart: '番号は読めています。左側の型番（例：26RP2）まで枠に入れてください。',
    tilt: '読み取れません。カードを枠と平行にして、まっすぐ映してください。'
  };
  // Thresholds were set from test photos (tests/scanner-core.test.cjs has the measured values).
  const SHARP_MIN = 40, FLAT_STD = 14;
  function advise(m) {
    if (!m) return null;
    const pick = key => ({ key, text: ADVICE[key] });
    if (m.mean < 55) return pick('dark');
    if (m.glare > 0.12) return pick('glare');
    if (m.charH > 0.33) return pick('big');
    if (m.edge) return pick('cut');
    if (m.numberOnly) return pick('setPart');
    if (!m.charH) {
      if (m.std < FLAT_STD) return pick('none');
      if (m.inkH > 0 && m.inkH < 0.3) return pick('small'); // sharp letters, but only in a thin band
      if (m.sharp < SHARP_MIN) return pick('blur');
      return pick('none');
    }
    if (m.charH < 0.12) return pick('small');
    if (m.sharp < SHARP_MIN) return pick('blur');
    return pick('tilt');
  }
  // Whether the number part ("57/60") of some card was read even though no card matched.
  function numberSeen(index, text) {
    for (const line of String(text || '').split(/\n+/).map(l => fold(clean(l)))) {
      for (let i = line.indexOf('/'); i >= 0; i = line.indexOf('/', i + 1)) {
        for (let a = 1; a <= 4 && i - a >= 0; a++) for (let b = 1; b <= 4 && i + b < line.length; b++) {
          if (index.has(line.slice(i - a, i + b + 1))) return true;
        }
      }
    }
    return false;
  }
  const core = { buildIndex, match, matchAcross, codeOf, fold, clean, advise, numberSeen, guess, ADVICE };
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
  // Secret versions missing from the official list (built by tools/fetch_secrets.py); loaded once,
  // the camera works without them.
  let secrets = null, secretsLoading = null;
  function loadSecrets() {
    if (!secretsLoading) {
      secretsLoading = fetch('./data/secrets.json').then(r => (r.ok ? r.json() : null)).catch(() => null)
        .then(data => { if (data) { secrets = data; index = null; } });
    }
    return secretsLoading;
  }
  function ensureIndex() {
    if (!index && typeof allCards !== 'undefined' && allCards.length) index = buildIndex(allCards, secrets);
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
    // What the reader sees, and what to change when it cannot read (shown after a few failed frames).
    const tip = el('p', 'scan-tip'); tip.id = 'scan-tip'; tip.hidden = true;
    const seen = el('p', 'scan-seen'); seen.id = 'scan-seen'; seen.hidden = true;
    const result = el('div', 'scan-result'); result.id = 'scan-result';
    const log = el('div', 'scan-log'); log.id = 'scan-log';
    // The card just read is shown at the top, under the title bar, where it is not hidden by the hand
    // holding the phone; the count added on this screen can be changed there with − / ＋.
    const head = el('div', 'scan-head'); head.append(status, result);
    const bottom = el('div', 'scan-bottom'); bottom.append(log);
    const guide = el('div', 'scan-guide'); guide.append(help, tip, seen);
    box.append(video, frame, top, head, guide, bottom);
    document.body.append(box);
    return box;
  }
  function setStatus(text, error) { const s = $('scan-status'); if (s) { s.textContent = text; s.classList.toggle('is-error', Boolean(error)); } }

  async function start() {
    const box = overlay();
    box.hidden = false; document.body.classList.add('scan-open');
    history = []; drawLog(); $('scan-result').replaceChildren();
    recent = []; frames = []; guessed.clear(); lastAdded = { name: '', at: 0, cleared: true }; misses = 0; samples = []; showTip(null); showSeen('');
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { setStatus('この端末・ブラウザではカメラを使えません。', true); return; }
    if (!ensureIndex()) { setStatus('カードデータを読み込み中です。少し待ってから開き直してください。', true); return; }
    loadSecrets();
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
  // Frames take turns between ways of reading, since small text comes out better one way or another.
  // Half of them leave out the left fifth of the frame, where the civilization mark sits next to the
  // code on newer cards and turns the line into noise (a real photo of 26SD1K SR 2F/10 is read only so).
  const PASSES = [{ width: 1000, psm: '6', left: 0 }, { width: 1000, psm: '6', left: 0.2 }, { width: 1800, psm: '11', left: 0 }, { width: 1000, psm: '11', left: 0.2 }];
  let pass = 0;
  function grab(target, left = 0) {
    const video = $('scan-video'), frame = $('scan-frame');
    const vw = video.videoWidth, vh = video.videoHeight;
    if (!vw || !vh) return null;
    const vr = video.getBoundingClientRect(), fr = frame.getBoundingClientRect();
    const scale = Math.max(vr.width / vw, vr.height / vh); // object-fit: cover
    const ox = (vr.width - vw * scale) / 2, oy = (vr.height - vh * scale) / 2;
    const sx = (fr.left - vr.left - ox) / scale, sy = (fr.top - vr.top - oy) / scale;
    const sw = fr.width / scale, sh = fr.height / scale;
    const cx = sx + sw * left, cw = sw * (1 - left);
    const zoom = Math.min(4, Math.max(1, target / cw));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(cw * zoom); canvas.height = Math.round(sh * zoom);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.filter = 'grayscale(1) contrast(1.6)';
    ctx.drawImage(video, cx, sy, cw, sh, 0, 0, canvas.width, canvas.height);
    canvas._left = left;
    // an unfiltered small copy for measuring light and focus
    const raw = document.createElement('canvas'); raw.width = 240; raw.height = Math.max(1, Math.round(240 * sh / sw));
    raw.getContext('2d', { willReadFrequently: true }).drawImage(video, sx, sy, sw, sh, 0, 0, raw.width, raw.height);
    canvas._raw = raw;
    return canvas;
  }
  // Brightness, blown-out share, contrast, focus (strong edges: 95th percentile of |Laplacian|) and the
  // height of the area that has strong edges (letters), all from a small gray copy.
  function measureImage(raw) {
    const w = raw.width, h = raw.height, px = raw.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, w, h).data;
    const g = new Float32Array(w * h); let sum = 0, sq = 0, blown = 0;
    for (let i = 0; i < w * h; i++) { const v = 0.299 * px[i * 4] + 0.587 * px[i * 4 + 1] + 0.114 * px[i * 4 + 2]; g[i] = v; sum += v; sq += v * v; if (v > 248) blown++; }
    const mean = sum / (w * h), std = Math.sqrt(Math.max(0, sq / (w * h) - mean * mean));
    const laps = [], rows = new Float32Array(h);
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) { const i = y * w + x; const v = Math.abs(4 * g[i] - g[i - 1] - g[i + 1] - g[i - w] - g[i + w]); laps.push(v); if (v > 60) rows[y]++; }
    laps.sort((a, b) => a - b);
    const sharp = laps.length ? laps[Math.floor(laps.length * 0.95)] : 0;
    // rows with strong edges, ignoring the top and bottom 5% of them
    const total = rows.reduce((a, v) => a + v, 0); let acc = 0, y0 = 0, y1 = 0;
    for (let y = 0; y < h; y++) { acc += rows[y]; if (acc <= total * 0.05) y0 = y; if (acc <= total * 0.95) y1 = y; }
    return { mean, glare: blown / (w * h), std, sharp, inkH: total ? (y1 - y0) / h : 0 };
  }
  // Letter size and whether letters touch the frame edge, from the reader's word boxes.
  function measureWords(data, cw, ch, cutLeft) {
    const words = [];
    for (const b of data.blocks || []) for (const p of b.paragraphs || []) for (const l of p.lines || []) for (const wd of l.words || []) {
      const t = String(wd.text || '').replace(/[^A-Za-z0-9/]/g, '');
      // only parts of the code count: marks such as the crown or the treasure box on the right are read
      // as big letters ("SB", "CRI") and made the advice say "too close" or "off the frame"
      if (t.length >= 2 && /[0-9/]/.test(t) && wd.confidence > 30) words.push(wd.bbox);
    }
    if (!words.length) return { charH: 0, edge: false };
    const hs = words.map(b => b.y1 - b.y0).sort((a, b) => a - b);
    const mx = 0.05 * cw, my = 0.03 * ch;
    const edge = words.some(b => (!cutLeft && b.x0 <= mx) || b.x1 >= cw - mx || b.y0 <= my || b.y1 >= ch - my);
    return { charH: hs[Math.floor(hs.length / 2)] / ch, edge };
  }
  async function loop() {
    while (running && !window.TCGScanner._stopLoop) {
      const started = Date.now();
      try {
        const p = PASSES[pass++ % PASSES.length];
        const canvas = grab(p.width, p.left);
        if (canvas) {
          await worker.setParameters({ tessedit_pageseg_mode: p.psm });
          const { data } = await worker.recognize(canvas, {}, { text: true, blocks: true });
          const read = handle(data.text);
          // A reading that found something is tried again the same way: some cards are read by one of
          // the passes only, and a card is added once it is read in 2 of 3 frames.
          if (read) pass--;
          learn(read, data, canvas);
        }
      } catch (e) { /* skip this frame */ }
      const wait = Math.max(120, 450 - (Date.now() - started));
      await new Promise(r => setTimeout(r, wait));
    }
  }

  // A card is added once it has been read in 2 of the last 3 frames; the same card is added again
  // only after 3 frames in a row without it (it left the frame), so holding one card still adds it once.
  // Readings of the last frames, to pair a set and a number read in different frames. Emptied when a
  // card is added, so the set of the card before is not paired with the number of the next one.
  let frames = [];
  function handle(text) {
    let { cards } = match(ensureIndex(), text);
    if (cards.length) frames = []; // a clear reading: older partial ones may belong to the card before
    else {
      frames.push(text); if (frames.length > 3) frames.shift();
      if (frames.length > 1) cards = matchAcross(ensureIndex(), frames).cards;
    }
    const name = cards.length === 1 ? cards[0].name : '';
    recent.push(name); if (recent.length > 3) recent.shift();
    if (lastAdded.name && !lastAdded.cleared && recent.length === 3 && recent.every(n => n !== lastAdded.name)) lastAdded.cleared = true;
    if (cards.length) guessed.clear();
    if (cards.length > 1) { showChoices(withGuesses(cards, text)); return true; }
    if (!name) { collectGuesses(text); return false; }
    if (recent.filter(n => n === name).length < 2) return true;
    if (name === lastAdded.name && (!lastAdded.cleared || Date.now() - lastAdded.at < 1500)) return true;
    add(cards[0], 1);
    lastAdded = { name, at: Date.now(), cleared: false };
    frames = [];
    return true;
  }
  // Several cards share the number: list them, but put first any card the rest of the reading points
  // at more strongly (the deck letter "26SD1K" with "2F/10" misread as "2F/11").
  function withGuesses(cards, text) {
    const g = guess(ensureIndex(), text, 6), names = new Set(cards.map(c => c.name));
    const floor = Math.max(0, ...g.filter(x => names.has(x.card.name)).map(x => x.score));
    const out = g.filter(x => x.score >= floor && x.score > 0).map(x => x.card);
    for (const c of cards) if (!out.some(o => o.name === c.name)) out.push(c);
    return out;
  }
  // Nothing certain was read: add up the likely cards over the last frames (older frames count less)
  // and offer the best ones to tap. A guess is never added on its own.
  const GUESS_MIN = 3, GUESS_DECAY = 0.6;
  const guessed = new Map();
  function collectGuesses(text) {
    for (const [k, v] of guessed) { v.score *= GUESS_DECAY; if (v.score < 0.5) guessed.delete(k); }
    for (const { card, score } of guess(ensureIndex(), text, 5)) {
      const v = guessed.get(card.name);
      if (v) v.score += score; else guessed.set(card.name, { card, score });
    }
    const top = [...guessed.values()].sort((a, b) => b.score - a.score);
    if (!top.length || top[0].score < GUESS_MIN) return;
    // keep showing the card just added while it is still in front of the camera
    if (top[0].card.name === lastAdded.name && !lastAdded.cleared) return;
    showGuesses(top.filter(x => x.score >= top[0].score * 0.7).slice(0, 3).map(x => x.card));
  }
  // After several frames in a row without a card, say what to change. Measurements of the last
  // frames are averaged so one bad frame does not flip the advice.
  const MISSES_BEFORE_TIP = 4;
  let misses = 0, samples = [];
  function learn(read, data, canvas) {
    showSeen(data.text);
    if (read) { misses = 0; samples = []; showTip(null); return; }
    const img = canvas._raw ? measureImage(canvas._raw) : { mean: 128, glare: 0, sharp: 99, std: 50, inkH: 0.5 };
    const words = measureWords(data, canvas.width, canvas.height, canvas._left > 0);
    // "23BD5 57/" : the number runs off the right side of the frame
    const cutOff = String(data.text || '').split(/\n+/).some(l => /\d\/\d?$/.test(fold(clean(l))));
    samples.push({ ...img, ...words, edge: words.edge || cutOff, numberOnly: numberSeen(ensureIndex(), data.text) });
    if (samples.length > 4) samples.shift();
    if (++misses < MISSES_BEFORE_TIP) return;
    const avg = k => samples.reduce((a, x) => a + x[k], 0) / samples.length;
    const withLetters = samples.filter(x => x.charH);
    showTip(advise({
      mean: avg('mean'), glare: avg('glare'), sharp: avg('sharp'), std: avg('std'), inkH: avg('inkH'),
      charH: withLetters.length * 2 >= samples.length ? withLetters.reduce((a, x) => a + x.charH, 0) / withLetters.length : 0,
      edge: samples.filter(x => x.edge).length * 2 > samples.length,
      numberOnly: samples.filter(x => x.numberOnly).length * 2 >= samples.length
    }));
  }
  function showTip(tip) {
    const box = $('scan-tip'), help = document.querySelector('.scan-help'); if (!box) return;
    let text = tip ? tip.text : '';
    // without a zoom button (many iPhones), only moving closer helps
    if (tip && tip.key === 'small' && $('scan-zoom')?.hidden !== false) text = '文字が小さすぎます。ピントが合う範囲で、もう少し近づけてください。';
    box.hidden = !tip; box.textContent = text; box.dataset.key = tip ? tip.key : '';
    if (help) help.hidden = Boolean(tip);
    $('scan-frame')?.classList.toggle('is-trouble', Boolean(tip));
  }
  function showSeen(text) {
    const box = $('scan-seen'); if (!box) return;
    const line = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 40);
    box.hidden = !line; box.textContent = line ? `読み取り中の文字：${line}` : '';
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
  function showChoices(cards, heading) {
    const box = $('scan-result'), key = (heading ? 'guess:' : '') + cards.map(c => c.name).join('|');
    if (box.dataset.choices === key) return;
    box.replaceChildren(); box.dataset.choices = key;
    setStatus(heading ? 'はっきり読めません。もしかしてこのカード？（タップで追加）' : '同じ型番のカードが複数あります。登録するカードを選んでください。');
    const list = el('div', 'scan-choices');
    if (heading) list.classList.add('is-guess');
    cards.slice(0, 6).forEach(card => {
      const b = el('button', 'scan-choice'); b.type = 'button';
      b.append(thumb(card), el('span', '', title(card)), el('small', '', codeOf(card.name)));
      b.addEventListener('click', () => { box.dataset.choices = ''; guessed.clear(); frames = []; add(card, 1); lastAdded = { name: card.name, at: Date.now(), cleared: false }; });
      list.append(b);
    });
    box.append(list);
  }
  const showGuesses = cards => showChoices(cards, true);
  function drawLog() {
    const log = $('scan-log'); if (!log) return;
    log.replaceChildren();
    if (!history.length) return;
    log.append(el('span', 'scan-log-title', `この画面で追加：${history.length}枚`));
  }

  window.TCGScanner = { open: start, close: stop, _handle: handle, _learn: learn, _measureImage: measureImage,
    _lastSample: () => samples[samples.length - 1], _resetTips: () => { misses = 0; samples = []; recent = []; frames = []; guessed.clear(); showTip(null); },
    _ocrFull: async (canvas, psm) => { const w = await getWorker(); if (psm) await w.setParameters({ tessedit_pageseg_mode: psm }); return w.recognize(canvas, {}, { text: true, blocks: true }); }, _ocr: async (canvas, psm) => { const w = await getWorker(); if (psm) await w.setParameters({ tessedit_pageseg_mode: psm }); return w.recognize(canvas); } };
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && $('scan-overlay') && !$('scan-overlay').hidden) stop(); });
  function bind() { $('scan-open')?.addEventListener('click', start); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bind); else bind();
})(typeof window !== 'undefined' ? window : globalThis);
