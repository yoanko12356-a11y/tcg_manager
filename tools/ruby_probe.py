"""One-off probe: does the official site expose card readings (ruby) anywhere we can collect?
Fetches 3 pages (search by reading, normal list page 1, one detail page) and saves them to probe/."""
import os, re, time, requests

URL = "https://dm.takaratomy.co.jp/card/"
HEADERS = {"User-Agent": "Mozilla/5.0 (TCG-Manager-Bot/1.0; one-off probe)",
           "Content-Type": "application/x-www-form-urlencoded"}
os.makedirs("probe", exist_ok=True)
report = []

def save(name, res):
    with open(f"probe/{name}.html", "w", encoding="utf-8") as f:
        f.write(res.text)
    hits = [m.start() for m in re.finditer("ワーナー|わーなー", res.text)]
    report.append(f"{name}: status={res.status_code} bytes={len(res.text)} reading_hits={len(hits)}")
    for pos in hits[:5]:
        report.append("   ..." + res.text[max(0, pos - 300):pos + 120].replace("\n", " ") + "...")

base = [("suggest", "on"), ("culture_cond[]", "単色"), ("culture_cond[]", "多色"), ("samename", "show"), ("sort", "release_new")]
s = requests.Session()
save("search_by_reading", s.post(URL, data=base + [("keywords", "ワーナージャイアント"), ("keyword_type[]", "card_ruby"), ("pagenum", "1")], headers=HEADERS, timeout=30))
time.sleep(2)
save("list_page1", s.post(URL, data=base + [("keyword_type[]", "card_name"), ("keyword_type[]", "card_ruby"), ("keyword_type[]", "card_text"), ("pagenum", "1")], headers=HEADERS, timeout=30))
time.sleep(2)
save("detail", s.get(URL + "detail/?id=promoy22-058", headers=HEADERS, timeout=30))

with open("probe/report.txt", "w", encoding="utf-8") as f:
    f.write("\n".join(report) + "\n")
print("\n".join(report))
