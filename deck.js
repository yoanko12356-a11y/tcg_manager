/* Local-only deck builder. Collection/favorite storage is written only through the explicit
   ほしいもの/コレクション steppers in the card dialog, using app.js's own save functions. */
(function () {
  'use strict';
  const C = window.TCGDeckCore;
  const $ = id => document.getElementById(id);
  let decks = [], draft = null, savedSignature = null, loadedVersion = null, selected = null;
  let catalog = new Map(), queryTimer, storageError = '', activeDrag = null;
  const CARD_BACK = 'images/card-back.jpg'; // カードの裏面（デッキ一覧で主役が3枚に足りないときの後ろ）
  const DRAG_TYPE = 'application/x-tcg-deck-transfer';
  const civilizationIcons = [['光','light'],['水','water'],['火','fire'],['自然','nature'],['闇','dark'],['ゼロ','zero'],['多色','multi'],['単色','monochrome']];
  function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  }
  function button(text, cls, action, label) {
    const b = el('button', cls, text);
    b.type = 'button';
    if (label) b.setAttribute('aria-label', label);
    b.addEventListener('click', action);
    return b;
  }
  // fallback: a card whose front is shown when the image does not load (used for back faces).
  // A card of the open deck as it is shown there: the chosen side of a double-sided card, else the card.
  function deckImage(key) {
    const card = resolved(key), face = C.faceOf(draft, key);
    return image(face ? { name: card.name, image_url: face.image } : card, '', face ? card : null);
  }
  const deckTitle = key => C.faceOf(draft, key)?.name || C.title(resolved(key));
  function faceFor(card, index) {
    return index && window.TCGCardFaces?.isDouble(card) ? { index, image: window.TCGCardFaces.faceImage(card, index), name: ((card._faces || buildCardFaces(card))[index] || {}).name || '' } : null;
  }
  function image(card, cls = '', fallback = null) {
    const img = el('img', cls);
    img.alt = C.title(card);
    img.loading = 'lazy';
    img.draggable = false;
    if (card.image_url || card.image || card.img) img.src = card.image_url || card.image || card.img;
    else { img.classList.add('deck-image-missing'); const p = window.TCGProxyCard?.draw?.(card, 0); if (p) img.src = p; }
    img.addEventListener('error', () => {
      if (fallback) { img.src = fallback.image_url || ''; img.dataset.front = '1'; return; }
      img.src = window.TCGProxyCard?.forImage(img.dataset.cardSrc || '') || CARD_BACK; // stand-in card; pull down to try again (image-retry.js)
      img.classList.add('deck-image-missing');
    }, { once: true });
    return img;
  }
  let feedbackTimer;
  function feedback(message, error = false) {
    const node = $('deck-feedback');
    node.textContent = message;
    node.classList.toggle('is-error', error);
    node.classList.remove('is-faded');
    clearTimeout(feedbackTimer);
    // Fade instead of clearing so the live-region text stays readable; errors stay longer.
    if (message) feedbackTimer = setTimeout(() => node.classList.add('is-faded'), error ? 6000 : 2500);
  }
  // Tells other parts (deck sharing) that a deck was opened or saved.
  function emit(name, detail) {
    if (typeof CustomEvent !== 'function' || typeof document.dispatchEvent !== 'function') return;
    try { document.dispatchEvent(new CustomEvent(name, { detail })); } catch (e) { /* a listener failing must not break the editor */ }
  }
  function isDirty() { return draft && JSON.stringify(draft) !== savedSignature; }
  function updateSaveState() {
    const dirty = Boolean(isDirty());
    $('deck-save-state').textContent = dirty ? '● 未保存' : '保存済み';
    $('deck-save-state').classList.toggle('is-dirty', dirty);
    emit('tcg:deck-edited', { dirty });
  }
  // Leaving with unsaved changes asks "保存しますか？" (save / don't save / stay).
  // The navigation is retried by `proceed` once the user has chosen.
  let leaveDialog = null, leaveProceed = null;
  function askLeave(proceed) {
    if (!isDirty()) { proceed(); return; }
    if (!leaveDialog) {
      leaveDialog = el('dialog', 'deck-leave-dialog');
      leaveDialog.setAttribute('aria-labelledby', 'deck-leave-title');
      const title = el('h2', '', 'デッキを保存しますか？'); title.id = 'deck-leave-title';
      const text = el('p', '', '変更がまだ保存されていません。');
      const actions = el('div', 'deck-leave-actions');
      const finish = action => { leaveDialog.close(); const go = leaveProceed; leaveProceed = null; if (go) action(go); };
      leaveDialog.saveButton = button('保存して移動', 'deck-leave-save', () => finish(go => { save(); if (!isDirty()) go(); }));
      actions.append(
        leaveDialog.saveButton,
        button('保存せずに移動', 'deck-leave-discard', () => finish(go => { savedSignature = JSON.stringify(draft); go(); })),
        button('キャンセル', 'deck-leave-cancel', () => finish(() => {}))
      );
      leaveDialog.append(title, text, actions);
      leaveDialog.addEventListener('cancel', () => { leaveProceed = null; });
      document.body.append(leaveDialog);
    }
    leaveProceed = proceed;
    leaveDialog.showModal();
    leaveDialog.saveButton.focus();
  }
  function closeDialog() { if ($('deck-card-dialog').open) $('deck-card-dialog').close(); selected = null; }
  function beforeNavigation(viewName) {
    if (!draft) return true;
    if (isDirty()) { askLeave(() => { if (typeof switchView === 'function') switchView(viewName); }); return false; }
    closeDialog(); clearDrag(); draft = null; $('deck-header-save').hidden = true; document.body.classList.remove('deck-editing');
    emit('tcg:deck-closed', {});
    return true;
  }
  function loadStore() {
    try { decks = C.read(localStorage); storageError = ''; }
    catch (e) { storageError = '保存データを読み込めません。元のデータを保護するため保存・削除を停止しています。' + e.message; decks = []; }
    $('deck-storage-error').hidden = !storageError;
    $('deck-storage-error').textContent = storageError;
    $('deck-create').disabled = Boolean(storageError);
  }
  function openList() {
    clearDrag();
    if (draft) emit('tcg:deck-closed', {});
    draft = null; selected = null;
    $('deck-list-view').hidden = false; $('deck-editor-view').hidden = true;
    $('deck-header-save').hidden = true;
    document.body.classList.remove('deck-editing');
    feedback(''); loadStore(); renderList();
  }
  function renderList() {
    const back = window.TCGKeepImages?.($('deck-list-grid')); // loaded pictures stay, so nothing blinks
    drawList(); back?.();
  }
  function drawList() {
    const grid = $('deck-list-grid'); grid.replaceChildren();
    if (!decks.length) {
      grid.append(el('p', 'deck-list-empty', storageError ? '保存データをご確認ください。' : 'まだデッキがありません。「＋ 新しいデッキ」から作成できます。'));
      return;
    }
    for (const deck of decks.slice().sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))) {
      const article = el('article', 'deck-list-item');
      const open = button('', 'deck-open', () => openEditor(decks.find(d => d.id === deck.id) || deck), deck.name + 'を編集');
      // Key cards (主役) fan out from the right in the order they were set: 1st right/front, 2nd middle, 3rd left.
      // With fewer than three (none: the first card), card backs fill the places behind them.
      const fan = el('div', 'deck-cover-fan'), card = C.cover(deck);
      const keys = C.heroes(deck).map(k => deck.cardSnapshots[k]).filter(Boolean).slice(0, 3);
      if (!keys.length && card) keys.push(card);
      if (keys.length) {
        for (let i = keys.length; i < 3; i++) { const back = el('img', 'deck-card-back'); back.src = CARD_BACK; back.alt = ''; fan.append(back); }
        keys.slice().reverse().forEach(k => { const img = image(k); img.alt = ''; fan.append(img); });
      }
      else fan.append(el('span', 'deck-empty-cover', '＋'));
      const icon = el('img', 'deck-cover-icon'); icon.src = 'images/nav-deck.svg'; icon.alt = ''; fan.append(icon);
      open.append(fan);
      const name = el('input', 'deck-list-name');
      name.value = deck.name; name.maxLength = 100; name.autocomplete = 'off'; name.disabled = Boolean(storageError);
      name.setAttribute('aria-label', 'デッキ名（Enterで確定）'); name.title = 'クリックして名前を変更';
      name.addEventListener('keydown', e => {
        if (e.key === 'Enter') { e.preventDefault(); name.blur(); }
        else if (e.key === 'Escape') { name.value = deck.name; name.blur(); }
      });
      name.addEventListener('change', () => renameDeck(deck, name));
      const state = C.status(deck);
      const extra = C.zones(deck).filter(z => z.id !== 'main').map(z => `${z.label.replace('ゾーン', '')}${z.count}枚`).join('・');
      const meta = [el('p', 'deck-list-meta', `${state.count}/${state.max}枚　${state.label}${extra ? '　＋' + extra : ''}`)];
      const heroNames = C.heroes(deck).map(k => C.title(deck.cardSnapshots[k] || {})).filter(Boolean);
      if (heroNames.length) { const label = el('p', 'deck-cover-label', '★ ' + heroNames.join('・')); label.title = '主役：' + heroNames.join('、'); meta.push(label); }
      const shareNote = window.TCGDeckShare?.listNote?.(deck.id);
      if (shareNote) meta.push(el('p', 'deck-list-share', shareNote));
      const menu = button('⋯', 'deck-menu-btn', e => { e.stopPropagation(); openDeckMenu(deck, article, name); }, deck.name + 'のメニュー');
      menu.setAttribute('aria-haspopup', 'menu');
      const titleRow = el('div', 'deck-list-title-row'); titleRow.append(name, menu);
      article.append(open, titleRow, ...meta);
      grid.append(article);
    }
  }
  // 「⋯」 menu on each deck in the list: rename, sharing settings (deck-share.js) and delete.
  let deckMenu = null;
  function closeDeckMenu() { if (deckMenu) { const m = deckMenu; deckMenu = null; if (m.remove) m.remove(); else m.parentNode?.removeChild?.(m); } }
  function openDeckMenu(deck, article, nameInput) {
    const again = deckMenu && deckMenu.dataset.deckId === deck.id; closeDeckMenu(); if (again) return;
    const menu = el('div', 'deck-menu'); menu.setAttribute('role', 'menu'); menu.dataset.deckId = deck.id;
    const item = (label, onClick, cls, sub) => {
      const b = button('', 'deck-menu-item' + (cls ? ' ' + cls : ''), () => { closeDeckMenu(); onClick(); });
      b.setAttribute('role', 'menuitem'); b.append(el('span', '', label)); if (sub) b.append(el('small', '', sub)); menu.append(b);
    };
    item('デッキ名を変更', () => { nameInput.focus(); nameInput.select(); });
    item('コンセプト・採用理由', () => openNotesDialog(deck));
    for (const extra of window.TCGDeckShare?.menuItems?.(deck) || []) item(extra.label, extra.onClick, '', extra.sub);
    item('削除', () => deleteDeck(deck), 'is-danger');
    article.append(menu);
    deckMenu = menu;
    menu.querySelector?.('button')?.focus();
  }
  document.addEventListener('click', e => { if (deckMenu && !deckMenu.contains?.(e.target)) closeDeckMenu(); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape') closeDeckMenu(); });
  function deleteDeck(deck) {
    const extra = window.TCGDeckShare?.deleteNote?.(deck.id) || '';
    if (!window.confirm(`「${deck.name}」を削除しますか？この操作は元に戻せません。${extra}`)) return;
    try {
      const current = C.read(localStorage).filter(d => d.id !== deck.id);
      C.write(localStorage, current); window.TCGSync?.schedule(); decks = current; renderList(); feedback('デッキを削除しました。');
      emit('tcg:deck-deleted', { id: deck.id });
    } catch (e) { feedback('削除できませんでした。' + e.message, true); }
  }
  // コンセプトと主役カードの採用理由を、デッキを開かずに一覧のメニューから書き直す。
  // 保存の仕方はデッキ名の変更と同じ（updatedAt は変えないので一覧で並びが動かない）。
  function openNotesDialog(deck) {
    let d = $('deck-notes-dialog');
    if (!d) { d = el('dialog', 'share-dialog deck-notes-dialog'); d.id = 'deck-notes-dialog'; document.body.append(d); d.addEventListener('click', e => { if (e.target === d) d.close(); }); }
    const head = el('div', 'share-dialog-head');
    head.append(el('h3', '', 'コンセプト・採用理由'), button('×', 'share-dialog-close', () => d.close(), '閉じる'));
    const body = el('div', 'share-dialog-body deck-notes-dialog-body');
    body.append(el('p', 'deck-notes-dialog-deck', deck.name));
    const concept = el('textarea', 'deck-notes-dialog-concept'); concept.rows = 4; concept.maxLength = C.CONCEPT_MAX;
    concept.placeholder = 'デッキのコンセプト（どう動いて、どう勝つか など）'; concept.setAttribute('aria-label', 'デッキのコンセプト'); concept.value = C.concept(deck);
    body.append(concept);
    const notes = [];
    const keys = C.heroes(deck);
    if (!keys.length) body.append(el('p', 'deck-notes-empty', 'デッキを開いて、カード詳細の☆で主役にすると、そのカードの採用理由を書けます。'));
    for (const key of keys) {
      const card = deck.cardSnapshots[key] || {}, row = el('div', 'deck-hero-note');
      const pic = image(card); pic.alt = ''; const holder = el('div', 'deck-hero-note-card'); holder.append(pic);
      const text = el('textarea', 'deck-hero-note-text'); text.rows = 2; text.maxLength = C.NOTE_MAX;
      text.placeholder = `${C.shownTitle(card)}の採用理由`; text.setAttribute('aria-label', `${C.shownTitle(card)}の採用理由`); text.value = C.heroNote(deck, key);
      notes.push([key, text]); row.append(holder, text); body.append(row);
    }
    const msg = el('p', 'share-msg'); msg.setAttribute('role', 'status');
    const save = button('保存', 'share-primary deck-notes-dialog-save', () => {
      try {
        if (storageError) throw new Error(storageError);
        const current = C.read(localStorage), target = current.find(x => x.id === deck.id);
        if (!target) throw new Error('デッキが見つかりません。一覧を開き直してください。');
        C.setConcept(target, concept.value);
        for (const [key, text] of notes) C.setHeroNote(target, key, text.value);
        C.write(localStorage, current); window.TCGSync?.schedule();
        decks = current; d.close(); renderList(); feedback('コンセプト・採用理由を保存しました。');
        emit('tcg:deck-saved', { deck: C.clone(target), fromList: true });
      } catch (e) { msg.textContent = '保存できませんでした。' + e.message; }
    });
    save.disabled = Boolean(storageError);
    body.append(msg, save);
    d.replaceChildren(head, body);
    if (!d.open) d.showModal?.();
    concept.focus();
  }
  // Renaming from the list keeps updatedAt so the card does not jump while the user is still looking at it.
  function renameDeck(deck, input) {
    const next = input.value.trim();
    if (!next) { input.value = deck.name; feedback('デッキ名を入力してください。', true); return; }
    if (next === deck.name) { input.value = next; return; }
    try {
      if (storageError) throw new Error(storageError);
      const current = C.read(localStorage), target = current.find(d => d.id === deck.id);
      if (!target) throw new Error('デッキが見つかりません。一覧を開き直してください。');
      target.name = next;
      C.write(localStorage, current); window.TCGSync?.schedule();
      decks = current; deck.name = next; input.value = next;
      feedback('デッキ名を変更しました。');
      emit('tcg:deck-saved', { deck: C.clone(target), fromList: true });
    } catch (e) { input.value = deck.name; feedback('名前を変更できませんでした。' + e.message, true); }
  }
  function openEditor(deck) {
    draft = deck ? C.clone(deck) : C.create();
    loadedVersion = deck ? JSON.stringify(deck) : null;
    savedSignature = deck ? JSON.stringify(draft) : null;
    $('deck-list-view').hidden = true; $('deck-editor-view').hidden = false;
    $('deck-header-save').hidden = false; document.body.classList.add('deck-editing');
    $('deck-name').value = draft.name; $('deck-sort').value = draft.sort;
    $('deck-query').value = ''; $('search-input').value = '';
    $('deck-reset-filters').click();
    feedback(''); setPane('adopted'); setSuggestOpen(true); setShelfOpen(true); setNotesOpen(Boolean(C.concept(draft))); renderEditor();
    // On a phone, focusing the name would open the keyboard every time; there it waits for a tap.
    if (!window.matchMedia?.('(pointer: coarse)').matches) $('deck-name').focus();
    emit('tcg:deck-opened', { deck: C.clone(draft), isNew: !deck });
  }
  function resolved(key) { return catalog.get(key) || draft.cardSnapshots[key]; }
  // quiet: automatic save during live co-editing (no message).
  function save(opts) {
    if (!draft) return;
    const quiet = Boolean(opts && opts.quiet);
    const name = $('deck-name').value.trim();
    if (!name) { feedback('デッキ名を入力してください。', true); $('deck-name').focus(); return; }
    const problem = C.saveProblem(draft);
    if (problem) { feedback(problem, true); return; }
    try {
      if (storageError) throw new Error(storageError);
      const current = C.read(localStorage), existing = current.find(d => d.id === draft.id);
      if ((loadedVersion && JSON.stringify(existing) !== loadedVersion) || (!loadedVersion && existing)) throw new Error('別のタブで変更されています。一覧から最新のデッキを開き直してください。');
      const next = C.clone(draft); next.name = name; next.updatedAt = new Date().toISOString();
      const index = current.findIndex(d => d.id === next.id);
      if (index < 0) current.push(next); else current[index] = next;
      C.write(localStorage, current); window.TCGSync?.schedule();
      draft = next; decks = current; loadedVersion = JSON.stringify(next); savedSignature = JSON.stringify(next);
      if (document.activeElement !== $('deck-name')) $('deck-name').value = name;
      renderEditor();
      if (!quiet) feedback(C.status(next).isFull ? `保存しました。${C.status(next).max}枚です。` : '下書きとして保存しました。' + C.status(next).label);
      emit('tcg:deck-saved', { deck: C.clone(next) });
      return true;
    } catch (e) { feedback('保存できませんでした。編集中の内容はそのまま残っています。' + e.message, true); }
  }
  function renderEditor() {
    const back = window.TCGKeepImages?.($('deck-copies'));
    drawEditor(); back?.();
  }
  function drawEditor() {
    if (!draft) return;
    const state = C.status(draft);
    $('deck-count').textContent = `${state.count}/${state.max}枚`;
    $('deck-count').title = state.label;
    $('deck-count').setAttribute('aria-label', `${state.count}/${state.max}枚、${state.label}`);
    $('deck-count').classList.toggle('is-over', state.excess > 0);
    $('deck-state').textContent = state.label;
    $('deck-state').classList.toggle('is-over', state.excess > 0);
    updateSaveState();
    const issues = C.ruleIssues(draft);
    $('deck-rule-warning').textContent = issues.join('、');
    $('deck-rule-warning').hidden = !issues.length;
    $('deck-rule-alert').hidden = !issues.length;
    $('deck-rule-alert').textContent = issues.length ? (issues.length > 1 ? `ルール確認 ${issues.length}件` : issues[0]) : '';
    $('deck-rule-alert').title = issues.join('\n');
    $('deck-tab-count').textContent = `${state.count}/${state.max}`;
    $('deck-tab-count').classList.toggle('is-over', state.excess > 0);
    renderStats(); renderNotes();
    const grid = $('deck-copies'); grid.replaceChildren();
    if (!draft.cards.length) grid.append(el('p', 'deck-empty', window.matchMedia?.('(max-width: 768px)').matches ? '「カードを探す」から＋でカードを追加' : '右のカードをここにドラッグして追加'));
    // アドバンス: 超次元 / 超GR cards sit in their own zones, which appear only while they hold a card.
    const heroShown = new Set(), used = C.zones(draft), ordered = C.orderedCopies(draft), unowned = unownedCopies(ordered);
    for (const zone of used) {
    // With other zones in use the main deck gets a heading too, so it is clear where each one starts.
    if (used.length > 1) {
      const main = zone.id === 'main', max = main ? state.max : zone.max;
      const head = el('p', 'deck-zone-head', main ? 'メインデッキ' : zone.label); head.dataset.zone = zone.id;
      head.append(el('span', 'deck-zone-count' + (max && zone.count > max ? ' is-over' : ''), max ? `${zone.count}/${max}` : `${zone.count}`));
      grid.append(head);
      if (main && !zone.count) grid.append(el('p', 'deck-zone-empty', 'まだカードがありません。カードを追加すると、ここに入ります。'));
    }
    for (const copy of ordered.filter(c => C.zoneOf(draft, c.cardKey) === zone.id)) {
      const tile = el('div', 'deck-copy'); tile.dataset.copyId = copy.id; tile.dataset.cardKey = copy.cardKey;
      const open = button('', 'deck-copy-open', () => showDeckCard(copy.cardKey), deckTitle(copy.cardKey) + 'の詳細を表示');
      open.append(deckImage(copy.cardKey));
      if (C.isHero(draft, copy.cardKey) && !heroShown.has(copy.cardKey)) {
        heroShown.add(copy.cardKey);
        const badge = el('span', 'deck-hero-badge', '★'); badge.title = '主役'; open.append(badge);
      }
      if (unowned.has(copy.id)) { tile.classList.add('is-unowned'); open.append(el('span', 'deck-unowned-badge', '未所持')); open.setAttribute('aria-label', deckTitle(copy.cardKey) + '（未所持）の詳細を表示'); }
      // 指では長押し＋上下スワイプで増減（下の setupDeckSwipe）。マウスのドラッグは今まで通り。
      makeDraggable(open, { kind: 'deck', copyId: copy.id, deckId: draft.id }, { touch: false });
      tile.append(open);
      grid.append(tile);
    }
    }
    updateSearchBadges();
    refreshWantAll(unowned.size);
    const toggle = $('deck-unowned-toggle');
    toggle.textContent = unownedMode && unowned.size ? `未所持カードモード（${unowned.size}枚）` : '未所持カードモード';
  }
  // 未所持カードモード: copies the collection does not cover are shown grey. Nothing is stored on the
  // copies: as soon as the collection holds the card (registered, or a hand-over finished) they turn normal.
  // Per card name (any printing); the printings I hold are matched first.
  function unownedCopies(ordered) {
    const out = new Set(), stores = ownedStores(), L = window.TCGListsCore;
    if (!unownedMode || !stores.collection || !L) return out;
    const owned = stores.collection.map, left = new Map(), exact = new Map();
    for (const [name, n] of Object.entries(owned)) {
      const k = Math.max(0, Number(n) || 0); if (!k) continue;
      left.set(L.title(name), (left.get(L.title(name)) || 0) + k); exact.set(name, k);
    }
    const covered = new Set(), copies = ordered.map(c => ({ c, name: (resolved(c.cardKey) || {}).name || '' }));
    for (const { c, name } of copies) { // the same printing first
      const t = L.title(name), e = exact.get(name) || 0;
      if (e > 0 && (left.get(t) || 0) > 0) { exact.set(name, e - 1); left.set(t, left.get(t) - 1); covered.add(c.id); }
    }
    for (const { c, name } of copies) {
      if (covered.has(c.id)) continue;
      const t = L.title(name);
      if ((left.get(t) || 0) > 0) left.set(t, left.get(t) - 1); else out.add(c.id);
    }
    return out;
  }
  // ---------- コンセプトと、主役カードの採用理由 ----------
  // The boxes are rebuilt only when the heroes change, so typing is never interrupted by a redraw.
  let notesFor = null;
  function renderNotes() {
    const box = $('deck-notes-body'), keys = C.heroes(draft), sign = draft.id + '|' + keys.map(k => k + ':' + (C.faceOf(draft, k)?.index || 0)).join('|');
    const conceptBox = $('deck-concept');
    if (document.activeElement !== conceptBox) conceptBox.value = C.concept(draft);
    if (notesFor !== sign) {
      notesFor = sign;
      const list = $('deck-hero-notes'); list.replaceChildren();
      if (!keys.length) list.append(el('p', 'deck-notes-empty', 'カード詳細の☆で主役にすると、そのカードの採用理由をここに書けます。'));
      for (const key of keys) {
        const name = deckTitle(key), row = el('div', 'deck-hero-note');
        const open = button('', 'deck-hero-note-card', () => showDeckCard(key), name + 'の詳細を表示'); open.append(deckImage(key));
        const text = el('textarea', 'deck-hero-note-text'); text.rows = 2; text.maxLength = C.NOTE_MAX; text.dataset.heroKey = key;
        text.placeholder = `${name}の採用理由`; text.setAttribute('aria-label', `${name}の採用理由`);
        text.value = C.heroNote(draft, key);
        text.addEventListener('input', () => { if (!draft) return; C.setHeroNote(draft, key, text.value); updateSaveState(); });
        row.append(open, text); list.append(row);
      }
    } else $('deck-hero-notes').querySelectorAll('.deck-hero-note-text').forEach(t => { if (document.activeElement !== t) t.value = C.heroNote(draft, t.dataset.heroKey); });
    box.dataset.ready = '1';
  }
  function setNotesOpen(open) {
    $('deck-notes-toggle').setAttribute('aria-expanded', String(open));
    $('deck-notes-body').hidden = !open;
  }
  // Build suggestions (deck-share.js): the section shows only for shared decks; a badge marks open ones.
  function setSuggestionCount(n, shared) {
    const count = Math.max(0, Number(n) || 0);
    $('deck-suggest-section').hidden = !shared;
    const badge = $('deck-suggest-new'); badge.hidden = !count; badge.textContent = count ? `新着${count}` : '';
  }
  function setSuggestOpen(open) {
    $('deck-suggest-toggle').setAttribute('aria-expanded', String(open));
    $('deck-suggest-body').hidden = !open;
    $('deck-suggest-section').classList.toggle('is-open', open);
  }
  function updateSearchBadges() {
    if (!draft) return;
    $('deck-search-results').querySelectorAll('[data-card-key]').forEach(node => {
      const n = C.count(draft, node.dataset.cardKey);
      node.title = `${n}枚採用中。左へドラッグして追加、クリックで詳細`;
      node.classList.toggle('is-adopted', n > 0);
      const qty = node.querySelector('.deck-search-qty'), minus = node.querySelector('.deck-step-minus');
      if (qty) qty.textContent = String(n);
      if (minus) minus.disabled = n === 0;
    });
  }
  function clearDrag() {
    activeDrag = null; markReorder(null);
    $('deck-copies').classList.remove('is-drag-over');
    $('deck-catalog').classList.remove('is-remove-over');
  }
  function makeDraggable(node, data, options = {}) {
    node.draggable = true;
    node.addEventListener('dragstart', e => {
      activeDrag = { ...data, deckId: draft.id };
      e.dataTransfer.setData(DRAG_TYPE, JSON.stringify(activeDrag));
      // Only deck copies move; catalog cards are copied in, and dropEffect must match.
      e.dataTransfer.effectAllowed = data.kind === 'deck' ? 'move' : 'copy';
    });
    node.addEventListener('dragend', clearDrag);
    if (options.touch !== false) touchDraggable(node, data);
  }
  // デッキのカード（スマホ）：長押しするとカードの上下に ▲＋1 / ▼−1 が出る。上で1枚増やし、下で1枚減らす（0で外れる）。
  // すぐに指を動かした時は普通のスクロール。カードを探す側も同じ操作（hold-swipe.js）。
  function setupDeckSwipe(grid) {
    const HOLD_MS = 220, MOVE_TOLERANCE = 8, TRIGGER = 44, REORDER = 22;
    let g = null, suppressClick = false;
    const reset = () => {
      if (!g) return;
      clearTimeout(g.timer);
      if (g.ghost) { g.ghost.remove(); document.body.classList.remove('deck-touch-dragging'); markReorder(null); }
      g.el.classList.remove('is-reorder-source');
      g.el.classList.remove('is-swipe-held', 'is-swipe-up', 'is-swipe-down'); g.el.style.transform = '';
      g.el.querySelector('.swipe-hint')?.remove();
      g = null;
    };
    grid.addEventListener('touchstart', e => {
      const tile = e.target.closest('.deck-copy');
      if (!tile || e.touches.length !== 1 || !draft) { reset(); return; }
      const t = e.touches[0];
      g = { el: tile, key: tile.dataset.cardKey, x: t.clientX, y: t.clientY, held: false, dy: 0 };
      g.timer = setTimeout(() => {
        if (!g) return;
        g.held = true; tile.classList.add('is-swipe-held');
        const n = C.count(draft, g.key), hint = el('div', 'swipe-hint'); hint.setAttribute('aria-hidden', 'true');
        hint.append(el('span', 'swipe-up', '▲ ＋1'), el('span', 'swipe-side', '◀ 移動 ▶'), el('span', 'swipe-down', n <= 1 ? '▼ 外す' : '▼ −1'));
        tile.append(hint); navigator.vibrate?.(15);
      }, HOLD_MS);
    }, { passive: true });
    grid.addEventListener('touchmove', e => {
      if (!g) return;
      const t = e.touches[0], dx = t.clientX - g.x, dy = t.clientY - g.y;
      if (!g.held) { if (Math.abs(dx) > MOVE_TOLERANCE || Math.abs(dy) > MOVE_TOLERANCE) reset(); return; }
      e.preventDefault();
      // sliding sideways (before reaching ±1) picks the card up to move it
      if (!g.ghost && Math.abs(dx) > REORDER && Math.abs(dx) > Math.abs(dy) * 1.2 && Math.abs(dy) < TRIGGER) {
        g.el.classList.remove('is-swipe-up', 'is-swipe-down'); g.el.style.transform = ''; g.el.querySelector('.swipe-hint')?.remove();
        g.el.classList.add('is-reorder-source');
        const img = g.el.querySelector('img'); g.ghost = img ? img.cloneNode(false) : el('span', '', '');
        g.ghost.className = 'deck-touch-ghost'; document.body.append(g.ghost); document.body.classList.add('deck-touch-dragging');
        navigator.vibrate?.(10);
      }
      if (g.ghost) {
        g.ghost.style.transform = `translate(${t.clientX - 34}px, ${t.clientY - 48}px)`;
        const under = document.elementFromPoint(t.clientX, t.clientY)?.closest('.deck-copy');
        g.target = under && under !== g.el && grid.contains(under) ? under : null;
        g.after = g.target ? dropSide(g.target, t.clientX) : false;
        markReorder(g.target, g.after);
        const edge = t.clientY < 90 ? -10 : t.clientY > window.innerHeight - 140 ? 10 : 0;
        if (edge) window.scrollBy(0, edge);
        return;
      }
      g.dy = dy;
      const lim = TRIGGER + 16;
      g.el.style.transform = `translateY(${Math.max(-lim, Math.min(dy, lim))}px)`;
      g.el.classList.toggle('is-swipe-up', dy <= -TRIGGER); g.el.classList.toggle('is-swipe-down', dy >= TRIGGER);
    }, { passive: false });
    grid.addEventListener('touchend', () => {
      if (!g) return;
      const { held, dy, key, ghost, target, after } = g; reset();
      if (!held) return;
      suppressClick = true; setTimeout(() => { suppressClick = false; }, 400);
      if (ghost) { if (target) reorder(key, target, after); return; }
      if (Math.abs(dy) >= TRIGGER) stepCard(key, dy < 0 ? 1 : -1);
    });
    grid.addEventListener('touchcancel', reset);
    // a hold-and-swipe must not also open the card detail
    grid.addEventListener('click', e => { if (suppressClick) { e.stopPropagation(); e.preventDefault(); suppressClick = false; } }, true);
    grid.addEventListener('contextmenu', e => { if (e.target.closest('.deck-copy') && 'ontouchstart' in window) e.preventDefault(); });
  }
  // Phones do not drag with HTML5 drag-and-drop, so a long press (about 0.35s) starts a finger drag.
  // Moving the finger before that scrolls the page as usual.
  let touchDrag = null;
  function touchDraggable(node, data) {
    let timer = null, start = null;
    const cancelTimer = () => { if (timer) { clearTimeout(timer); timer = null; } };
    node.addEventListener('touchstart', e => {
      if (e.touches.length !== 1 || touchDrag) return;
      start = { x: e.touches[0].clientX, y: e.touches[0].clientY };
      timer = setTimeout(() => { timer = null; beginTouchDrag(node, data, start); }, 350);
    }, { passive: true });
    node.addEventListener('touchmove', e => {
      const t = e.touches[0];
      if (touchDrag) { e.preventDefault(); moveTouchDrag(t.clientX, t.clientY); return; }
      if (timer && Math.hypot(t.clientX - start.x, t.clientY - start.y) > 8) cancelTimer();
    }, { passive: false });
    const end = e => { cancelTimer(); if (touchDrag) { e.preventDefault(); finishTouchDrag(e.type === 'touchend'); } };
    node.addEventListener('touchend', end);
    node.addEventListener('touchcancel', end);
    node.addEventListener('contextmenu', e => { if (timer || touchDrag) e.preventDefault(); });
  }
  function beginTouchDrag(node, data, at) {
    if (!draft) return;
    activeDrag = { ...data, deckId: draft.id };
    const source = node.querySelector('img'), ghost = source ? source.cloneNode(false) : el('span', '', node.textContent);
    ghost.className = 'deck-touch-ghost';
    document.body.append(ghost);
    touchDrag = { ghost, x: at.x, y: at.y, zone: null, frame: 0 };
    document.body.classList.add('deck-touch-dragging');
    navigator.vibrate?.(15);
    moveTouchDrag(at.x, at.y);
    const scroll = () => {
      if (!touchDrag) return;
      const edge = touchDrag.y < 90 ? -12 : touchDrag.y > window.innerHeight - 160 ? 12 : 0;
      if (edge) { window.scrollBy(0, edge); markZone(); }
      touchDrag.frame = requestAnimationFrame(scroll);
    };
    touchDrag.frame = requestAnimationFrame(scroll);
  }
  function zoneAt(x, y) {
    const target = document.elementFromPoint(x, y), kind = activeDrag?.kind;
    if (!target) return null;
    if (kind === 'catalog' && $('deck-copies').contains(target)) return 'deck';
    if (kind === 'deck' && ($('deck-catalog').contains(target) || $('deck-search-shelf').contains(target))) return 'catalog';
    return null;
  }
  function markZone() {
    const zone = touchDrag.zone = zoneAt(touchDrag.x, touchDrag.y);
    $('deck-copies').classList.toggle('is-drag-over', zone === 'deck');
    $('deck-catalog').classList.toggle('is-remove-over', zone === 'catalog');
  }
  function moveTouchDrag(x, y) {
    touchDrag.x = x; touchDrag.y = y;
    touchDrag.ghost.style.transform = `translate(${x - 34}px, ${y - 48}px)`;
    markZone();
  }
  function finishTouchDrag(drop) {
    const { ghost, zone, frame } = touchDrag, data = activeDrag;
    cancelAnimationFrame(frame); ghost.remove(); touchDrag = null;
    document.body.classList.remove('deck-touch-dragging');
    clearDrag();
    if (!drop || !data) return;
    if (zone === 'deck') addToDeck(data); else if (zone === 'catalog') removeFromDeck(data);
  }
  function addToDeck(data) {
    const card = data?.kind === 'catalog' ? catalog.get(data.key) : null;
    const problem = card && draft && C.addProblem(draft, card);
    if (problem) { feedback(problem, true); return; }
    if (card && draft) { C.add(draft, card); if (data.face) C.setFace(draft, card, faceFor(card, data.face)); renderEditor(); feedback(deckTitle(data.key) + 'を1枚追加しました。' + wantIfUnowned(card)); }
  }
  // 未所持カードモード: while it is on, adding a card also puts the copies I am missing on the wanted list.
  const UNOWNED_KEY = 'tcg_deck_unowned_mode_v1';
  let unownedMode = false;
  function setUnownedMode(on) {
    unownedMode = Boolean(on);
    $('deck-unowned-toggle').setAttribute('aria-pressed', String(unownedMode));
    try { localStorage.setItem(UNOWNED_KEY, unownedMode ? '1' : '0'); } catch (e) { /* not remembered */ }
  }
  // 未所持カードモード: puts every missing copy of the deck on the wanted list at once (what is already there counts).
  const deckNames = () => draft.cards.map(c => (resolved(c.cardKey) || {}).name).filter(Boolean);
  function refreshWantAll(missing) {
    const b = $('deck-want-all'), stores = ownedStores(), L = window.TCGListsCore;
    b.hidden = !unownedMode || !missing || !L || !stores.favorite || !stores.collection; if (b.hidden) return;
    const n = L.wantAllMissing({ ...stores.favorite.map }, stores.collection.map, deckNames());
    b.disabled = !n; b.textContent = n ? `未所持${n}枚をほしいものに追加` : '未所持はほしいものに追加済み';
  }
  function wantAll() {
    const stores = ownedStores(), L = window.TCGListsCore; if (!draft || !L || !stores.favorite || !stores.collection) return;
    const map = stores.favorite.map, before = { ...map }, n = L.wantAllMissing(map, stores.collection.map, deckNames());
    if (!n) return;
    try { stores.favorite.save(); emit('tcg:lists-changed', { list: 'favorite' }); renderEditor(); feedback(`足りない${n}枚をほしいものに追加しました。`); }
    catch (e) { Object.keys(map).forEach(k => delete map[k]); Object.assign(map, before); feedback('ほしいものに保存できませんでした。' + e.message, true); }
  }
  function wantIfUnowned(card) {
    const stores = ownedStores(), L = window.TCGListsCore;
    if (!unownedMode || !draft || !L || !stores.favorite || !stores.collection || !card || !card.name) return '';
    const name = C.title(card), inDeck = draft.cards.filter(c => C.title(resolved(c.cardKey) || {}) === name).length;
    const before = stores.favorite.map[card.name], added = L.wantMissing(stores.favorite.map, stores.collection.map, card.name, inDeck);
    if (!added) return '';
    try { stores.favorite.save(); emit('tcg:lists-changed', { list: 'favorite', name: card.name }); return `足りない${added}枚をほしいものに入れました。`; }
    catch (e) { if (before == null) delete stores.favorite.map[card.name]; else stores.favorite.map[card.name] = before; return 'ほしいものには保存できませんでした。'; }
  }
  // Drag to reorder (mouse: drag onto another card; finger: long press, then slide sideways).
  function markReorder(tile, after) {
    document.querySelectorAll('.deck-copy.is-drop-before, .deck-copy.is-drop-after').forEach(t => t.classList.remove('is-drop-before', 'is-drop-after'));
    if (tile) tile.classList.add(after ? 'is-drop-after' : 'is-drop-before');
  }
  function dropSide(tile, x) { const r = tile.getBoundingClientRect(); return x > r.left + r.width / 2; }
  function reorder(key, tile, after) {
    markReorder(null);
    if (!draft || !tile || !key) return;
    if (!C.moveCard(draft, key, tile.dataset.cardKey, after)) return;
    $('deck-sort').value = draft.sort; renderEditor();
    feedback(deckTitle(key) + 'を移動しました（並び替え：自由）。');
  }
  function removeFromDeck(data) {
    const copy = data?.kind === 'deck' ? draft?.cards.find(c => c.id === data.copyId) : null;
    if (copy) { const name = C.title(resolved(copy.cardKey)); C.remove(draft, copy.id); renderEditor(); feedback(name + 'を1枚外しました。'); }
  }
  function dragData(e) {
    if (!draft) return null;
    try {
      const raw = e.dataTransfer.getData(DRAG_TYPE);
      const data = raw ? JSON.parse(raw) : activeDrag;
      return data && data.deckId === draft.id ? data : null;
    } catch { return null; }
  }
  const showDeckCard = key => showCard(key, C.faceOf(draft, key)?.index);
  let shownFace = 0; // the side the dialog is showing
  function showCard(key, startFace) {
    selected = key; shownFace = 0;
    const card = resolved(key), dialog = $('deck-card-dialog');
    $('deck-dialog-title').textContent = C.title(card);
    $('deck-dialog-code').textContent = C.snapshot(card).product_code;
    const img = $('deck-dialog-image'); img.src = card.image_url || card.image || card.img || ''; img.alt = C.title(card);
    showFaceInfo(card, null);
    // Turning the card over also switches the name, civilization, specs and text to the side shown.
    window.TCGCardFaces?.attach(img, catalog.get(key) || card, { start: startFace || 0, onFace: i => { if (selected === key) { shownFace = i || 0; showFaceInfo(card, i); refreshFaceButton(); } } });
    refreshQuantity(); drawVersions();
    if (!dialog.open) dialog.showModal();
  }
  // バージョン: every printing of the card. For a card in the deck, choosing one changes its copies to that printing.
  function drawVersions() {
    const card = selected && catalog.get(selected), toggle = $('deck-versions-toggle'), box = $('deck-versions');
    const list = card && window.TCGVersions ? window.TCGVersions.of(card, allCards) : [];
    toggle.hidden = list.length < 2; box.replaceChildren();
    if (toggle.hidden) { box.hidden = true; return; }
    const open = toggle.getAttribute('aria-expanded') === 'true'; box.hidden = !open;
    toggle.textContent = `バージョン変更（${list.length}種類）`;
    if (!open) return;
    for (const v of list) {
      const key = C.cardKey(v), n = draft ? C.count(draft, key) : 0, on = key === selected;
      const b = button('', 'deck-version' + (on ? ' is-on' : ''), () => chooseVersion(v), `${C.snapshot(v).product_code}に切り替える`);
      b.setAttribute('aria-pressed', String(on));
      const face = faceFor(v, shownFace);
      b.append(image(face ? { name: v.name, image_url: face.image } : v, '', face ? v : null), el('span', 'deck-version-code', C.snapshot(v).product_code));
      if (n) b.append(el('span', 'deck-version-count', `×${n}`));
      box.append(b);
    }
    const now = box.querySelector('.is-on'); if (now && box.scrollTo) box.scrollTo({ left: now.offsetLeft - 40 });
  }
  // 「このバージョンに合わせる」: for a deck that holds other printings of the card being shown.
  function otherVersions() {
    const card = draft && selected && resolved(selected); if (!card) return [];
    const name = C.title(card);
    return [...new Set(draft.cards.map(c => c.cardKey))].filter(k => k !== selected && C.title(draft.cardSnapshots[k]) === name);
  }
  function refreshAlign() {
    const n = otherVersions().reduce((sum, k) => sum + C.count(draft, k), 0), b = $('deck-align-version');
    b.hidden = !n; b.textContent = `別バージョンの${n}枚もこのバージョンに合わせる`;
  }
  function alignVersions() {
    const keys = otherVersions(), card = keys.length && resolved(selected); if (!card) return;
    const face = C.faceOf(draft, selected)?.index || shownFace;
    try { keys.forEach(k => C.switchVersion(draft, k, card, faceFor(card, face))); }
    catch (e) { feedback(e.message, true); return; }
    renderEditor(); refreshQuantity(); drawVersions();
    feedback(`${C.title(card)}${C.count(draft, selected)}枚を全部 ${C.snapshot(card).product_code} にしました。`);
  }
  // Whole deck: every card that the set of the card being shown also has is changed to its printing from that set.
  // Can be taken back until the deck's cards change again.
  let alignUndo = null;
  const cardsSign = () => JSON.stringify([draft.id, draft.cards.map(c => c.id + c.cardKey)]);
  function setMatches() {
    const card = draft && selected && catalog.get(selected), V = window.TCGVersions; if (!card || !V) return [];
    const list = [...new Set(draft.cards.map(c => c.cardKey))].filter(k => k !== selected).map(k => catalog.get(k)).filter(c => c && C.title(c) !== C.title(card));
    return V.matchSet(list, card, allCards);
  }
  function refreshAlignAll() {
    const b = $('deck-align-all'), card = draft && selected && catalog.get(selected), V = window.TCGVersions, set = card && V ? V.setOf(card) : '';
    const undo = Boolean(alignUndo && draft && alignUndo.sign === cardsSign());
    b.hidden = !undo && (!set || !draft.cards.length); b.disabled = false; if (b.hidden) return;
    if (undo) { b.textContent = 'デッキ全体のバージョンを元に戻す'; return; }
    const n = setMatches().reduce((sum, [from]) => sum + C.count(draft, C.cardKey(from)), 0);
    b.disabled = !n; b.textContent = n ? `デッキ全体を ${set} 版に合わせる（ほか${n}枚）` : `ほかのカードに合わせられる ${set} 版はありません`;
  }
  function alignAll() {
    if (!draft || !selected) return;
    if (alignUndo && alignUndo.sign === cardsSign()) {
      const b = alignUndo.before; alignUndo = null;
      Object.assign(draft, C.clone({ cards: b.cards, cardSnapshots: b.cardSnapshots }));
      ['heroCardKeys', 'coverCardKey', 'heroNotes'].forEach(k => { if (b[k] === undefined) delete draft[k]; else draft[k] = C.clone(b[k]); });
      renderEditor(); refreshQuantity(); drawVersions(); feedback('デッキ全体のバージョンを元に戻しました。'); return;
    }
    const pairs = setMatches(); if (!pairs.length) return;
    const before = C.clone(draft), set = window.TCGVersions.setOf(catalog.get(selected)); let n = 0;
    pairs.forEach(([from, to]) => { const key = C.cardKey(from); n += C.count(draft, key); C.switchVersion(draft, key, to, faceFor(to, C.faceOf(draft, key)?.index)); });
    alignUndo = { before, sign: cardsSign() };
    const rest = draft.cards.filter(c => { const card = catalog.get(c.cardKey); return !card || window.TCGVersions.setOf(card) !== set; }).length;
    renderEditor(); refreshQuantity(); drawVersions();
    feedback(`${n}枚を ${set} 版にしました。` + (rest ? `${set} 版がない${rest}枚はそのままです。` : ''));
  }
  function chooseVersion(card) {
    const key = C.cardKey(card), from = selected, side = shownFace;
    if (!draft || key === from) return;
    const n = C.count(draft, from), scroll = $('deck-card-dialog').scrollTop;
    if (n) {
      try { C.switchVersion(draft, from, card, faceFor(card, C.faceOf(draft, from)?.index)); }
      catch (e) { feedback(e.message, true); return; }
      renderEditor(); feedback(`${n}枚を ${C.snapshot(card).product_code} に変えました。`);
    }
    showCard(key, side); $('deck-card-dialog').scrollTop = scroll;
  }
  // 「この面をデッキに表示」: for a double-sided card in the deck, while another side than the deck's is showing.
  function refreshFaceButton() {
    const card = draft && selected && resolved(selected), b = $('deck-use-face');
    b.hidden = !card || !C.count(draft, selected) || !window.TCGCardFaces?.isDouble(card) || shownFace === (C.faceOf(draft, selected)?.index || 0);
  }
  function applyShownFace() {
    const card = draft && selected && resolved(selected); if (!card) return;
    C.setFace(draft, card, faceFor(card, shownFace)); renderEditor(); refreshFaceButton();
    feedback(`デッキに「${deckTitle(selected)}」の面で表示します。`);
  }
  // index: the side being shown; null shows every face together (twinpacts, one-sided cards).
  function showFaceInfo(card, index) {
    const all = card._faces || buildCardFaces(card), one = index != null && all[index];
    const faces = one ? [all[index]] : all, specs = $('deck-dialog-specs'); specs.replaceChildren();
    $('deck-dialog-title').textContent = one && index > 0 ? all[index].name || `${C.title(card)}（裏面）` : C.title(card);
    const civ = civilizationIcons.find(([name]) => name === faces[0]?.civilizations?.[0]);
    $('deck-dialog-civ').src = `images/icon-civ-${civ?.[1] || 'zero'}.svg`;
    $('deck-dialog-civ').alt = faces[0]?.civilizations?.join(' / ') || '文明';
    faces.forEach((face, i) => {
      const table = el('table', 'deck-spec-table');
      if (all.length > 1) table.append(el('caption', '', `第${(one ? index : i) + 1}面`));
      const row = values => {
        const tr = el('tr');
        values.forEach(([tag, value, span]) => { const cell = el(tag, '', String(value || '—')); if (span) cell.colSpan = span; tr.append(cell); });
        table.append(tr);
      };
      row([['th','タイプ'],['td',face.card_type],['th','パワー'],['td',face.power]]);
      row([['th','レアリティ'],['td',face.rarity],['th','コスト'],['td',face.cost]]);
      row([['th','種族'],['td',face.race,3]]);
      specs.append(table);
    });
    const deckText = faces.map(f => f.text || '').filter(Boolean).join('\n\n') || 'テキスト情報がありません。';
    if (window.TCGCardText) window.TCGCardText.fill($('deck-dialog-text'), deckText); else $('deck-dialog-text').textContent = deckText;
  }
  function refreshQuantity() {
    if (!draft || !selected) return;
    const n = C.count(draft, selected); $('deck-quantity').value = n;
    $('deck-quantity-minus').disabled = n === 0;
    $('deck-set-cover').disabled = n === 0;
    const active = C.isHero(draft, selected);
    $('deck-set-cover').textContent = active ? '★' : '☆';
    $('deck-set-cover').title = n === 0 ? 'デッキに採用すると主役に設定できます' : active ? '主役から外す' : '主役に設定';
    $('deck-set-cover').setAttribute('aria-pressed', String(active));
    refreshFaceButton(); refreshAlign(); refreshAlignAll(); refreshOwned();
  }
  // Collection/favorite live in app.js (keyed by full card name). They are absent in the minimal test host.
  function ownedStores() {
    return {
      collection: typeof userCollection !== 'undefined' && typeof saveCollection === 'function' ? { map: userCollection, save: saveCollection } : null,
      favorite: typeof userFavorite !== 'undefined' && typeof saveFavorite === 'function' ? { map: userFavorite, save: saveFavorite } : null
    };
  }
  function refreshOwned() {
    const stores = ownedStores(), card = selected && resolved(selected);
    for (const kind of ['collection', 'favorite']) {
      const store = stores[kind];
      $(`deck-${kind}-control`).hidden = !store || !card;
      if (!store || !card) continue;
      const n = Number(store.map[card.name]) || 0;
      $(`deck-${kind}-count`).textContent = String(n);
      $(`deck-${kind}-minus`).disabled = n === 0;
    }
  }
  function changeOwned(kind, delta) {
    const store = ownedStores()[kind], card = selected && resolved(selected);
    if (!store || !card) return;
    const n = Math.max(0, (Number(store.map[card.name]) || 0) + delta);
    if (n > 999) return;
    if (n === 0) delete store.map[card.name]; else store.map[card.name] = n;
    try { store.save(); feedback(`${C.title(card)}：${kind === 'collection' ? 'コレクション' : 'ほしいもの'} ${n}枚`); }
    catch (e) { feedback('保存できませんでした。' + e.message, true); }
    refreshOwned();
  }
  // Adds every card in the deck to the collection: the deck's count is added to what is already owned.
  function addDeckToCollection() {
    const store = ownedStores().collection;
    if (!draft || !store) return;
    const counts = new Map();
    for (const copy of draft.cards) { const card = resolved(copy.cardKey); if (card && card.name) counts.set(card.name, (counts.get(card.name) || 0) + 1); }
    if (!counts.size) { feedback('デッキにカードがありません。', true); return; }
    const total = [...counts.values()].reduce((a, b) => a + b, 0);
    if (!window.confirm(`このデッキのカード ${total}枚（${counts.size}種類）をコレクションに足しますか？\n今の所持枚数に、デッキの枚数をそのまま足します。`)) return;
    const before = { ...store.map };
    for (const [name, n] of counts) store.map[name] = Math.min(999, (Number(store.map[name]) || 0) + n);
    try { store.save(); feedback(`コレクションに${total}枚（${counts.size}種類）を登録しました。`); }
    catch (e) { Object.keys(store.map).forEach(k => { if (!(k in before)) delete store.map[k]; }); Object.assign(store.map, before); feedback('保存できませんでした。' + e.message, true); }
    refreshOwned();
  }
  function changeQuantity(n) {
    if (!draft || !selected) return;
    const card = resolved(selected);
    const extra = n - C.count(draft, selected), more = extra > 0, problem = more && C.addProblem(draft, card, extra);
    if (problem) { feedback(problem, true); refreshQuantity(); return; }
    const fresh = more && !C.count(draft, selected); // first copy: the side that is showing
    try { C.setQuantity(draft, card, n); if (fresh) C.setFace(draft, card, faceFor(card, shownFace)); const note = more ? wantIfUnowned(card) : ''; renderEditor(); refreshQuantity(); feedback(C.title(card) + 'の採用枚数を変更しました。' + note); }
    catch (e) { feedback(e.message, true); refreshQuantity(); }
  }
  function stepCard(key, delta, face) {
    if (!draft) return;
    const card = catalog.get(key) || resolved(key), n = C.count(draft, key) + delta;
    if (!card || n < 0) return;
    const problem = delta > 0 && C.addProblem(draft, card, delta);
    if (problem) { feedback(problem, true); return; }
    try { C.setQuantity(draft, card, n); if (delta > 0 && face) C.setFace(draft, card, faceFor(card, face)); renderEditor(); feedback(`${n ? deckTitle(key) : C.title(card)}：${n}枚` + (delta > 0 && wantIfUnowned(card) || '').replace(/^(?=.)/, '。')); }
    catch (e) { feedback(e.message, true); }
  }
  const CIV_ORDER = ['光', '水', '闇', '火', '自然', 'ゼロ'];
  function cardFacts(key) {
    const card = resolved(key) || {};
    const faces = card._faces || (typeof buildCardFaces === 'function' && card.name ? buildCardFaces(card) : []);
    const civs = card._civList || [...new Set(faces.flatMap(f => (f.civilizations || []).flatMap(c => String(c).split('/'))).filter(Boolean))];
    const types = [...new Set(faces.map(f => String(f.card_type || '')).filter(Boolean))];
    const has = word => types.some(t => t.includes(word));
    const type = has('クリーチャー') && has('呪文') ? 'ツインパクト' : has('クリーチャー') ? 'クリーチャー' : has('呪文') ? '呪文' : types.length ? 'その他' : '不明';
    return { cost: C.cost(card), civs, type };
  }
  function renderStats() {
    const box = $('deck-stats');
    box.replaceChildren();
    if (!draft || !draft.cards.length) { box.append(el('p', 'deck-stats-empty', 'カードを入れるとコスト分布・文明・種類を表示します。')); return; }
    const buckets = Array(11).fill(0), civCount = new Map(), typeCount = new Map();
    let sum = 0, known = 0, multi = 0, unknownCiv = 0;
    for (const copy of C.zoneCopies(draft, 'main')) {
      const f = cardFacts(copy.cardKey);
      if (f.cost !== Number.MAX_SAFE_INTEGER) { buckets[Math.min(f.cost, 10)]++; sum += f.cost; known++; }
      if (!f.civs.length) unknownCiv++;
      if (f.civs.length > 1) multi++;
      f.civs.forEach(c => civCount.set(c, (civCount.get(c) || 0) + 1));
      typeCount.set(f.type, (typeCount.get(f.type) || 0) + 1);
    }
    const max = Math.max(...buckets, 1);
    const curve = el('div', 'deck-stat deck-stat-curve');
    curve.append(el('span', 'deck-stat-label', 'コスト'));
    const bars = el('div', 'deck-curve');
    bars.setAttribute('role', 'img');
    bars.setAttribute('aria-label', 'コスト分布：' + buckets.map((n, i) => `${i === 10 ? '10以上' : i}コスト${n}枚`).join('、'));
    buckets.forEach((n, i) => {
      const col = el('div', 'deck-curve-col'); col.title = `${i === 10 ? '10以上' : i}コスト：${n}枚`;
      const h = n ? Math.max(8, n / max * 100) : 0;
      const bar = el('span', 'deck-curve-bar'); bar.setAttribute('style', `height:${h}%`);
      const track = el('span', 'deck-curve-track'); track.append(bar);
      // the count is written on the bar (top end); a short bar gets it just above instead
      if (n) { const num = el('span', 'deck-curve-n' + (h >= 55 ? ' is-in' : ''), String(n)); num.setAttribute('aria-hidden', 'true');
        num.setAttribute('style', h >= 55 ? `bottom:calc(${h}% - 12px)` : `bottom:${h}%`); track.append(num); }
      col.append(track, el('span', 'deck-curve-x', i === 10 ? '10+' : String(i)));
      bars.append(col);
    });
    curve.append(bars, el('span', 'deck-stat-sub', known ? `平均 ${(sum / known).toFixed(1)}` : '平均 —'));
    const civ = el('div', 'deck-stat deck-stat-civ');
    civ.append(el('span', 'deck-stat-label', '文明'));
    const civList = el('ul', 'deck-civ-counts');
    const civNames = [...CIV_ORDER.filter(c => civCount.has(c)), ...[...civCount.keys()].filter(c => !CIV_ORDER.includes(c))];
    civNames.forEach(name => {
      const li = el('li'), icon = civilizationIcons.find(([n]) => n === name);
      if (icon) { const img = el('img'); img.src = `images/icon-civ-${icon[1]}.svg`; img.alt = name; li.append(img); }
      else li.append(el('span', '', name));
      li.append(el('span', 'deck-civ-n', String(civCount.get(name))));
      li.title = `${name}：${civCount.get(name)}枚`;
      civList.append(li);
    });
    if (multi) { const li = el('li', 'deck-civ-multi', `多色 ${multi}`); li.title = '2つ以上の文明を持つカード'; civList.append(li); }
    if (unknownCiv) civList.append(el('li', 'deck-civ-unknown', `不明 ${unknownCiv}`));
    civ.append(civList);
    const type = el('div', 'deck-stat deck-stat-type');
    type.append(el('span', 'deck-stat-label', '種類'));
    const typeList = el('ul', 'deck-type-counts');
    ['クリーチャー', '呪文', 'ツインパクト', 'その他', '不明'].filter(t => typeCount.has(t)).forEach(t => {
      const li = el('li'); li.append(el('span', '', t), el('b', '', String(typeCount.get(t)))); typeList.append(li);
    });
    type.append(typeList);
    box.append(curve, civ, type);
  }
  function setPane(pane) {
    $('deck-workspace').dataset.pane = pane;
    $('deck-workspace').setAttribute('data-pane', pane);
    $('deck-tab-adopted').setAttribute('aria-pressed', String(pane === 'adopted'));
    $('deck-tab-catalog').setAttribute('aria-pressed', String(pane === 'catalog'));
    placeCatalog();
    if (typeof window.scrollTo === 'function') window.scrollTo(0, 0);
  }
  // On phones the デッキ tab also holds the card search, in a fold-out shelf above 構築提案,
  // so cards can be dragged into the deck without switching tabs. The カードを探す tab still shows it full screen.
  const phoneQuery = window.matchMedia?.('(max-width: 768px)');
  function placeCatalog() {
    if (!phoneQuery) return;
    const cat = $('deck-catalog'), body = $('deck-search-shelf-body'), ws = $('deck-workspace');
    const target = phoneQuery.matches && ws.dataset.pane !== 'catalog' ? body : ws;
    if (cat.parentElement !== target) target.append(cat);
  }
  function setShelfOpen(open) {
    $('deck-search-shelf-toggle').setAttribute('aria-expanded', String(open));
    $('deck-search-shelf-body').hidden = !open;
    $('deck-search-shelf').classList.toggle('is-open', open);
  }
  // Extra keyword boxes, same rules as the search screen: boxes are OR, words inside a box are AND.
  function addSubRow(focus) {
    const row = el('div', 'deck-sub-row'), type = el('select', 'deck-sub-type');
    [['all', 'すべて'], ['name', '名前'], ['text', 'テキスト'], ['race', '種族']].forEach(([value, text]) => { const o = el('option', '', text); o.value = value; type.append(o); });
    type.setAttribute('aria-label', '探す対象');
    const input = el('input', 'deck-sub-input'); input.placeholder = '追加キーワード'; input.autocomplete = 'off'; input.setAttribute('aria-label', '追加キーワード');
    const remove = button('✕', 'deck-sub-remove', () => {
      if ($('deck-sub-rows').querySelectorAll('.deck-sub-row').length > 1) row.remove(); else input.value = '';
      requestSearch();
    }, 'この枠を削除');
    type.addEventListener('change', requestSearch); input.addEventListener('input', requestSearch);
    row.append(type, input, remove); $('deck-sub-rows').append(row);
    if (focus) input.focus();
  }
  let typeFilter = null;
  function filters() {
    const number = id => $('deck-' + id).value === '' ? NaN : parseInt($('deck-' + id).value, 10);
    const keywords = s => s.trim().split(/\s+/).map(normalizeQuery).filter(Boolean);
    const slideConditions = [...$('deck-sub-rows').querySelectorAll('.deck-sub-row')].map(row => ({
      type: row.querySelector('.deck-sub-type').value || 'all', keywords: keywords(row.querySelector('.deck-sub-input').value) })).filter(c => c.keywords.length);
    return { normalizedKeywords: keywords($('deck-query').value), slideConditions,
      selectedCivs: [...$('deck-civ-filters').querySelectorAll('[aria-pressed="true"]')].map(b => b.dataset.civ),
      matchMode: $('deck-civ-match').value, costMin: number('cost-min'), costMax: number('cost-max'), powerMin: number('power-min'), powerMax: number('power-max'),
      ...(typeFilter ? typeFilter.get() : {}) };
  }
  // Order of the search results. A card with several faces sorts by its highest value going down and its lowest
  // going up; cards without a value (no power, for example) come last either way. Ties: newest first.
  const SEARCH_SORT_KEY = 'tcg_deck_search_sort_v1';
  const faceValues = (card, field) => (card._faces || buildCardFaces(card)).map(f => parseInt(f[field], 10)).filter(n => !Number.isNaN(n));
  const byId = (a, b) => Number(b.id || 0) - Number(a.id || 0);
  const byValue = (field, down) => cards => cards.map(card => { const v = faceValues(card, field); return { card, v: v.length ? Math[down ? 'max' : 'min'](...v) : null }; })
    .sort((a, b) => (a.v === null) - (b.v === null) || (down ? b.v - a.v : a.v - b.v) || byId(a.card, b.card)).map(x => x.card);
  const SEARCH_SORTS = { 'release-new': cards => cards, 'release-old': cards => cards.slice().reverse(),
    'cost-desc': byValue('cost', true), 'cost-asc': byValue('cost', false), 'power-desc': byValue('power', true), 'power-asc': byValue('power', false) };
  function renderSearch() {
    const back = window.TCGKeepImages?.($('deck-search-results'));
    drawSearch(); back?.();
  }
  function drawSearch() {
    if (!draft) return;
    const results = $('deck-search-results'); window.TCGEndless?.stop(results); results.replaceChildren();
    if (!allCards.length) { $('deck-search-count').textContent = 'カードデータを読み込み中'; results.append(el('p', 'deck-search-empty', '読み込みが終わらない場合は、ページを再読み込みしてください。')); return; }
    const f = filters();
    if ((!Number.isNaN(f.costMin) && !Number.isNaN(f.costMax) && f.costMin > f.costMax) || (!Number.isNaN(f.powerMin) && !Number.isNaN(f.powerMax) && f.powerMin > f.powerMax)) {
      $('deck-search-count').textContent = '範囲を確認してください'; results.append(el('p','deck-search-empty','下限が上限を超えています。')); return;
    }
    let filtered = allCards.filter(card => matchesCardSearchFilters(card, f)).sort(byId);
    if ($('deck-unique').checked && window.TCGVersions) filtered = window.TCGVersions.unique(filtered, allCards); // the oldest ordinary printing
    filtered = (SEARCH_SORTS[$('deck-search-sort').value] || SEARCH_SORTS['release-new'])(filtered);
    $('deck-search-count').textContent = `${filtered.length.toLocaleString()}件`;
    if (!filtered.length) results.append(el('p', 'deck-search-empty', '一致するカードがありません。'));
    const tile = card => {
      const face = typeof matchedFaceIndex === 'function' ? matchedFaceIndex(card, f.normalizedKeywords) : 0; // the side that matched
      const faceName = (face && (card._faces[face] || {}).name) || C.title(card);
      const key = C.cardKey(card), item = el('div', 'deck-search-card'); item.dataset.cardKey = key;
      const add = button('', 'deck-search-add', () => showCard(key, face), faceName + 'の詳細を表示');
      makeDraggable(add, { kind: 'catalog', key, face }, { touch: false }); // fingers: long press + up/down instead
      add.dataset.face = String(face || 0);
      const pic = image(face ? { name: card.name, image_url: window.TCGCardFaces.faceImage(card, face) } : card, '', face ? card : null);
      add.append(pic,
        el('span', 'deck-search-code', C.snapshot(card).product_code), el('span', 'deck-search-name', faceName));
      // Steppers are shown only on narrow screens, where dragging between stacked panes is impractical.
      const steps = el('div', 'deck-search-steps');
      steps.append(button('−', 'deck-step-btn deck-step-minus', () => stepCard(key, -1), C.title(card) + 'を1枚減らす'),
        el('span', 'deck-search-qty', '0'),
        button('＋', 'deck-step-btn deck-step-plus', () => stepCard(key, 1, pic.dataset.front ? 0 : face), C.title(card) + 'を1枚増やす'));
      item.append(add, steps);
      return item;
    };
    if (!filtered.length) return;
    if (window.TCGEndless) window.TCGEndless.fill(results, filtered, tile, { after: updateSearchBadges });
    else { filtered.slice(0, 60).forEach(card => results.append(tile(card))); updateSearchBadges(); }
  }
  function requestSearch() { clearTimeout(queryTimer); queryTimer = setTimeout(renderSearch, 160); }
  function setQuery(query) { $('deck-query').value = query; requestSearch(); }
  function indexCatalog() { catalog = new Map(allCards.map(card => [C.cardKey(card), card])); C.setTypeLookup(key => catalog.get(key)?.card_type); C.setLimits(allCards); if (draft) { renderSearch(); renderEditor(); } else if (!$('deck-list-view').hidden) renderList(); }
  function init() {
    document.querySelectorAll('[data-tab="deck"]').forEach(b => b.addEventListener('click', () => switchView('deck')));
    civilizationIcons.forEach(([name, icon]) => {
      const b = button('', 'deck-civ-btn', () => { b.setAttribute('aria-pressed', String(b.getAttribute('aria-pressed') !== 'true')); requestSearch(); }, name);
      b.dataset.civ = name; b.setAttribute('aria-pressed','false');
      const img = el('img'); img.src = `images/icon-civ-${icon}.svg`; img.alt = ''; b.append(img); $('deck-civ-filters').append(b);
    });
    $('deck-create').addEventListener('click', () => openEditor());
    $('deck-stats-toggle').addEventListener('click', () => {
      const open = $('deck-stats-toggle').getAttribute('aria-expanded') !== 'true';
      $('deck-stats-toggle').setAttribute('aria-expanded', String(open));
      $('deck-stats').hidden = !open;
    });
    $('deck-to-collection').addEventListener('click', addDeckToCollection);
    $('deck-tab-adopted').addEventListener('click', () => setPane('adopted'));
    $('deck-tab-catalog').addEventListener('click', () => setPane('catalog'));
    $('deck-header-save').addEventListener('click', save);
    $('deck-back').addEventListener('click', () => askLeave(() => { closeDialog(); openList(); }));
    $('deck-name').addEventListener('input', () => { draft.name = $('deck-name').value; updateSaveState(); });
    $('deck-sort').addEventListener('change', () => { draft.sort = $('deck-sort').value; renderEditor(); });
    $('deck-options-toggle').addEventListener('click', () => { const open = $('deck-filter-options').hidden; $('deck-filter-options').hidden = !open; $('deck-options-toggle').setAttribute('aria-expanded', String(open)); });
    addSubRow(false);
    $('deck-sub-add').addEventListener('click', () => addSubRow(true));
    $('deck-search-shelf-toggle').addEventListener('click', () => setShelfOpen($('deck-search-shelf-toggle').getAttribute('aria-expanded') !== 'true'));
    phoneQuery?.addEventListener?.('change', placeCatalog);
    ['query','cost-min','cost-max','power-min','power-max'].forEach(name => $('deck-'+name).addEventListener('input', () => { if (name === 'query') $('search-input').value = $('deck-query').value; requestSearch(); }));
    ['civ-match','unique'].forEach(name => $('deck-'+name).addEventListener('change', requestSearch));
    // 詳細条件の「カードタイプ」（文明の条件の上）
    if (typeof createCardTypeFilter === 'function') {
      typeFilter = createCardTypeFilter(requestSearch);
      const civLabel = $('deck-civ-match').closest?.('label');
      if (civLabel && civLabel.before) civLabel.before(typeFilter.node);
    }
    $('deck-reset-filters').addEventListener('click', () => {
      typeFilter?.reset();
      ['query','cost-min','cost-max','power-min','power-max'].forEach(name => $('deck-'+name).value = '');
      $('deck-sub-rows').replaceChildren(); addSubRow(false);
      $('search-input').value = ''; $('deck-unique').checked = false; $('deck-civ-match').value = 'or';
      $('deck-civ-filters').querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed','false'));
      renderSearch();
    });
    try { const saved = localStorage.getItem(SEARCH_SORT_KEY); if (SEARCH_SORTS[saved]) $('deck-search-sort').value = saved; } catch (e) { /* newest first */ }
    $('deck-search-sort').addEventListener('change', () => {
      try { localStorage.setItem(SEARCH_SORT_KEY, $('deck-search-sort').value); } catch (e) { /* not remembered */ }
      $('deck-search-results').scrollTop = 0; $('deck-search-results').scrollLeft = 0; renderSearch();
    });
    $('deck-dialog-close').addEventListener('click', closeDialog);
    $('deck-card-dialog').addEventListener('close', () => { selected = null; });
    $('deck-card-dialog').addEventListener('click', e => { if (e.target === $('deck-card-dialog')) { const r = e.target.getBoundingClientRect(); if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) closeDialog(); } });
    $('deck-use-face').addEventListener('click', applyShownFace);
    $('deck-align-version').addEventListener('click', alignVersions);
    $('deck-align-all').addEventListener('click', alignAll);
    $('deck-versions-toggle').addEventListener('click', () => { $('deck-versions-toggle').setAttribute('aria-expanded', String($('deck-versions-toggle').getAttribute('aria-expanded') !== 'true')); drawVersions(); });
    $('deck-quantity-minus').addEventListener('click', () => changeQuantity(C.count(draft, selected) - 1));
    $('deck-quantity-plus').addEventListener('click', () => changeQuantity(C.count(draft, selected) + 1));
    $('deck-quantity').addEventListener('change', e => changeQuantity(e.target.value === '' ? NaN : Number(e.target.value)));
    $('deck-set-cover').addEventListener('click', () => {
      if (!draft || !selected) return;
      try { const on = C.toggleHero(draft, selected); renderEditor(); refreshQuantity(); feedback(C.title(resolved(selected)) + (on ? 'を主役に設定しました。' : 'を主役から外しました。')); }
      catch (e) { feedback(e.message, true); }
    });
    ['collection', 'favorite'].forEach(kind => {
      $(`deck-${kind}-minus`).addEventListener('click', () => changeOwned(kind, -1));
      $(`deck-${kind}-plus`).addEventListener('click', () => changeOwned(kind, 1));
    });
    $('deck-suggest-toggle').addEventListener('click', () => setSuggestOpen($('deck-suggest-toggle').getAttribute('aria-expanded') !== 'true'));
    $('deck-notes-toggle').addEventListener('click', () => setNotesOpen($('deck-notes-toggle').getAttribute('aria-expanded') !== 'true'));
    $('deck-concept').addEventListener('input', () => { if (!draft) return; C.setConcept(draft, $('deck-concept').value); updateSaveState(); });
    try { unownedMode = localStorage.getItem(UNOWNED_KEY) === '1'; } catch (e) { /* off */ }
    $('deck-unowned-toggle').setAttribute('aria-pressed', String(unownedMode));
    $('deck-want-all').addEventListener('click', wantAll);
    $('deck-unowned-toggle').addEventListener('click', () => {
      setUnownedMode(!unownedMode); renderEditor();
      feedback(unownedMode ? '未所持カードモードをオンにしました。持っていないカードは薄いグレーで表示し、追加したときに足りない枚数をほしいものに入れます。' : '未所持カードモードをオフにしました。持っているかどうかは区別しません。');
    });
    // the collection changed elsewhere (registered, scanned, a hand-over finished, another device)
    ['tcg:collection-saved', 'tcg:lists-changed', 'tcg:data-synced'].forEach(type => document.addEventListener(type, () => {
      if (draft && unownedMode && !touchDrag && !$('deck-editor-view').hidden) renderEditor();
    }));
    const grid = $('deck-copies'), catalogPane = $('deck-catalog');
    setupDeckSwipe(grid);
    // 「カードを探す」側（スマホ）：長押しして上で1枚入れる、下で1枚抜く。
    window.TCGHoldSwipe?.attach($('deck-search-results'), {
      selector: '.deck-search-add',
      hint: node => { const key = node.closest('[data-card-key]')?.dataset.cardKey, n = draft && key ? C.count(draft, key) : 0;
        return { up: '▲ ＋1', down: n ? (n <= 1 ? '▼ 外す' : '▼ −1') : '▼ 0枚', downOff: !n }; },
      step: (node, dir) => { const key = node.closest('[data-card-key]')?.dataset.cardKey; if (!key || !draft) return;
        if (dir > 0) stepCard(key, 1, Number(node.dataset.face) || 0); else if (C.count(draft, key) > 0) stepCard(key, -1); }
    });
    grid.addEventListener('dragover', e => {
      if (activeDrag?.kind === 'catalog') { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; grid.classList.add('is-drag-over'); }
      if (activeDrag?.kind === 'deck') {
        const tile = e.target?.closest?.('.deck-copy'), src = draft?.cards.find(c => c.id === activeDrag.copyId);
        if (!tile || !src || tile.dataset.cardKey === src.cardKey) { markReorder(null); return; }
        e.preventDefault(); e.dataTransfer.dropEffect = 'move'; markReorder(tile, dropSide(tile, e.clientX));
      }
    });
    grid.addEventListener('dragleave', e => { if (!grid.contains(e.relatedTarget)) grid.classList.remove('is-drag-over'); });
    grid.addEventListener('drop', e => {
      e.preventDefault(); e.stopPropagation();
      const data = dragData(e);
      if (data?.kind === 'deck') {
        const tile = e.target?.closest?.('.deck-copy'), src = draft?.cards.find(c => c.id === data.copyId);
        clearDrag(); if (tile && src) reorder(src.cardKey, tile, dropSide(tile, e.clientX)); else markReorder(null);
        return;
      }
      clearDrag(); addToDeck(data);
    });
    catalogPane.addEventListener('dragover', e => {
      if (activeDrag?.kind === 'deck') { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; catalogPane.classList.add('is-remove-over'); }
    });
    catalogPane.addEventListener('dragleave', e => { if (!catalogPane.contains(e.relatedTarget)) catalogPane.classList.remove('is-remove-over'); });
    catalogPane.addEventListener('drop', e => {
      e.preventDefault(); e.stopPropagation();
      const data = dragData(e);
      clearDrag(); removeFromDeck(data);
    });
    document.addEventListener('tcg:cards-loaded', indexCatalog);
    window.addEventListener('beforeunload', e => { if (isDirty()) { e.preventDefault(); e.returnValue = ''; } });
    window.addEventListener('storage', e => { if (e.key === C.STORAGE_KEY || e.key === null) { if (draft) feedback('別のタブで保存データが変更されました。保存時に競合を確認します。', true); else { loadStore(); renderList(); } } });
    document.addEventListener('keydown', e => { if (draft && document.body.classList.contains('deck-mode') && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); save(); } });
    indexCatalog(); loadStore();
  }
  // Entry points for the home screen: show the deck screen first, then open the editor.
  function openDeck(id) {
    switchView('deck');
    if (!document.body.classList.contains('deck-mode') || draft) return;
    const deck = decks.find(d => d.id === id);
    if (deck) openEditor(deck); else feedback('デッキが見つかりません。', true);
  }
  function createDeck() {
    switchView('deck');
    if (document.body.classList.contains('deck-mode') && !draft && !storageError) openEditor();
  }
  // New unsaved deck that starts with the given cards (e.g. cards attached in chat).
  function createDeckWith(cards) {
    createDeck();
    if (!draft) return false;
    const list = (cards || []).filter(card => card && !C.addProblem(draft, card) && C.add(draft, card));
    renderEditor();
    feedback(`${list.length}種類のカードを入れた新しいデッキです。デッキ名を付けて保存してください。`);
    return true;
  }
  // Cloud save brought in other decks: refresh the list, but never touch a deck being edited.
  document.addEventListener('tcg:data-synced', e => {
    if (!e.detail || !e.detail.decks || draft) return;
    if (!$('deck-list-view').hidden) { loadStore(); renderList(); }
  });
  // ---------- for deck sharing (deck-share.js) ----------
  // Replaces a stored deck (e.g. a newer version saved by a co-editor). If it is open and has no
  // unsaved changes, the editor shows the new version; with unsaved changes it is left alone.
  function replaceStored(deck) {
    try {
      if (storageError) throw new Error(storageError);
      const current = C.read(localStorage), i = current.findIndex(d => d.id === deck.id);
      if (i < 0) current.push(deck); else current[i] = deck;
      C.write(localStorage, current); window.TCGSync?.schedule(); decks = current;
      if (draft && draft.id === deck.id && !isDirty()) {
        draft = C.clone(deck); loadedVersion = JSON.stringify(deck); savedSignature = JSON.stringify(draft);
        $('deck-name').value = draft.name; $('deck-sort').value = draft.sort; renderEditor();
      } else if (!draft && !$('deck-list-view').hidden) renderList();
      return true;
    } catch (e) { feedback('デッキを更新できませんでした。' + e.message, true); return false; }
  }
  // Live co-editing: the open deck becomes `deck` (already merged with my unsaved edits), stored
  // and treated as saved. The name box is left alone while the user is typing in it.
  function applyMerged(deck) {
    try {
      if (storageError) throw new Error(storageError);
      if (!draft || draft.id !== deck.id) return replaceStored(deck);
      const current = C.read(localStorage), i = current.findIndex(d => d.id === deck.id);
      if (i < 0) current.push(deck); else current[i] = deck;
      C.write(localStorage, current); window.TCGSync?.schedule(); decks = current;
      // "Typing" = the name box has focus and holds an unsaved name (not just focused on open).
      const savedName = savedSignature ? JSON.parse(savedSignature).name : null;
      const typing = document.activeElement === $('deck-name') && draft && draft.name !== savedName;
      draft = C.clone(deck); loadedVersion = JSON.stringify(deck); savedSignature = JSON.stringify(draft);
      if (typing) draft.name = $('deck-name').value; else $('deck-name').value = draft.name;
      $('deck-sort').value = draft.sort; renderEditor();
      return true;
    } catch (e) { feedback('デッキを更新できませんでした。' + e.message, true); return false; }
  }
  // Runs fn on the open deck (e.g. adopting a suggestion), then redraws.
  function editDraft(fn) {
    if (!draft) return false;
    fn(draft, { C, resolved }); renderEditor(); return true;
  }
  function openStored(id) { const deck = (loadStore(), decks.find(d => d.id === id)); if (deck) { switchView('deck'); openEditor(deck); } return Boolean(deck); }
  window.TCGDeckUI = { beforeNavigation, openList, isEditing: () => Boolean(draft), setQuery, openDeck, createDeck, createDeckWith, renderList: () => { if (!draft && !$('deck-list-view').hidden) renderList(); },
    current: () => (draft ? C.clone(draft) : null), isDirty, save, replaceStored, applyMerged, editDraft, setSuggestionCount, setSuggestOpen, showCard: key => { if (draft) showDeckCard(key); }, hasCard: key => catalog.has(key), openStored, feedback,
    stored: () => { try { return C.read(localStorage); } catch (e) { return []; } } };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
