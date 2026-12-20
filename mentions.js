/* Mentions in a group chat: 「@名前」 or 「@全員」 in the message text (no extra data is stored).
   The same rules decide who gets the mention notification in supabase/014_mentions.sql. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.TCGMentions = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const ALL = '全員';
  const AT = /[@＠]/;
  const inWord = ch => /[A-Za-z0-9_./-]/.test(ch || ''); // mail addresses and links are not mentions
  // Splits a message into [{ text, name }]: name is set on the mentioned parts. The longest fitting name wins,
  // so 「@タロウ」 is not a mention of タロ when both are here.
  function parse(body, names) {
    const text = String(body || ''), known = [...new Set([...names, ALL])].filter(Boolean).sort((a, b) => b.length - a.length), out = [];
    let plain = '';
    for (let i = 0; i < text.length;) {
      const name = AT.test(text[i]) && !inWord(text[i - 1]) ? known.find(n => text.startsWith(n, i + 1)) : null;
      if (!name) { plain += text[i++]; continue; }
      if (plain) { out.push({ text: plain }); plain = ''; }
      out.push({ text: '@' + name, name }); i += 1 + name.length;
    }
    if (plain) out.push({ text: plain });
    return out;
  }
  const mentions = (body, names, mine) => AT.test(String(body || '')) && parse(body, names).some(p => p.name && (p.name === ALL || p.name === mine));
  // The mention being typed before the caret: { start, query }, or null.
  function typing(text, caret) {
    const before = String(text || '').slice(0, caret), at = Math.max(before.lastIndexOf('@'), before.lastIndexOf('＠'));
    if (at < 0 || inWord(before[at - 1])) return null;
    const query = before.slice(at + 1);
    return query.length > 30 || /\n/.test(query) ? null : { start: at, query };
  }
  // Names that fit what was typed: those starting with it first, then those containing it.
  function suggest(query, names) {
    const norm = s => String(s).normalize('NFKC').toLowerCase().replace(/[\u30a1-\u30f6]/g, c => String.fromCharCode(c.charCodeAt(0) - 0x60));
    const q = norm(query), list = [...new Set(names)].map(n => [n, norm(n).indexOf(q)]).filter(x => x[1] >= 0);
    return [...list.filter(x => !x[1]), ...list.filter(x => x[1])].map(x => x[0]);
  }
  return { ALL, parse, mentions, typing, suggest };
});
