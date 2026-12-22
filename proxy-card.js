/* A stand-in card drawn from the card data (name, cost, civilization, type, text, race, power) with no
   illustration. Shown while the official picture loads and when it could not be loaded.
   Drawn here as SVG (no official artwork or frames are used).
   TCGProxyCard.forImage(src) → data: URL (or '' if the card is not known yet) */
(function () {
  'use strict';
  const W = 650, H = 908;
  const CIV = { 光: '#e9c53a', 水: '#3d8fd6', 闇: '#4a4658', 火: '#d9463a', 自然: '#3c9a4e', ゼロ: '#9aa3ae' };
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const width = s => [...String(s)].reduce((w, ch) => w + (/[\u0000-\u00ff\uff61-\uff9f]/.test(ch) ? 0.56 : 1), 0);
  const title = name => String(name || '').replace(/[(（][^()（）]*[)）]\s*$/, '').trim();

  // Breaks text into lines of at most `max` (in full-width characters); keeps at most `rows` lines.
  function wrap(text, max, rows) {
    const out = [];
    for (const para of String(text || '').split(/\n/)) {
      let line = '', w = 0;
      for (const ch of para) {
        const cw = width(ch);
        // keep 、。）」 and digits that continue a number off the start of a line
        if (w + cw > max && !/[、。，．）」』】！？ー…]/.test(ch) && !(/[0-9]/.test(ch) && /[0-9+]$/.test(line))) { out.push(line); line = ''; w = 0; }
        line += ch; w += cw;
      }
      out.push(line);
      if (out.length > rows) break;
    }
    if (out.length > rows) { out.length = rows; out[rows - 1] = out[rows - 1].replace(/.{0,1}$/, '…'); }
    return out;
  }

  const byImage = new Map(); let indexed = 0;
  function lookup(src) {
    const list = typeof allCards !== 'undefined' ? allCards : [];
    if (indexed !== list.length) {
      byImage.clear();
      for (const c of list) {
        const u = c.image_url || '';
        if (!u) continue;
        byImage.set(u, { card: c, face: 0 });
        if (/a\.jpg$/i.test(u)) byImage.set(u.replace(/a\.jpg$/i, 'b.jpg'), { card: c, face: 1 }); // the back of a twin card
      }
      indexed = list.length;
    }
    return byImage.get(String(src || '').replace(/[?#].*$/, ''));
  }

  const cache = new Map();
  function draw(card, faceIndex) {
    const key = card.id + ':' + faceIndex;
    if (cache.has(key)) return cache.get(key);
    const faces = typeof buildCardFaces === 'function' ? buildCardFaces(card) : [card];
    const f = faces[Math.min(faceIndex, faces.length - 1)] || {};
    const civs = (f.civilizations && f.civilizations.length ? f.civilizations : ['ゼロ']).map(c => CIV[c] || CIV.ゼロ);
    let name = title(card.name);
    if (faces.length > 1 && f.name) name = f.name; else if (faces.length > 1) name = name.split(/\s*\/\s*/)[faceIndex] || name;
    const nameSize = Math.max(26, Math.min(44, Math.floor(470 / Math.max(1, width(name)))));
    const type = Array.isArray(f.card_type) ? f.card_type.join('/') : (f.card_type || '');
    const race = Array.isArray(f.race) ? f.race.join('/') : (f.race || '');
    const power = f.power || '';
    const lines = wrap(f.text || '', 20.5, 9);
    const stops = civs.map((c, i) => `<stop offset="${civs.length === 1 ? 0 : i / (civs.length - 1)}" stop-color="${c}"/>`).join('');
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">
<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="0">${stops}${civs.length === 1 ? `<stop offset="1" stop-color="${civs[0]}"/>` : ''}</linearGradient></defs>
<rect width="${W}" height="${H}" rx="34" fill="#1b1b22"/>
<rect x="16" y="16" width="${W - 32}" height="${H - 32}" rx="24" fill="url(#g)"/>
<rect x="34" y="104" width="${W - 68}" height="330" rx="10" fill="#f8fafc" fill-opacity=".86"/>
<text x="${W / 2}" y="282" text-anchor="middle" font-family="sans-serif" font-size="30" fill="#94a3b8">イラストなし</text>
<rect x="34" y="30" width="${W - 68}" height="62" rx="31" fill="#fff" fill-opacity=".94"/>
<circle cx="74" cy="61" r="46" fill="${civs[0]}" stroke="#fff" stroke-width="7"/>
<text x="74" y="78" text-anchor="middle" font-family="sans-serif" font-weight="700" font-size="${String(f.cost || '').length > 1 ? 40 : 50}" fill="#fff">${esc(f.cost)}</text>
<text x="134" y="${61 + nameSize * 0.36}" font-family="sans-serif" font-weight="700" font-size="${nameSize}" fill="#111827">${esc(name)}</text>
${type ? `<rect x="34" y="448" width="${Math.min(W - 68, 30 + width(type) * 26)}" height="40" rx="20" fill="#111827" fill-opacity=".85"/><text x="50" y="476" font-family="sans-serif" font-weight="700" font-size="24" fill="#fff">${esc(type)}</text>` : ''}
<rect x="34" y="498" width="${W - 68}" height="308" rx="10" fill="#fff" fill-opacity=".95"/>
${lines.map((l, i) => `<text x="52" y="${538 + i * 31}" font-family="sans-serif" font-size="25" fill="#111827">${esc(l)}</text>`).join('\n')}
<rect x="34" y="818" width="${W - 68}" height="58" rx="29" fill="#111827" fill-opacity=".88"/>
${power ? `<text x="58" y="858" font-family="sans-serif" font-weight="800" font-size="34" fill="#fff">${esc(power)}</text>` : ''}
<text x="${W - 58}" y="856" text-anchor="end" font-family="sans-serif" font-size="${Math.max(18, Math.min(26, Math.floor(380 / Math.max(1, width(race)))))}" fill="#e5e7eb">${esc(race)}</text>
</svg>`;
    const url = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
    cache.set(key, url);
    return url;
  }

  function forImage(src) {
    const hit = lookup(src);
    return hit ? draw(hit.card, hit.face) : '';
  }

  window.TCGProxyCard = { forImage, draw };
})();
