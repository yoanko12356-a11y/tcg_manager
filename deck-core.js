/* Deck data is independent from DOM and visual placement. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.TCGDeckCore = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const STORAGE_KEY = 'tcg_decks_v1';
  function id() {
    return typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2);
  }
  // Scraping regenerates numeric IDs; official detail URLs remain stable across catalog updates.
  function cardKey(card) { return card.detail_url ? 'url:' + card.detail_url : card.id != null ? 'id:' + card.id : 'name:' + card.name; }
  function title(card) { return String(card.name || '').split(/[(（]/)[0].trim(); }
  function cost(card) {
    const values = (Array.isArray(card.cost) ? card.cost : [card.cost]).map(v => parseInt(v, 10)).filter(Number.isFinite);
    return values.length ? Math.min(...values) : Number.MAX_SAFE_INTEGER;
  }
  // Where a card goes: the 40-card deck, or one of the zones used in アドバンス.
  // Limits from the official rules (100.3 / 100.4): 超次元 up to 8, same name up to 4; 超GR exactly 12, same name up to 2.
  const ZONES = [
    { id: 'main', label: 'デッキ', same: 4 },
    { id: 'hyper', label: '超次元ゾーン', max: 8, same: 4 },
    { id: 'gr', label: '超GRゾーン', max: 12, exact: 12, same: 2 },
    { id: 'start', label: '最初からバトルゾーン' }
  ];
  function zoneOfTypes(types) {
    const t = (Array.isArray(types) ? types : [types]).map(v => String(v || '')).join(' ');
    if (!t.trim()) return null;
    if (/サイキック|ドラグハート|デュエルメイト/.test(t)) return 'hyper';
    if (/GRクリーチャー/.test(t)) return 'gr';
    if (/禁断の鼓動|最終禁断|零龍/.test(t)) return 'start';
    return 'main';
  }
  // Decks saved before zones existed have no zone in their snapshots; the card list fills it in.
  let typeLookup = null;
  function setTypeLookup(fn) { typeLookup = fn; }
  function zoneOf(deck, key) {
    const snap = (deck.cardSnapshots || {})[key];
    return (snap && snap.zone) || (typeLookup && zoneOfTypes(typeLookup(key))) || 'main';
  }
  function zoneCopies(deck, zone) { return deck.cards.filter(c => zoneOf(deck, c.cardKey) === zone); }
  // Zones in use, with their counts. The main deck is always listed.
  function zones(deck) {
    return ZONES.map(z => ({ ...z, count: zoneCopies(deck, z.id).length })).filter(z => z.id === 'main' || z.count);
  }
  // What the rules would not allow, as short messages (the deck can still be saved as a draft).
  function ruleIssues(deck) {
    const out = [];
    for (const z of zones(deck)) {
      if (z.max && z.count > z.max) out.push(`${z.label}が${z.count - z.max}枚超過`);
      if (z.exact && z.count < z.exact) out.push(`${z.label}はあと${z.exact - z.count}枚`);
      if (!z.same) continue;
      const names = new Map();
      zoneCopies(deck, z.id).forEach(copy => { const name = title(deck.cardSnapshots[copy.cardKey]); names.set(name, (names.get(name) || 0) + 1); });
      for (const [name, n] of names) if (n > z.same) out.push(`${z.id === 'main' ? '' : z.label + 'の'}「${name}」が${n}枚（${z.same}枚まで）`);
    }
    return out;
  }
  function snapshot(card) {
    const match = String(card.name || '').match(/[(（](.*?)[)）]\s*$/), zone = card.zone || zoneOfTypes(card.card_type);
    return { ...(zone && zone !== 'main' ? { zone } : {}), id: card.id ?? null, detail_url: card.detail_url || '', name: String(card.name || '不明なカード'), image_url: card.image_url || card.image || card.img || '',
      product_code: match ? match[1] : card.product_code || '', cost: card.cost ?? [] };
  }
  function create(name = '新しいデッキ') {
    return { schemaVersion: 1, id: id(), name, format: 'standard', coverCardKey: null, cards: [], cardSnapshots: {},
      layout: { order: [], positions: {} }, sort: 'cost-asc', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
  }
  function clone(deck) { return JSON.parse(JSON.stringify(deck)); }
  function count(deck, key) { return deck.cards.filter(c => c.cardKey === key).length; }
  function add(deck, card) {
    const key = cardKey(card), copy = { id: id(), cardKey: key };
    deck.cardSnapshots[key] = snapshot(card);
    deck.cards.push(copy);
    deck.layout.order.push(copy.id);
    return copy;
  }
  function remove(deck, copyId) {
    const copy = deck.cards.find(c => c.id === copyId);
    if (!copy) return;
    deck.cards = deck.cards.filter(c => c.id !== copyId);
    deck.layout.order = deck.layout.order.filter(v => v !== copyId);
    delete deck.layout.positions[copyId];
    if (!count(deck, copy.cardKey)) {
      delete deck.cardSnapshots[copy.cardKey];
      if (Array.isArray(deck.heroCardKeys)) deck.heroCardKeys = deck.heroCardKeys.filter(k => k !== copy.cardKey);
      if (deck.coverCardKey === copy.cardKey) deck.coverCardKey = null;
      if (deck.heroNotes) delete deck.heroNotes[copy.cardKey];
      syncCover(deck);
    }
  }
  function setQuantity(deck, card, quantity) {
    if (!Number.isInteger(quantity) || quantity < 0 || quantity > 999) throw new Error('枚数は0〜999の整数で指定してください。');
    const key = cardKey(card);
    while (count(deck, key) > quantity) remove(deck, deck.cards.findLast(c => c.cardKey === key).id);
    while (count(deck, key) < quantity) add(deck, card);
  }
  function orderedCopies(deck) {
    const order = new Map(deck.layout.order.map((v, i) => [v, i]));
    return deck.cards.slice().sort((a, b) => {
      if (deck.sort === 'manual') return (order.get(a.id) ?? Infinity) - (order.get(b.id) ?? Infinity);
      const ca = cost(deck.cardSnapshots[a.cardKey]), cb = cost(deck.cardSnapshots[b.cardKey]);
      const delta = ca === cb ? 0 : (ca - cb) * (deck.sort === 'cost-desc' ? -1 : 1);
      return delta || (order.get(a.id) ?? Infinity) - (order.get(b.id) ?? Infinity);
    });
  }
  // Heroes (主役) are optional and may be several. Older saves only have coverCardKey,
  // so heroCardKeys is derived from it until the deck is edited; coverCardKey always mirrors
  // the first hero so it keeps working as the representative image.
  function heroes(deck) {
    if (Array.isArray(deck.heroCardKeys)) return deck.heroCardKeys.slice();
    return deck.coverCardKey ? [deck.coverCardKey] : [];
  }
  function syncCover(deck) {
    if (Array.isArray(deck.heroCardKeys)) deck.coverCardKey = deck.heroCardKeys[0] ?? null;
  }
  function isHero(deck, key) { return heroes(deck).includes(key); }
  function toggleHero(deck, key) {
    if (!count(deck, key)) throw new Error('デッキに採用していないカードは主役に設定できません。');
    const list = heroes(deck);
    deck.heroCardKeys = list.includes(key) ? list.filter(k => k !== key) : [...list, key];
    syncCover(deck);
    return deck.heroCardKeys.includes(key);
  }
  // The shortlist (採用候補) was removed. Decks saved with one keep the data; it is just not shown.
  // What the deck is about (concept), and why each hero card is in it (heroNotes: cardKey → text).
  const CONCEPT_MAX = 2000, NOTE_MAX = 500;
  function concept(deck) { return typeof deck.concept === 'string' ? deck.concept : ''; }
  function setConcept(deck, text) { deck.concept = String(text || '').slice(0, CONCEPT_MAX); }
  function heroNote(deck, key) { return (deck.heroNotes && deck.heroNotes[key]) || ''; }
  function setHeroNote(deck, key, text) {
    const value = String(text || '').slice(0, NOTE_MAX);
    const notes = { ...(deck.heroNotes || {}) };
    if (value) notes[key] = value; else delete notes[key];
    deck.heroNotes = notes;
  }
  function status(deck) {
    const n = zoneCopies(deck, 'main').length;
    return { count: n, isForty: n === 40, excess: Math.max(0, n - 40), label: n === 40 ? '40枚' : n > 40 ? `${n - 40}枚超過・下書き` : `あと${40 - n}枚・下書き` };
  }
  function cover(deck) { return deck.cardSnapshots[deck.coverCardKey] || deck.cardSnapshots[deck.cards[0]?.cardKey] || null; }
  function validate(deck) {
    if (!deck || deck.schemaVersion !== 1 || typeof deck.id !== 'string' || typeof deck.name !== 'string' || !deck.name.trim() ||
      !Array.isArray(deck.cards) || deck.cards.length > 10000 || !deck.cardSnapshots || typeof deck.cardSnapshots !== 'object' ||
      !deck.layout || !Array.isArray(deck.layout.order) || !deck.layout.positions || typeof deck.layout.positions !== 'object' ||
      !['cost-asc', 'cost-desc', 'manual'].includes(deck.sort)) throw new Error('デッキの保存形式が不正、または未対応のバージョンです。');
    const ids = new Set();
    for (const copy of deck.cards) {
      if (!copy || typeof copy.id !== 'string' || ids.has(copy.id) || typeof copy.cardKey !== 'string' || !Object.hasOwn(deck.cardSnapshots, copy.cardKey)) throw new Error('カードの保存形式が不正です。');
      const card = deck.cardSnapshots[copy.cardKey];
      if (!card || typeof card.name !== 'string' || !card.name) throw new Error('カード情報が不正です。');
      ids.add(copy.id);
    }
    if (deck.coverCardKey != null && (typeof deck.coverCardKey !== 'string' || !deck.cards.some(c => c.cardKey === deck.coverCardKey))) throw new Error('主役カードの保存形式が不正です。');
    if (deck.heroCardKeys !== undefined) {
      const keys = deck.heroCardKeys;
      if (!Array.isArray(keys) || new Set(keys).size !== keys.length || keys.some(k => typeof k !== 'string' || !deck.cards.some(c => c.cardKey === k)) ||
        (deck.coverCardKey ?? null) !== (keys[0] ?? null)) throw new Error('主役カードの保存形式が不正です。');
    }
    if (deck.concept !== undefined && (typeof deck.concept !== 'string' || deck.concept.length > CONCEPT_MAX)) throw new Error('コンセプトの保存形式が不正です。');
    if (deck.heroNotes !== undefined && (!deck.heroNotes || typeof deck.heroNotes !== 'object' || Array.isArray(deck.heroNotes) ||
      Object.values(deck.heroNotes).some(v => typeof v !== 'string' || v.length > NOTE_MAX))) throw new Error('採用理由の保存形式が不正です。');
    if (deck.candidates !== undefined) {
      const list = deck.candidates;
      if (!Array.isArray(list) || list.length > 1000 || new Set(list.map(c => c?.cardKey)).size !== list.length ||
        list.some(c => !c || typeof c.cardKey !== 'string' || !c.snapshot || typeof c.snapshot.name !== 'string' || !c.snapshot.name)) throw new Error('採用候補の保存形式が不正です。');
    }
    if (deck.layout.order.length !== ids.size || new Set(deck.layout.order).size !== ids.size || deck.layout.order.some(v => !ids.has(v))) throw new Error('カード表示順の保存形式が不正です。');
    return deck;
  }
  function read(storage) {
    const raw = storage.getItem(STORAGE_KEY);
    if (raw == null) return [];
    const data = JSON.parse(raw);
    if (!data || data.schemaVersion !== 1 || !Array.isArray(data.decks)) throw new Error('デッキ一覧の保存形式を読み込めません。');
    data.decks.forEach(validate);
    if (new Set(data.decks.map(d => d.id)).size !== data.decks.length) throw new Error('デッキIDが重複しています。');
    return data.decks;
  }
  function write(storage, decks) {
    decks.forEach(validate);
    storage.setItem(STORAGE_KEY, JSON.stringify({ schemaVersion: 1, decks }));
  }
  // ---------- live co-editing ----------
  // Copies of each card, by card key.
  function counts(deck) { const m = new Map(); for (const c of deck.cards || []) m.set(c.cardKey, (m.get(c.cardKey) || 0) + 1); return m; }
  const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
  // Three-way merge of a shared deck: `base` is what both sides started from, `mine` has my edits,
  // `theirs` is the newer saved version. Card counts add up both sides' changes (+2 and -1 → +1);
  // for the name, sort and heroes my change wins only if I changed it. Never throws away a change.
  function merge(base, mine, theirs) {
    const out = clone(theirs);
    out.cards = out.cards || []; out.cardSnapshots = out.cardSnapshots || {};
    out.layout = out.layout || { order: [], positions: {} };
    const b = counts(base), m = counts(mine), t = counts(theirs);
    for (const key of new Set([...b.keys(), ...m.keys(), ...t.keys()])) {
      const want = Math.max(0, (t.get(key) || 0) + (m.get(key) || 0) - (b.get(key) || 0));
      let have = t.get(key) || 0;
      while (have > want) { remove(out, out.cards.findLast(c => c.cardKey === key).id); have--; }
      if (have < want) {
        const used = new Set(out.cards.map(c => c.id));
        const spare = (mine.cards || []).filter(c => c.cardKey === key && !used.has(c.id));
        out.cardSnapshots[key] = (mine.cardSnapshots || {})[key] || (theirs.cardSnapshots || {})[key];
        while (have < want) { const copyId = spare.length ? spare.shift().id : id(); out.cards.push({ id: copyId, cardKey: key }); out.layout.order.push(copyId); have++; }
      }
    }
    const pick = field => (same(mine[field], base[field]) ? theirs[field] : mine[field]);
    for (const field of ['name', 'sort', 'format', 'concept']) if (pick(field) !== undefined) out[field] = pick(field);
    const present = k => out.cards.some(c => c.cardKey === k);
    const heroList = same(heroes(mine), heroes(base)) ? heroes(theirs) : heroes(mine);
    if (Array.isArray(out.heroCardKeys) || Array.isArray(mine.heroCardKeys) || heroList.length) {
      out.heroCardKeys = [...new Set(heroList)].filter(present); syncCover(out);
    } else out.coverCardKey = null;
    const notes = {};
    for (const key of new Set([...Object.keys(theirs.heroNotes || {}), ...Object.keys(mine.heroNotes || {})])) {
      const value = heroNote(mine, key) === heroNote(base, key) ? heroNote(theirs, key) : heroNote(mine, key);
      if (value && present(key)) notes[key] = value;
    }
    if (theirs.heroNotes || mine.heroNotes) out.heroNotes = notes;
    return out;
  }
  // What changed between two versions, for the "who did what" history: card count changes and a rename.
  function changes(before, after) {
    const b = counts(before), a = counts(after), cards = [];
    for (const key of new Set([...b.keys(), ...a.keys()])) {
      const d = (a.get(key) || 0) - (b.get(key) || 0);
      if (d) cards.push({ key, name: title((after.cardSnapshots || {})[key] || (before.cardSnapshots || {})[key] || { name: '不明なカード' }), d });
    }
    const out = { cards };
    if ((before.name || '') !== (after.name || '')) out.renamed = after.name || '';
    return out;
  }
  function describeChange(change) {
    const parts = [];
    if (change && change.renamed) parts.push(`デッキ名を「${change.renamed}」に変更`);
    for (const c of (change && change.cards) || []) parts.push(`${c.name}を${Math.abs(c.d)}枚${c.d > 0 ? '追加' : '削除'}`);
    return parts.join('、');
  }

  return { STORAGE_KEY, id, cardKey, title, cost, snapshot, create, clone, count, add, remove, setQuantity, orderedCopies, heroes, isHero, toggleHero, ZONES, zoneOfTypes, setTypeLookup, zoneOf, zoneCopies, zones, ruleIssues, CONCEPT_MAX, NOTE_MAX, concept, setConcept, heroNote, setHeroNote, status, cover, validate, read, write, merge, changes, describeChange };
});
