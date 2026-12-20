/* Long card lists: draws one page at a time and adds the next one just before the end is reached,
   so there is no 「さらに表示」 button. Works in any scrolling box, sideways ones included. */
(function () {
  'use strict';
  const watching = new WeakMap();
  function stop(box) { const o = watching.get(box); if (o) { o.disconnect(); watching.delete(box); } }
  // Calls next() once when any of the last tiles of box comes into view.
  function watch(box, next) {
    stop(box);
    const tiles = [...box.children].slice(-12);
    if (!tiles.length) return;
    const o = new IntersectionObserver(entries => { if (entries.some(e => e.isIntersecting)) { stop(box); next(); } });
    tiles.forEach(t => o.observe(t)); watching.set(box, o);
  }
  // Empties box and fills it with draw(item) → element. opts: page (60), shown (how many to draw at first),
  // after() each time tiles were added, count(n) with how many are shown now.
  function fill(box, items, draw, opts = {}) {
    const page = opts.page || 60;
    let at = 0;
    stop(box); box.replaceChildren();
    const add = n => {
      const end = typeof IntersectionObserver === 'function' ? Math.min(items.length, at + n) : items.length;
      items.slice(at, end).forEach(item => box.append(draw(item)));
      at = end;
      if (opts.count) opts.count(at);
      if (opts.after) opts.after();
      if (at < items.length) watch(box, () => add(page));
    };
    add(Math.max(page, opts.shown || 0));
  }
  window.TCGEndless = { fill, watch, stop };
})();
