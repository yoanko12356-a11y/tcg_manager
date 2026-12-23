/* A stand-in card drawn from the card data (name, cost, civilization, type, text, race, power) with no
   illustration. Shown while the official picture loads and when it could not be loaded.
   Drawn here as SVG (no official artwork or frames are used).
   TCGProxyCard.forImage(src) → data: URL (or '' if the card is not known yet) */
(function () {
  'use strict';
  const W = 650, H = 908;
  const CIV = { 光: '#e9c53a', 水: '#3d8fd6', 闇: '#4a4658', 火: '#d9463a', 自然: '#3c9a4e', ゼロ: '#9aa3ae' };
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const width = s => [...String(s)].reduce((w, ch) => w + (/[\uFE0E\uFE0F]/.test(ch) ? 0 : /[\u0000-\u00ff\uff61-\uff9f]/.test(ch) ? 0.62 : 1), 0);
  const title = name => String(name || '').replace(/[(（][^()（）]*[)）]\s*$/, '').trim();

  // Text as units: one per character, plus one per mana mark ([lwn05]) or other mark ({GS}) (card-text.js).
  function units(text) {
    const toks = window.TCGCardText ? window.TCGCardText.tokens(text) : [{ type: 'text', value: String(text || '') }];
    const out = [];
    for (const t of toks) {
      if (t.type === 'text') for (const ch of t.value) out.push({ ch, w: ch === '\n' ? 0 : width(ch) });
      else if (t.type === 'mana') out.push({ mana: t, w: 1.3 });
      else out.push({ mark: t, w: width(t.label) * 0.8 + 0.7 });
    }
    return out;
  }
  // Breaks the units into lines no wider than `max` (in full-width characters); at most `rows` lines.
  function wrapUnits(list, max, rows) {
    const out = []; let line = [], w = 0;
    const push = () => { out.push(line); line = []; w = 0; };
    for (const u of list) {
      if (u.ch === '\n') { push(); continue; }
      const prev = line.length ? line[line.length - 1].ch || '' : '';
      const hang = w + u.w <= max + 1 && u.ch && (/[、。，．）」』】！？ー…]/.test(u.ch) || (/[0-9]/.test(u.ch) && /[0-9+]/.test(prev)));
      if (w + u.w > max && line.length && !hang) push();
      line.push(u); w += u.w;
    }
    push();
    if (out.length > rows) { out.length = rows; out[rows - 1].push({ ch: '…', w: 1 }); }
    return out;
  }
  function drawLine(line, x, y, size) {
    let out = '', run = '', runW = 0, at = x;
    const flush = () => {
      if (!run) return;
      out += `<text x="${at.toFixed(1)}" y="${y.toFixed(1)}" font-family="sans-serif" font-size="${size}" fill="#111827" textLength="${(runW * size).toFixed(1)}" lengthAdjust="spacingAndGlyphs">${esc(run)}</text>`;
      at += runW * size; run = ''; runW = 0;
    };
    for (const u of line) {
      if (u.ch !== undefined) { if (!/[\uFE0E\uFE0F]/.test(u.ch) || run) { run += u.ch; runW += u.w; } continue; }
      flush();
      const cy = y - size * 0.4, uw = u.w * size;
      if (u.mana) {
        const r = size * 0.56, cx = at + uw / 2, cs = u.mana.colors;
        out += cs.length === 1 ? `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${cs[0]}"/>` : cs.map((c, i) => {
          const a0 = -Math.PI / 2 + (i / cs.length) * 2 * Math.PI, a1 = -Math.PI / 2 + ((i + 1) / cs.length) * 2 * Math.PI;
          const p = a => `${(cx + r * Math.cos(a)).toFixed(1)} ${(cy + r * Math.sin(a)).toFixed(1)}`;
          return `<path d="M${cx.toFixed(1)} ${cy.toFixed(1)}L${p(a0)}A${r} ${r} 0 ${a1 - a0 > Math.PI ? 1 : 0} 1 ${p(a1)}Z" fill="${c}"/>`;
        }).join('');
        out += `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="#fff" stroke-width="${size * 0.08}"/>`
          + `<text x="${cx}" y="${cy + size * 0.27}" text-anchor="middle" font-family="sans-serif" font-weight="800" font-size="${size * 0.75}" fill="#fff" stroke="#111827" stroke-width="${size * 0.07}" paint-order="stroke">${esc(u.mana.cost)}</text>`;
      } else {
        out += `<rect x="${at + size * 0.1}" y="${cy - size * 0.5}" width="${uw - size * 0.2}" height="${size}" rx="${size * 0.18}" fill="#1f2937"/>`
          + `<text x="${at + uw / 2}" y="${cy + size * 0.28}" text-anchor="middle" font-family="sans-serif" font-weight="700" font-size="${size * 0.72}" fill="#fff" textLength="${Math.max(1, uw - size * 0.5).toFixed(1)}" lengthAdjust="spacingAndGlyphs">${esc(u.mark.label)}</text>`;
      }
      at += uw;
    }
    flush();
    return out;
  }
  // The whole text in the box: the biggest font size (25 down to 9) at which every line fits.
  function fitText(text, x, top, boxW, boxH) {
    const list = units(text);
    let size = 25, lines = [];
    for (; size >= 9; size -= 1) {
      lines = wrapUnits(list, boxW / size - 1, Infinity); // −1: room for a 、。 hanging at the end
      if (lines.length * size * 1.28 <= boxH - size * 0.6) break;
    }
    if (size < 9) { size = 9; lines = wrapUnits(list, boxW / size - 1, Math.floor((boxH - 6) / (size * 1.28))); }
    const lh = size * 1.28;
    return lines.map((l, i) => drawLine(l, x, top + size * 1.05 + 4 + i * lh, size)).join('');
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
  const T = (x, y, size, text, o = {}) => `<text x="${x}" y="${y}" font-family="sans-serif" font-size="${size}"${o.bold ? ` font-weight="${o.bold}"` : ''}${o.anchor ? ` text-anchor="${o.anchor}"` : ''} fill="${o.fill || '#111827'}">${esc(text)}</text>`;
  const civColors = f => (f.civilizations && f.civilizations.length ? f.civilizations : ['ゼロ']).map(c => CIV[c] || CIV.ゼロ);
  const joined = v => (Array.isArray(v) ? v.join('/') : (v || ''));
  // The cost in a circle split into the colours of its civilizations.
  function costCircle(cx, cy, r, cost, colors) {
    let fill;
    if (colors.length === 1) fill = `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${colors[0]}"/>`;
    else fill = colors.map((c, i) => {
      const a0 = -Math.PI / 2 + (i / colors.length) * 2 * Math.PI, a1 = -Math.PI / 2 + ((i + 1) / colors.length) * 2 * Math.PI;
      const p = a => `${(cx + r * Math.cos(a)).toFixed(1)} ${(cy + r * Math.sin(a)).toFixed(1)}`;
      return `<path d="M${cx} ${cy}L${p(a0)}A${r} ${r} 0 ${a1 - a0 > Math.PI ? 1 : 0} 1 ${p(a1)}Z" fill="${c}"/>`;
    }).join('');
    const size = String(cost || '').length > 1 ? r * 0.85 : r * 1.08;
    return fill + `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="#fff" stroke-width="${r * 0.15}"/>`
      + `<text x="${cx}" y="${cy + size * 0.36}" text-anchor="middle" font-family="sans-serif" font-weight="800" font-size="${size}" fill="#fff" stroke="#111827" stroke-width="${size * 0.06}" paint-order="stroke">${esc(cost)}</text>`;
  }
  function frame(w, h, colors) {
    const stops = (colors.length === 1 ? [colors[0], colors[0]] : colors).map((c, i, a) => `<stop offset="${i / (a.length - 1)}" stop-color="${c}"/>`).join('');
    return `<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="0">${stops}</linearGradient></defs>`
      + `<rect width="${w}" height="${h}" rx="30" fill="#1b1b22"/><rect x="14" y="14" width="${w - 28}" height="${h - 28}" rx="22" fill="url(#g)"/>`;
  }
  // One face drawn in the box x, y, w, h: name bar with the cost circle (left, or right with costRight),
  // picture area, type badge, text. power: drawn in a bar at the bottom of the box.
  function half(f, name, x, y, w, h, o = {}) {
    const colors = civColors(f), r = Math.min(46, h * 0.09);
    const nameH = r * 1.35, nameY = y + 14, artTop = nameY + nameH + 10;
    const len = String(f.text || '').length, share = Math.min(o.maxShare || 0.62, Math.max(o.textShare || 0.36, (o.textShare || 0.36) + (len - 80) / 500)); // long text: smaller picture area
    const textH = Math.max(90, h * share), bottomH = o.power ? 64 : 0;
    const textTop = y + h - bottomH - (bottomH ? 12 : 0) - textH;
    const typeY = textTop - 46;
    const nameRoom = w - r * 2 - 70, nameSize = Math.max(18, Math.min(44, nameH * 0.72, Math.floor(nameRoom / Math.max(1, width(name)))));
    const cx = o.costRight ? x + w - r - 6 : x + r + 6, nameX = o.costRight ? x + 22 : x + r * 2 + 26;
    const type = joined(f.card_type), race = joined(f.race);
    let out = `<rect x="${x + 20}" y="${artTop}" width="${w - 40}" height="${Math.max(0, typeY - artTop - 8)}" rx="10" fill="#fff" fill-opacity=".22"/>`
      + `<rect x="${x + 20}" y="${nameY}" width="${w - 40}" height="${nameH}" rx="${nameH / 2}" fill="#fff" fill-opacity=".94"/>`
      + T(nameX, nameY + nameH / 2 + nameSize * 0.36, nameSize, name, { bold: 700 })
      + costCircle(cx, nameY + nameH / 2, r, f.cost, colors);
    // race: a thin strip just under the name, right-aligned (as on the real cards)
    if (race) {
      const rs = Math.max(9, Math.min(22, (w - 90) / Math.max(1, width(race)))), rw = Math.min(w - 40, width(race) * rs + 28);
      out += `<rect x="${x + w - 20 - rw}" y="${artTop - 2}" width="${rw}" height="${rs + 12}" rx="4" fill="#111827" fill-opacity=".78"/>`
        + T(x + w - 34, artTop + rs + 1, rs, race, { anchor: 'end', fill: '#fff' });
    }
    if (type) out += `<rect x="${x + 20}" y="${typeY}" width="${Math.min(w - 40, 30 + width(type) * 25)}" height="38" rx="19" fill="#111827" fill-opacity=".85"/>` + T(x + 36, typeY + 27, 23, type, { bold: 700, fill: '#fff' });
    out += `<rect x="${x + 20}" y="${textTop}" width="${w - 40}" height="${textH}" rx="10" fill="#fff" fill-opacity=".95"/>`
      + fitText(f.text || '', x + 36, textTop, w - 72, textH);
    if (bottomH) {
      const by = y + h - bottomH - 6;
      out += `<rect x="${x + 20}" y="${by}" width="${w - 40}" height="${bottomH}" rx="${bottomH / 2}" fill="#111827" fill-opacity=".88"/>`
        + (o.power ? T(x + 44, by + 44, 42, o.power, { bold: 800, fill: '#fff' }) : '');
    }
    return out;
  }
  const faceNames = (card, faces) => {
    const parts = title(card.name).split(/\s*\/\s*/);
    return faces.map((f, i) => f.name || parts[i] || parts[0]);
  };
  const svgUrl = (w, h, body) => 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}">${body}</svg>`);

  function draw(card, faceIndex) {
    const key = card.id + ':' + faceIndex;
    if (cache.has(key)) return cache.get(key);
    const faces = (typeof buildCardFaces === 'function' ? buildCardFaces(card) : [card]).map(f => ({ ...f }));
    // Some entries list the civilizations of the first face only; then every face has those
    // (a face with its own colours is listed separately in the data).
    const firstCivs = (faces.find(f => f.civilizations && f.civilizations.length) || {}).civilizations || [];
    faces.forEach(f => { if (!f.civilizations || !f.civilizations.length) f.civilizations = firstCivs; });
    const names = faceNames(card, faces);
    const allColors = [...new Set(faces.flatMap(civColors))];
    const isField = faces.some(f => /フィールド/.test(joined(f.card_type)));
    const twin = faces.length === 2 && /呪文/.test(joined(faces[1].card_type)) && !/ドラグハート|サイキック|禁断/.test(joined(faces[0].card_type));
    let url;
    if (isField) {
      // Fields are landscape; a two-sided one shows its other side upside down in the lower half.
      const W2 = 908, H2 = 650;
      if (faces.length > 1 && faceIndex === 0) {
        url = svgUrl(W2, H2, frame(W2, H2, allColors)
          + half(faces[0], names[0], 14, 14, W2 - 28, H2 / 2 - 14, { textShare: 0.42 })
          + `<g transform="rotate(180 ${W2 / 2} ${H2 * 0.75})">${half(faces[1], names[1], 14, H2 / 2, W2 - 28, H2 / 2 - 14, { textShare: 0.42 })}</g>`
          + `<line x1="34" y1="${H2 / 2}" x2="${W2 - 34}" y2="${H2 / 2}" stroke="#111827" stroke-width="4" stroke-opacity=".5"/>`);
      } else {
        const f = faces[Math.min(faceIndex, faces.length - 1)];
        url = svgUrl(W2, H2, frame(W2, H2, civColors(f)) + half(f, names[Math.min(faceIndex, faces.length - 1)], 14, 14, W2 - 28, H2 - 28, { textShare: 0.36 }));
      }
    } else if (twin && faceIndex === 0) {
      // ツインパクト: creature on top, spell below (its cost on the right), power at the bottom.
      url = svgUrl(W, H, frame(W, H, allColors)
        + half(faces[0], names[0], 14, 14, W - 28, 452, { textShare: 0.3, maxShare: 0.55 })
        + half(faces[1], names[1], 14, 474, W - 28, H - 488, { costRight: true, textShare: 0.32, maxShare: 0.5, power: faces[0].power || '' })
      );
    } else {
      const i = Math.min(faceIndex, faces.length - 1), f = faces[i];
      url = svgUrl(W, H, frame(W, H, civColors(f)) + half(f, names[i], 14, 14, W - 28, H - 28, { textShare: 0.36, power: f.power || '' }));
    }
    cache.set(key, url);
    return url;
  }

  function forImage(src) {
    const hit = lookup(window.TCGImageMirror ? window.TCGImageMirror.official(src) : src);
    return hit ? draw(hit.card, hit.face) : '';
  }

  window.TCGProxyCard = { forImage, draw };
})();
