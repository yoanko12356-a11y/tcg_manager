/* Long press, then slide up for +1 / down for −1 (phones). Same feel as the collection and deck cards.
   TCGHoldSwipe.attach(container, {
     selector: '.tile',                         // the cards inside container
     hint: el => ({ up: '▲ ＋1', down: '▼ −1', downOff: false }),
     step: (el, dir) => {}                      // dir = +1 (slid up) or −1 (slid down)
   })
   A tap that is not a long press still works as a normal tap. */
(function () {
  'use strict';
  const HOLD_MS = 260, MOVE_TOLERANCE = 8, TRIGGER = 44;

  function attach(container, opts) {
    let g = null, suppressClick = false;
    const reset = () => {
      if (!g) return;
      clearTimeout(g.timer);
      g.el.classList.remove('is-swipe-held', 'is-swipe-up', 'is-swipe-down');
      g.el.style.transform = '';
      g.el.querySelector(':scope > .hold-swipe-hint')?.remove();
      g = null;
    };
    container.addEventListener('touchstart', e => {
      const el = e.target.closest(opts.selector);
      if (!el || !container.contains(el) || e.touches.length !== 1) { reset(); return; }
      const t = e.touches[0];
      g = { el, x: t.clientX, y: t.clientY, held: false, dy: 0 };
      g.timer = setTimeout(() => {
        if (!g) return;
        g.held = true;
        el.classList.add('is-swipe-held');
        const h = opts.hint ? opts.hint(el) : {};
        const hint = document.createElement('div'); hint.className = 'hold-swipe-hint'; hint.setAttribute('aria-hidden', 'true');
        const up = document.createElement('span'); up.className = 'swipe-up'; up.textContent = h.up || '▲ ＋1';
        const down = document.createElement('span'); down.className = 'swipe-down' + (h.downOff ? ' is-off' : ''); down.textContent = h.down || '▼ −1';
        hint.append(up, down);
        el.append(hint);
        navigator.vibrate?.(15);
      }, HOLD_MS);
    }, { passive: true });
    container.addEventListener('touchmove', e => {
      if (!g) return;
      const t = e.touches[0], dx = t.clientX - g.x, dy = t.clientY - g.y;
      if (!g.held) { if (Math.abs(dx) > MOVE_TOLERANCE || Math.abs(dy) > MOVE_TOLERANCE) reset(); return; } // a scroll
      e.preventDefault();
      g.dy = dy;
      const lim = TRIGGER + 16;
      g.el.style.transform = `translateY(${Math.max(-lim, Math.min(dy, lim))}px)`;
      g.el.classList.toggle('is-swipe-up', dy <= -TRIGGER);
      g.el.classList.toggle('is-swipe-down', dy >= TRIGGER);
    }, { passive: false });
    const end = e => {
      if (!g) return;
      const { held, dy, el } = g;
      reset();
      if (!held) return;
      if (e.type === 'touchend' && Math.abs(dy) >= TRIGGER) opts.step(el, dy < 0 ? 1 : -1);
      suppressClick = true; setTimeout(() => { suppressClick = false; }, 400); // the tap the browser sends next
    };
    container.addEventListener('touchend', end);
    container.addEventListener('touchcancel', end);
    // a long press must not also count as a tap
    container.addEventListener('click', e => { if (suppressClick && e.target.closest(opts.selector)) { e.stopPropagation(); e.preventDefault(); suppressClick = false; } }, true);
    container.addEventListener('contextmenu', e => { if (e.target.closest(opts.selector) && 'ontouchstart' in window) e.preventDefault(); });
  }

  window.TCGHoldSwipe = { attach };
})();
