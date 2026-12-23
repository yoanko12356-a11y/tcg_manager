// Downloads every card picture listed in all_cards.json (plus the backs of double-sided cards: …b/…c/…d.jpg)
// into ./out/full (as is) and ./out/thumb (350px wide WebP, for lists).
// Gentle on the official site: a few at a time, with retries. Can be stopped and run again: done files are skipped.
//   node download.mjs            (all)       node download.mjs --limit 50   (a quick test)
//   node download.mjs --thumb-only           (list pictures only, for GitHub Pages)
import { readFile, mkdir, writeFile, access } from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';

const ROOT = path.resolve(import.meta.dirname, '../..');
const OUT = path.resolve(import.meta.dirname, 'out');
const PARALLEL = Number(process.env.MIRROR_PARALLEL) || 4, THUMB_WIDTH = 350, THUMB_QUALITY = 70; // ~36KB a card on average: about 920MB in all (two GitHub Pages sites)
const limitArg = process.argv.indexOf('--limit');
const LIMIT = limitArg > 0 ? Number(process.argv[limitArg + 1]) : Infinity;
const THUMB_ONLY = process.argv.includes('--thumb-only'); // keep only the list pictures (for GitHub Pages)

const cards = JSON.parse(await readFile(path.join(ROOT, 'all_cards.json'), 'utf8'));
const urls = [...new Set(cards.map(c => c.image_url).filter(Boolean))].slice(0, LIMIT);
const SOURCE = process.env.MIRROR_TEST_SOURCE; // tests only: fetch from a local copy instead of the official site
await mkdir(path.join(OUT, 'full'), { recursive: true });
await mkdir(path.join(OUT, 'thumb'), { recursive: true });

const exists = p => access(p).then(() => true, () => false);
const sleep = ms => new Promise(r => setTimeout(r, ms));
let done = 0, saved = 0, missing = 0, failed = [];

async function fetchImage(url) {
  for (let i = 0; i < 4; i++) {
    try {
      const res = await fetch(SOURCE ? url.replace(/^https:\/\/[^/]+/, SOURCE) : url, { headers: { 'User-Agent': 'TCG-Manager image mirror (personal use)' } });
      if (res.status === 404) return null;
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return Buffer.from(await res.arrayBuffer());
    } catch (e) {
      if (i === 3) throw e;
      await sleep(1500 * (i + 1));
    }
  }
}
// Saves one picture; returns false when the official site has no such file.
async function save(url) {
  const file = url.split('/').pop();
  const full = path.join(OUT, 'full', file), thumb = path.join(OUT, 'thumb', file.replace(/\.\w+$/, '.webp'));
  if (await exists(thumb) && (THUMB_ONLY || await exists(full))) return true;
  const buf = await fetchImage(url);
  if (!buf) return false;
  if (!THUMB_ONLY) await writeFile(full, buf);
  await sharp(buf).resize({ width: THUMB_WIDTH, withoutEnlargement: true }).webp({ quality: THUMB_QUALITY, effort: 6 }).toFile(thumb);
  saved++;
  await sleep(150);
  return true;
}
async function one(url) {
  try {
    if (!(await save(url))) { missing++; return; }
    // backs of double-sided cards (twinpacts end in a.jpg too but have no b.jpg)
    if (/a\.(jpg|png)$/i.test(url)) for (const l of ['b', 'c', 'd']) if (!(await save(url.replace(/a(\.\w+)$/i, l + '$1')))) break;
  } catch (e) { failed.push(url + '  ' + e.message); }
  finally {
    done++;
    if (done % 200 === 0 || done === urls.length) console.log(`${done}/${urls.length}  saved ${saved}  not on the site ${missing}  failed ${failed.length}`);
  }
}

let next = 0;
await Promise.all(Array.from({ length: PARALLEL }, async () => { while (next < urls.length) await one(urls[next++]); }));
if (failed.length) { await writeFile(path.join(OUT, 'failed.txt'), failed.join('\n')); console.log(`失敗 ${failed.length}件 → out/failed.txt（もう一度実行すると取り直します）`); }
console.log('おわり');
