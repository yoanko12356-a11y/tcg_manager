/* Card text from the official data writes the round mana marks as codes: [lwn05] = light/water/nature, cost 5
   (l 光, w 水, d 闇, f 火, n 自然, c 無色; the same letter twice = one civilization). Other marks are
   written as [OL], [轟速], {GS}, {STP} …; some use {..} instead of [..]. This turns them into small marks.
   TCGCardText.tokens(text) → [{ type: 'text', value } | { type: 'mana', colors, cost } | { type: 'mark', value }]
   TCGCardText.fill(element, text) – puts the text with the marks into an element (keeps line breaks via CSS). */
(function () {
  'use strict';
  const COLOR = { l: '#e9c53a', w: '#3d8fd6', d: '#4a4658', f: '#d9463a', n: '#3c9a4e', c: '#9aa3ae' };
  const NAME = { l: '光', w: '水', d: '闇', f: '火', n: '自然', c: '無色' };
  // [..] and {..} are both used. Marks: shown as small labels (the real card has an icon there).
  const RE = /[\[{]\s*([lwdfnc]{1,5})\s*(\d{1,2})\s*[\]}]|\[([^\]\n]{1,12})\]|\{([^}\n]{1,12})\}/g;
  const LABEL = { GS: 'G・ストライク', STP: 'S・トリガー・プラス', SG: 'シールド・ゴー', 'x+': 'EX+', xB: 'B', S: 'S', SF: 'SF', TT: 'TT', OL: 'OL' };

  function tokens(text) {
    const out = [], s = String(text || '');
    let last = 0, m;
    RE.lastIndex = 0;
    while ((m = RE.exec(s))) {
      if (m.index > last) out.push({ type: 'text', value: s.slice(last, m.index) });
      if (m[1]) {
        const letters = [...new Set(m[1].split(''))];
        out.push({ type: 'mana', colors: letters.map(l => COLOR[l]), names: letters.map(l => NAME[l]), cost: String(Number(m[2])) });
      } else {
        const raw = (m[3] || m[4]).trim();
        out.push({ type: 'mark', value: raw, label: LABEL[raw] && LABEL[raw].length <= 3 ? LABEL[raw] : raw, title: LABEL[raw] || raw });
      }
      last = RE.lastIndex;
    }
    if (last < s.length) out.push({ type: 'text', value: s.slice(last) });
    return out;
  }
  // CSS background for a mana mark: one colour, or the circle split into its colours.
  function manaBackground(colors) {
    if (colors.length === 1) return colors[0];
    const step = 100 / colors.length;
    return `conic-gradient(${colors.map((c, i) => `${c} ${i * step}% ${(i + 1) * step}%`).join(', ')})`;
  }
  function fill(el, text) {
    el.replaceChildren();
    for (const t of tokens(text)) {
      if (t.type === 'text') { el.append(document.createTextNode(t.value)); continue; }
      const span = document.createElement('span');
      if (t.type === 'mana') {
        span.className = 'mana-mark'; span.textContent = t.cost;
        span.style.background = manaBackground(t.colors);
        span.title = `${t.names.join('/')}のコスト${t.cost}`;
        span.setAttribute('aria-label', span.title);
      } else { span.className = 'text-mark'; span.textContent = t.label; span.title = t.title; }
      el.append(span);
    }
  }
  window.TCGCardText = { tokens, fill, COLOR };
})();
