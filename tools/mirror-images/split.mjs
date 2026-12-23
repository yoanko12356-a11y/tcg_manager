// Splits ./out/thumb into ./out/site-1, ./out/site-2 … (one GitHub Pages site each, 1GB at most per site).
// Which site a file goes to depends only on its name (same rule as shelfOf in image-mirror.js),
// so new cards land in the same place every time.   node split.mjs 2
import { readdir, mkdir, copyFile, writeFile, stat, access } from 'node:fs/promises';
import path from 'node:path';

const SITES = Number(process.argv[2] || 2);
const OUT = path.resolve(import.meta.dirname, 'out');
const shelfOf = name => { let h = 0; for (const ch of name) h = (h * 31 + ch.codePointAt(0)) >>> 0; return h % SITES; };
const exists = p => access(p).then(() => true, () => false);

const files = await readdir(path.join(OUT, 'thumb'));
const bytes = Array(SITES).fill(0), counts = Array(SITES).fill(0);
for (let i = 0; i < SITES; i++) {
  const dir = path.join(OUT, `site-${i + 1}`);
  await mkdir(path.join(dir, 'thumb'), { recursive: true });
  await writeFile(path.join(dir, '.nojekyll'), '');
  await writeFile(path.join(dir, 'index.html'), '<!doctype html><meta charset="utf-8"><title>TCG Manager card pictures</title><p>TCG Manager の一覧用カード画像です。</p>\n');
}
for (const f of files) {
  const i = shelfOf(f), to = path.join(OUT, `site-${i + 1}`, 'thumb', f);
  if (!(await exists(to))) await copyFile(path.join(OUT, 'thumb', f), to);
  bytes[i] += (await stat(to)).size; counts[i]++;
}
bytes.forEach((b, i) => console.log(`site-${i + 1}: ${counts[i]}枚  ${(b / 1024 / 1024).toFixed(0)}MB${b > 950 * 1024 * 1024 ? '  ⚠ 1GBに近い：サイト数を増やして（node split.mjs 3）' : ''}`));
