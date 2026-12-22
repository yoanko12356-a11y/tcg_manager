// Uploads ./out/full and ./out/thumb to the R2 bucket (as full/<file> and thumb/<file>).
// Skips files that are already there. Settings come from environment variables, never from files in the repo:
//   R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { S3Client, PutObjectCommand, ListObjectsV2Command } from '@aws-sdk/client-s3';

const need = ['R2_ACCOUNT_ID', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'R2_BUCKET'].filter(k => !process.env[k]);
if (need.length) { console.error('環境変数が足りません: ' + need.join(', ')); process.exit(1); }
const s3 = new S3Client({
  region: 'auto',
  endpoint: `https://${process.env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
  credentials: { accessKeyId: process.env.R2_ACCESS_KEY_ID, secretAccessKey: process.env.R2_SECRET_ACCESS_KEY }
});
const Bucket = process.env.R2_BUCKET, OUT = path.resolve(import.meta.dirname, 'out'), PARALLEL = 8;
const TYPES = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp' };

async function existing(prefix) {
  const keys = new Set(); let token;
  do {
    const r = await s3.send(new ListObjectsV2Command({ Bucket, Prefix: prefix, ContinuationToken: token }));
    (r.Contents || []).forEach(o => keys.add(o.Key)); token = r.NextContinuationToken;
  } while (token);
  return keys;
}
for (const dir of ['thumb', 'full']) {
  const have = await existing(dir + '/');
  const files = (await readdir(path.join(OUT, dir))).filter(f => !have.has(`${dir}/${f}`));
  console.log(`${dir}: ${files.length}件をアップロード（${have.size}件は済み）`);
  let i = 0, n = 0;
  await Promise.all(Array.from({ length: PARALLEL }, async () => {
    while (i < files.length) {
      const f = files[i++];
      await s3.send(new PutObjectCommand({
        Bucket, Key: `${dir}/${f}`, Body: await readFile(path.join(OUT, dir, f)),
        ContentType: TYPES[path.extname(f).toLowerCase()] || 'application/octet-stream',
        CacheControl: 'public, max-age=31536000, immutable'
      }));
      if (++n % 500 === 0) console.log(`  ${n}/${files.length}`);
    }
  }));
}
console.log('おわり');
