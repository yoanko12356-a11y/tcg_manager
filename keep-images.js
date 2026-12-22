/* Keeps card pictures from blinking when a list is drawn again (opening a screen, adding a card …).
   A new <img> is empty for a moment even when its file is cached, so pictures that are already
   loaded are put back into the new list:
     const back = TCGKeepImages(box);  … empty and redraw box …  back(); */
(function () {
  'use strict';
  // our own copies (image-mirror.js) are matched by the official address the list was drawn with
  const key = src => (window.TCGImageMirror ? window.TCGImageMirror.official(src) : src);
  window.TCGKeepImages = function (box) {
    const ready = new Map();
    if (box) box.querySelectorAll('img[src]').forEach(img => {
      if (!img.complete || !img.naturalWidth) return;
      const src = key(img.getAttribute('src'));
      if (ready.has(src)) ready.get(src).push(img); else ready.set(src, [img]);
    });
    return () => {
      if (!ready.size) return;
      box.querySelectorAll('img[src]').forEach(img => {
        const list = ready.get(key(img.getAttribute('src'))) || [], at = list.findIndex(old => !old.isConnected);
        if (at < 0 || img.complete && img.naturalWidth && img.decoding === 'sync') return;
        const [old] = list.splice(at, 1);
        for (const { name } of [...old.attributes]) if (!img.hasAttribute(name)) old.removeAttribute(name);
        for (const { name, value } of [...img.attributes]) if (name !== 'src' && old.getAttribute(name) !== value) old.setAttribute(name, value);
        old.decoding = 'sync'; old.draggable = img.draggable;
        img.replaceWith(old);
      });
    };
  };
  // Once loaded, a picture is painted together with the rest when its screen is shown again.
  document.addEventListener('load', e => { if (e.target instanceof HTMLImageElement) e.target.decoding = 'sync'; }, true);
})();
