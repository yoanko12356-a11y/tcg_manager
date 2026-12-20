/* Printings (バージョン) of the same card: which came first, and which are ordinary ones.
   Used for 「同名カードをまとめる」 (shows the oldest ordinary printing) and for the version list in the deck maker. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.TCGVersions = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const title = card => String(card.name || '').split(/[(（]/)[0].trim();
  function code(card) { const m = String(card.name || '').match(/[(（]([^()（）]*)[)）]\s*$/); return m ? m[1] : ''; }
  // Handed out apart from packs and decks: used only when a card has no printing in those.
  const PROMO = /^(DMPROMO|DMCOROCORO|DMSPDECK|DMGUM|DMART|DMSI$)/;
  // Ordinary numbers: 12/110, S3/S10, VV1/VV1, DM1/DM1 … Not ordinary: ㊙ and 秘, letters after the number (12m, 3A, 1超),
  // and the extra-art runs (SP, SPR, TF, TR, BE, 超 …).
  const PLAIN = /^(S|s|ss|V|VV|L|FL|FFL|M|MD|MZ|MH|KM|DG|DM|OR|[竜天騎侍激邪敵])?\d+a?$/; // 17a is how double-sided cards of DM39 are numbered
  function isPlain(card) {
    const [set, number = ''] = code(card).split(' '), n = number.split('/')[0];
    return PLAIN.test(n) || (/^DMBD1[12]$/.test(set) && /^[A-L]\d+$/.test(n));
  }
  // The card list is in release order, except that promos, the early decks (DMC, DMD) and a few DMX, DMSD and DMBD sets
  // come before DM1. Those get the place they belong to: next to the numbered set before them, or a fitting DMR/DMRP set.
  const FIXED = { DMSD01: 10773, DMSD02: 10773, DMSD03: 10773, DMBD01: 11188, DMBD02: 11188, DMBD03: 11300, DMBD04: 11300 };
  let order = new Map(), source = null;
  function build(cards) {
    source = cards; order = new Map();
    const first = new Map(), main = cards.find(c => code(c).startsWith('DM1 '));
    if (!main) return;
    for (const c of cards) { const s = code(c).split(' ')[0]; if (s && !first.has(s)) first.set(s, Number(c.id)); }
    const start = Number(main.id), idOf = s => first.get(s);
    // DMR01 (2011) … DMX24 (2016) is the time of DMD01 … DMD35
    const dmd = [idOf('DMR01'), idOf('DMX24')];
    for (const [set, id] of first) {
      if (id >= start || PROMO.test(set)) continue;
      const m = set.match(/^(DMC|DMX|DMD|DMSD|DMBD)(\d+)$/); if (!m) continue;
      const n = Number(m[2]);
      if (m[1] === 'DMD') { if (dmd[0] && dmd[1]) order.set(set, dmd[0] + (n - 1) / 34 * (dmd[1] - dmd[0])); continue; }
      if (FIXED[set]) { order.set(set, FIXED[set]); continue; }
      let best = null; // the set of the same series with the next lower number
      for (const [other, at] of first) { const o = other.match(/^(DMC|DMX)(\d+)$/); if (o && o[1] === m[1] && at >= start && Number(o[2]) < n && (!best || Number(o[2]) > best.n)) best = { n: Number(o[2]), at }; }
      if (best) order.set(set, best.at + 1 + n / 100);
    }
  }
  function when(card) { return order.get(code(card).split(' ')[0]) ?? Number(card.id || 0); }
  // Lower comes first: ordinary printings from packs and decks, then promos, then special ones; the oldest first in each.
  function rank(card) { return isPlain(card) && !PROMO.test(code(card)) ? 0 : PROMO.test(code(card)) && !/㊙|秘/.test(code(card)) ? 1 : 2; }
  const prepare = all => { if (all && all !== source) build(all); };
  const compare = (a, b) => rank(a) - rank(b) || when(a) - when(b) || Number(a.id || 0) - Number(b.id || 0);
  // One card per name out of `cards`: its oldest ordinary printing. `all` is the whole card list.
  function unique(cards, all) {
    prepare(all);
    const best = new Map();
    for (const card of cards) {
      const name = title(card); if (!name) continue;
      const now = best.get(name); if (!now || compare(card, now) < 0) best.set(name, card);
    }
    const keep = new Set(best.values());
    return cards.filter(card => keep.has(card));
  }
  // Every printing of this card, in the order above.
  function of(card, all) { prepare(all); const name = title(card); return all.filter(c => title(c) === name).sort(compare); }
  const setOf = card => code(card).split(' ')[0];
  // Ordinary numbers are one kind; ㊙, 超, TF, SP … are a kind each.
  const kindOf = card => (isPlain(card) ? '' : (code(card).split(' ')[1] || '').split('/')[0].replace(/\d+/g, '#'));
  // For each of `cards`, its printing from the set `model` is in: the same kind (㊙ with ㊙ …) if there is one, else an
  // ordinary one, else any. Cards that set does not have, and those that fit already, are left out. → [[card, printing]]
  function matchSet(cards, model, all) {
    prepare(all);
    const set = setOf(model), kind = kindOf(model), names = new Map(cards.map(c => [title(c), []])), out = [];
    if (!set) return out;
    for (const c of all) if (setOf(c) === set && names.has(title(c))) names.get(title(c)).push(c);
    const fit = c => (setOf(c) !== set ? 3 : kindOf(c) === kind ? 0 : isPlain(c) ? 1 : 2);
    for (const card of cards) {
      const best = names.get(title(card)).sort((a, b) => fit(a) - fit(b) || compare(a, b))[0];
      if (best && fit(best) < fit(card)) out.push([card, best]);
    }
    return out;
  }
  return { unique, of, matchSet, setOf, code, isPlain };
});
