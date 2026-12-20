"""Collect secret-rare lists (㊙1/㊙15 ...) from デュエル・マスターズ Wiki (https://dmwiki.net/).

The official card list has the secret versions only from DM24-RP1 on, so the camera cannot tell
which card "RP14 ㊙12/㊙15" is. The wiki lists each expansion's secret cards in number order
("シークレットカード 15種類"); this script stores, for every expansion that the official list lacks,
the official name of the card each secret number is a version of.

Expansions whose secrets ARE in the official list are fetched too and compared, to check that the
wiki order is the number order. One request every DELAY seconds.

  python tools/fetch_secrets.py        # writes data/secrets.json and prints the check
"""
import html, json, os, re, sys, time, unicodedata, urllib.error, urllib.parse, urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CARDS = os.path.join(ROOT, 'all_cards.json')
OUT = os.path.join(ROOT, 'data', 'secrets.json')
BASE = 'https://dmwiki.net/'
DELAY = 3.0
UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) TCG-Manager-secret-collector (+https://yoanko12356-a11y.github.io/tcg_manager/)'
# Main expansions only: the EX packs' wiki lists are not in number order (checked against the official
# numbers of DM24EX3 / DM25EX3 / DM26EX5).
SET_RE = re.compile(r'^DMRP\d+$|^DM2\dRP\d+$')


def code_of(name):
    m = re.search(r'[(（]([^()（）]*)[)）]\s*$', name)
    return m.group(1).strip() if m else ''


def base_name(name):
    return re.split(r'[(（]', name)[0].strip()


def key(text):
    text = unicodedata.normalize('NFKC', text).strip('《》')
    return re.sub(r'[\s“”"＂・･\-‐―ー－~〜～/／「」=＝]', '', text).lower()


def page_title(code):
    m = re.match(r'^DM(RP|EX)(\d+)$', code)
    if m: return f'DM{m.group(1)}-{m.group(2)}'  # DMRP14 -> DMRP-14
    m = re.match(r'^DM(\d\d)(RP|EX)(\d+)$', code)
    return f'DM{m.group(1)}-{m.group(2)}{m.group(3)}'


def fetch(title):
    req = urllib.request.Request(BASE + urllib.parse.quote(title), headers={'User-Agent': UA})
    try:
        with urllib.request.urlopen(req, timeout=60) as res:
            return res.read().decode('utf-8', 'replace')
    except urllib.error.HTTPError as e:
        print('  ', title, 'HTTP', e.code, file=sys.stderr)
        return ''


def sections(raw):
    """[(heading, [name, ...])] for the headings that start with シークレット (first 《name》 of each list line)."""
    out = []
    for m in re.finditer(r'<h([34])[^>]*>(.*?)</h\1>(.*?)(?=<h[2-4]|$)', raw, re.S):
        head = html.unescape(re.sub(r'<[^>]+>', '', m.group(2))).replace('[編集]', '').strip()
        if not head.startswith('シークレット'):
            continue
        items = []
        for li in re.findall(r'<li>(.*?)</li>', m.group(3), re.S):
            names = re.findall(r'《([^》]+)》', html.unescape(re.sub(r'<[^>]+>', '', li)))
            if names:
                items.append(names[0].strip())
        out.append((head, items))
    return out


def main():
    cards = json.load(open(CARDS, encoding='utf-8'))
    by_set, official = {}, {}
    for c in cards:
        code = code_of(c['name'])
        if ' ' not in code: continue
        s, num = code.split(' ', 1)
        by_set.setdefault(s, []).append(c['name'])
        m = re.match(r'^[㊙秘](\d+)/[㊙秘](\d+)$', num)
        if m: official.setdefault(s, {})[int(m.group(1))] = c['name']
    by_key = {}
    for c in cards:
        by_key.setdefault(key(base_name(c['name'])), []).append(c['name'])

    out, checked = {}, []
    for code in sorted(s for s in by_set if SET_RE.match(s)):
        raw = fetch(page_title(code)); time.sleep(DELAY)
        # one kind of secret per list ("シークレットカード 15種類"), with exactly that many lines; lists that join
        # several kinds ("…20種類および…22種類") are numbered separately and cannot be told apart
        lists = []
        for head, items in sections(raw):
            m = re.fullmatch(r'シークレット[^\d+＋]*?[\s　]*(\d+)種類', head)
            if m and '及' not in head and 'および' not in head and int(m.group(1)) == len(items) >= 3:
                lists.append(items)
        if not lists:
            continue
        if code in official:  # check the order against the official numbers
            off = official[code]
            best = min(lists, key=lambda items: sum(1 for i, n in enumerate(items, 1) if key(n) not in key(off.get(i, ''))))
            bad = sum(1 for i, n in enumerate(best, 1) if key(n) not in key(off.get(i, '')))
            checked.append((code, len(best), bad))
            print(f'check {code}: {len(best)} secrets, {bad} differ from the official numbers')
            continue
        items = max(lists, key=len)
        names = []
        for n in items:
            hits = by_key.get(key(n), [])
            same = [h for h in hits if code_of(h).startswith(code + ' ')]
            names.append((same or hits or [None])[0])
        out[code] = {'total': len(items), 'cards': names}
        missing = sum(1 for n in names if not n)
        print(f'{code}: {len(items)} secrets' + (f', {missing} not found in the card list' if missing else ''))

    with open(OUT, 'w', encoding='utf-8') as f:
        json.dump(out, f, ensure_ascii=False, indent=0, sort_keys=True)
        f.write('\n')
    print(f'wrote {OUT}: {len(out)} expansions; checked {len(checked)}, '
          f'{sum(1 for c in checked if c[2])} with differences')


if __name__ == '__main__':
    main()
