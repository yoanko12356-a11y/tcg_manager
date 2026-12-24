/* キーワード能力の説明。カードテキストの中の能力名（ブロッカー、W・ブレイカー など）を触ると、短い説明が出る。
   TCGKeywords.split(text) → [{ text } | { text, kw }]（kw はこの表の見出し）
   TCGKeywords.explain(kw) → 説明文。数字つき（パワーアタッカー+3000、マナ武装5 など）は数字を説明に入れる。
   説明は公式の注釈を短く言い直したもの。正確な処理は公式の総合ルールが優先。 */
(function () {
  'use strict';
  // name → description. "N" in a description is replaced by the number written after the name.
  const LIST = {
    'ブロッカー': '相手のクリーチャーが攻撃してきた時、このクリーチャーをタップすれば、その攻撃をかわりに受けられる（ブロック）。',
    'スピードアタッカー': 'バトルゾーンに出たターンから攻撃できる。',
    'マッハファイター': 'バトルゾーンに出たターンでも、相手のクリーチャー（タップ・アンタップどちらでも）を攻撃できる。',
    'W・ブレイカー': '相手のシールドを一度に2つブレイクする。',
    'T・ブレイカー': '相手のシールドを一度に3つブレイクする。',
    'Q・ブレイカー': '相手のシールドを一度に4つブレイクする。',
    'ワールド・ブレイカー': '相手のシールドをすべてブレイクする。',
    '∞ブレイカー': '相手のシールドをすべてブレイクする。',
    'パワード・ブレイカー': 'パワー6000ごとに、ブレイクするシールドが1つ増える（6000で1つ、12000で2つ…）。',
    'S・トリガー': 'このカードがシールドから手札に加わる時、コストを支払わずにすぐ使ってもよい。',
    'スーパー・S・トリガー': 'S・トリガーと同じく、シールドから手札に加わる時にタダで使える。その時に自分のシールドが1つもなければ、追加の効果も使える。',
    'G・ストライク': 'このカードがシールドから手札に加わる時、相手に見せて相手のクリーチャーを1体選んでもよい。そのターン、そのクリーチャーは攻撃できない。',
    'スレイヤー': 'このクリーチャーがバトルする時、バトルの後で相手のクリーチャーを破壊する（勝っても負けても）。',
    'ガードマン': '相手が自分の他のクリーチャーを選ぶ時、かわりにこのクリーチャーを選ばせてもよい。',
    'ジャストダイバー': 'このクリーチャーが出た時、次の自分のターンのはじめまで、相手に選ばれず、攻撃されない。',
    'EXライフ': 'このクリーチャーを出す時、山札の上から1枚をこのクリーチャーの下にシールドとして置く。このクリーチャーが離れる時、かわりにそのシールドを墓地に置く。',
    'チャージャー': 'この呪文を唱えた後、墓地に置くかわりにマナゾーンに置く。',
    'パワーアタッカー': '攻撃している間、パワーが+Nされる。',
    'マナ武装': '自分のマナゾーンに、このカードの文明のカードがN枚以上あれば、追加の能力が使える。',
    'ニンジャ・ストライク': '相手のクリーチャーが攻撃またはブロックした時、自分のマナゾーンのカードがN枚以上なら、手札からコストを支払わずに召喚してもよい。そのターンの終わりに山札の一番下に置く。',
    'エスケープ': 'このクリーチャーが破壊される時、かわりに自分のシールドを1つ手札に加えてもよい。',
    'シールド・セイバー': '自分のシールドがブレイクされる時、かわりにこのクリーチャーを破壊してもよい。',
    'G・ゼロ': '書かれた条件を満たしていれば、コストを支払わずに召喚（または唱える）できる。',
    'メテオバーン': 'このクリーチャーの下にあるカードを墓地に置くことで使える能力。',
    'サバイバー': 'サバイバーの能力は、バトルゾーンにある自分のサバイバー全員が持つ。',
    'シンパシー': '書かれたクリーチャー1体につき、召喚コストが1少なくなる（ただし1より少なくはならない）。',
    'ストライク・バック': '自分のシールドが手札に加わった時、書かれた文明のカードなら、このカードをコストを支払わずに使ってもよい。',
    '革命0トリガー': '自分のシールドが1つもない時に相手のクリーチャーが攻撃してきたら、手札から見せてコストを支払わずに使ってもよい。',
    '革命チェンジ': '書かれた条件に合う自分のクリーチャーが攻撃する時、そのクリーチャーを手札に戻し、かわりにこのクリーチャーを手札から出してもよい。',
    '侵略': '書かれた条件に合う自分のクリーチャーが攻撃する時、手札からそのクリーチャーの上に重ねて出してもよい（進化）。',
    'S級侵略': '侵略の一種。書かれた条件に合う自分のクリーチャーが攻撃する時、手札か墓地からその上に重ねて出してもよい。',
    'B・A・D': 'コストをN少なくして使ってもよい。そうしたら、そのターンの終わりにこのカードを破壊する（呪文なら唱えた後の処理が書かれたとおり）。',
    'ドロン・ゴー': 'このクリーチャーが破壊された時、書かれた名前のカードを手札からコストを支払わずに出してもよい。',
    'ガチンコ・ジャッジ': 'お互いに山札の一番上を見せ、自分のカードのコストが相手以上なら勝ち。見せたカードは山札の一番下に置く。',
    'エターナル・Ω': 'このクリーチャーがバトルゾーンを離れる時、かわりに手札に戻す。',
    'スマッシュ・バースト': 'このクリーチャーが攻撃する時、このカードの呪文側をコストを支払わずに唱えてもよい。',
    'ラスト・バースト': 'このクリーチャーがバトルゾーンを離れた時、このカードの呪文側をコストを支払わずに唱えてもよい。',
    'メガ・ラスト・バースト': 'このクリーチャーが手札かマナゾーンに置かれた時、このカードの呪文側をコストを支払わずに唱えてもよい。',
    '進化': '自分のクリーチャー1体の上に重ねて出す。出たターンから攻撃できる。',
    '覚醒': 'サイキック・クリーチャーが書かれた条件を満たすと、カードを裏返して別の面になる。'
  };
  const NUMBERED = new Set(['パワーアタッカー', 'マナ武装', 'ニンジャ・ストライク', 'B・A・D']);
  const norm = s => String(s || '').normalize('NFKC');
  const names = Object.keys(LIST).sort((a, b) => b.length - a.length);
  const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // A name, then (for numbered ones) the number: パワーアタッカー+3000, マナ武装5, B・A・D2.
  const RE = new RegExp('(' + names.map(esc).join('|') + ')([ \\u3000]?\\+?[0-9]{1,5})?', 'g');

  function split(text) {
    const s = String(text || ''), n = norm(s), out = [];
    // NFKC keeps the length for these characters (full-width letters and digits → one char each),
    // so positions in n match positions in s. If not, show the text as it is.
    if (n.length !== s.length) return [{ text: s }];
    let last = 0, m;
    RE.lastIndex = 0;
    while ((m = RE.exec(n))) {
      const before = n[m.index - 1] || '';
      // part of a longer word (スーパー・S・トリガー is matched on its own; ・S・トリガー inside a name is not)
      if (/[・ァ-ヶー]/.test(before)) continue;
      const after = n[m.index + m[0].length] || '';
      if ((m[1] === '進化' && /[元前]/.test(after)) || (m[1] === '侵略' && /[者]/.test(after))) continue; // 進化元, 侵略者 are other words
      const num = NUMBERED.has(m[1]) ? (m[2] || '') : '', value = num.replace(/[^0-9]/g, '');
      const end = m.index + m[1].length + num.length;
      if (m.index > last) out.push({ text: s.slice(last, m.index) });
      out.push({ text: s.slice(m.index, end), kw: m[1], n: value });
      last = end; RE.lastIndex = end;
    }
    if (last < s.length) out.push({ text: s.slice(last) });
    return out;
  }
  function explain(kw, n) {
    const d = LIST[kw]; if (!d) return '';
    return d.replace(/N/g, n || '（書かれた数）');
  }
  // popover
  let pop = null, owner = null, openedAt = 0;
  function close() { if (pop) { pop.remove(); pop = null; } if (owner) { owner.classList.remove('is-open'); owner = null; } }
  function open(node) {
    if (owner === node) { close(); return; }
    close();
    const kw = node.dataset.kw, n = node.dataset.n || '';
    pop = document.createElement('div'); pop.className = 'kw-pop'; pop.setAttribute('role', 'tooltip');
    const head = document.createElement('b'); head.textContent = node.textContent.trim();
    const body = document.createElement('span'); body.textContent = explain(kw, n);
    pop.append(head, body);
    const host = node.closest('dialog[open]') || document.body; host.append(pop);
    owner = node; node.classList.add('is-open'); openedAt = Date.now();
    const r = node.getBoundingClientRect(), w = Math.min(300, window.innerWidth - 16);
    pop.style.width = w + 'px';
    const left = Math.max(8, Math.min(r.left + r.width / 2 - w / 2, window.innerWidth - w - 8));
    pop.style.left = left + 'px';
    const h = pop.offsetHeight, below = r.bottom + 6;
    pop.style.top = (below + h > window.innerHeight - 8 ? Math.max(8, r.top - h - 6) : below) + 'px';
  }
  document.addEventListener('click', e => {
    const t = e.target.closest?.('.kw-term');
    if (t) { e.preventDefault(); e.stopPropagation(); open(t); return; }
    if (!e.target.closest?.('.kw-pop')) close();
  }, true);
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && pop) { close(); e.stopPropagation(); }
    const t = e.target.closest?.('.kw-term'); if (t && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); open(t); }
  }, true);
  window.addEventListener('scroll', () => { if (pop && Date.now() - openedAt > 400) close(); }, true);
  window.addEventListener('resize', close);
  // Puts text into a node, with the ability names as tappable words.
  function appendText(parent, text) {
    for (const part of split(text)) {
      if (!part.kw) { parent.append(document.createTextNode(part.text)); continue; }
      const span = document.createElement('span'); span.className = 'kw-term'; span.textContent = part.text;
      span.dataset.kw = part.kw; if (part.n) span.dataset.n = part.n;
      span.tabIndex = 0; span.setAttribute('role', 'button'); span.setAttribute('aria-label', part.text + 'の説明を見る');
      parent.append(span);
    }
  }
  window.TCGKeywords = { split, explain, appendText, close, LIST };
})();
