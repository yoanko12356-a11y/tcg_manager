/* Cloud-save merge rules (no DOM, no network) so they can be tested on their own.

   Decks: one row per deck. The side edited last wins; a deletion is kept as a
   "tombstone" so another device does not bring the deck back. Decks with the same
   name and the same cards are treated as duplicates and only the newest is kept.
   Collection / wanted list: { cardName: count }. Each card's last change time is
   tracked, and per card the more recent change wins. Only for changes made before
   tracking began (no time on either side) the larger count is kept; counts are
   never added together. Nothing here deletes data that has not been saved somewhere. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.TCGSyncCore = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const LISTS = ['collection', 'favorite'];

  // JSON with sorted keys, so the same content always gives the same text
  // (the database may return object keys in another order).
  function canon(value) {
    if (Array.isArray(value)) return '[' + value.map(canon).join(',') + ']';
    if (value && typeof value === 'object') {
      return '{' + Object.keys(value).sort().filter(k => value[k] !== undefined).map(k => JSON.stringify(k) + ':' + canon(value[k])).join(',') + '}';
    }
    return JSON.stringify(value === undefined ? null : value);
  }
  function hash(value) {
    const text = canon(value);
    let h = 0x811c9dc5;
    for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193); }
    return (h >>> 0).toString(36) + ':' + text.length;
  }
  function time(value) { const t = Date.parse(value); return Number.isFinite(t) ? t : 0; }
  function iso(t) { return new Date(t).toISOString(); }

  function emptyState(userId) {
    return { version: 1, userId: userId || null, decks: {}, tombstones: {}, lists: {}, merged: false, lastSync: null };
  }
  function cleanList(list) {
    const out = {};
    if (list && typeof list === 'object' && !Array.isArray(list)) {
      for (const [name, count] of Object.entries(list)) {
        const n = Math.floor(Number(count));
        if (name && Number.isFinite(n) && n > 0) out[name] = Math.min(n, 999);
      }
    }
    return out;
  }
  function maxMerge(a, b) {
    const out = cleanList(a);
    for (const [name, count] of Object.entries(cleanList(b))) out[name] = Math.max(out[name] || 0, count);
    return out;
  }
  // Same name + same cards (+ same candidates) = the same deck made twice.
  function signature(deck) {
    const keys = (deck.cards || []).map(c => c.cardKey).sort();
    const cand = (Array.isArray(deck.candidates) ? deck.candidates : []).map(c => c.cardKey).sort();
    return canon([String(deck.name || '').trim(), keys, cand]);
  }

  // Record what changed on this device since the last look.
  // local = { decks: [...] | null (unreadable), collection: {}, favorite: {} }
  function scan(state, local, now) {
    const s = JSON.parse(JSON.stringify(state));
    if (local.decks) {
      const seen = new Set();
      for (const deck of local.decks) {
        seen.add(deck.id);
        const h = hash(deck), meta = s.decks[deck.id];
        if (!meta) s.decks[deck.id] = { hash: h, modifiedAt: iso(Math.min(time(deck.updatedAt) || now, now)), dirty: true };
        else if (meta.hash !== h) s.decks[deck.id] = { hash: h, modifiedAt: iso(now), dirty: true };
        delete s.tombstones[deck.id];
      }
      for (const id of Object.keys(s.decks)) {
        if (!seen.has(id)) { s.tombstones[id] = iso(now); delete s.decks[id]; }
      }
    }
    // Per card: remember when its count last changed on this device (0 = before tracking began).
    for (const kind of LISTS) {
      const current = cleanList(local[kind]), meta = s.lists[kind] || (s.lists[kind] = { snapshot: null, times: {} });
      if (meta.snapshot) {
        for (const name of new Set([...Object.keys(current), ...Object.keys(meta.snapshot)])) {
          if ((current[name] || 0) !== (meta.snapshot[name] || 0)) meta.times[name] = iso(now);
        }
      }
      meta.snapshot = current;
    }
    return s;
  }

  // Combine this device with the cloud.
  // cloud = { decks: [{deck_id, data, updated_at, deleted}], lists: [{kind, data, updated_at}] }
  // validate(deck) must throw for a broken deck; such cloud rows are skipped, never applied.
  // Returns the new local data (null = unchanged), rows to send, and the new state.
  function merge(state, local, cloud, now, validate) {
    const s = JSON.parse(JSON.stringify(state));
    const result = { decks: null, collection: null, favorite: null, deckRows: [], listRows: [], skipped: [], removedDuplicates: [], state: s };

    if (local.decks) {
      const byId = new Map(local.decks.map(d => [d.id, d]));
      const rows = new Map((cloud.decks || []).map(r => [r.deck_id, r]));
      let changed = false;
      const ids = new Set([...byId.keys(), ...rows.keys(), ...Object.keys(s.tombstones)]);
      for (const id of ids) {
        const mine = byId.get(id), meta = s.decks[id], row = rows.get(id), tomb = s.tombstones[id];
        const rowTime = row ? time(row.updated_at) : 0;
        if (!mine) {
          if (tomb && (!row || (!row.deleted && time(tomb) >= rowTime))) {
            if (row) result.deckRows.push({ deck_id: id, data: null, updated_at: tomb, deleted: true });
            if (!row || row.deleted) delete s.tombstones[id];
            continue;
          }
          delete s.tombstones[id];
          if (!row || row.deleted) continue;
          try { validate(row.data); } catch (e) { result.skipped.push(id); continue; }
          byId.set(id, row.data); changed = true;
          s.decks[id] = { hash: hash(row.data), modifiedAt: iso(rowTime), dirty: false };
          continue;
        }
        const mineTime = time(meta && meta.modifiedAt);
        if (row && rowTime > mineTime) {
          if (row.deleted) { byId.delete(id); delete s.decks[id]; changed = true; continue; }
          if (hash(row.data) !== hash(mine)) {
            try { validate(row.data); } catch (e) { result.skipped.push(id); continue; }
            byId.set(id, row.data); changed = true;
          }
          s.decks[id] = { hash: hash(byId.get(id)), modifiedAt: iso(rowTime), dirty: false };
        } else if (!row || row.deleted || hash(row.data) !== hash(mine) || (meta && meta.dirty)) {
          if (!row || row.deleted || hash(row.data) !== hash(mine) || rowTime !== mineTime) {
            result.deckRows.push({ deck_id: id, data: mine, updated_at: iso(mineTime || now), deleted: false });
          }
          s.decks[id] = { hash: hash(mine), modifiedAt: iso(mineTime || now), dirty: false };
        }
      }
      // Duplicates: keep the most recently edited copy.
      const groups = new Map();
      for (const deck of byId.values()) {
        const sig = signature(deck);
        if (!groups.has(sig)) groups.set(sig, []);
        groups.get(sig).push(deck);
      }
      for (const list of groups.values()) {
        if (list.length < 2) continue;
        list.sort((a, b) => time(s.decks[b.id]?.modifiedAt) - time(s.decks[a.id]?.modifiedAt) || String(a.id).localeCompare(String(b.id)));
        for (const extra of list.slice(1)) {
          byId.delete(extra.id); delete s.decks[extra.id]; changed = true;
          result.removedDuplicates.push(extra.name);
          result.deckRows = result.deckRows.filter(r => r.deck_id !== extra.id);
          if (rows.has(extra.id) && !rows.get(extra.id).deleted) result.deckRows.push({ deck_id: extra.id, data: null, updated_at: iso(now), deleted: true });
        }
      }
      if (changed) {
        const order = local.decks.map(d => d.id).filter(id => byId.has(id));
        for (const id of byId.keys()) if (!order.includes(id)) order.push(id);
        result.decks = order.map(id => byId.get(id));
      }
    }

    // Per card, the more recent change wins. A card set to 0 keeps its time so the
    // removal also reaches other devices. Unknown times on both sides (data from before
    // cloud save existed) keep the larger count rather than lose one.
    const listRows = new Map((cloud.lists || []).map(r => [r.kind, r]));
    for (const kind of LISTS) {
      const mine = cleanList(local[kind]), meta = s.lists[kind] || { snapshot: mine, times: {} }, row = listRows.get(kind);
      const theirs = cleanList(row && row.data), theirTimes = (row && row.times && typeof row.times === 'object') ? row.times : {};
      const next = {}, nextTimes = {};
      let push = !row;
      for (const name of new Set([...Object.keys(mine), ...Object.keys(theirs), ...Object.keys(meta.times), ...Object.keys(theirTimes)])) {
        const a = mine[name] || 0, b = theirs[name] || 0, ta = time(meta.times[name]), tb = time(theirTimes[name]);
        let count, at;
        if (ta > tb) { count = a; at = meta.times[name]; if (a !== b || ta !== tb) push = true; }
        else if (tb > ta) { count = b; at = theirTimes[name]; }
        else { count = Math.max(a, b); at = theirTimes[name] || meta.times[name]; if (count !== b) push = true; }
        if (count > 0) next[name] = count;
        if (at) nextTimes[name] = at;
      }
      if (push) result.listRows.push({ kind, data: next, times: nextTimes, updated_at: iso(now) });
      if (hash(next) !== hash(mine)) result[kind] = next;
      s.lists[kind] = { snapshot: next, times: nextTimes };
    }
    s.merged = true;
    s.lastSync = iso(now);
    return result;
  }

  // State to keep while the rows of a merge are not yet confirmed by the cloud:
  // those decks and lists stay "dirty" and deletions stay as tombstones, so a failed
  // upload is retried next time instead of being forgotten.
  function markUnsent(state, result) {
    const s = JSON.parse(JSON.stringify(state));
    for (const row of result.deckRows) {
      if (row.deleted) s.tombstones[row.deck_id] = row.updated_at;
      else if (s.decks[row.deck_id]) s.decks[row.deck_id].dirty = true;
    }
    return s;
  }

  return { LISTS, markUnsent, canon, hash, time, emptyState, cleanList, maxMerge, signature, scan, merge };
});
