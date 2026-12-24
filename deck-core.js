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
    { id: 'start', label: '最初からバトルゾーン', same: 1 } // 最終禁断 (ドルマゲドンX) and 零龍: apart from the 40
  ];
  function zoneOfTypes(types) {
    const t = (Array.isArray(types) ? types : [types]).map(v => String(v || '')).join(' ');
    if (!t.trim()) return null;
    if (/サイキック|ドラグハート|デュエルメイト/.test(t)) return 'hyper';
    if (/GRクリーチャー/.test(t)) return 'gr';
    if (/最終禁断|零龍/.test(t)) return 'start';
    return 'main'; // 禁断の鼓動 (ドキンダムX) too: it is one of the 40
  }
  // Decks saved before zones existed have no zone in their snapshots; the card list fills it in.
  let typeLookup = null;
  function setTypeLookup(fn) { typeLookup = fn; }
  function zoneOf(deck, key) {
    const snap = (deck.cardSnapshots || {})[key], known = typeLookup && zoneOfTypes(typeLookup(key));
    if (known) return known;
    // Snapshots once put 禁断の鼓動 apart from the 40; those cards are all called 「禁断 ～…～」.
    if (snap && snap.zone === 'start' && /^禁断\s*[～〜~]/.test(String(snap.name))) return 'main';
    return (snap && snap.zone) || 'main';
  }
  // Copies of a name that its own text allows, when that differs from the zone's limit: 「４枚より多くデッキに入れることができる」
  // → any number, 「１枚だけ入れることができる」 → 1. A card that has to start in the battle zone with 封印 can only be one (rule 100.5).
  function ownLimit(text) {
    const t = (Array.isArray(text) ? text : [text]).join('\n');
    if (/(このカード|《[^》]+》)は、?[2-4２-４]枚(より多く|以上)[^。\n]*入れることができる/.test(t)) return Infinity;
    if (/このカードは[^。\n]*[1１]枚だけ入れることができる/.test(t) || /ゲーム開始時、封印を[^。\n]*付けてバトルゾーンに置く/.test(t)) return 1;
    return null;
  }
  // name → own limit, from the card list (any printing of the name counts).
  let limits = new Map();
  function setLimits(cards) {
    limits = new Map();
    for (const card of cards || []) { const n = ownLimit(card.text); if (n !== null) limits.set(title(card), n); }
  }
  function nameLimit(name, zone) { return limits.get(name) ?? (ZONES.find(z => z.id === zone) || ZONES[0]).same; }
  function nameCount(deck, name, zone) { return zoneCopies(deck, zone).filter(c => title(deck.cardSnapshots[c.cardKey]) === name).length; }
  // Why `extra` more copies of the card may not go in, or ''. All printings of a name count together.
  function addProblem(deck, card, extra = 1) {
    const name = title(card), key = cardKey(card), zone = zoneOf({ cardSnapshots: { [key]: snapshot(card) } }, key);
    const max = nameLimit(name, zone);
    return nameCount(deck, name, zone) + extra > max ? `「${name}」は${max}枚までです。` : '';
  }
  // Cards in the main deck: 40, and 5 more for each 13番目の計画 in the 超次元ゾーン (always exactly that many).
  function deckSize(deck) { return 40 + 5 * nameCount(deck, '13番目の計画', 'hyper'); }
  // Why the deck may not be saved, or ''.
  function saveProblem(deck) {
    const s = status(deck);
    return s.excess ? `デッキが${s.count}枚で、${s.max}枚を超えています。${s.excess}枚減らすと保存できます。` : '';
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
      for (const [name, n] of names) { const max = nameLimit(name, z.id); if (n > max) out.push(`${z.id === 'main' ? '' : z.label + 'の'}「${name}」が${n}枚（${max}枚まで）`); }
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
    deck.cardSnapshots[key] = withFace(snapshot(card), faceOf(deck, key));
    deck.cards.push(copy);
    deck.layout.order.push(copy.id);
    return copy;
  }
  // The side a double-sided card is shown with in this deck (ドギラゴンX rather than its front). It is kept in the
  // snapshot, whose image_url becomes that side, so lists, covers and shared decks show it too. null = the front.
  function faceOf(deck, key) {
    const s = (deck.cardSnapshots || {})[key];
    return s && s.face ? { index: s.face, image: s.image_url, name: s.face_name || '' } : null;
  }
  function withFace(snap, face) { return face ? { ...snap, face: face.index, face_name: face.name || '', image_url: face.image } : snap; }
  function setFace(deck, card, face) {
    const key = cardKey(card);
    if (count(deck, key)) deck.cardSnapshots[key] = withFace(snapshot(card), face);
  }
  // Another printing of the same card: every copy of fromKey becomes `card`, in the same place.
  // Hero, its note and the side shown go along (faceOn: the same side of the new printing, or null).
  function switchVersion(deck, fromKey, card, faceOn) {
    const key = cardKey(card);
    if (key === fromKey || !count(deck, fromKey)) return;
    if (title(deck.cardSnapshots[fromKey]) !== title(card)) throw new Error('別のカードには切り替えられません。');
    const had = count(deck, key), list = heroes(deck);
    if (!had) deck.cardSnapshots[key] = withFace(snapshot(card), faceOn);
    deck.cards.forEach(c => { if (c.cardKey === fromKey) c.cardKey = key; });
    delete deck.cardSnapshots[fromKey];
    if (list.includes(fromKey)) { deck.heroCardKeys = [...new Set(list.map(k => (k === fromKey ? key : k)))]; syncCover(deck); }
    if (deck.heroNotes && deck.heroNotes[fromKey]) {
      const notes = { ...deck.heroNotes }; if (!notes[key]) notes[key] = notes[fromKey]; delete notes[fromKey]; deck.heroNotes = notes;
    }
  }
  // Name to show for a card of the deck: the side's own name, or the card's.
  function shownTitle(snap) { return (snap && snap.face && snap.face_name) || title(snap || {}); }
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
  // Copies of the same card (same name, any printing) always sit together. Within a cost the cards
  // keep the order they were added in (or were dragged to), and 自由 (manual) uses that order alone.
  function orderedCopies(deck) {
    const order = new Map(deck.layout.order.map((v, i) => [v, i])), LAST = 1e9;
    const rank = c => order.get(c.id) ?? LAST, name = c => title(deck.cardSnapshots[c.cardKey] || {}) || c.cardKey;
    const first = new Map();
    for (const c of deck.cards) { const n = name(c), r = rank(c); if (!first.has(n) || r < first.get(n)) first.set(n, r); }
    return deck.cards.slice().sort((a, b) => {
      const group = first.get(name(a)) - first.get(name(b)) || (name(a) < name(b) ? -1 : name(a) > name(b) ? 1 : 0);
      if (deck.sort === 'manual') return group || rank(a) - rank(b);
      const ca = cost(deck.cardSnapshots[a.cardKey]), cb = cost(deck.cardSnapshots[b.cardKey]);
      const delta = ca === cb ? 0 : (ca - cb) * (deck.sort === 'cost-desc' ? -1 : 1);
      return delta || group || rank(a) - rank(b);
    });
  }
  // Drag to reorder: the card (all its copies) moves before or after another card, and the deck
  // switches to 自由 so the order stays as placed. The order starts from what is shown now.
  function moveCard(deck, key, targetKey, after = false) {
    const snap = k => deck.cardSnapshots[k] || {}, name = k => title(snap(k)) || k;
    const from = name(key), to = name(targetKey);
    const ids = orderedCopies(deck), byId = new Map(deck.cards.map(c => [c.id, c]));
    if (from === to || !ids.some(c => name(c.cardKey) === to)) return false;
    const zoneA = zoneOf(deck, key), zoneB = zoneOf(deck, targetKey);
    if (zoneA !== zoneB) return false;
    const moving = ids.filter(c => name(c.cardKey) === from), rest = ids.filter(c => name(c.cardKey) !== from);
    const hits = rest.map((c, i) => (name(c.cardKey) === to ? i : -1)).filter(i => i >= 0);
    const at = after ? hits[hits.length - 1] + 1 : hits[0];
    rest.splice(at, 0, ...moving);
    deck.layout.order = rest.map(c => c.id).filter(id => byId.has(id));
    deck.sort = 'manual';
    return true;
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
    const n = zoneCopies(deck, 'main').length, max = deckSize(deck);
    return { count: n, max, isFull: n === max, excess: Math.max(0, n - max), label: n === max ? `${max}枚` : n > max ? `${n - max}枚超過・保存できません` : `あと${max - n}枚・下書き` };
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
    // The side shown: my change wins only if I changed it.
    for (const key of Object.keys(out.cardSnapshots)) {
      const mySnap = (mine.cardSnapshots || {})[key], my = faceOf(mine, key);
      if (mySnap && (base.cardSnapshots || {})[key] && !same(my, faceOf(base, key))) out.cardSnapshots[key] = mySnap;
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

  return { STORAGE_KEY, id, cardKey, title, cost, snapshot, create, clone, count, add, faceOf, setFace, shownTitle, switchVersion, remove, setQuantity, orderedCopies, moveCard, heroes, isHero, toggleHero, ZONES, zoneOfTypes, setTypeLookup, zoneOf, zoneCopies, zones, setLimits, addProblem, deckSize, saveProblem, ruleIssues, CONCEPT_MAX, NOTE_MAX, concept, setConcept, heroNote, setHeroNote, status, cover, validate, read, write, merge, changes, describeChange };
});
