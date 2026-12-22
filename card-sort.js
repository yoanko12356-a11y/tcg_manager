/* Sorting card lists (same orders as the deck editor's search): newest / oldest, cost, power.
   A card with several faces sorts by its highest value going down and its lowest going up; cards without
   a value come last either way. Ties: newest first.
   TCGCardSort.sort(cards, order) · TCGCardSort.select(order, onChange) → <select> */
(function () {
  'use strict';
  const ORDERS = [['release-new', '発売日(新)'], ['release-old', '発売日(古)'], ['cost-asc', 'コスト 低→高'], ['cost-desc', 'コスト 高→低'], ['power-asc', 'パワー 低→高'], ['power-desc', 'パワー 高→低']];
  const byId = (a, b) => Number(b.id || 0) - Number(a.id || 0);
  const faceValues = (card, field) => {
    const faces = card._faces || (typeof buildCardFaces === 'function' ? buildCardFaces(card) : [card]);
    return faces.map(f => parseInt(f[field], 10)).filter(n => !Number.isNaN(n));
  };
  function sort(cards, order) {
    const list = cards.slice().sort(byId);
    if (order === 'release-old') return list.reverse();
    const m = /^(cost|power)-(asc|desc)$/.exec(order || '');
    if (!m) return list;
    const down = m[2] === 'desc';
    return list.map(card => { const v = faceValues(card, m[1]); return { card, v: v.length ? Math[down ? 'max' : 'min'](...v) : null }; })
      .sort((a, b) => (a.v === null) - (b.v === null) || (down ? b.v - a.v : a.v - b.v) || byId(a.card, b.card)).map(x => x.card);
  }
  function select(order, onChange) {
    const s = document.createElement('select'); s.className = 'card-sort-select'; s.setAttribute('aria-label', '並べ替え');
    ORDERS.forEach(([v, t]) => { const o = document.createElement('option'); o.value = v; o.textContent = t; s.append(o); });
    s.value = ORDERS.some(o => o[0] === order) ? order : 'release-new';
    s.addEventListener('change', () => onChange(s.value));
    return s;
  }
  window.TCGCardSort = { sort, select, ORDERS };
})();
