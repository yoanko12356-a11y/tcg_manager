/* Where our copies of the card pictures are kept (no trailing slash). Empty: pictures come from the official site.
   TCG_IMAGE_THUMB_BASES: the small list pictures (<base>/thumb/<name>.webp), split over several sites by
     file name (see shelfOf in image-mirror.js and tools/mirror-images/split.mjs), e.g.
     ['https://yoanko12356-a11y.github.io/tcg_cards_1', 'https://yoanko12356-a11y.github.io/tcg_cards_2']
   TCG_IMAGE_FULL_BASE: the full-size pictures (<base>/full/<name>), if kept anywhere; otherwise the official site. */
window.TCG_IMAGE_THUMB_BASES = ['https://yoanko12356-a11y.github.io/tcg_cards_1', 'https://yoanko12356-a11y.github.io/tcg_cards_2'];
window.TCG_IMAGE_FULL_BASE = '';
