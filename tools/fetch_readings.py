"""Collect card-name readings (ruby) from デュエル・マスターズ Wiki (https://dmwiki.net/).

Only names that contain kanji are fetched (katakana/hiragana names are already searchable
by kana). One request every DELAY seconds; progress is saved after every page, so the script
can be stopped and run again to continue. Output: data/readings.json

  python tools/fetch_readings.py            # continue collecting
  python tools/fetch_readings.py --limit 50 # fetch at most 50 pages this run
"""
import argparse, html, json, os, re, sys, time, unicodedata, urllib.error, urllib.parse, urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CARDS = os.path.join(ROOT, 'all_cards.json')
OUT = os.path.join(ROOT, 'data', 'readings.json')
# Progress is written here after every page (not committed); OUT is updated at the end of each run.
WORK = os.path.join(ROOT, 'data', '.readings-progress.json')
BASE = 'https://dmwiki.net/'
DELAY = 3.0
UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) TCG-Manager-reading-collector (+https://yoanko12356-a11y.github.io/tcg_manager/)'
KANJI = re.compile(r'[\u3400-\u9fff\uf900-\ufaff々〆]')


def base_name(name):
    return re.split(r'[(（]', name)[0].strip()


SITEMAP = BASE + 'index.php?plugin=sitemap'


def key(text):
    """Loose form for matching official names to wiki titles (spaces, quotes, dots, slashes, width)."""
    text = unicodedata.normalize('NFKC', text).strip('《》')
    return re.sub(r'[\s“”"＂・･\-‐―ー－~〜～/／]', '', text).lower()


def wiki_index():
    """{loose key: [card page titles]} from the wiki's sitemap (one request per run)."""
    req = urllib.request.Request(SITEMAP, headers={'User-Agent': UA})
    with urllib.request.urlopen(req, timeout=120) as res:
        xml = res.read().decode('utf-8', 'replace')
    index = {}
    for loc in re.findall(r'<loc>https://dmwiki\.net/([^<]+)</loc>', xml):
        title = urllib.parse.unquote_plus(loc)
        if title.startswith('《'):
            index.setdefault(key(title), []).append(title)
    return index


def wiki_title(name, index):
    found = index.get(key(name), [])
    exact = [t for t in found if t.strip('《》') == name]
    return (exact or found or [None])[0]


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


OPENER = urllib.request.build_opener(NoRedirect)


def fetch(title):
    """Page HTML, or None when the page does not exist (the wiki answers with a redirect or an error page)."""
    url = BASE + urllib.parse.quote_plus(title)  # the wiki writes spaces as '+'
    req = urllib.request.Request(url, headers={'User-Agent': UA, 'Accept-Language': 'ja'})
    try:
        with OPENER.open(req, timeout=30) as res:
            return res.read().decode('utf-8', 'replace')
    except urllib.error.HTTPError as e:
        if 300 <= e.code < 400 or e.code == 404:
            return None
        raise


def reading_from_page(page):
    """Reading of the first heading, e.g. 《<ruby><rb>配球の超人</rb>…<rt>ワーナー・ジャイアント</rt>…》 -> ワーナー・ジャイアント."""
    if '<title>Error' in page:
        return None, None
    m = re.search(r'<h2 id="content_1_0">(.*?)</h2>', page, re.S)
    if not m:
        return None, None
    head = re.sub(r'<a class="anchor_super".*', '', m.group(1), flags=re.S)
    head = re.sub(r'<span class="editsection">.*', '', head, flags=re.S)
    has_ruby = '<ruby>' in head
    reading = re.sub(r'<ruby>.*?<rt>(.*?)</rt>.*?</ruby>', r'\1', head, flags=re.S)
    reading = html.unescape(re.sub(r'<[^>]+>', '', reading)).strip()
    title = html.unescape(re.sub(r'<rp>.*?</rp>|<rt>.*?</rt>|<[^>]+>', '', head, flags=re.S)).strip()
    reading = reading.strip('《》 ')
    return reading, has_ruby


def load():
    for path in (WORK, OUT):
        if os.path.exists(path):
            with open(path, encoding='utf-8') as f:
                return json.load(f)
    return {'source': BASE, 'note': '読み仮名の出典：デュエル・マスターズ Wiki', 'readings': {}, 'not_found': [], 'no_ruby': []}


def save(data, path=WORK):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path + '.tmp'
    with open(tmp, 'w', encoding='utf-8') as f:
        json.dump(data, f, ensure_ascii=False, indent=0, sort_keys=True)
    os.replace(tmp, path)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--limit', type=int, default=0)
    args = ap.parse_args()
    with open(CARDS, encoding='utf-8') as f:
        cards = json.load(f)
    names = sorted({base_name(c['name']) for c in cards if KANJI.search(base_name(c['name']))})
    data = load()
    done = set(data['readings']) | set(data['not_found']) | set(data['no_ruby'])
    todo = [n for n in names if n not in done]
    print(f'{len(names)} kanji names, {len(todo)} left', flush=True)
    index = wiki_index()
    time.sleep(DELAY)
    fetched = 0
    for name in todo:
        if args.limit and fetched >= args.limit:
            break
        title = wiki_title(name, index)
        if not title:
            data['not_found'].append(name); save(data); continue
        try:
            page = fetch(title)
        except Exception as e:
            print(f'  error {name}: {e}', flush=True)
            time.sleep(DELAY * 10)
            continue          # not recorded: retried next run
        fetched += 1
        time.sleep(DELAY)
        reading, has_ruby = reading_from_page(page) if page else (None, None)
        if reading is None:
            data['not_found'].append(name)
        elif has_ruby:
            # Use the same side separator as the card name ("A / B" in the official data).
            data['readings'][name] = reading.replace('／', ' / ' if ' / ' in name else '/')
        else:
            data['no_ruby'].append(name)
        save(data)
        if fetched % 200 == 0:
            print(f'  {fetched} pages, {len(data["readings"])} readings (last: {name} -> {data["readings"].get(name)})', flush=True)
    save(data, OUT)
    print(f'done this run: readings={len(data["readings"])} not_found={len(data["not_found"])} no_ruby={len(data["no_ruby"])}', flush=True)


if __name__ == '__main__':
    sys.exit(main())
