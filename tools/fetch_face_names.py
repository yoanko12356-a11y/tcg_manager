"""Collect the names of the back faces (サイキック, ドラグハート, 禁断, 零龍) from デュエル・マスターズ Wiki.

all_cards.json has the front name only, so a back face can be searched by name only after this.
Each card page names the next face, e.g. 裏面⇒《蒼き覚醒 ドギラゴンX》 or 龍解後⇒《爆熱天守 バトライ閣》.
About 210 cards, one request every 3 seconds (10-15 minutes). It can be stopped and run again:
finished cards are skipped. Output: data/face_names.json

  python tools/fetch_face_names.py            # continue collecting
  python tools/fetch_face_names.py --limit 10 # try with 10 cards first
"""
import argparse, html, json, os, re, sys, time
from fetch_readings import CARDS, DELAY, ROOT, base_name, fetch, key, wiki_index, wiki_title

OUT = os.path.join(ROOT, 'data', 'face_names.json')
BACKED = re.compile(r'サイキック|ドラグハート|禁断|零龍')
# 裏面⇒, 龍解後⇒, 覚醒後⇒, 覚醒リンク後⇒, P'S覚醒リンク後⇒, 禁断爆発後⇒ ... (any short word ending in 後)
NEXT = re.compile(r"(?:裏面|[^\s。、《》「」（）()]{1,12}後)\s*[⇒→]\s*《([^》]+)》")


def next_face(page):
    """Name of the face after the one this page is about, or None."""
    text = re.sub(r'<rp>.*?</rp>|<rt>.*?</rt>', '', page, flags=re.S)
    m = NEXT.search(html.unescape(re.sub(r'<[^>]+>', '', text)))
    return m.group(1).strip() if m else None


def save(data):
    tmp = OUT + '.tmp'
    with open(tmp, 'w', encoding='utf-8') as f:
        json.dump(data, f, ensure_ascii=False, indent=1, sort_keys=True)
    os.replace(tmp, OUT)


# The official site writes some letters in Greek where the wiki uses Latin (時空の封殺ディアス Ζ / 大獄の封殺ディアス Z).
LATIN = str.maketrans('ΑΒΕΖΗΙΚΜΝΟΡΤΥΧ', 'ABEZHIKMNOPTYX')


def find_title(name, index):
    return wiki_title(name, index) or wiki_title(name.translate(LATIN), index)


def collect(name, faces, index, get=fetch, wait=time.sleep, types=()):
    names = [name]
    # 零龍の儀 (墓地の儀 etc.): the other side is 《零龍》 itself; the wiki writes this only on 《零龍》's page
    # (零龍卍誕前⇒《手札の儀》《墓地の儀》《破壊の儀》《復活の儀》).
    if any('零龍クリーチャー' in t for t in types):
        return [name, '零龍'][:max(faces, 2)]
    while len(names) < faces:
        title = find_title(names[-1], index)
        page = get(title) if title else None
        if title:
            wait(DELAY)
        found = next_face(page) if page else None
        if not found or key(found) in [key(n) for n in names]:
            break
        names.append(found)
    return names


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--limit', type=int, default=0)
    args = ap.parse_args()
    with open(CARDS, encoding='utf-8') as f:
        cards = json.load(f)
    want, types_of = {}, {}
    for c in cards:
        types = c.get('card_type') or []
        if len(types) > 1 and BACKED.search(' '.join(types)):
            want[base_name(c['name'])] = max(len(types), want.get(base_name(c['name']), 0))
            types_of[base_name(c['name'])] = types
    with open(OUT, encoding='utf-8') as f:
        data = json.load(f)
    todo = [n for n in sorted(want) if len(data['names'].get(n, [])) < want[n]]
    print(f'{len(want)} cards with a back, {len(todo)} left', flush=True)
    index = wiki_index()
    time.sleep(DELAY)
    missing = []
    for i, name in enumerate(todo[:args.limit or None], 1):
        try:
            names = collect(name, want[name], index, types=types_of[name])
        except Exception as e:
            print(f'  error {name}: {e}', flush=True)
            time.sleep(DELAY * 10)
            continue
        if len(names) > 1:
            data['names'][name] = names
            save(data)
        if len(names) < want[name]:
            missing.append(name)
        print(f'  {i}/{len(todo)} {" / ".join(names)}', flush=True)
    save(data)
    print(f'done: {len(data["names"])} cards. not found: {len(missing)}')
    for name in missing:
        print('  -', name)


if __name__ == '__main__':
    sys.exit(main())
