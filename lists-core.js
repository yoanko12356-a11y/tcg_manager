/* Rules that tie the deck, the collection and the wanted list together (no DOM, no storage).
   Lists are { "カード名(型番)": count }. Different printings of the same card count as the same card. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.TCGListsCore = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const title = name => String(name || '').split(/[(（]/)[0].trim();
  const num = v => Math.max(0, Math.floor(Number(v) || 0));
  function total(list, name) {
    const t = title(name);
    return Object.keys(list || {}).reduce((n, key) => n + (title(key) === t ? num(list[key]) : 0), 0);
  }
  // 未所持カードモード: raises the wanted count so that owned + wanted covers the copies in the deck.
  // Returns how many were added. Never lowers a count the user set.
  function wantMissing(wanted, owned, name, inDeck) {
    const add = num(inDeck) - total(owned, name) - total(wanted, name);
    if (add <= 0) return 0;
    wanted[name] = Math.min(999, num(wanted[name]) + add);
    return add;
  }
  // The same for a whole deck. names: one card name per copy; the printing with most copies is the one wanted.
  function wantAllMissing(wanted, owned, names) {
    const cards = new Map(); let added = 0;
    for (const name of names) { const c = cards.get(title(name)) || new Map(); c.set(name, (c.get(name) || 0) + 1); cards.set(title(name), c); }
    for (const c of cards.values()) {
      const list = [...c].sort((a, b) => b[1] - a[1]);
      added += wantMissing(wanted, owned, list[0][0], list.reduce((n, e) => n + e[1], 0));
    }
    return added;
  }
  // n copies arrived: take them off the wanted list, the same printing first. Returns the changed names.
  function arrive(wanted, name, n) {
    const t = title(name), changed = [];
    let left = num(n);
    const keys = Object.keys(wanted || {}).filter(key => title(key) === t && num(wanted[key]) > 0)
      .sort((a, b) => (b === name) - (a === name));
    for (const key of keys) {
      if (!left) break;
      const used = Math.min(left, num(wanted[key]));
      left -= used;
      if (num(wanted[key]) > used) wanted[key] = num(wanted[key]) - used; else delete wanted[key];
      changed.push(key);
    }
    return changed;
  }
  // Compares the collection before and after a save and settles the wanted list for every increase.
  // Counted per card, so swapping one printing for another is not an arrival.
  function settle(wanted, before, after) {
    const changed = new Set(), seen = new Set();
    for (const name of Object.keys(after || {})) {
      if (num(after[name]) <= num((before || {})[name]) || seen.has(title(name))) continue;
      seen.add(title(name));
      const gained = total(after, name) - total(before, name);
      if (gained > 0) arrive(wanted, name, gained).forEach(key => changed.add(key));
    }
    return [...changed];
  }
  return { title, total, wantMissing, wantAllMissing, arrive, settle };
});
