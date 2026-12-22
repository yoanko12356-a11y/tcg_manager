/* Tips: a small note shown once (phones only) the first time a screen with a hidden gesture opens.
   TCGTips.show(id, text) – shown only if that tip was never closed on this device. */
(function () {
  'use strict';
  const KEY = 'tcg_tips_seen_v1';
  const touch = () => matchMedia('(pointer: coarse)').matches;
  let seen;
  try { seen = new Set(JSON.parse(localStorage.getItem(KEY) || '[]')); } catch (e) { seen = new Set(); }
  let box = null, current = null;

  function close() {
    if (!box) return;
    if (current) { seen.add(current); try { localStorage.setItem(KEY, JSON.stringify([...seen])); } catch (e) { /* shown again next time */ } }
    box.classList.remove('on'); current = null;
  }
  function show(id, text) {
    if (!touch() || seen.has(id) || current === id) return;
    if (!box) {
      box = document.createElement('div'); box.className = 'tcg-tip'; box.setAttribute('role', 'status');
      box.innerHTML = '<span class="tcg-tip-label">Tips</span><p class="tcg-tip-text"></p><button type="button" class="tcg-tip-ok">わかった</button>';
      box.querySelector('.tcg-tip-ok').addEventListener('click', close);
      document.body.append(box);
    }
    current = id;
    box.querySelector('.tcg-tip-text').textContent = text;
    requestAnimationFrame(() => box.classList.add('on'));
  }

  const TIPS = {
    collection: 'カードを長押しして上にずらすと1枚増える、下にずらすと1枚減るよ。',
    favorite: 'カードを長押しして上にずらすと、ほしい枚数が1枚増える。下にずらすと1枚減るよ。',
    deck: 'カードを長押しして上にずらすと＋1、下で−1。「カードを探す」側は横にずらすと引っぱれるよ。'
  };
  // Screens: the collection / wanted list (body classes) and the deck editor.
  function check() {
    const b = document.body.classList;
    if (b.contains('collection-mode')) show('collection', TIPS.collection);
    else if (b.contains('favorite-mode')) show('favorite', TIPS.favorite);
    else {
      const ed = document.getElementById('deck-editor-view');
      if (b.contains('deck-mode') && ed && !ed.hidden) show('deck', TIPS.deck);
      else if (current) { box.classList.remove('on'); current = null; } // left the screen: show it next time
    }
  }
  function start() {
    const watch = new MutationObserver(() => setTimeout(check, 300));
    watch.observe(document.body, { attributes: true, attributeFilter: ['class'] });
    const ed = document.getElementById('deck-editor-view');
    if (ed) watch.observe(ed, { attributes: true, attributeFilter: ['hidden'] });
    check();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();

  window.TCGTips = { show, close };
})();
