let allCards = [];
let currentPriceType = '買取価格';
let priceData = {};
let displayedCount = 40; // 最初は40枚表示！
const PRICE_DATA_BASE_URL = 'https://raw.githubusercontent.com/yoanko12356-a11y/tcg_manager/refs/heads/main/data';
const PRICE_FILES_INDEX_URL = `${PRICE_DATA_BASE_URL}/price_files.json`;
// 相場機能のON/OFF。現在は「相場はとりあえず不要」のためOFF。
// OFFの間は価格ファイル（1か月約100MB）を読み込まず、価格表示も隠す。
// true に戻せば読込・表示とも従来どおり動く（価格データと収集処理は削除していない）。
const PRICE_FEATURE_ENABLED = false;

function getTodayIso() {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit'
  }).formatToParts(new Date());
  const value = Object.fromEntries(parts.filter(part => part.type !== 'literal').map(part => [part.type, part.value]));
  return `${value.year}-${value.month}-${value.day}`;
}

function getPriceFileCandidates(monthsToTry = 12) {
  const [year, month] = getTodayIso().split('-').map(Number);
  return Array.from({ length: monthsToTry }, (_, offset) => {
    const date = new Date(Date.UTC(year, month - 1 - offset, 1));
    const fileMonth = String(date.getUTCMonth() + 1).padStart(2, '0');
    return `prices_${date.getUTCFullYear()}_${fileMonth}.json`;
  });
}

function getFreshPriceDay(cardName, maxAgeDays = 2) {
  const history = priceData?.[cardName];
  if (!history) return null;
  const dates = Object.keys(history).sort();
  const latestDate = dates.at(-1);
  if (!latestDate) return null;
  const ageDays = Math.floor((Date.parse(`${getTodayIso()}T00:00:00Z`) - Date.parse(`${latestDate}T00:00:00Z`)) / 86400000);
  return ageDays >= 0 && ageDays <= maxAgeDays ? latestDate : null;
}

function asArray(value) {
  return Array.isArray(value) ? value : [value];
}

function buildCardFaces(card) {
  // 新形式は面ごとの並列配列、旧形式は単一値として読み込む。
  const civilizations = Array.isArray(card.civilizations) && card.civilizations.some(Array.isArray)
    ? card.civilizations
    : [card.civilizations || []];
  const fields = ['card_type', 'cost', 'power', 'race', 'rarity', 'text'];
  const faceCount = Math.max(
    1,
    civilizations.length,
    ...fields.map(field => Array.isArray(card[field]) ? card[field].length : 1)
  );

  // 公式データは、値のない面を飛ばして詰めて並べている（例：ウエポン＋クリーチャーのパワーは1つだけ）。
  // 数が足りない時は、パワーと種族を持つ「クリーチャー」の面に割り当てる。
  const creatureFaces = asArray(card.card_type).map((type, i) => (String(type || '').includes('クリーチャー') ? i : -1)).filter(i => i >= 0);
  const creatureValue = (field, index) => {
    const values = card[field];
    if (!Array.isArray(values)) return index === 0 ? values : '';
    if (values.length >= faceCount || creatureFaces.length < values.length) return values[index];
    const at = creatureFaces.indexOf(index);
    return at >= 0 ? values[at] : undefined;
  };

  return Array.from({ length: faceCount }, (_, index) => ({
    card_type: Array.isArray(card.card_type) ? card.card_type[index] : (index === 0 ? card.card_type : ''),
    cost: Array.isArray(card.cost) ? card.cost[index] : (index === 0 ? card.cost : ''),
    power: creatureValue('power', index),
    race: creatureValue('race', index),
    rarity: Array.isArray(card.rarity) ? card.rarity[index] : (index === 0 ? card.rarity : ''),
    text: Array.isArray(card.text) ? card.text[index] : (index === 0 ? card.text : ''),
    civilizations: asArray(civilizations[index] || []).filter(Boolean)
  }));
}

function faceMatchesNumberRange(face, powerMin, powerMax, costMin, costMax) {
  const inRange = (value, min, max) => {
    const numeric = Number.parseInt(String(value ?? '').replace(/[^0-9]/g, ''), 10);
    if (Number.isNaN(numeric)) return Number.isNaN(min) && Number.isNaN(max);
    return (Number.isNaN(min) || numeric >= min) && (Number.isNaN(max) || numeric <= max);
  };
  return inRange(face.power, powerMin, powerMax) && inRange(face.cost, costMin, costMax);
}

async function loadCards() {
  try {
    // Readings (読み仮名) collected from デュエル・マスターズ Wiki; optional, search works without them.
    // Names of the back faces (tools/fetch_face_names.py); optional too.
    const optional = path => fetch(path).then(r => (r.ok ? r.json() : null)).catch(() => null);
    const [response, readingData, faceNameData] = await Promise.all([
      fetch('./all_cards.json'), optional('./data/readings.json'), optional('./data/face_names.json')
    ]);
    const rawCards = await response.json();
    const readingMap = (readingData && readingData.readings) || {};
    const faceNameMap = (faceNameData && faceNameData.names) || {};
    // Some printings of twinpact cards list only the first face's civilization (e.g. promos).
    // Take it from another printing of the same card that lists every face.
    {
      const base = n => String(n || '').replace(/[(（].*$/, '').trim(), filled = cv => (cv || []).filter(f => f && f.length).length;
      const best = new Map();
      for (const c of rawCards) { const b = base(c.name), cur = best.get(b); if (!cur || filled(c.civilizations) > filled(cur)) best.set(b, c.civilizations); }
      for (let i = 0; i < rawCards.length; i++) {
        const c = rawCards[i], cv = c.civilizations || [], b = best.get(base(c.name));
        if (b && filled(b) > filled(cv)) rawCards[i] = { ...c, civilizations: b };
      }
    }
    
    // ★事前に各カードに正規化済みプロパティ（インデックス）を付与して高速化する！
    // 効果を選ぶ「▶」はiPhoneなどで絵文字（▶️）になってしまうので、文字の形（▶︎）で出るようにする
    const textTriangle = t => (Array.isArray(t) ? t.map(textTriangle) : typeof t === 'string' ? t.replace(/([▶◀▪])[\uFE0E\uFE0F]?/g, '$1\uFE0E') : t);
    allCards = rawCards.map(raw => {
      const card = raw.text ? { ...raw, text: textTriangle(raw.text) } : raw;
      const faces = buildCardFaces(card);
      let civList = faces.flatMap(face => face.civilizations.flatMap(c => String(c).split('/')));
      civList = [...new Set(civList)];

      const baseName = String(card.name || '').split(/[(（]/)[0].trim();
      const reading = card.ruby || card.card_ruby || readingMap[baseName] || '';
      const faceNames = faceNameMap[baseName] || [];
      faces.forEach((face, i) => { face.name = faceNames[i] || (i === 0 ? baseName : ''); });
      return {
        ...card,
        ruby: reading,
        _nameNorm: [card.name || "", ...faceNames.slice(1)].map(normalizeQuery).join('|'),
        _codeNorm: normalizeQuery(card.product_code || ""),
        _raceNorm: normalizeQuery(faces.map(face => face.race)),
        _textNorm: normalizeQuery(card.card_text || faces.map(face => face.text)),
        _rubyNorm: normalizeQuery(reading),
        _civList: civList,
        _isMulti: civList.length > 1,
        _isMono: civList.length === 1,
        _faces: faces
      };
    });
    
    document.dispatchEvent(new Event('tcg:cards-loaded'));
    warmSearchCache();
    renderRankings();
    renderSearchResults();
    if (typeof renderDrawerSearchResults === 'function') {
      renderDrawerSearchResults();
    }
  } catch (error) {
    console.error('カードデータの読み込みに失敗したよ:', error);
  }
}

async function loadPrices() {
  try {
    let fileNames = [];
    const indexResponse = await fetch(PRICE_FILES_INDEX_URL, { cache: 'no-cache' });
    if (indexResponse.ok) {
      const index = await indexResponse.json();
      fileNames = Array.isArray(index.files) ? index.files : [];
    }
    // インデックス配備前でも直近1年分のデータは表示できるようにする。
    if (fileNames.length === 0) fileNames = getPriceFileCandidates();

    const loadedMonths = await Promise.all(fileNames.map(async fileName => {
      const response = await fetch(`${PRICE_DATA_BASE_URL}/${fileName}`, { cache: 'no-cache' });
      return response.ok ? { fileName, data: await response.json() } : null;
    }));
    const availableMonths = loadedMonths.filter(Boolean).sort((a, b) => a.fileName.localeCompare(b.fileName));
    if (availableMonths.length === 0) throw new Error('価格データファイルが見つかりません');

    // 古い月から順に統合するため、同一日付があれば新しいファイル側を優先する。
    priceData = {};
    for (const { data } of availableMonths) {
      for (const [cardName, history] of Object.entries(data)) {
        priceData[cardName] = { ...(priceData[cardName] || {}), ...history };
      }
    }
    console.log(`価格データの読み込み成功: ${availableMonths.map(month => month.fileName).join(', ')}`);
    
    // データが読み込めたら、ランキングや検索結果を再描画して最新価格を反映させる
    renderRankings();
    renderSearchResults();
    if (typeof renderDrawerSearchResults === 'function') {
      renderDrawerSearchResults();
    }
  } catch (error) {
    console.error('価格データの読み込みに失敗したよ:', error);
  }
}

// Prepares the normalized text of every card face a little at a time while the app is idle,
// so that the first search after opening the app is as quick as the later ones.
function warmSearchCache() {
  let i = 0;
  const idle = window.requestIdleCallback || (fn => setTimeout(() => fn({ timeRemaining: () => 8 }), 50));
  const step = deadline => {
    while (i < allCards.length && deadline.timeRemaining() > 2) {
      for (const face of allCards[i++]._faces || []) {
        if (!face._normFields) face._normFields = [face.card_type, face.race, face.text, face.civilizations].map(normalizeQuery);
      }
    }
    if (i < allCards.length) idle(step);
  };
  idle(step);
}

function normalizeQuery(str) {
  if (!str) return "";
  if (Array.isArray(str)) str = str.flat(Infinity).join(' ');
  str = String(str);
  return str
    // 0. 全角の英数字・記号（ｒｐ０６／ｍ１ など）を半角にそろえる
    .replace(/[\uff01-\uff5e]/g, match => String.fromCharCode(match.charCodeAt(0) - 0xFEE0))
    .toLowerCase()
    // 1. カタカナをひらがなに統一
    .replace(/[\u30a1-\u30f6]/g, match => String.fromCharCode(match.charCodeAt(0) - 0x60))
    // 2. 全角数字（０〜９）を半角数字（0〜9）に変換する！
    .replace(/[０-９]/g, match => String.fromCharCode(match.charCodeAt(0) - 0xFEE0))
    // 3. 「」『』、中黒やスペース、記号をごっそり削る
    .replace(/[「」『』・＝=\s\-_・ー“”"＂]/g, "")
    .trim();
}

function shiftIsoDate(iso, deltaDays) {
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() + deltaDays);
  return dt.toISOString().slice(0, 10);
}

function enumerateIsoDates(startIso, endIso) {
  const out = [];
  if (!startIso || !endIso || startIso > endIso) return out;
  let cur = startIso;
  while (cur <= endIso) {
    out.push(cur);
    cur = shiftIsoDate(cur, 1);
    if (out.length > 4000) break;
  }
  return out;
}

function getLowestPrice(dayData) {
  if (!dayData) return null;
  const arr = [];
  const pushPrice = (val) => {
    const p = Array.isArray(val) ? val[0] : val;
    if (p !== "×" && typeof p === 'number' && p > 0) arr.push(p);
  };
  pushPrice(dayData.cardrush);
  pushPrice(dayData.torecolo);
  return arr.length > 0 ? Math.min(...arr) : null;
}

function getFilledPriceOn(history, dateStr, sortedDates) {
  let found = -1;
  let lo = 0;
  let hi = sortedDates.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (sortedDates[mid] <= dateStr) {
      found = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  if (found < 0) return null;
  return getLowestPrice(history[sortedDates[found]]);
}

function getDayOverDay(cardName) {
  const history = priceData && priceData[cardName];
  if (!history) return null;
  const dates = Object.keys(history).sort();
  if (!dates.length) return null;
  const latestDate = dates[dates.length - 1];
  const latestPrice = getLowestPrice(history[latestDate]);
  if (latestPrice == null) return null;
  const prevDate = shiftIsoDate(latestDate, -1);
  const prevPrice = getFilledPriceOn(history, prevDate, dates);
  if (prevPrice == null) {
    return { prevPrice: null, latestPrice, diff: null, percent: null, hasPrev: false };
  }
  const diff = latestPrice - prevPrice;
  return { prevPrice, latestPrice, diff, percent: (diff / prevPrice) * 100, hasPrev: true };
}

function formatPriceChange(dod) {
  if (!dod || dod.latestPrice == null) {
    return { priceText: '¥—', changeText: '（—）', latestPriceNum: 0 };
  }
  if (!dod.hasPrev) {
    return {
      priceText: `¥${Number(dod.latestPrice).toLocaleString()}`,
      changeText: '（—）',
      latestPriceNum: dod.latestPrice
    };
  }
  const percent = Math.round(dod.percent);
  let changeText = '（±0%）';
  if (dod.diff > 0) changeText = `（▲ +${percent}%）`;
  else if (dod.diff < 0) changeText = `（▼ ${percent}%）`;
  return {
    priceText: `¥${Number(dod.prevPrice).toLocaleString()}➔¥${Number(dod.latestPrice).toLocaleString()}`,
    changeText,
    latestPriceNum: dod.latestPrice
  };
}

function attachCompetitionRanks(sortedItems) {
  let i = 0;
  while (i < sortedItems.length) {
    const rounded = Math.round(sortedItems[i].diffPercent);
    let j = i + 1;
    while (j < sortedItems.length && Math.round(sortedItems[j].diffPercent) === rounded) {
      j++;
    }
    const rank = i + 1;
    for (let k = i; k < j; k++) {
      sortedItems[k].rank = rank;
    }
    i = j;
  }
  return sortedItems;
}

function rankBadgeHtml(rank) {
  if (rank == null) return '';

  const rankClass =
    rank === 1 ? 'rank-1' :
    rank === 2 ? 'rank-2' :
    rank === 3 ? 'rank-3' :
    'rank-other';

  return `
    <div class="rank-badge ${rankClass}">${rank}位</div>
  `;
}

// --- ここから書き換え ---
function switchView(viewName) {
  if (window.TCGDeckUI && !window.TCGDeckUI.beforeNavigation(viewName)) return;
  const homeView = document.getElementById('home-view');
  const searchView = document.getElementById('search-view');
  const collectionView = document.getElementById('collection-view');
  const favoriteView = document.getElementById('favorite-view');
  const marketView = document.getElementById('market-view');

  // ビュー切り替え時にドロワーが開いていれば閉じる
  const drawer = document.getElementById('search-drawer');
  if (drawer) {
    drawer.classList.remove('show');
  }

  // ★フローティングの「カードを追加」ボタンの表示制御（コレクションまたはお気に入り画面で表示）
  const floatingBtn = document.getElementById('floating-add-card-btn');

  if (floatingBtn) {
    floatingBtn.classList.toggle(
      'show',
      viewName === 'collection' || viewName === 'favorite'
    );
  }

  if (!homeView || !searchView) return;

  // ほしいものはコレクション内の切り替えなので、ナビ上はコレクションを選択状態にする
  const navTab = viewName === 'favorite' ? 'collection' : viewName;
  ['.header-nav-btn', '.app-bottom-nav-btn'].forEach(selector => {
    document.querySelectorAll(selector).forEach(btn => {
      const active = btn.dataset.tab === navTab;
      btn.classList.toggle('active', active);
      if (active) btn.setAttribute('aria-current', 'page'); else btn.removeAttribute('aria-current');
    });
  });
  document.querySelectorAll('.collection-switch-btn').forEach(btn => {
    btn.setAttribute('aria-pressed', String(btn.dataset.tab === viewName));
  });

  // モードごとに表示を切り替える（いったん全モードのclassを外す）
  const modes = ['home-mode', 'search-mode', 'collection-mode', 'favorite-mode', 'market-mode', 'group-mode', 'deck-mode'];
  document.body.classList.remove(...modes);

  if (viewName === 'deck') {
    document.body.classList.add('deck-mode');
    window.TCGDeckUI?.openList();
    return;
  }
  if (viewName === 'search') {
    document.body.classList.add('search-mode');
  } else if (viewName === 'collection') {
    if (collectionView) {
      renderCollectionCards();
    }
    document.body.classList.add('collection-mode');
  } else if (viewName === 'favorite') {
    if (favoriteView) {
      renderFavoriteCards();
    }
    document.body.classList.add('favorite-mode');
  } else if (viewName === 'market') {
    // 相場はナビから外したが、画面と価格処理は残している
    if (marketView) {
      renderMarketRankings();
    }
    document.body.classList.add('market-mode');
  } else if (viewName === 'group') {
    document.body.classList.add('group-mode');
    window.TCGGroups?.reload();
  } else {
    document.body.classList.add('home-mode');
    window.TCGHome?.render();
  }
}

// --- ここまで ---


// ★★★★★ フリーワード検索用：能力単位で検索する関数 ★★★★★
//
// 1つの検索欄に
// 「バトルゾーン タップする」
// と入れた場合、
//
// 「バトルゾーン」と「タップする」が
// 同じ「\n」で区切られた能力の中にある場合だけヒットさせる。
//
// 例:
//
// 能力①：バトルゾーンに出してもよい
// 能力②：バトルゾーンにある相手のクリーチャーをすべてタップする
//
// → 「バトルゾーン タップする」なら能力②だけが一致。


function matchesFreeWordInSameAbility(card, keywords) {

  // 検索ワードが何もなければOK
  if (!keywords || keywords.length === 0) {
    return true;
  }

  // 面をまたいで能力文が一致した扱いにならないよう、面ごとに判定する。
  return (card._faces || buildCardFaces(card)).some(face => {
    const abilities = String(face.text || "")
      .split(/\r?\n/)
      .map(text => normalizeQuery(text))
      .filter(Boolean);
    return abilities.some(ability => keywords.every(keyword => ability.includes(keyword)));
  });
}


// ★★★★★ フリーワード検索用関数ここまで ★★★★★

// 裏面のあるカードで、検索に当てはまった面の番号（0＝表）。表も当てはまる時と、分からない時は表にする。
function matchedFaceIndex(card, keywords) {
  const faces = card._faces || buildCardFaces(card);
  if (!keywords || !keywords.length || faces.length < 2 || !window.TCGCardFaces || !window.TCGCardFaces.isDouble(card)) return 0;
  const codeNorm = card._codeNorm || '', frontName = normalizeQuery(card.name || '') + '|' + (card._rubyNorm || '');
  const index = faces.findIndex((face, i) => {
    const fields = [i === 0 ? frontName : normalizeQuery(face.name), codeNorm, ...[face.card_type, face.race, face.text, face.civilizations].map(normalizeQuery)];
    return keywords.every(keyword => fields.some(field => field.includes(keyword)));
  });
  return Math.max(0, index);
}

// 「6/76」のような番号だけの検索語は、型番の番号の頭からの一致で探す（「26/76」は出さない）。
// 斜線の前が4文字以下なら番号とみなす（「24rp16/76」のようにセットごと打った場合はこれまで通り）。
function isCodeNumberKeyword(keyword) {
  return /^[^/]{1,4}\/[^/]*$/.test(keyword) && /\d/.test(keyword);
}
function cardNumberMatches(card, keyword) {
  if (!card._numNorms) {
    card._numNorms = [...String(card.name || '').matchAll(/[(（][^()（）]*?\s([^\s()（）]+)[)）]/g)].map(m => normalizeQuery(m[1]));
  }
  return card._numNorms.some(num => num.startsWith(keyword));
}

function matchesUnifiedSearch(card, keywords) {

  if (!keywords || keywords.length === 0) {
    return true;
  }

  const nameNorm = card._nameNorm || normalizeQuery(card.name || "");
  const codeNorm = card._codeNorm || normalizeQuery(card.product_code || card.search_code || "");
  const rubyNorm = card._rubyNorm || normalizeQuery(card.ruby || "");
  const cardWideMatch = keyword => {
    return (
      nameNorm.includes(keyword) ||
      codeNorm.includes(keyword) ||
      rubyNorm.includes(keyword)
    );
  };

  // 面ごとに判定するため、複数キーワードが別々の面で成立することはない。
  return (card._faces || buildCardFaces(card)).some(face => {
    // normalized once per face and kept (normalizing 24,000 cards on every key press made typing slow)
    const faceFields = face._normFields || (face._normFields = [face.card_type, face.race, face.text, face.civilizations].map(normalizeQuery));
    return keywords.every(keyword => isCodeNumberKeyword(keyword) ? cardNumberMatches(card, keyword)
      : cardWideMatch(keyword) || faceFields.some(field => field.includes(keyword)));
  });
}


// --- 検索・フィルター・ランキング処理を統合したメイン関数 ---
// Shared by the main card search and the deck editor. Does not read or change DOM state.
function matchesCardSearchFilters(card, filters = {}) {
  const { normalizedKeywords = [], subQueryKeywords = [], slideConditions = [], selectedCivs = [],
    matchMode = 'or', powerMin = NaN, powerMax = NaN, costMin = NaN, costMax = NaN, cardTypes = [], twinpact = true } = filters;
  if (!matchesCardTypeFilter(card, cardTypes, twinpact)) return false;
  if (!matchesUnifiedSearch(card, normalizedKeywords) || !matchesUnifiedSearch(card, subQueryKeywords)) return false;
  // 追加キーワードは枠ごとに「または」、枠内のスペース区切りは「かつ」
  if (slideConditions.length && !slideConditions.some(cond => matchesKeywordsByType(card, cond.keywords, cond.type))) return false;
  if (selectedCivs.length) {
    const civs = card._civList || [], individual = selectedCivs.filter(c => !['単色', '多色'].includes(c));
    const multi = selectedCivs.includes('多色'), mono = selectedCivs.includes('単色');
    if (individual.length) {
      const extra = civs.some(c => !individual.includes(c));
      if (matchMode === 'and') {
        if (extra || !individual.every(c => civs.includes(c))) return false;
      } else if (individual.length === 1) {
        if (!civs.includes(individual[0])) return false;
      } else if (extra || !civs.some(c => individual.includes(c))) return false;
    }
    if (multi && !mono && !card._isMulti) return false;
    if (mono && !multi && !card._isMono) return false;
  }
  return [powerMin, powerMax, costMin, costMax].every(Number.isNaN) ||
    (card._faces || buildCardFaces(card)).some(face => faceMatchesNumberRange(face, powerMin, powerMax, costMin, costMax));
}

// ---------- カードタイプの絞り込み（検索の詳細条件すべてで共通） ----------
// 細かい種類（進化クリーチャー、デュエルメイト呪文など）はまとめて、名前に含まれる言葉で分ける。どれにも入らないものは「その他」。
const CARD_TYPE_GROUPS = [['クリーチャー', /クリーチャー/], ['呪文', /呪文/], ['タマシード', /タマシード/], ['クロスギア', /クロスギア/],
  ['オーラ', /オーラ/], ['フィールド', /フィールド/], ['城', /城/]];
const CARD_TYPE_NAMES = [...CARD_TYPE_GROUPS.map(g => g[0]), 'その他'];
let mainTypeFilter = null, drawerTypeFilter = null; // 画面ごとの欄（ページ末尾と、引き出しの準備で作る）
function cardTypeList(card) {
  const t = card && card.card_type;
  return (Array.isArray(t) ? t.flat(Infinity) : t ? [t] : []).map(String).filter(Boolean);
}
// どの面かが当てはまるタイプ（ツインパクトなら「クリーチャー」と「呪文」の両方）
function cardTypeGroups(card) {
  if (!card._typeGroups) {
    const groups = new Set();
    cardTypeList(card).forEach(type => {
      const hit = CARD_TYPE_GROUPS.filter(([, re]) => re.test(type));
      if (hit.length) hit.forEach(([name]) => groups.add(name)); else groups.add('その他');
    });
    card._typeGroups = groups;
  }
  return card._typeGroups;
}
// ツインパクト：1枚の表に2つ（以上）の面があるカード。名前が「A / B」になる。超次元カード（サイキック、ドラグハート、ディメンジョンなど）や禁断・零龍のように裏面のあるカードは別。
function isTwinpactCard(card) {
  if (card._twinpact === undefined) {
    const types = cardTypeList(card), name = String(card.name || '').split(/[(（]/)[0];
    card._twinpact = types.length > 1 && name.includes('/') && !types.some(t => /サイキック|ドラグハート|禁断|零龍|ディメンジョン/.test(t)); // 超次元など裏面のあるカードはツインパクトではない
  }
  return card._twinpact;
}
// cardTypes: 選んだタイプ（どれかに当てはまればOK）。twinpact: false ならツインパクトは出さない。
function matchesCardTypeFilter(card, cardTypes = [], twinpact = true) {
  if (!twinpact && isTwinpactCard(card)) return false;
  if (!cardTypes.length) return true;
  const groups = cardTypeGroups(card);
  return cardTypes.some(type => groups.has(type));
}
// 詳細条件に入れる「カードタイプ」の欄。onChange は押すたびに呼ばれる。
function createCardTypeFilter(onChange) {
  const box = document.createElement('div'); box.className = 'card-type-filter';
  const title = document.createElement('span'); title.className = 'card-type-filter-title'; title.textContent = 'カードタイプ';
  const buttons = document.createElement('div'); buttons.className = 'card-type-buttons';
  CARD_TYPE_NAMES.forEach(name => {
    const b = document.createElement('button'); b.type = 'button'; b.className = 'card-type-btn'; b.textContent = name; b.dataset.type = name;
    b.setAttribute('aria-pressed', 'false');
    b.addEventListener('click', () => { b.setAttribute('aria-pressed', String(b.getAttribute('aria-pressed') !== 'true')); onChange(); });
    buttons.append(b);
  });
  const twinLabel = document.createElement('label'); twinLabel.className = 'card-type-twinpact';
  const twin = document.createElement('input'); twin.type = 'checkbox'; twin.checked = true; twin.addEventListener('change', onChange);
  const twinText = document.createElement('span'); twinText.textContent = 'ツインパクトを含める';
  twinLabel.append(twin, twinText);
  box.append(title, buttons, twinLabel);
  return {
    node: box,
    get: () => ({ cardTypes: [...buttons.querySelectorAll('[aria-pressed="true"]')].map(b => b.dataset.type), twinpact: twin.checked }),
    reset: () => { buttons.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', 'false')); twin.checked = true; }
  };
}

// 追加キーワード枠の種類ごとの判定（枠内のキーワードはすべて一致＝かつ）
// all: 名前・型番・読み・種類・種族・テキスト / name: 名前と読み / text: 能力テキスト / race: 種族
function matchesKeywordsByType(card, keywords, type = 'all') {
  if (!keywords || keywords.length === 0) return true;
  if (type === 'name') {
    const nameNorm = card._nameNorm || normalizeQuery(card.name || "");
    const rubyNorm = card._rubyNorm || normalizeQuery(card.ruby || "");
    return keywords.every(kw => nameNorm.includes(kw) || rubyNorm.includes(kw));
  }
  if (type === 'text' || type === 'race') {
    return (card._faces || buildCardFaces(card)).some(face => {
      const key = type === 'text' ? '_textNorm' : '_raceNorm';
      const field = face[key] ?? (face[key] = normalizeQuery(type === 'text' ? face.text : face.race));
      return keywords.every(kw => field.includes(kw));
    });
  }
  return matchesUnifiedSearch(card, keywords);
}

function renderSearchResults(filterText = "", reset = false) {
  const back = window.TCGKeepImages?.(document.getElementById('search-results-grid'));
  drawSearchResults(filterText, reset);
  back?.();
}
function drawSearchResults(filterText, reset) {
  const container = document.getElementById("search-results-grid");
  if (!container) return;

  if (reset) {
    displayedCount = 40; // リセット時は40枚表示に戻す
  }

  const rawKeywords = filterText.trim().split(/\s+/).filter(Boolean);
  const normalizedKeywords = rawKeywords.map(kw => normalizeQuery(kw)).filter(Boolean);
  
  // サブ検索の種別と値を取得
  // 1. ヘッダー側のサブ検索やパワーの取得（既存）
  const subType = document.getElementById("sub-search-type") ? document.getElementById("sub-search-type").value : "text";
  const subQueryInput = document.getElementById("sub-search-input");
  const subQueryRaw = subQueryInput ? subQueryInput.value.trim() : "";
  const subQueryKeywords = subQueryRaw.split(/\s+/).map(kw => normalizeQuery(kw)).filter(Boolean);
  const powerMin = document.getElementById("power-min-input") ? parseInt(document.getElementById("power-min-input").value, 10) : NaN;
  const powerMax = document.getElementById("power-max-input") ? parseInt(document.getElementById("power-max-input").value, 10) : NaN;
  const costMin = document.getElementById("cost-min-input") ? parseInt(document.getElementById("cost-min-input").value, 10) : NaN;
  const costMax = document.getElementById("cost-max-input") ? parseInt(document.getElementById("cost-max-input").value, 10) : NaN;

// ★スライドメニュー内にあるサブ検索欄を、
// 最初からある1個目も含めて全部取得する！

const slideSubRows =
  document.querySelectorAll("#dynamic-sub-search-container .sub-search-row");

const slideConditions =
  Array.from(slideSubRows).map(row => {

    // 検索入力欄を取得
    const inputEl =
      row.querySelector(".slide-sub-input");

    // 入力された文字
    const rawVal =
      inputEl ? inputEl.value.trim() : "";
    const keywords =
      rawVal
        .split(/\s+/)
        .map(kw => normalizeQuery(kw))
        .filter(Boolean);

    const typeSelect = row.querySelector(".slide-sub-type");
    return { type: typeSelect ? typeSelect.value : "all", keywords: keywords };

  }).filter(
    cond => cond.keywords.length > 0
  );

  // 選択中の文明ボタンを取得
  const selectedCivs = Array.from(document.querySelectorAll('#search-view .civ-btn.active')).map(b => b.dataset.civ);

 const filtered = allCards.filter(card => matchesCardSearchFilters(card, {
    normalizedKeywords, subQueryKeywords, slideConditions, selectedCivs,
    matchMode: document.getElementById('civMatchMode')?.value || 'or',
    powerMin, powerMax, costMin, costMax, ...(mainTypeFilter ? mainTypeFilter.get() : {})
  }));

  // ▼▼▼ 【ここに入れる！】 ▼▼▼
const uniqueCheckbox = document.getElementById('uniqueModeCheckbox');
  const isUniqueMode = uniqueCheckbox ? uniqueCheckbox.checked : false;

  let displayCards = filtered; 
  
  if (isUniqueMode) {
    displayCards = window.TCGVersions.unique(filtered, allCards); // 一番古い通常版を代表にする
  }

// ▼▼▼ 並び替え（ソート）処理の更新 ▼▼▼
  const sortOrderSelect = document.getElementById('sort-order-select');
  const sortOrder = sortOrderSelect ? sortOrderSelect.value : 'release-new';

  if (sortOrder === 'release-new') {
    // 発売日(新)：IDが大きい（新しい）順
    displayCards.sort((a, b) => {
      const idA = a.id !== undefined ? Number(a.id) : 0;
      const idB = b.id !== undefined ? Number(b.id) : 0;
      return idB - idA;
    });
  } else if (sortOrder === 'release-old') {
    // 発売日(古)：IDが小さい（古い）順
    displayCards.sort((a, b) => {
      const idA = a.id !== undefined ? Number(a.id) : 0;
      const idB = b.id !== undefined ? Number(b.id) : 0;
      return idA - idB;
    });
  } else if (sortOrder === 'cost-desc') {
    // コスト(高)：コストが大きい順
    displayCards.sort((a, b) => {
      const costA = Math.max(...(a._faces || buildCardFaces(a)).map(face => parseInt(face.cost, 10) || -1));
      const costB = Math.max(...(b._faces || buildCardFaces(b)).map(face => parseInt(face.cost, 10) || -1));
      return costB - costA;
    });
  } else if (sortOrder === 'cost-asc') {
    // コスト(低)：コストが小さい順
    displayCards.sort((a, b) => {
      const costA = Math.min(...(a._faces || buildCardFaces(a)).map(face => parseInt(face.cost, 10) || 999));
      const costB = Math.min(...(b._faces || buildCardFaces(b)).map(face => parseInt(face.cost, 10) || 999));
      return costA - costB;
    });
  }
  // ▲▲▲ ここまで ▲▲▲


  window.TCGEndless.stop(container);
  if (displayCards.length === 0) {
    container.innerHTML = `<p class="empty-search-message">一致するカードが見つかりませんでした...</p>`;
    return;
  }

  // 端まで来たら続きだけを足す（endless.js）。全部出したら何もしない
  window.TCGEndless.fill(container, displayCards, card => {
  const cardEl = document.createElement('div');

  // ★ コレクションカードをドラッグ可能にする
  cardEl.className = 'card-item draggable-card';
  cardEl.setAttribute('draggable', 'true');

  // ★ userCollectionのキーになる正式なカード名
  cardEl.dataset.cardName = card.name;

  const frontImage = card.image_url || card.image || card.img || '';
    const faceIndex = matchedFaceIndex(card, [...normalizedKeywords, ...subQueryKeywords]);
    const imageUrl = faceIndex ? window.TCGCardFaces.faceImage(card, faceIndex) : frontImage;

    const cardName = card.name;
    let lowestPrice = null;
    
    const latestPriceDate = getFreshPriceDay(cardName);
    if (latestPriceDate) {
      lowestPrice = getLowestPrice(priceData[cardName][latestPriceDate]);
    }

    const currentPriceText = lowestPrice !== null ? `¥${Number(lowestPrice).toLocaleString()}` : "¥—";
    
    let displayName = card.name || 'カード名';
    let displayCode = card.product_code || '';
    const match = card.name ? card.name.match(/^(.*?)\((.*?)\)$/) : null;
    if (match) {
      displayName = match[1].trim();
      displayCode = match[2].trim();
    }
    const faceName = faceIndex ? ((card._faces || [])[faceIndex] || {}).name : '';
    if (faceName) displayName = faceName;

    cardEl.innerHTML = `
      <img src="${imageUrl}" alt="${displayName}" loading="lazy">
      <div class="card-code">${displayCode}</div>
      <div class="card-title" title="${displayName}">${displayName}</div>
      <div class="price-container">
        <div class="price-transition">${currentPriceText}</div>
      </div>
    `;

    cardEl.dataset.cardName = card.name;
    if (faceIndex) {
      const faceImg = cardEl.querySelector('img');
      faceImg.addEventListener('error', () => { faceImg.src = frontImage; }, { once: true });
    }

    cardEl.addEventListener('click', () => {
      openCardModal({
        image: frontImage,
        face: faceIndex,
        name: card.name,
        code: displayCode,
        price: currentPriceText,
        cardData: card
      });
    });

    updateCountBadge(cardEl, Number(userCollection[card.name]) || 0); // コレクションの枚数
    return cardEl;
  }, { page: 40, shown: displayedCount, count: n => { displayedCount = n; } });
}

// --- イベント設定（文明ボタン・サブ検索切り替え） ---
document.addEventListener("DOMContentLoaded", () => {
  const civButtons = document.querySelectorAll('.civ-btn');
  
  civButtons.forEach(btn => {
    btn.addEventListener('click', () => {
      btn.classList.toggle('active'); // 複数選択のためにトグルするよ！

      // 文明ボタンは画面ごとに独立。押したボタンがある画面だけを再描画する
      const viewId = btn.closest('main')?.id;
      if (viewId === 'collection-view') {
        renderCollectionCards();
      } else if (viewId === 'favorite-view') {
        renderFavoriteCards();
      } else {
        switchView('search');
        const searchInput = document.getElementById("search-input");
        renderSearchResults(searchInput ? searchInput.value : "", true);
      }
    });
  });

  const subSearchType = document.getElementById("sub-search-type");
  const singleWrapper = document.getElementById("single-input-wrapper");
  const powerWrapper = document.getElementById("power-input-wrapper");

  if (subSearchType) {
    subSearchType.addEventListener("change", (e) => {
      if (e.target.value === 'power') {
        singleWrapper?.classList.add('hidden');
        powerWrapper?.classList.add('show');
      } else {
        singleWrapper?.classList.remove('hidden');
        powerWrapper?.classList.remove('show');
      }
      switchView('search');
      const searchInput = document.getElementById("search-input");
      renderSearchResults(searchInput ? searchInput.value : "", true);
    });
  }

  // 入力時のイベント
  ['sub-search-input', 'power-min-input', 'power-max-input', 'cost-min-input', 'cost-max-input'].forEach(id => {
    const el = document.getElementById(id);
    if (el) {
      // 打つたびに全カードを探し直すと重いので、手が止まってから（日本語の変換中は確定してから）探す
      let timer = null;
      const run = () => {
        clearTimeout(timer);
        timer = setTimeout(() => {
          switchView('search');
          const searchInput = document.getElementById("search-input");
          renderSearchResults(searchInput ? searchInput.value : "", true);
        }, 220);
      };
      el.addEventListener("input", e => { if (!e.isComposing) run(); });
      el.addEventListener("compositionend", run);
    }
  });
});

function renderRankings(filterText = "") {
  const rawKeywords = filterText.trim().split(/\s+/).filter(Boolean);
  const normalizedKeywords = rawKeywords.map(kw => normalizeQuery(kw)).filter(Boolean);

  // コレクションに入っているカード名、またはほしいものリストに入っているカード名を抽出
  const targetCardNames = Array.from(new Set([
    ...Object.keys(userCollection).filter(name => userCollection[name] > 0),
    ...Object.keys(userFavorite).filter(name => userFavorite[name] > 0)
  ]));

  // 1. まずは検索キーワードでフィルタリング ＆ コレクション・ほしいものリスト内のカードのみに絞り込む
  const filtered = allCards.filter(card => {
    // コレクションまたはほしいものリストに含まれているかチェック
    if (!targetCardNames.includes(card.name)) {
      return false;
    }

    const nameNorm = normalizeQuery(card.name);
    const codeNorm = normalizeQuery(card.product_code);
    const textNorm = normalizeQuery(card.card_text || card.text || ""); // テキストも検索できるように
    const raceNorm = normalizeQuery(card.race || ""); // ★ここを追加！種族も正規化して検索対象に

    return normalizedKeywords.length === 0 || normalizedKeywords.every(kw => {
      return nameNorm.includes(kw) || 
             codeNorm.includes(kw) || 
             textNorm.includes(kw) || 
             raceNorm.includes(kw);
    });
  });

  // 2. 23,310枚の中から、価格変動率を計算できるカードをすべて計算する
  const cardsWithDiff = filtered.map(card => {
    const cardName = card.name;
    let diffPercent = 0;
    let hasPriceData = false;

    if (priceData && priceData[cardName]) {
      const dates = Object.keys(priceData[cardName]).sort();
      if (dates.length >= 2) {
        const prevDates = dates[dates.length - 2];
        const latestDate = dates[dates.length - 1];
        
        const getLowest = (dayData) => {
          if (!dayData) return null;
          const arr = [];
          if (dayData.cardrush && Array.isArray(dayData.cardrush)) {
            const p = dayData.cardrush[0];
            if (p !== "×" && typeof p === 'number' && p > 0) arr.push(p);
          }
          if (dayData.torecolo && Array.isArray(dayData.torecolo)) {
            const p = dayData.torecolo[0];
            if (p !== "×" && typeof p === 'number' && p > 0) arr.push(p);
          }
          return arr.length > 0 ? Math.min(...arr) : null;
        };

        const prevPrice = getLowest(priceData[cardName][prevDates]);
        const latestPrice = getLowest(priceData[cardName][latestDate]);

        if (prevPrice !== null && latestPrice !== null && prevPrice > 0) {
          diffPercent = ((latestPrice - prevPrice) / prevPrice) * 100;
          hasPriceData = true;
        }
      }
    }

    return {
      card: card,
      diffPercent: diffPercent,
      hasPriceData: hasPriceData
    };
  });

  // 価格データがあるものだけに絞り込む（あるいは全体でソート）
  const validCards = cardsWithDiff.filter(item => item.hasPriceData);
  const noPriceCards = cardsWithDiff.filter(item => !item.hasPriceData).map(item => item.card);

  // 3. 値上がりランキング用（変動率が高い順、価格データなしも後ろに含める）
  const upSorted = [...validCards].sort((a, b) => b.diffPercent - a.diffPercent);
  const upCards = [...upSorted.map(item => item.card), ...noPriceCards].slice(0, 15);

  // 4. 値下がりランキング用（変動率が低い順、価格データなしも後ろに含める）
  const downSorted = [...validCards].sort((a, b) => a.diffPercent - b.diffPercent);
  const downCards = [...downSorted.map(item => item.card), ...noPriceCards].slice(0, 15);

  const finalUpCards = upCards.length > 0 ? upCards : filtered.slice(0, 15);
  const finalDownCards = downCards.length > 0 ? downCards : filtered.slice(0, 15);

  renderCards(finalUpCards, 'up-ranking-list', 'up');
  renderCards(finalDownCards, 'down-ranking-list', 'down');
}

function renderCards(cards, targetId, type) {
  const container = document.getElementById(targetId);
  if (!container) return;
  
  container.innerHTML = '';

  if (cards.length === 0) {
    container.innerHTML = `<p class="empty-search-message">該当するカードが見当たりません</p>`;
    return;
  }

  cards.forEach(card => {
    const cardEl = document.createElement('div');
    cardEl.className = 'card-item';
    
    const cardName = card.name;
    let priceText = '¥—';
    let changeText = '（—）';
    let latestPriceNum = 0;

    // === 実際の価格データと前日比を計算する処理 ===
    if (priceData && priceData[cardName]) {
      const dates = Object.keys(priceData[cardName]).sort(); // 日付を古い順に並べる
      
      if (dates.length >= 2) {
        const prevDate = dates[dates.length - 2]; // 前日
        const latestDate = dates[dates.length - 1]; // 最新日
        
        const prevPrices = priceData[cardName][prevDate];
        const latestPrices = priceData[cardName][latestDate];
        
        // 最安値をそれぞれ計算する関数
        const getLowest = (dayData) => {
          if (!dayData) return null;
          const arr = [];
          if (dayData.cardrush && Array.isArray(dayData.cardrush)) {
            const p = dayData.cardrush[0];
            if (p !== "×" && typeof p === 'number' && p > 0) arr.push(p);
          }
          if (dayData.torecolo && Array.isArray(dayData.torecolo)) {
            const p = dayData.torecolo[0];
            if (p !== "×" && typeof p === 'number' && p > 0) arr.push(p);
          }
          return arr.length > 0 ? Math.min(...arr) : null;
        };

        const prevPrice = getLowest(prevPrices);
        const latestPrice = getLowest(latestPrices);

        if (prevPrice !== null && latestPrice !== null) {
          latestPriceNum = latestPrice;
          priceText = `¥${Number(prevPrice).toLocaleString()}➔¥${Number(latestPrice).toLocaleString()}`;
          
          const diff = latestPrice - prevPrice;
          const percent = Math.round((diff / prevPrice) * 100);
          
          if (diff > 0) {
            changeText = `（▲ +${percent}%）`;
          } else if (diff < 0) {
            changeText = `（▼ ${percent}%）`;
          } else {
            changeText = `（±0%）`;
          }
        } else if (latestPrice !== null) {
          latestPriceNum = latestPrice;
          priceText = `¥${Number(latestPrice).toLocaleString()}`;
        }
      } else if (dates.length === 1) {
        const latestDate = dates[0];
        const latestPrices = priceData[cardName][latestDate];
        const arr = [];
        if (latestPrices.cardrush && Array.isArray(latestPrices.cardrush)) {
          const p = latestPrices.cardrush[0];
          if (p !== "×" && typeof p === 'number' && p > 0) arr.push(p);
        }
        if (latestPrices.torecolo && Array.isArray(latestPrices.torecolo)) {
          const p = latestPrices.torecolo[0];
          if (p !== "×" && typeof p === 'number' && p > 0) arr.push(p);
        }
        if (arr.length > 0) {
          latestPriceNum = Math.min(...arr);
          priceText = `¥${Number(latestPriceNum).toLocaleString()}`;
        }
      }
    }

    const changeClass = type === 'up' ? 'up' : 'down';
    const imageUrl = card.image_url || card.image || card.img || '';
    
    // カード名とコードを綺麗に分ける処理
    let displayName = card.name || 'カード名';
    let displayCode = card.product_code || '';
    const match = card.name ? card.name.match(/^(.*?)\((.*?)\)$/) : null;
    if (match) {
      displayName = match[1].trim();
      displayCode = match[2].trim();
    }

    cardEl.innerHTML = `
      <img src="${imageUrl}" alt="${displayName}" loading="lazy">
      <div class="card-code">${displayCode}</div>
      <div class="card-title" title="${displayName}">${displayName}</div>
      <div class="price-container">
        <div class="price-transition">${priceText}</div>
        <div class="price-change ${changeClass}">${changeText}</div>
      </div>
    `;
    
    cardEl.dataset.cardName = card.name;

    cardEl.addEventListener('click', () => {
      openCardModal({
        image: imageUrl,
        name: card.name || 'カード名',
        code: displayCode,
        price: `¥${Number(latestPriceNum).toLocaleString()}`,
        cardData: card
      });
    });

    container.appendChild(cardEl);
  });
}

function setupNavigationAndSearch() {
  const searchInput = document.getElementById("search-input");
  const searchIcon = document.getElementById("search-trigger-icon");
  const logoHome = document.getElementById("logo-home");

  if (searchInput) {
    let searchDebounceTimer = null;
    searchInput.addEventListener("input", (e) => {
      if (e.isComposing) return; // 日本語の変換中は、確定してから探す
      const query = e.target.value;
      if (document.body.classList.contains('deck-mode') && window.TCGDeckUI?.isEditing()) {
        clearTimeout(searchDebounceTimer);
        window.TCGDeckUI.setQuery(query);
        return;
      }
      // 現在の画面が検索画面（search-view）のときだけ、あるいは必要に応じて自動切替しないようにする場合は switchView を削除・調整できます
      // ここでは入力時に自動で検索画面に切り替わらないように switchView('search') をコメントアウト・削除します

      // デバウンス処理（200ms）を適用して連続入力をスムーズにする
      clearTimeout(searchDebounceTimer);
      searchDebounceTimer = setTimeout(() => {
        renderSearchResults(query, true);
      }, 200);
    });

    searchInput.addEventListener("focus", () => {
      // フォーカス時の自動切り替えも不要であればここから switchView('search') を削除します
    });
  }

  if (searchIcon) {
    searchIcon.addEventListener("click", () => {
      switchView('search');
    });
  }

  document.querySelectorAll('[data-tab="search"]').forEach(btn => {
    btn.addEventListener("click", () => {
      switchView('search');
    });
  });

  // コレクションタブのイベントリスナー
  document.querySelectorAll('[data-tab="collection"]').forEach(btn => {
    btn.addEventListener("click", () => {
      switchView('collection');
    });
  });

  // ほしいものタブのイベントリスナー
  document.querySelectorAll('[data-tab="favorite"]').forEach(btn => {
    btn.addEventListener("click", () => {
      switchView('favorite');
    });
  });

  // グループタブ（準備中画面）
  document.querySelectorAll('[data-tab="group"]').forEach(btn => {
    btn.addEventListener("click", () => {
      switchView('group');
    });
  });

  // ★ここに追加！相場タブがクリックされたときの処理
  document.querySelectorAll('[data-tab="market"]').forEach(btn => {
    btn.addEventListener("click", () => {
      switchView('market');
    });
  });

  if (logoHome) {
    logoHome.addEventListener("click", () => {
      switchView('home');
      if (searchInput) searchInput.value = "";
      renderRankings();
    });
  }

  // ホームボタン（PCヘッダー・スマホ下部ナビ共通）
  document.querySelectorAll('[data-tab="home"]').forEach(btn => {
    btn.addEventListener("click", () => {
      switchView('home');
      if (!document.body.classList.contains('home-mode')) return;
      if (searchInput) searchInput.value = "";
      renderRankings();
    });
  });
}

const modal = document.getElementById('card-modal');
const modalCloseBtn = document.getElementById('modal-close-btn');

// faceIndex: 裏面のあるカードで表示中の面（省略時は全部の面をまとめて出す）
function modalFaces(card, faceIndex) {
  const faces = card ? (card._faces || buildCardFaces(card)) : [];
  return faceIndex != null && faces[faceIndex] ? [faces[faceIndex]] : faces;
}

function renderModalCardText(card, faceIndex) {
  const section = document.getElementById('modal-card-text-section');
  const container = document.getElementById('modal-card-text');
  if (!section || !container) return;

  container.replaceChildren();
  const faces = modalFaces(card, faceIndex);
  const facesWithText = faces.filter(face => String(face.text || '').trim());
  section.hidden = facesWithText.length === 0;

  facesWithText.forEach((face, index) => {
    const faceEl = document.createElement('article');
    faceEl.className = 'card-text-face';
    if (facesWithText.length > 1) {
      const label = document.createElement('div');
      const details = [face.card_type, face.cost ? `コスト ${face.cost}` : ''].filter(Boolean);
      label.className = 'card-text-face-label';
      label.textContent = details.join(' / ') || `面 ${index + 1}`;
      faceEl.appendChild(label);
    }
    const text = document.createElement('p');
    text.className = 'card-text-face-body';
    if (window.TCGCardText) window.TCGCardText.fill(text, face.text); else text.textContent = face.text; // mana marks like [lwn05]
    faceEl.appendChild(text);
    container.appendChild(faceEl);
  });
}

function renderModalCardSpecs(card, faceIndex) {
  const container = document.getElementById('modal-card-specs');
  if (!container) return;
  container.replaceChildren();

  const faces = modalFaces(card, faceIndex);
  const formatValues = field => {
    const values = faces.map(face => {
      const value = face[field];
      return field === 'civilizations' ? asArray(value).filter(Boolean).join('/') : String(value || '');
    }).filter(Boolean);
    return [...new Set(values)].join(' / ') || '—';
  };

  const addRow = (leftLabel, leftField, rightLabel, rightField) => {
    const row = document.createElement('tr');
    const leftHeader = document.createElement('th');
    const leftValue = document.createElement('td');
    const rightHeader = document.createElement('th');
    const rightValue = document.createElement('td');
    leftHeader.textContent = leftLabel;
    leftValue.textContent = formatValues(leftField);
    rightHeader.textContent = rightLabel;
    rightValue.textContent = formatValues(rightField);
    row.append(leftHeader, leftValue, rightHeader, rightValue);
    container.appendChild(row);
  };
  addRow('種類', 'card_type', '文明', 'civilizations');
  addRow('レアリティ', 'rarity', 'パワー', 'power');
  addRow('コスト', 'cost', '種族', 'race');
}

// Card detail: add to / remove from the collection and the wanted list.
// Both lists are keyed by the catalog card name, so cards opened from chat or
// shared decks are matched back to the catalog first.
let modalOwnCardName = null;
function renderModalOwnership(card) {
  const box = document.getElementById('modal-own');
  if (!box) return;
  const name = card && card.name;
  const known = name && (allCards.some(c => c.name === name));
  modalOwnCardName = known ? name : null;
  box.hidden = !known;
  if (!known) return;
  box.querySelectorAll('.modal-own-row').forEach(row => {
    const list = row.dataset.list === 'favorite' ? userFavorite : userCollection;
    const n = Number(list[name]) || 0;
    row.querySelector('.modal-own-count').textContent = String(n);
    row.querySelector('[data-step="-1"]').disabled = n <= 0;
    row.classList.toggle('has', n > 0);
  });
}
function stepModalOwnership(which, step) {
  const name = modalOwnCardName;
  if (!name) return;
  const list = which === 'favorite' ? userFavorite : userCollection;
  const n = Math.max(0, Math.min(999, (Number(list[name]) || 0) + step));
  if (n > 0) list[name] = n; else delete list[name];
  if (which === 'favorite') {
    saveFavorite();
    if (document.body.classList.contains('favorite-mode')) renderFavoriteCards();
  } else {
    saveCollection();
    if (document.body.classList.contains('collection-mode')) renderCollectionCards();
  }
  document.dispatchEvent(new CustomEvent('tcg:lists-changed', { detail: { list: which, name } }));
  renderModalOwnership({ name });
}
document.addEventListener('click', e => {
  const btn = e.target.closest && e.target.closest('#modal-own .modal-own-btn');
  if (!btn) return;
  e.preventDefault();
  stepModalOwnership(btn.closest('.modal-own-row').dataset.list, Number(btn.dataset.step));
});

// 開いているダイアログがあればその中に移して、カード詳細がダイアログの下に隠れないようにする
function placeCardModal() {
  const dialogs = document.querySelectorAll('dialog[open]');
  const parent = dialogs[dialogs.length - 1] || document.body;
  const zoom = document.getElementById('image-zoom-modal') || placeCardModal.zoom;
  placeCardModal.zoom = zoom;
  if (modal.parentElement !== parent) parent.append(modal);
  if (zoom && zoom.parentElement !== parent) parent.append(zoom);
}

function openCardModal(cardData) {
  if (!modal) return;
  placeCardModal();
  
  console.log("クリックされたカード名:", JSON.stringify(cardData.name));
  console.log("priceDataにあるか？:", priceData[cardData.name] ? "あるよ！" : "ないよ！");

  document.getElementById('modal-card-img').src = cardData.image;
  document.getElementById('modal-card-title').textContent = cardData.name;
  document.getElementById('modal-card-code').textContent = cardData.code;
  document.getElementById('modal-card-price').textContent = cardData.price;
  const sourceCard = cardData.cardData || allCards.find(card => card.name === cardData.name);
  // 裏面があるカード（サイキック・ドラグハートなど）はスワイプ／ボタンで裏返せる
  // 面を変えるたびに、名前・種類・文明・テキストなども表示中の面に合わせる
  const showFace = index => {
    const face = index != null && ((sourceCard && sourceCard._faces) || [])[index];
    const code = String((sourceCard && sourceCard.name) || '').match(/[(（][^()（）]*[)）]\s*$/);
    document.getElementById('modal-card-title').textContent = face && index > 0
      ? (face.name || `${cardData.name}（裏面）`) + (face.name && code ? code[0] : '') : cardData.name;
    renderModalCardSpecs(sourceCard, index);
    renderModalCardText(sourceCard, index);
  };
  showFace(null);
  window.TCGCardFaces?.attach(document.getElementById('modal-card-img'), sourceCard, { start: cardData.face || 0, onFace: showFace });
  renderModalOwnership(sourceCard);
  // チャットに貼ってあるカードを開いたときだけ出るボタン（chat.js）
  const chatActions = document.getElementById('modal-chat-actions');
  if (chatActions) {
    chatActions.replaceChildren(...(cardData.actions || []).map(({ label, main, run }) => {
      const button = document.createElement('button');
      button.type = 'button'; button.className = 'modal-chat-action' + (main ? ' is-main' : ''); button.textContent = label;
      button.addEventListener('click', () => { document.getElementById('modal-close-btn').click(); run(); });
      return button;
    }));
    chatActions.hidden = !chatActions.childElementCount;
  }
  
  // === ここからショップ情報を動的に組み立てるよ！ ===
  const cardName = cardData.name;


// === 平均価格・販売数・Chart.jsグラフの描画処理 ===
  const priceHistory = priceData && priceData[cardName] ? priceData[cardName] : {};
  const allDates = Object.keys(priceHistory).sort();
  
  // === 最新日のみの平均価格と販売数を計算（ただし、最新日が3日以上前なら非表示・「—」にする） ===
  let latestDayPrices = null;
  let latestDayKey = null;
  latestDayKey = getFreshPriceDay(cardName);
  if (latestDayKey) {
    latestDayPrices = priceData[cardName][latestDayKey];
  }

  // 代わりに実際に最新日に存在するショップの価格から平均を計算
  let latestSum = 0;
  let latestValidCount = 0;
  if (latestDayPrices) {
    if (latestDayPrices.cardrush && Array.isArray(latestDayPrices.cardrush) && latestDayPrices.cardrush[0] !== "×" && typeof latestDayPrices.cardrush[0] === 'number' && latestDayPrices.cardrush[0] > 0) {
      latestSum += latestDayPrices.cardrush[0];
      latestValidCount++;
    }
    if (latestDayPrices.torecolo && Array.isArray(latestDayPrices.torecolo) && latestDayPrices.torecolo[0] !== "×" && typeof latestDayPrices.torecolo[0] === 'number' && latestDayPrices.torecolo[0] > 0) {
      latestSum += latestDayPrices.torecolo[0];
      latestValidCount++;
    }
  }

  const overallAvg = latestValidCount > 0 ? Math.round(latestSum / latestValidCount) : null;
  const avgPriceEl = document.getElementById('modal-avg-price');
  const salesCountEl = document.getElementById('modal-sales-count');
  
  if (avgPriceEl) avgPriceEl.textContent = overallAvg !== null ? `¥${overallAvg.toLocaleString()}` : '—';
  if (salesCountEl) {
    let totalStock = 0;
    if (latestDayPrices) {
      if (latestDayPrices.cardrush && Array.isArray(latestDayPrices.cardrush) && typeof latestDayPrices.cardrush[1] === 'number') {
        totalStock += latestDayPrices.cardrush[1];
      }
      if (latestDayPrices.torecolo && Array.isArray(latestDayPrices.torecolo) && typeof latestDayPrices.torecolo[1] === 'number') {
        totalStock += latestDayPrices.torecolo[1];
      }
    }
    salesCountEl.textContent = latestValidCount > 0 ? totalStock : '—';
  }

  // チャート用データを構築する関数
  function getChartData(datesToUse) {
    const labels = [];
    const dataPrices = [];
    
    datesToUse.forEach(d => {
      const dayPrices = priceHistory[d];
      const arr = [];
      if (dayPrices) {
        if (dayPrices.cardrush && Array.isArray(dayPrices.cardrush) && dayPrices.cardrush[0] !== "×" && typeof dayPrices.cardrush[0] === 'number') {
          arr.push(dayPrices.cardrush[0]);
        }
        if (dayPrices.torecolo && Array.isArray(dayPrices.torecolo) && dayPrices.torecolo[0] !== "×" && typeof dayPrices.torecolo[0] === 'number') {
          arr.push(dayPrices.torecolo[0]);
        }
      }
      if (arr.length > 0) {
        const avg = arr.reduce((sum, val) => sum + val, 0) / arr.length;
        const parts = d.split('-');
        const shortDate = parts.length >= 3 ? `${parseInt(parts[1])}/${parseInt(parts[2])}` : d;
        labels.push(shortDate);
        dataPrices.push(avg);
      }
    });
    return { labels, dataPrices };
  }

  const canvasEl = PRICE_FEATURE_ENABLED ? document.getElementById('priceChart') : null;
  // Chart.js が読み込めなかった場合はグラフだけ省略し、詳細画面は開けるようにする
  if (canvasEl && typeof Chart !== 'undefined') {
    if (window.myCardChart instanceof Chart) {
      window.myCardChart.destroy();
    }

    const initialData = getChartData(allDates);

    window.myCardChart = new Chart(canvasEl, {
      type: 'line',
      data: {
        labels: initialData.labels,
        datasets: [{
          data: initialData.dataPrices,
          borderColor: '#3b82f6',
          backgroundColor: 'rgba(59, 130, 246, 0.08)',
          borderWidth: 2,
          fill: true,
          tension: 0.1,
          pointRadius: 2,
          pointHoverRadius: 5,
          pointBackgroundColor: '#3b82f6'
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { display: false },
          tooltip: {
            mode: 'index',
            intersect: false,
            callbacks: {
              label: function(context) {
                return ` 平均価格: ¥${context.parsed.y.toLocaleString()}`;
              }
            }
          }
        },
        scales: {
          y: {
            beginAtZero: true,
            grid: { color: '#f1f5f9' },
            ticks: { font: { size: 10 } }
          },
          x: {
            grid: { display: false },
            ticks: { font: { size: 10 }, maxTicksLimit: 10 }
          }
        }
      }
    });

    // 期間ボタンの切り替え処理（全期間、90日、60日、30日、7日）
    const buttons = {
      'chart-btn-all': allDates,
      'chart-btn-90d': allDates.slice(-90),
      'chart-btn-60d': allDates.slice(-60),
      'chart-btn-30d': allDates.slice(-30),
      'chart-btn-7d': allDates.slice(-7)
    };

    Object.keys(buttons).forEach(btnId => {
      const btn = document.getElementById(btnId);
      if (btn) {
        btn.onclick = () => {
          document.querySelectorAll('.chart-filter-btn').forEach(b => {
            b.classList.remove('active');
          });

          btn.classList.add('active');

          if (!window.myCardChart) return;
          const filtered = getChartData(buttons[btnId]);
          window.myCardChart.data.labels = filtered.labels;
          window.myCardChart.data.datasets[0].data = filtered.dataPrices;
          window.myCardChart.update();
        };
      }
    });
  }


  
  // JSONの中にある日付キーの一覧をコンソールに表示して確認するよ！
  if (priceData && priceData[cardName]) {
    console.log("このカードで持っている日付のキー一覧:", Object.keys(priceData[cardName]));
  }
  
  let todayStr = "2026-08-22";
  if (priceData && priceData[cardName]) {
    const dates = Object.keys(priceData[cardName]);
    if (dates.length > 0) {
      todayStr = dates[dates.length - 1]; // 一番後ろ（最新）の日付を自動選択！
      console.log("実際に使う日付キー:", todayStr);
    }
  }
  
  const shopListContainer = document.querySelector('.shop-list'); // HTMLのショップリストの要素
  
  if (shopListContainer) {
    let shopsHtml = '';
    
    // priceDataから該当カードのデータを取り出す
    if (priceData && priceData[cardName] && priceData[cardName][todayStr]) {
      const cardPrices = priceData[cardName][todayStr];
      
      // 1. カードラッシュの処理（配列 [価格, 在庫数] に対応！）
      if (cardPrices.cardrush && Array.isArray(cardPrices.cardrush)) {
        const rushPrice = cardPrices.cardrush[0];
        const rushStock = cardPrices.cardrush[1];
        
        if (rushPrice !== "×" && rushPrice > 0) {
          const stockText = (rushStock <= 10) ? 'わずか' : '在庫あり';
          const stockClass = (rushStock <= 10) ? 'shop-link-btn few' : 'shop-link-btn';
          
          shopsHtml += `
            <li class="shop-item">
              <span class="shop-name">カードラッシュ</span>
              <span class="shop-price">¥${Number(rushPrice).toLocaleString()}</span>
              <span class="${stockClass}">${stockText}</span>
            </li>
          `;
        }
      }
      
      // 2. トレコロの処理（配列 [価格, 在庫数] に対応！）
      if (cardPrices.torecolo && Array.isArray(cardPrices.torecolo)) {
        const torecoloPrice = cardPrices.torecolo[0];
        const torecoloStock = cardPrices.torecolo[1];
        
        if (torecoloPrice !== "×" && torecoloPrice > 0) {
          const stockText = (torecoloStock <= 10) ? 'わずか' : '在庫あり';
          const stockClass = (torecoloStock <= 10) ? 'shop-link-btn few' : 'shop-link-btn';
          
          shopsHtml += `
            <li class="shop-item">
              <span class="shop-name">トレコロ</span>
              <span class="shop-price">¥${Number(torecoloPrice).toLocaleString()}</span>
              <span class="${stockClass}">${stockText}</span>
            </li>
          `;
        }
      }
    }
    
    // データが取れなかったときの保険
    if (!shopsHtml) {
      shopsHtml = `<li class="shop-item shop-empty-message">現在取り扱いのあるショップ情報が見当たりません</li>`;
    }
    
    shopListContainer.innerHTML = shopsHtml;
  }
  // ===============================================

  modal.classList.add('active');
}

if (modalCloseBtn) {
  modalCloseBtn.addEventListener('click', () => {
    modal.classList.remove('active');
  });
}

// Escキーで閉じる（拡大画像が開いていればそちらを先に閉じる）
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  const zoom = document.getElementById('image-zoom-modal');
  if (zoom && zoom.classList.contains('active')) { zoom.classList.remove('active'); return; }
  if (modal && modal.classList.contains('active')) modal.classList.remove('active');
});

if (modal) {
  modal.addEventListener('click', (e) => {
    if (e.target === modal) {
      modal.classList.remove('active');
    }
  });
}

const toggleBtn = document.getElementById('toggle-price-btn');
if (toggleBtn) {
  toggleBtn.addEventListener('click', () => {
    const label = document.getElementById('price-type-label');
    const searchInput = document.getElementById("search-input");
    const currentQuery = searchInput ? searchInput.value : "";

    if (currentPriceType === '買取価格') {
      currentPriceType = '販売価格';
      if (label) {
        label.textContent = '販売価格';
        label.classList.remove('buy');
        label.classList.add('sell');
      }
    } else {
      currentPriceType = '買取価格';
      if (label) {
        label.textContent = '買取価格';
        label.classList.remove('sell');
        label.classList.add('buy');
      }
    }
    renderRankings(currentQuery);
    renderSearchResults(currentQuery);
  });
}

document.addEventListener("DOMContentLoaded", () => {
  document.body.classList.toggle('prices-off', !PRICE_FEATURE_ENABLED);
  setupNavigationAndSearch();
  loadCards();
  if (PRICE_FEATURE_ENABLED) loadPrices();


  // ▼ 並び替えセレクトボックスの変更検知 ▼
  const sortOrderSelect = document.getElementById('sort-order-select');
  if (sortOrderSelect) {
    sortOrderSelect.addEventListener('change', () => {
      switchView('search');
      const searchInput = document.getElementById("search-input");
      renderSearchResults(searchInput ? searchInput.value : "", true);
    });
  }

  // ▼ チェックボックスの切り替えで再描画する処理 ▼
  const uniqueCheckbox = document.getElementById('uniqueModeCheckbox');
  if (uniqueCheckbox) {
    uniqueCheckbox.addEventListener('change', () => {
      switchView('search');
      const searchInput = document.getElementById("search-input");
      renderSearchResults(searchInput ? searchInput.value : "", true);
    });
  }

  // ▼ AND/ORの切り替えで再描画する処理
  const matchModeSelect = document.getElementById('civMatchMode');
  if (matchModeSelect) {
    matchModeSelect.addEventListener('change', () => {
      switchView('search');
      const searchInput = document.getElementById("search-input");
      renderSearchResults(searchInput ? searchInput.value : "", true);
    });
  }

  // ▼ カード画像を大きくする処理 ▼
  const modalImg = document.getElementById('modal-card-img');
  const zoomModal = document.getElementById('image-zoom-modal');
  const zoomedImg = document.getElementById('zoomed-card-img');

  if (modalImg && zoomModal && zoomedImg) {
    modalImg.addEventListener('click', () => {
      zoomedImg.src = modalImg.src;
      // 逆さに読む面（3D龍解など）は拡大表示でも180°回転させる
      zoomedImg.style.transform = modalImg.dataset.faceRotated === '1' ? 'rotate(180deg)' : '';
      zoomModal.classList.add('active');
    });

    zoomModal.addEventListener('click', () => {
      zoomModal.classList.remove('active');
    });
  }

  // --- ⚙️ 詳細オプション（右からスライドするメニュー）の開閉処理 ---
  const filterBtn = document.getElementById('filter-toggle-btn');
  const optionsPopup = document.getElementById('options-popup');
  const optionsCloseBtn = document.getElementById('options-close-btn');
  const optionsBackdrop = document.getElementById('options-backdrop');

  if (filterBtn && optionsPopup) {
    const toggleMenu = () => {
      const isOpen = optionsPopup.classList.toggle('show');
      if (optionsBackdrop) optionsBackdrop.classList.toggle('show', isOpen);
    };

    filterBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleMenu();
    });

    if (optionsCloseBtn) {
      optionsCloseBtn.addEventListener('click', () => {
        optionsPopup.classList.remove('show');
        if (optionsBackdrop) optionsBackdrop.classList.remove('show');
      });
    }

    if (optionsBackdrop) {
      optionsBackdrop.addEventListener('click', () => {
        optionsPopup.classList.remove('show');
        optionsBackdrop.classList.remove('show');
      });
    }
  }

// 検索画面の「追加キーワード」枠を1つ作る（＋ボタンとリセットで共通）
function createSubSearchRow() {
  const row = document.createElement("div");
  row.className = "sub-search-row display-flex gap-6 align-items-center";
  row.innerHTML = `
    <select class="slide-sub-type" aria-label="探す対象">
      <option value="all">すべて</option>
      <option value="name">名前</option>
      <option value="text">テキスト</option>
      <option value="race">種族</option>
    </select>
    <div class="position-relative flex-1 display-flex align-items-center">
      <input type="text" class="slide-sub-input width-100 border-1-slate border-radius-6 font-size-085 outline-none bg-white" placeholder="追加キーワード..." aria-label="追加キーワード" />
      <button type="button" class="remove-sub-search-btn cursor-pointer font-size-085 color-slate-400 display-flex align-items-center justify-content-center border-none bg-transparent" title="この枠を削除" aria-label="この枠を削除">✕</button>
    </div>`;
  return row;
}

function bindSubSearchRowEvents(row) {

  const inputEl =
    row.querySelector(".slide-sub-input");

  const removeBtn =
    row.querySelector(".remove-sub-search-btn");
  const typeSelect = row.querySelector(".slide-sub-type");
  if (typeSelect) {
    typeSelect.addEventListener("change", () => {
      switchView('search');
      const searchInput = document.getElementById("search-input");
      renderSearchResults(searchInput ? searchInput.value : "", true);
    });
  }


  // 検索欄に文字を入力したとき
  if (inputEl) {

    inputEl.addEventListener("input", () => {

      switchView('search');

      const searchInput =
        document.getElementById("search-input");

      renderSearchResults(
        searchInput ? searchInput.value : "",
        true
      );

    });

  }


  // ＋で追加した検索欄の「✕」ボタン
  if (removeBtn) {

    removeBtn.addEventListener("click", () => {

      const container =
        document.getElementById(
          "dynamic-sub-search-container"
        );

      if (
        container &&
        container.querySelectorAll(".sub-search-row").length > 1
      ) {

        // 2個以上ある場合
        // この検索欄そのものを削除
        row.remove();

      } else {

        // 最後の1個は欄を残して
        // 中身だけ空にする
        if (inputEl) {
          inputEl.value = "";
        }

      }

      switchView('search');

      const searchInput =
        document.getElementById("search-input");

      renderSearchResults(
        searchInput ? searchInput.value : "",
        true
      );

    });

  }
}

  // 1. 検索画面側のサブ検索行だけにイベントをバインド
  //    ※コレクションのドロワー内にも .sub-search-row が存在するため、
  //      全体を取得するとドロワーにも検索画面用イベントが登録されてしまう。
  document.querySelectorAll("#dynamic-sub-search-container .sub-search-row").forEach(row => {
    bindSubSearchRowEvents(row);
  });

  // 2. スライドメニュー内の「＋」ボタンでサブ検索行を増やす処理
  const addSubBtn = document.getElementById("add-sub-search-btn");
  const dynamicContainer = document.getElementById("dynamic-sub-search-container");

  if (addSubBtn && dynamicContainer) {
    addSubBtn.addEventListener("click", () => {
      const newRow = createSubSearchRow();
      bindSubSearchRowEvents(newRow);
      dynamicContainer.appendChild(newRow);
      newRow.querySelector(".slide-sub-input")?.focus();
    });
  }

// ▼「条件をリセット」ボタンの処理
  const resetFiltersBtn = document.getElementById("reset-filters-btn");
  if (resetFiltersBtn) {
    resetFiltersBtn.addEventListener("click", () => {
      // ★すでにある searchInput 変数があればそのまま中身を空にする！
      const searchInputEl = document.getElementById("search-input");
      if (searchInputEl) searchInputEl.value = "";

      // パワー・コスト入力クリア
      ['power-min-input', 'power-max-input', 'cost-min-input', 'cost-max-input', 'sub-search-input'].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.value = "";
      });

      // スライド内のサブ検索欄も1個目以外を削除し、1個目の中身を空にする
      const container = document.getElementById("dynamic-sub-search-container");
      if (container) {
        container.replaceChildren(createSubSearchRow());
        const firstNewRow = container.querySelector(".sub-search-row");
        if (firstNewRow) bindSubSearchRowEvents(firstNewRow);
      }

      // 文明ボタンのアクティブも全部外す
      document.querySelectorAll('#search-view .civ-btn').forEach(b => b.classList.remove('active'));
      if (mainTypeFilter) mainTypeFilter.reset();

      switchView('search');
      renderSearchResults("", true); // 空文字を渡して全カードを再表示！
    });
  }
});

function saveFavorite() {
  localStorage.setItem('tcg_favorite', JSON.stringify(userFavorite));
  window.TCGSync?.schedule();
}

let userFavorite = JSON.parse(localStorage.getItem('tcg_favorite')) || {};

// 描き直しても、読み込み済みのカード画像は使い回す（keep-images.js）
// Same cost: cards of the same civilization sit together (光 水 闇 火 自然, then multicolour, then ゼロ),
// and the same card stays next to itself. Used by the collection and the wanted list.
const CIV_ORDER = ['光', '水', '闇', '火', '自然'];
function civGroupKey(card) {
  if (card._civKey) return card._civKey;
  const set = new Set();
  const raw = card.civilizations;
  (Array.isArray(raw) ? raw.flat(2) : String(raw || '').split(/[\/、,・]/)).forEach(c => { c = String(c).trim(); if (CIV_ORDER.includes(c)) set.add(c); });
  const idx = [...set].map(c => CIV_ORDER.indexOf(c)).sort((x, y) => x - y);
  const key = !idx.length ? [99] : idx.length === 1 ? [idx[0]] : [10 + idx.length, ...idx];
  Object.defineProperty(card, '_civKey', { value: key, enumerable: false });
  return key;
}
function compareByCivThenCard(a, b) {
  const ka = civGroupKey(a), kb = civGroupKey(b);
  for (let i = 0; i < Math.max(ka.length, kb.length); i++) { const d = (ka[i] ?? -1) - (kb[i] ?? -1); if (d) return d; }
  const na = String(a.name || '').replace(/\(.*\)$/, ''), nb = String(b.name || '').replace(/\(.*\)$/, '');
  if (na !== nb) return na < nb ? -1 : 1;
  return (Number(b.id) || 0) - (Number(a.id) || 0);
}
function renderFavoriteCards() {
  const back = window.TCGKeepImages?.(document.getElementById('favorite-results-grid'));
  drawFavoriteCards();
  back?.();
}
function drawFavoriteCards() {
  const container = document.getElementById("favorite-results-grid");
  if (!container) return;

  const favoriteCardNames = Object.keys(userFavorite).filter(name => userFavorite[name] > 0);
  let displayCards = allCards.filter(card => favoriteCardNames.includes(card.name));

  const searchInput = document.getElementById("favorite-search-input");
  // カードを探す画面と同じ判定（スペース区切りの言葉ごとに名前・型番・種族・テキストのどれかに当たればOK）
  const keywords = searchInput ? searchInput.value.trim().split(/\s+/).map(normalizeQuery).filter(Boolean) : [];
  if (keywords.length) displayCards = displayCards.filter(card => matchesUnifiedSearch(card, keywords));

  const selectedCivs = Array.from(document.querySelectorAll('#favorite-view .civ-btn.active')).map(b => b.dataset.civ);
  if (selectedCivs.length > 0) {
    // 検索画面と同じ判定（文明ボタンと単色・多色をいっしょに押したときも両方で絞り込む）
    displayCards = displayCards.filter(card => matchesCardSearchFilters(card, { selectedCivs }));
  }

  const sortSelect = document.getElementById('favorite-sort-select');
  const sortOrder = sortSelect ? sortSelect.value : 'release-new';

  if (sortOrder === 'release-new') {
    displayCards.sort((a, b) => (b.id !== undefined ? Number(b.id) : 0) - (a.id !== undefined ? Number(a.id) : 0));
  } else if (sortOrder === 'release-old') {
    displayCards.sort((a, b) => (a.id !== undefined ? Number(a.id) : 0) - (b.id !== undefined ? Number(b.id) : 0));
  } else if (sortOrder === 'cost-desc') {
    displayCards.sort((a, b) => (parseInt(b.cost, 10) || -1) - (parseInt(a.cost, 10) || -1) || compareByCivThenCard(a, b));
  } else if (sortOrder === 'cost-asc') {
    displayCards.sort((a, b) => (parseInt(a.cost, 10) || 999) - (parseInt(b.cost, 10) || 999) || compareByCivThenCard(a, b));
  }

  if (displayCards.length === 0) {
    container.innerHTML = `<p class="empty-search-message">条件に一致するほしいものリストのカードがありません...</p>`;
    return;
  }

  container.innerHTML = "";
  displayCards.forEach(card => {
    const cardEl = document.createElement('div');
    cardEl.className = 'card-item draggable-card';
    cardEl.setAttribute('draggable', 'true');
    cardEl.dataset.cardName = card.name;
    
    const imageUrl = card.image_url || card.image || card.img || '';
    const productCode = card.product_code || '';
    let displayName = card.name || 'カード名';
    let displayCode = productCode;
    
    const match = card.name ? card.name.match(/^(.*?)\((.*?)\)$/) : null;
    if (match) {
      displayName = match[1].trim();
      displayCode = match[2].trim();
    }

    const count = userFavorite[card.name] || 1;

    let lowestPrice = null;
    const latestPriceDate = getFreshPriceDay(card.name);
    if (latestPriceDate) {
          const dayData = priceData[card.name][latestPriceDate];
          const arr = [];
          if (dayData.cardrush && Array.isArray(dayData.cardrush)) {
            const p = dayData.cardrush[0];
            if (p !== "×" && typeof p === 'number' && p > 0) arr.push(p);
          }
          if (dayData.torecolo && Array.isArray(dayData.torecolo)) {
            const p = dayData.torecolo[0];
            if (p !== "×" && typeof p === 'number' && p > 0) arr.push(p);
          }
          if (arr.length > 0) lowestPrice = Math.min(...arr);
    }

    const priceText = lowestPrice !== null ? `¥${lowestPrice.toLocaleString()}` : "¥—";

 cardEl.innerHTML = `
  <div class="card-count-badge">×${count}</div>

  <div class="card-image-wrapper">
    <img src="${imageUrl}" alt="${displayName}" class="card-thumb" loading="lazy" />
  </div>

  <div class="card-content">
    <h3 class="card-title">${displayName}</h3>
    <p class="card-code">${displayCode}</p>
    <div class="card-price-info">
      <span class="price-val">${priceText}</span>
    </div>
  </div>
`;

    // ★★★★★ ほしいものリストからドラッグ開始 ★★★★★
    cardEl.addEventListener('dragstart', (e) => {
      e.stopPropagation();

      const targetName = cardEl.dataset.cardName || card.name;

      // 「ほしいものリストから来た」と記録
      window.dragSourceArea = 'favorite';

      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', targetName);
      e.dataTransfer.setData('card/name', targetName);
      e.dataTransfer.setData('card/code', displayCode);
      e.dataTransfer.setData('source/area', 'favorite');

      console.log(
        'ほしいものリストからドラッグ開始:',
        targetName,
        ' / 現在の枚数:',
        userFavorite[targetName]
      );
    });

    cardEl.addEventListener('click', () => {
      openCardModal({
        name: card.name,
        code: displayCode,
        image: imageUrl,
        price: priceText,
        cardData: card
      });
    });

    container.appendChild(cardEl);
  });
}

// コレクションの枚数が増えた分だけ、同じカードをほしいものから減らす（lists-core.js）。
let collectionBefore = null;
// コレクションに追加した日時（並べ替えの「追加順」用）。{ カード名: ミリ秒 } をこの端末に保存する。
// 枚数が増えたときに今の時刻を付ける。この仕組みより前から登録してあるカードは日時がないので、
// それより古いものとして、コレクションに入っている順に並べる。
const COLLECTION_ADDED_KEY = 'tcg_collection_added';
let collectionAdded = (() => { try { return JSON.parse(localStorage.getItem(COLLECTION_ADDED_KEY)) || {}; } catch (e) { return {}; } })();
function stampCollectionAdded(before, after) {
  const now = Date.now();
  let changed = false;
  for (const [name, count] of Object.entries(after || {})) {
    if ((Number(count) || 0) > (Number((before || {})[name]) || 0)) { collectionAdded[name] = now; changed = true; }
  }
  for (const name of Object.keys(collectionAdded)) {
    if (!((Number((after || {})[name]) || 0) > 0)) { delete collectionAdded[name]; changed = true; }
  }
  if (changed) { try { localStorage.setItem(COLLECTION_ADDED_KEY, JSON.stringify(collectionAdded)); } catch (e) { /* 並べ替えに使うだけ */ } }
}
function collectionAddedRank() {
  const names = Object.keys(userCollection);
  const order = new Map(names.map((name, i) => [name, i]));
  // 日時のないカードは日時のあるどのカードよりも前（古い）扱い
  return card => collectionAdded[card.name] || (order.has(card.name) ? order.get(card.name) - names.length : -names.length - 1);
}

function saveCollection() {
  localStorage.setItem('tcg_collection', JSON.stringify(userCollection));
  stampCollectionAdded(collectionBefore || {}, userCollection);
  document.dispatchEvent(new Event('tcg:collection-saved'));
  const settled = window.TCGListsCore ? window.TCGListsCore.settle(userFavorite, collectionBefore || {}, userCollection) : [];
  collectionBefore = { ...userCollection };
  if (settled.length) {
    saveFavorite();
    document.dispatchEvent(new CustomEvent('tcg:lists-changed', { detail: { list: 'favorite', names: settled } }));
  }
  window.TCGSync?.schedule();
}

// Cloud save (or another tab) changed the saved collection / wanted list: reload and redraw.
document.addEventListener('tcg:data-synced', e => {
  const changed = (e && e.detail) || {};
  try {
    if (changed.collection) { const before = collectionBefore || {}; userCollection = JSON.parse(localStorage.getItem('tcg_collection')) || {}; if (Object.keys(before).length) stampCollectionAdded(before, userCollection); collectionBefore = { ...userCollection }; }
    if (changed.favorite) userFavorite = JSON.parse(localStorage.getItem('tcg_favorite')) || {};
  } catch (err) { return; }
  if (changed.collection && document.body.classList.contains('collection-mode')) renderCollectionCards();
  if (changed.favorite && document.body.classList.contains('favorite-mode')) renderFavoriteCards();
});

let userCollection = JSON.parse(localStorage.getItem('tcg_collection')) || {};
collectionBefore = { ...userCollection };

// ==========================
// ★ 相場モード（全カード対象の上昇・下落ランキング）のロジック
// ==========================
let marketUpLimit = 15;
let marketDownLimit = 15;
let cachedMarketValidCards = { up: [], down: [] };

function renderMarketRankings(filterText = "") {
  const rawKeywords = filterText.trim().split(/\s+/).filter(Boolean);
  const normalizedKeywords = rawKeywords.map(kw => normalizeQuery(kw)).filter(Boolean);

  const filtered = allCards.filter(card => {
    const nameNorm = normalizeQuery(card.name);
    const codeNorm = normalizeQuery(card.product_code);
    const textNorm = normalizeQuery(card.card_text || card.text || "");
    const raceNorm = normalizeQuery(card.race || "");

    return normalizedKeywords.length === 0 || normalizedKeywords.every(kw => {
      return nameNorm.includes(kw) || 
             codeNorm.includes(kw) || 
             textNorm.includes(kw) || 
             raceNorm.includes(kw);
    });
  });

  const cardsWithDiff = filtered.map(card => {
    const cardName = card.name;
    let diffPercent = 0;
    let hasPriceData = false;

    if (priceData && priceData[cardName]) {
      const dates = Object.keys(priceData[cardName]).sort();
      if (dates.length >= 2) {
        const prevDates = dates[dates.length - 2];
        const latestDate = dates[dates.length - 1];
        
        const getLowest = (dayData) => {
          if (!dayData) return null;
          const arr = [];
          if (dayData.cardrush && Array.isArray(dayData.cardrush)) {
            const p = dayData.cardrush[0];
            if (p !== "×" && typeof p === 'number' && p > 0) arr.push(p);
          }
          if (dayData.torecolo && Array.isArray(dayData.torecolo)) {
            const p = dayData.torecolo[0];
            if (p !== "×" && typeof p === 'number' && p > 0) arr.push(p);
          }
          return arr.length > 0 ? Math.min(...arr) : null;
        };

        const prevPrice = getLowest(priceData[cardName][prevDates]);
        const latestPrice = getLowest(priceData[cardName][latestDate]);

        if (prevPrice !== null && latestPrice !== null && prevPrice > 0) {
          diffPercent = ((latestPrice - prevPrice) / prevPrice) * 100;
          hasPriceData = true;
        }
      }
    }

    return {
      card: card,
      diffPercent: diffPercent,
      hasPriceData: hasPriceData
    };
  });

  const validCards = cardsWithDiff.filter(item => item.hasPriceData);

  const upSorted = [...validCards].sort((a, b) => b.diffPercent - a.diffPercent);
  const downSorted = [...validCards].sort((a, b) => a.diffPercent - b.diffPercent);

  cachedMarketValidCards.up = upSorted.length > 0 ? upSorted.map(item => item.card) : filtered;
  cachedMarketValidCards.down = downSorted.length > 0 ? downSorted.map(item => item.card) : filtered.slice(15);

  const finalUpCards = cachedMarketValidCards.up.slice(0, marketUpLimit);
  const finalDownCards = cachedMarketValidCards.down.slice(0, marketDownLimit);

  renderMarketCardsWithRanking(finalUpCards, 'market-up-ranking-list', 'up');
  renderMarketCardsWithRanking(finalDownCards, 'market-down-ranking-list', 'down');
}

function renderMarketCardsWithRanking(cards, targetId, type) {
  const container = document.getElementById(targetId);
  if (!container) return;
  
  container.innerHTML = '';

  if (cards.length === 0) {
    container.innerHTML = `<p class="empty-list-message">該当するカードが見当たりません</p>`;
    return;
  }

  cards.forEach((card, index) => {
    const cardEl = document.createElement('div');
    cardEl.className = 'card-item';
    
    const cardName = card.name;
    let priceText = '¥—';
    let changeText = '（—）';

    if (priceData && priceData[cardName]) {
      const dates = Object.keys(priceData[cardName]).sort();
      if (dates.length >= 2) {
        const prevDate = dates[dates.length - 2];
        const latestDate = dates[dates.length - 1];
        
        const prevPrices = priceData[cardName][prevDate];
        const latestPrices = priceData[cardName][latestDate];
        
        const getLowest = (dayData) => {
          if (!dayData) return null;
          const arr = [];
          if (dayData.cardrush && Array.isArray(dayData.cardrush)) {
            const p = dayData.cardrush[0];
            if (p !== "×" && typeof p === 'number' && p > 0) arr.push(p);
          }
          if (dayData.torecolo && Array.isArray(dayData.torecolo)) {
            const p = dayData.torecolo[0];
            if (p !== "×" && typeof p === 'number' && p > 0) arr.push(p);
          }
          return arr.length > 0 ? Math.min(...arr) : null;
        };

        const prevPrice = getLowest(prevPrices);
        const latestPrice = getLowest(latestPrices);

        if (prevPrice !== null && latestPrice !== null) {
          priceText = `¥${Number(prevPrice).toLocaleString()}➔¥${Number(latestPrice).toLocaleString()}`;
          const diff = latestPrice - prevPrice;
          const percent = Math.round((diff / prevPrice) * 100);
          if (diff > 0) changeText = `（▲ +${percent}%）`;
          else if (diff < 0) changeText = `（▼ ${percent}%）`;
          else changeText = `（±0%）`;
        } else if (latestPrice !== null) {
          priceText = `¥${Number(latestPrice).toLocaleString()}`;
        }
      }
    }

    const changeClass = type === 'up' ? 'up' : 'down';
    const imageUrl = card.image_url || card.image || card.img || '';
    
    let displayName = card.name || 'カード名';
    let displayCode = card.product_code || '';
    const match = card.name ? card.name.match(/^(.*?)\((.*?)\)$/) : null;
    if (match) {
      displayName = match[1].trim();
      displayCode = match[2].trim();
    }

      const rank = index + 1;

      const rankClass =
        rank === 1 ? 'rank-1' :
        rank === 2 ? 'rank-2' :
        rank === 3 ? 'rank-3' :
        'rank-other';

      const rankBadgeHtml = `
        <div class="rank-badge ${rankClass}">${rank}位</div>
      `;

    cardEl.innerHTML = `
      ${rankBadgeHtml}
      <img src="${imageUrl}" alt="${displayName}" loading="lazy">
      <div class="card-code">${displayCode}</div>
      <div class="card-title" title="${displayName}">${displayName}</div>
      <div class="price-container">
        <div class="price-transition">${priceText}</div>
        <div class="price-change ${changeClass}">${changeText}</div>
      </div>
    `;
    

    cardEl.addEventListener('click', () => {
      openCardModal({
        image: imageUrl,
        name: card.name || 'カード名',
        code: displayCode,
        price: priceText,
        cardData: card
      });
    });

    container.appendChild(cardEl);
  });
}

// 相場画面での横スクロール追加読み込みの設定
document.addEventListener("DOMContentLoaded", () => {
  const upListEl = document.getElementById('market-up-ranking-list');
  const downListEl = document.getElementById('market-down-ranking-list');

  const handleHorizontalScroll = (container, type) => {
    if (!container) return;
    const { scrollLeft, scrollWidth, clientWidth } = container;
    // 右端からあと 150px 以内に入ったら追加読み込み
    if (scrollLeft + clientWidth >= scrollWidth - 150) {
      let updated = false;
      if (type === 'up' && marketUpLimit < cachedMarketValidCards.up.length) {
        marketUpLimit += 15;
        updated = true;
      } else if (type === 'down' && marketDownLimit < cachedMarketValidCards.down.length) {
        marketDownLimit += 15;
        updated = true;
      }

      if (updated) {
        if (type === 'up') {
          renderMarketCardsWithRanking(cachedMarketValidCards.up.slice(0, marketUpLimit), 'market-up-ranking-list', 'up');
        } else {
          renderMarketCardsWithRanking(cachedMarketValidCards.down.slice(0, marketDownLimit), 'market-down-ranking-list', 'down');
        }
      }
    }
  };

  if (upListEl) {
    upListEl.addEventListener('scroll', () => handleHorizontalScroll(upListEl, 'up'));
  }
  if (downListEl) {
    downListEl.addEventListener('scroll', () => handleHorizontalScroll(downListEl, 'down'));
  }
});




// 描き直しても、読み込み済みのカード画像は使い回す（keep-images.js）
function renderCollectionCards() {
  const back = window.TCGKeepImages?.(document.getElementById('collection-results-grid'));
  drawCollectionCards();
  back?.();
}
function drawCollectionCards() {
  const container = document.getElementById("collection-results-grid");
  if (!container) return;

  console.log("【デバッグ】現在の userCollection のキー一覧:", Object.keys(userCollection));
  console.log("【デバッグ】全カードデータの最初の1件の name:", allCards[0] ? allCards[0].name : "データなし");
  

  // 1. コレクションに入っているカード名（枚数が1枚以上）を抽出
  const collectedCardNames = Object.keys(userCollection).filter(name => userCollection[name] > 0);
  
  // 2. そのまま完全一致するカードだけを表示用に絞り込むよ！
  let displayCards = allCards.filter(card => collectedCardNames.includes(card.name));

  // 2. コレクション専用の検索キーワード適用
  const searchInput = document.getElementById("collection-search-input");
  // カードを探す画面と同じ判定（スペース区切りの言葉ごとに名前・型番・種族・テキストのどれかに当たればOK）
  const keywords = searchInput ? searchInput.value.trim().split(/\s+/).map(normalizeQuery).filter(Boolean) : [];
  if (keywords.length) displayCards = displayCards.filter(card => matchesUnifiedSearch(card, keywords));

  // 3. 検索画面と共通の文明フィルターが選ばれていれば連動させる
  const selectedCivs = Array.from(document.querySelectorAll('#collection-view .civ-btn.active')).map(b => b.dataset.civ);
  if (selectedCivs.length > 0) {
    // 検索画面と同じ判定（文明ボタンと単色・多色をいっしょに押したときも両方で絞り込む）
    displayCards = displayCards.filter(card => matchesCardSearchFilters(card, { selectedCivs }));
  }

  // 4. 並べ替え（ソート）処理
  const sortSelect = document.getElementById('collection-sort-select');
  const sortOrder = sortSelect ? sortSelect.value : 'release-new';

  if (sortOrder === 'release-new') {
    displayCards.sort((a, b) => (b.id !== undefined ? Number(b.id) : 0) - (a.id !== undefined ? Number(a.id) : 0));
  } else if (sortOrder === 'release-old') {
    displayCards.sort((a, b) => (a.id !== undefined ? Number(a.id) : 0) - (b.id !== undefined ? Number(b.id) : 0));
  } else if (sortOrder === 'cost-desc') {
    displayCards.sort((a, b) => (parseInt(b.cost, 10) || -1) - (parseInt(a.cost, 10) || -1) || compareByCivThenCard(a, b));
  } else if (sortOrder === 'cost-asc') {
    displayCards.sort((a, b) => (parseInt(a.cost, 10) || 999) - (parseInt(b.cost, 10) || 999) || compareByCivThenCard(a, b));
  } else if (sortOrder === 'added-new' || sortOrder === 'added-old') {
    const rank = collectionAddedRank(), dir = sortOrder === 'added-new' ? -1 : 1;
    displayCards.sort((a, b) => dir * (rank(a) - rank(b)));
  }

  if (displayCards.length === 0) {
    container.innerHTML = `<p class="empty-search-message">条件に一致するコレクションカードがありません...</p>`;
    return;
  }

  container.innerHTML = "";
  displayCards.forEach(card => {
  const cardEl = document.createElement('div');

  cardEl.className = 'card-item draggable-card';
  cardEl.setAttribute('draggable', 'true');

  // userCollectionのキーになる正式名称を保存
  cardEl.dataset.cardName = card.name;
    
    const imageUrl = card.image_url || card.image || card.img || '';
    const productCode = card.product_code || '';
    let displayName = card.name || 'カード名';
    let displayCode = productCode;
    
    const match = card.name ? card.name.match(/^(.*?)\((.*?)\)$/) : null;
    if (match) {
      displayName = match[1].trim();
      displayCode = match[2].trim();
    }

    const count = userCollection[card.name] || 1;

    // 最新価格の取得
    let lowestPrice = null;
    const latestPriceDate = getFreshPriceDay(card.name);
    if (latestPriceDate) {
      lowestPrice = getLowestPrice(priceData[card.name][latestPriceDate]);
    }
    const currentPriceText = lowestPrice !== null ? `¥${Number(lowestPrice).toLocaleString()}` : "¥—";

    cardEl.innerHTML = `
  <div class="card-count-badge">×${count}</div>

      <img src="${imageUrl}" alt="${displayName}" loading="lazy">
      <div class="card-code">${displayCode}</div>
      <div class="card-title" title="${displayName}">${displayName}</div>
      <div class="price-container">
        <div class="price-transition price-blue">${currentPriceText}</div>
      </div>
    `;

    cardEl.addEventListener('click', () => {
      openCardModal({
        image: imageUrl,
        name: card.name,
        code: displayCode,
        price: currentPriceText,
        cardData: card
      });
    });

    container.appendChild(cardEl);
  });
}





document.addEventListener("DOMContentLoaded", () => {
  // 1. 画面右下のフローティングボタン作成
  const existingBtn = document.getElementById('floating-add-card-btn');
  if (existingBtn) existingBtn.remove();

  const floatingBtn = document.createElement('button');
  floatingBtn.id = 'floating-add-card-btn';
  floatingBtn.title = 'カードを追加';
  floatingBtn.innerHTML = `<span>＋ カードを追加</span>`;
  floatingBtn.className = 'floating-add-card-btn';

  document.body.appendChild(floatingBtn);

  const drawer = document.getElementById('search-drawer');
  const backdrop = document.getElementById('search-drawer-backdrop');
  const closeBtn = document.getElementById('search-drawer-close');

  // --- ★ドロワー内の検索窓やボタンのイベント設定 ---
  const drawerSearchInput = document.getElementById('drawer-search-input');
  if (drawerSearchInput) {
    drawerSearchInput.addEventListener('input', renderDrawerSearchResults);
  }
  // 詳細条件の「カードタイプ」（文明の条件の上）
  const drawerCivSection = document.getElementById('drawer-civMatchMode')?.closest('.margin-bottom-16');
  if (drawerCivSection && !drawerTypeFilter) {
    drawerTypeFilter = createCardTypeFilter(() => renderDrawerSearchResults());
    drawerTypeFilter.node.classList.add('margin-bottom-16');
    drawerCivSection.before(drawerTypeFilter.node);
  }

  const drawerCivButtons = document.querySelectorAll('.drawer-civ-btn');
  drawerCivButtons.forEach(button => {
    button.addEventListener('click', () => {
      button.classList.toggle('active');
      renderDrawerSearchResults();
    });
  });

  // ドロワー内の同名カードまとめチェックボックス・ソートセレクト・詳細オプションのイベント登録
  const drawerUniqueCheckbox = document.getElementById('drawerUniqueModeCheckbox');
  if (drawerUniqueCheckbox) {
    drawerUniqueCheckbox.addEventListener('change', renderDrawerSearchResults);
  }

  const drawerSortSelect = document.getElementById('drawer-sort-order-select');
  if (drawerSortSelect) {
    drawerSortSelect.addEventListener('change', renderDrawerSearchResults);
  }

  // ドロワー内のパワー・コスト・詳細入力変更時のイベント登録
  ['drawer-power-min-input', 'drawer-power-max-input', 'drawer-cost-min-input', 'drawer-cost-max-input'].forEach(id => {
    const el = document.getElementById(id);
    if (el) {
      el.addEventListener("input", () => {
        renderDrawerSearchResults();
      });
    }
  });
  const drawerFilterBtn = document.getElementById('drawer-filter-toggle-btn');
  const drawerOptionsPopup = document.getElementById('drawer-options-popup');
  const drawerOptionsCloseBtn = document.getElementById('drawer-options-close-btn');
  const drawerOptionsBackdrop = document.getElementById('drawer-options-backdrop');

  if (drawerFilterBtn && drawerOptionsPopup) {
    const toggleDrawerMenu = () => {
      const isOpen = drawerOptionsPopup.classList.toggle('show');
      if (drawerOptionsBackdrop) drawerOptionsBackdrop.classList.toggle('show', isOpen);
    };

    drawerFilterBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleDrawerMenu();
    });

    if (drawerOptionsCloseBtn) {
      drawerOptionsCloseBtn.addEventListener('click', () => {
        drawerOptionsPopup.classList.remove('show');
        if (drawerOptionsBackdrop) drawerOptionsBackdrop.classList.remove('show');
      });
    }

    if (drawerOptionsBackdrop) {
      drawerOptionsBackdrop.addEventListener('click', () => {
        drawerOptionsPopup.classList.remove('show');
        drawerOptionsBackdrop.classList.remove('show');
      });
    }
  }

  // --- ★ドロワー内のサブ検索行に対するイベント設定・共通化関数 ---
  function bindDrawerSubSearchRowEvents(row) {
    const inputEl = row.querySelector(".slide-sub-input");
    const typeSelect = row.querySelector(".slide-sub-type");
    const removeBtn = row.querySelector(".remove-sub-search-btn");

    if (inputEl) {
      inputEl.addEventListener("input", () => {
        renderDrawerSearchResults();
      });
    }

    if (typeSelect) {
      typeSelect.addEventListener("change", () => {
        renderDrawerSearchResults();
      });
    }

    if (removeBtn) {
      removeBtn.addEventListener("click", () => {
        const container = document.getElementById("drawer-dynamic-sub-search-container");
        if (container && container.querySelectorAll(".sub-search-row").length > 1) {
          row.remove();
        } else {
          if (inputEl) inputEl.value = "";
        }
        renderDrawerSearchResults();
      });
    }
  }

  // 1. ドロワー内の既存のサブ検索行にイベントをバインド
  const drawerDynamicContainer = document.getElementById("drawer-dynamic-sub-search-container");
  if (drawerDynamicContainer) {
    drawerDynamicContainer.querySelectorAll(".sub-search-row").forEach(row => {
      bindDrawerSubSearchRowEvents(row);
    });
  }

  // 2. ドロワー内詳細メニューの「＋」ボタンでサブ検索行を増やす処理
  const drawerAddSubBtn = document.getElementById("drawer-add-sub-search-btn");
  if (drawerAddSubBtn && drawerDynamicContainer) {
    drawerAddSubBtn.addEventListener("click", () => {
      const newRow = document.createElement("div");
      newRow.className = "sub-search-row";
      newRow.innerHTML = `
      <select class="slide-sub-type select-sub-type" aria-label="探す対象">
        <option value="free">フリー</option>
        <option value="name">名前</option>
        <option value="text">テキスト</option>
        <option value="race">種族</option>
      </select>
      <div class="sub-search-input-wrap">

        <input
          type="text"
          class="slide-sub-input"
          placeholder="追加キーワード..."
        />

        <button
          type="button"
          class="remove-sub-search-btn"
          title="削除"
        >✕</button>

      </div>
    `;
      bindDrawerSubSearchRowEvents(newRow);
      drawerDynamicContainer.appendChild(newRow);
    });
  }

 const drawerResetFiltersBtn = document.getElementById("drawer-reset-filters-btn");
  if (drawerResetFiltersBtn) {
    drawerResetFiltersBtn.addEventListener("click", () => {
      // メイン検索欄をリセット
      if (drawerSearchInput) drawerSearchInput.value = "";

      // パワー・コスト範囲をリセット
      [
        'drawer-power-min-input',
        'drawer-power-max-input',
        'drawer-cost-min-input',
        'drawer-cost-max-input'
      ].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.value = "";
      });

      // 詳細検索のサブ検索欄をすべてリセット
      // ※ .slide-sub-input は複数追加されるため
      //    document.getElementById() ではなく querySelectorAll() を使う
      document.querySelectorAll(
        '#drawer-dynamic-sub-search-container .slide-sub-input'
      ).forEach(input => {
        input.value = "";
      });

      // サブ検索の種類も「フリー」に戻す
      document.querySelectorAll(
        '#drawer-dynamic-sub-search-container .slide-sub-type'
      ).forEach(select => {
        select.value = "free";
      });

      // 文明フィルターをリセット
      document.querySelectorAll('.drawer-civ-btn').forEach(b => {
        b.classList.remove('active');
      });

      // 文明条件も「いずれか含む」に戻す
      const drawerCivMatchMode = document.getElementById("drawer-civMatchMode");
      if (drawerCivMatchMode) {
        drawerCivMatchMode.value = "or";
      }
      if (drawerTypeFilter) drawerTypeFilter.reset();

      // 検索結果を再描画
      renderDrawerSearchResults();
    });
  }

  // --- ★ドロワー内の検索結果を描画する関数（修正版：検索モードと完全同等のロジック） ---
  function renderDrawerSearchResults() {
    const drawerResultsGrid = document.getElementById('drawer-search-results');
    const drawerSearchInput = document.getElementById('drawer-search-input');
    if (!drawerResultsGrid) return;

    // ドロップ受け入れの初期化（一度だけ）
    if (!drawerResultsGrid.dataset.dropInitialized) {
      drawerResultsGrid.dataset.dropInitialized = "true";
      drawerResultsGrid.addEventListener('dragover', (e) => {
        e.preventDefault();
        drawerResultsGrid.classList.add('drag-over');
      });
      drawerResultsGrid.addEventListener('dragleave', () => {
        drawerResultsGrid.classList.remove('drag-over');
      });
      drawerResultsGrid.addEventListener('drop', (e) => {
        e.preventDefault();
        drawerResultsGrid.classList.remove('drag-over');
        // ドロワー上でのドロップは、どこにドロップされてもコレクションから減算する（ドロワーにカードを戻す/移動する挙動）
        let cardName = e.dataTransfer.getData('card/name') || e.dataTransfer.getData('text/plain');
        const sourceArea = e.dataTransfer.getData('source/area');
        console.log("ドロワーにドロップされたよ - カード:", cardName, " / エリア:", sourceArea);
           // ==========================================
        // コレクション → ドロワー
        // ★今までの処理は残す
        // ==========================================
        if (sourceArea === 'collection' &&
            typeof userCollection !== 'undefined' &&
            cardName) {

          if (userCollection[cardName] && userCollection[cardName] > 0) {
            userCollection[cardName] -= 1;

            if (userCollection[cardName] <= 0) {
              delete userCollection[cardName];
            }
          }

          saveCollection();

          const collectionView = document.getElementById('collection-view');

          if (collectionView && document.body.classList.contains('collection-mode')) {
            renderCollectionCards();
          }

          renderDrawerSearchResults();
        }

        // ==========================================
        // ほしいものリスト → ドロワー
        // ★今回追加する処理
        // ==========================================
        else if (sourceArea === 'favorite' &&
                 typeof userFavorite !== 'undefined' &&
                 cardName) {

          console.log(
            '★★★ ほしいもの → ドロワー ★★★',
            cardName,
            ' / 移動前:',
            userFavorite[cardName]
          );

          // 1枚減らす
          if (userFavorite[cardName] && userFavorite[cardName] > 0) {

            userFavorite[cardName] -= 1;

            // 0枚になったらリストから削除
            if (userFavorite[cardName] <= 0) {
              delete userFavorite[cardName];
            }

            // 保存
            saveFavorite();

            // ほしいものリストを即更新
            renderFavoriteCards();

            console.log(
              '★★★ ほしいもの更新完了 ★★★',
              cardName,
              ' / 残り:',
              userFavorite[cardName] || 0
            );
          }

          // ドロワー側も更新
          renderDrawerSearchResults();
        }
      });
    }

    const rawKeywords = drawerSearchInput ? drawerSearchInput.value.trim().split(/\s+/).filter(Boolean) : [];
    const normalizedKeywords = rawKeywords.map(kw => normalizeQuery(kw)).filter(Boolean);
    const drawerSelectedCivs = Array.from(document.querySelectorAll('.drawer-civ-btn.active')).map(btn => btn.dataset.civ);

    // ドロワー用ダイナミックサブ検索条件の取得
    const drawerSlideSubRows = document.querySelectorAll("#drawer-dynamic-sub-search-container .sub-search-row");
    const drawerSlideConditions = Array.from(drawerSlideSubRows).map(row => {
      const typeSelect = row.querySelector(".slide-sub-type");
      const inputEl = row.querySelector(".slide-sub-input");
      const rawVal = inputEl ? inputEl.value.trim() : "";
      const keywords = rawVal.split(/\s+/).map(kw => normalizeQuery(kw)).filter(Boolean);
      return {
        type: typeSelect ? typeSelect.value : "free",
        keywords: keywords
      };
    }).filter(cond => cond.keywords.length > 0);
    const powerMin = document.getElementById("drawer-power-min-input") ? parseInt(document.getElementById("drawer-power-min-input").value, 10) : NaN;
    const powerMax = document.getElementById("drawer-power-max-input") ? parseInt(document.getElementById("drawer-power-max-input").value, 10) : NaN;
    const costMin = document.getElementById("drawer-cost-min-input") ? parseInt(document.getElementById("drawer-cost-min-input").value, 10) : NaN;
    const costMax = document.getElementById("drawer-cost-max-input") ? parseInt(document.getElementById("drawer-cost-max-input").value, 10) : NaN;
    const matchMode = document.getElementById('drawer-civMatchMode') ? document.getElementById('drawer-civMatchMode').value : 'or';

    const filtered = allCards.filter(card => {
      // カードを探す画面と同じ判定（言葉ごとに名前・型番・種族・テキストのどれかに当たればOK）
      if (!matchesUnifiedSearch(card, normalizedKeywords)) return false;
      if (drawerTypeFilter) { const t = drawerTypeFilter.get(); if (!matchesCardTypeFilter(card, t.cardTypes, t.twinpact)) return false; }

      // 2. 文明フィルターの判定
      if (drawerSelectedCivs.length > 0) {
        const civs = card._civList || [];
        const isMulti = card._isMulti;
        const isMono = card._isMono;

        const civButtons = drawerSelectedCivs.filter(c => !['単色', '多色'].includes(c));
        const hasMultiSelected = drawerSelectedCivs.includes('多色');
        const hasMonoSelected = drawerSelectedCivs.includes('単色');

        let matchesCiv = true;

        if (civButtons.length === 0) {
          if (hasMultiSelected && !hasMonoSelected) {
            if (!isMulti) matchesCiv = false;
          } else if (hasMonoSelected && !hasMultiSelected) {
            if (!isMono) matchesCiv = false;
          }
        } else if (civButtons.length > 0) {
          if (matchMode === 'and') {
            const hasAllCivs = civButtons.every(bCiv => civs.includes(bCiv));
            const hasExtraCivs = civs.some(c => !civButtons.includes(c));
            if (!hasAllCivs || hasExtraCivs) matchesCiv = false;
          } else {
            const hasMatchedCiv = civs.some(c => civButtons.includes(c));
            const hasExtraCivs = civs.some(c => !civButtons.includes(c));
            if (civButtons.length === 1) {
              if (!civs.includes(civButtons[0])) matchesCiv = false;
            } else {
              if (!hasMatchedCiv || hasExtraCivs) matchesCiv = false;
            }
          }

          if (matchesCiv) {
            if (hasMultiSelected && !hasMonoSelected) {
              if (!isMulti) matchesCiv = false;
            } else if (hasMonoSelected && !hasMultiSelected) {
              if (!isMono) matchesCiv = false;
            }
          }
        }
        if (!matchesCiv) return false;
      }

      // 3. サブ検索（複数の動的サブ検索条件に対応）
      if (drawerSlideConditions.length > 0) {
        // 枠ごとに「または」、枠内のスペース区切りは「かつ」（検索画面と同じ）
        const matchesAllSlide = drawerSlideConditions.some(cond => {
          const type = cond.type;
          const kws = cond.keywords;
          if (type === 'free') {
            return kws.every(kw => nameNorm.includes(kw) || textNorm.includes(kw) || raceNorm.includes(kw) || rubyNorm.includes(kw));
          } else if (type === 'name') {
            return kws.every(kw => nameNorm.includes(kw) || rubyNorm.includes(kw));
          } else if (type === 'text') {
            return kws.every(kw => textNorm.includes(kw) || rubyNorm.includes(kw));
          } else if (type === 'race') {
            return kws.every(kw => raceNorm.includes(kw));
          }
          return true;
        });
        if (!matchesAllSlide) return false;
      }

      // 4. パワー・コスト範囲指定は、同じ面が両方満たす場合だけ一致。
      if ((!isNaN(powerMin) || !isNaN(powerMax) || !isNaN(costMin) || !isNaN(costMax)) &&
          !(card._faces || buildCardFaces(card)).some(face =>
            faceMatchesNumberRange(face, powerMin, powerMax, costMin, costMax)
          )) {
        return false;
      }

      return true;
    });

    // 同名カードを1枚にまとめる処理
    const uniqueCheckbox = document.getElementById('drawerUniqueModeCheckbox');
    const isUniqueMode = uniqueCheckbox ? uniqueCheckbox.checked : false;

    let displayCards = filtered;
    if (isUniqueMode) {
      displayCards = window.TCGVersions.unique(filtered, allCards); // 一番古い通常版を代表にする
    }

    // 並び替え（ソート）処理
    const sortOrderSelect = document.getElementById('drawer-sort-order-select');
    const sortOrder = sortOrderSelect ? sortOrderSelect.value : 'release-new';

    if (sortOrder === 'release-new') {
      displayCards.sort((a, b) => (b.id !== undefined ? Number(b.id) : 0) - (a.id !== undefined ? Number(a.id) : 0));
    } else if (sortOrder === 'release-old') {
      displayCards.sort((a, b) => (a.id !== undefined ? Number(a.id) : 0) - (b.id !== undefined ? Number(b.id) : 0));
    } else if (sortOrder === 'cost-desc') {
      displayCards.sort((a, b) =>
        Math.max(...(b._faces || buildCardFaces(b)).map(face => parseInt(face.cost, 10) || -1)) -
        Math.max(...(a._faces || buildCardFaces(a)).map(face => parseInt(face.cost, 10) || -1))
      );
    } else if (sortOrder === 'cost-asc') {
      displayCards.sort((a, b) =>
        Math.min(...(a._faces || buildCardFaces(a)).map(face => parseInt(face.cost, 10) || 999)) -
        Math.min(...(b._faces || buildCardFaces(b)).map(face => parseInt(face.cost, 10) || 999))
      );
    }

    window.TCGEndless.stop(drawerResultsGrid);
    drawerResultsGrid.innerHTML = "";

    if (displayCards.length === 0) {
      drawerResultsGrid.innerHTML = `<p class="empty-search-message">一致するカードが見つかりませんでした...</p>`;
      return;
    }

    // 端まで来たら続きを足していく（endless.js）
    window.TCGEndless.fill(drawerResultsGrid, displayCards, card => {
      const cardEl = document.createElement('div');
      cardEl.className = 'card-item draggable-card';
      cardEl.setAttribute('draggable', 'true');
      
      const imageUrl = card.image_url || card.image || card.img || '';
      let displayName = card.name || 'カード名';
      let displayCode = card.product_code || '';
      
      const match = card.name ? card.name.match(/^(.*?)\((.*?)\)$/) : null;
      if (match) {
        displayName = match[1].trim();
        displayCode = match[2].trim();
      }

      cardEl.innerHTML = `
        <img src="${imageUrl}" alt="${displayName}" loading="lazy">
        <div class="card-code">${displayCode}</div>
        <div class="card-title" title="${displayName}">${displayName}</div>
      `;

      cardEl.dataset.cardName = card.name;

      cardEl.addEventListener('dragstart', (e) => {
        const targetName = cardEl.dataset.cardName || card.name;

        // ★ ドラッグ元を確実に覚えておく
        window.dragSourceArea = 'drawer';

        e.dataTransfer.setData('text/plain', targetName);
        e.dataTransfer.setData('card/name', targetName);
        e.dataTransfer.setData('card/code', displayCode);
        e.dataTransfer.setData('source/area', 'drawer');
      });

      // タップでカード詳細を開く（枚数は詳細の「コレクション ‹ ›」か、長押し＋上下スワイプで変える）
      cardEl.addEventListener('click', (e) => {
        e.stopPropagation();
        const day = getFreshPriceDay(card.name);
        const low = day ? getLowestPrice(priceData[card.name][day]) : null;
        openCardModal({
          image: imageUrl,
          name: card.name || 'カード名',
          code: displayCode,
          price: low !== null && low !== undefined ? `¥${Number(low).toLocaleString()}` : '¥—',
          cardData: card
        });
      });

      updateCountBadge(cardEl, Number(userCollection[card.name]) || 0);
      return cardEl;
    });
  }

  // 検索窓に入力があったらリアルタイムで絞り込む
  // ※重複設定を削除するためここを削除


  function openDrawer() {
    if (drawer) {
      drawer.classList.add('show');
      if (typeof renderDrawerSearchResults === 'function') {
        renderDrawerSearchResults();
      }
    }
  }

  function closeDrawer() {
    if (drawer) drawer.classList.remove('show');
  }

  floatingBtn.addEventListener('click', openDrawer);
  if (closeBtn) closeBtn.addEventListener('click', closeDrawer);


  // 2. ドロワー内のカードのドラッグ開始設定（イベント委譲で確実にするよ）
// 2. ドロワー内のカードのドラッグ開始設定（イベント委譲で確実にするよ）
const drawerResults = document.getElementById('drawer-search-results');
  if (drawerResults) {
  drawerResults.addEventListener('dragstart', (e) => {
  const cardItem = e.target.closest('.draggable-card');
  if (!cardItem) return;

  const cardName = cardItem.dataset.cardName || cardItem.querySelector('.card-title').textContent;

  // ★★★ ドロワーからドラッグしたことを記録
  window.dragSourceArea = 'drawer';

  const codeEl = cardItem.querySelector('.card-code');
  const cardCode = codeEl ? codeEl.textContent : '';

  dragStartY = e.clientY;
  e.dataTransfer.setData('text/plain', cardName);
  e.dataTransfer.setData('card/name', cardName);
  e.dataTransfer.setData('card/code', cardCode);
  e.dataTransfer.setData('source/area', 'drawer');

  console.log("ドロワーからドラッグ開始:", cardName);
});
  }

  // コレクション内のカードをドラッグしたときの開始位置記録
  const collectionGridEl = document.getElementById('collection-results-grid');
  if (collectionGridEl) {
    collectionGridEl.addEventListener('dragstart', (e) => {
      const cardItem = e.target.closest('.card-item');
      if (!cardItem) return;

      // ★ここを cardItem.dataset.cardName（型番入りの正式名）を最優先で取得するようにするよ！
      const cardName = cardItem.dataset.cardName || (cardItem.querySelector('.card-title') ? cardItem.querySelector('.card-title').textContent : '');
      const codeEl = cardItem.querySelector('.card-code');
      const cardCode = codeEl ? codeEl.textContent : '';

      dragStartY = e.clientY;
      e.dataTransfer.setData('text/plain', cardName);
      e.dataTransfer.setData('card/name', cardName);
      e.dataTransfer.setData('card/code', cardCode);
      e.dataTransfer.setData('source/area', 'collection');
      console.log("コレクションからドラッグ開始:", cardName);
    });

    collectionGridEl.addEventListener('dragover', (e) => {
      e.preventDefault();
      collectionGridEl.classList.add('drag-over');
    });

    collectionGridEl.addEventListener('dragleave', () => {
      collectionGridEl.classList.remove('drag-over');
    });

    collectionGridEl.addEventListener('drop', (e) => {
      e.preventDefault();
      collectionGridEl.classList.remove('drag-over');
      console.log("ドロップされたよ！");

      let cardName = e.dataTransfer.getData('card/name') || e.dataTransfer.getData('text/plain');
      const sourceArea = e.dataTransfer.getData('source/area');

      console.log("取得データ - カード名:", cardName, " / エリア:", sourceArea);

      if (!cardName) return;

      const dropEndY = e.clientY;
      const moveDistance = dropEndY - dragStartY;

      if (typeof userCollection !== 'undefined') {
        console.log("ドロップ前の保有数:", userCollection[cardName]);

        // ★ コレクションの中からドラッグを始めた場合、ドロワーにドロップされた場合は必ず枚数を減算する！
        if (sourceArea === 'collection') {
          if (userCollection[cardName] && userCollection[cardName] > 0) {
            userCollection[cardName] -= 1;
            if (userCollection[cardName] <= 0) {
              delete userCollection[cardName];
            }
          }
        } else if (sourceArea === 'drawer') {
          // ドロワーから持ってきた場合はプラス！
          userCollection[cardName] = (userCollection[cardName] || 0) + 1;
        }

        console.log("ドロップ後の保有数:", userCollection[cardName]);
        
        if (typeof saveCollection === 'function') saveCollection();
        
        if (typeof renderCollectionCards === 'function') {
          console.log("renderCollectionCards を実行するよ！");
          renderCollectionCards();
        }
      }
    });
  }


  // スマホ：コレクションのカードを長押ししてから上下にスワイプすると1枚ずつ増減する。
  if (collectionGridEl) setupCollectionSwipe(collectionGridEl);
  // カード追加画面（引き出し）の検索結果も同じ操作で増減できる。0枚まで減らせる。
  // ほしいもの一覧も同じ操作で、ほしい枚数を増減する。
  const favoriteGridEl = document.getElementById('favorite-results-grid');
  if (favoriteGridEl) setupCollectionSwipe(favoriteGridEl, { list: 'favorite' });
  const drawerGridEl = document.getElementById('drawer-search-results');
  if (drawerGridEl) setupCollectionSwipe(drawerGridEl, {
    allowZero: true,
    onChange: () => { if (document.body.classList.contains('collection-mode')) renderCollectionCards(); }
  });
   
// ★★★★★ ほしいものリストへのドラッグ＆ドロップ ★★★★★

// 「カード一覧」ではなく「ほしいもの画面全体」をドロップ先にする
const favoriteViewEl = document.getElementById('favorite-view');

if (favoriteViewEl) {

  // ------------------------------------------
  // ドラッグ中
  // ------------------------------------------
  favoriteViewEl.addEventListener('dragover', (e) => {
    e.preventDefault();
    e.stopPropagation();

    favoriteViewEl.classList.add('drag-over');

    if (e.dataTransfer) {
      e.dataTransfer.dropEffect = 'copy';
    }
  });

  // ------------------------------------------
  // ドラッグが外れた
  // ------------------------------------------
  favoriteViewEl.addEventListener('dragleave', (e) => {

    if (!favoriteViewEl.contains(e.relatedTarget)) {
      favoriteViewEl.classList.remove('drag-over');
    }
  });

  // ------------------------------------------
  // ドロップ
  // ------------------------------------------
  favoriteViewEl.addEventListener('drop', (e) => {

    e.preventDefault();
    e.stopPropagation();

    favoriteViewEl.classList.remove('drag-over');

    let cardName = '';
    let sourceArea = '';

    try {

      cardName =
        e.dataTransfer.getData('card/name') ||
        e.dataTransfer.getData('text/plain');

      sourceArea =
        e.dataTransfer.getData('source/area') ||
        window.dragSourceArea ||
        '';

    } catch (err) {

      console.error(
        'ほしいものリスト：ドラッグデータ取得エラー',
        err
      );
    }

    console.log(
      '★★★ ほしいものリスト DROP ★★★',
      'カード:',
      cardName,
      ' / 元:',
      sourceArea
    );

    // カード名が取れなかったら終了
    if (!cardName) {
      console.log(
        'ほしいものリスト：カード名を取得できませんでした'
      );
      return;
    }

    // ------------------------------------------
    // ドロワー → ほしいものリスト
    // ------------------------------------------
    if (sourceArea === 'drawer') {

      if (typeof userFavorite === 'undefined') {
        console.error(
          'userFavorite が存在しません'
        );
        return;
      }

      // 1枚追加
      userFavorite[cardName] =
        (Number(userFavorite[cardName]) || 0) + 1;

      console.log(
        '★★★ ほしいものリストに追加 ★★★',
        cardName,
        ' / 現在:',
        userFavorite[cardName],
        '枚'
      );

      // 保存
      saveFavorite();

      // すぐ画面を更新
      renderFavoriteCards();

      return;
    }

    // ------------------------------------------
    // ほしいもの → ほしいもの
    // ------------------------------------------
    // 同じ場所へのドロップなので何もしない
    if (sourceArea === 'favorite') {

      console.log(
        'ほしいものリスト内の移動なので何もしません'
      );

      return;
    }
  });
}

// ★★★★★ ほしいものリストへのドラッグ＆ドロップここまで ★★★★★


  


// ★検索結果を表示するグリッドなどでもドロップを確実に許可するよ！
  const searchResultsGrid = document.getElementById('search-results-grid');
  if (searchResultsGrid) {
    searchResultsGrid.addEventListener('dragover', (e) => {
      e.preventDefault(); // これがないとdropイベントが発火しないんだよ！
    });

    searchResultsGrid.addEventListener('drop', (e) => {
      e.preventDefault();

      let cardName = e.dataTransfer.getData('card/name') || e.dataTransfer.getData('text/plain');
      const sourceArea = e.dataTransfer.getData('source/area');

      console.log("検索グリッドにドロップされたよ - カード:", cardName, " / エリア:", sourceArea);

      if (!cardName) return;

      // コレクションから引っ張ってきた場合のみ減算！
      if (sourceArea === 'collection' && typeof userCollection !== 'undefined') {
        if (userCollection[cardName] && userCollection[cardName] > 0) {
          userCollection[cardName] -= 1;
          if (userCollection[cardName] <= 0) {
            delete userCollection[cardName];
          }
          console.log("減算後の保有数:", userCollection[cardName]);

          if (typeof saveCollection === 'function') saveCollection();
          
          const collectionView = document.getElementById('collection-view');
          if (collectionView && document.body.classList.contains('collection-mode')) {
            if (typeof renderCollectionCards === 'function') renderCollectionCards();
          }
        }
      }
    });
  }
  // ★ここまで追加！


  // 4. コレクション用の検索・ソート用インプットのイベントリスナー
  const colSearchInput = document.getElementById("collection-search-input");
  if (colSearchInput) {
    colSearchInput.addEventListener("input", () => {
      if (typeof renderCollectionCards === 'function') renderCollectionCards();
    });
  }

  const colSortSelect = document.getElementById("collection-sort-select");
  if (colSortSelect) {
    colSortSelect.addEventListener("change", () => {
      if (typeof renderCollectionCards === 'function') renderCollectionCards();
    });
  }

  const colResetBtn = document.getElementById("collection-reset-btn");
  if (colResetBtn) {
    colResetBtn.addEventListener("click", () => {
      const colSearchInputEl = document.getElementById("collection-search-input");
      if (colSearchInputEl) colSearchInputEl.value = "";

      document.querySelectorAll('#collection-view .civ-btn').forEach(b => b.classList.remove('active'));

      if (colSortSelect) colSortSelect.value = "release-new";

      if (typeof renderCollectionCards === 'function') renderCollectionCards();
    });
  }

  // ほしいもの画面の検索・並べ替え・リセット（コレクション画面と同じ動き）
  const favSearchInput = document.getElementById("favorite-search-input");
  if (favSearchInput) {
    favSearchInput.addEventListener("input", () => renderFavoriteCards());
  }
  const favSortSelect = document.getElementById("favorite-sort-select");
  if (favSortSelect) {
    favSortSelect.addEventListener("change", () => renderFavoriteCards());
  }
  const favResetBtn = document.getElementById("favorite-reset-btn");
  if (favResetBtn) {
    favResetBtn.addEventListener("click", () => {
      if (favSearchInput) favSearchInput.value = "";
      document.querySelectorAll('#favorite-view .civ-btn').forEach(b => b.classList.remove('active'));
      if (favSortSelect) favSortSelect.value = favSortSelect.options[0]?.value || "release-new";
      renderFavoriteCards();
    });
  }
});

// While typing on a phone, hide the bottom nav: iOS lifts fixed bars above the keyboard,
// where they float over the results (see style.css "body.is-typing").
(function () {
  const NON_TEXT = ['checkbox', 'radio', 'button', 'submit', 'reset', 'range', 'color', 'file', 'image'];
  const isTyping = el => Boolean(el) && (el.tagName === 'TEXTAREA' || el.isContentEditable || (el.tagName === 'INPUT' && !NON_TEXT.includes(el.type)));
  document.addEventListener('focusin', e => { if (isTyping(e.target)) document.body.classList.add('is-typing'); });
  document.addEventListener('focusout', () => setTimeout(() => {
    if (!isTyping(document.activeElement)) document.body.classList.remove('is-typing');
  }, 0));
})();


// ===== 長押ししてから上下にスワイプで枚数を増減（スマホ） =====
// 長押しするとカードの上下に ▲＋1 / ▼−1 が出る。上で1枚増やし、下で1枚減らす。
// すぐに指を動かした時は普通のスクロール。
// コレクション一覧では最後の1枚は下スワイプでは減らさない（0にするのはカード詳細から。一覧から消えてしまうため）。
// カード追加画面（引き出し）では0まで減らせる（間違えて足した分を戻せるように）。
function setupCollectionSwipe(grid, options = {}) {
  const allowZero = Boolean(options.allowZero);
  // options.list: 'favorite' changes the wanted list instead of the collection
  const which = options.list === 'favorite' ? 'favorite' : 'collection';
  const list = () => (which === 'favorite' ? userFavorite : userCollection);
  const HOLD_MS = 220, MOVE_TOLERANCE = 8, TRIGGER = 44;
  grid.classList.add('hold-swipe-grid');
  let g = null, suppressClick = false;
  const reset = () => {
    if (!g) return;
    clearTimeout(g.timer);
    if (g.el) {
      g.el.classList.remove('is-swipe-held', 'is-swipe-up', 'is-swipe-down');
      g.el.style.transform = '';
      g.el.querySelector('.swipe-hint')?.remove();
    }
    g = null;
  };
  grid.addEventListener('touchstart', e => {
    const el = e.target.closest('.card-item');
    if (!el || e.touches.length !== 1) { reset(); return; }
    const t = e.touches[0];
    g = { el, name: el.dataset.cardName, x: t.clientX, y: t.clientY, held: false, dy: 0 };
    g.timer = setTimeout(() => {
      if (!g) return;
      g.held = true;
      el.classList.add('is-swipe-held');
      const n = Number(list()[g.name]) || 0;
      const off = allowZero ? n <= 0 : n <= 1;
      const hint = document.createElement('div'); hint.className = 'swipe-hint'; hint.setAttribute('aria-hidden', 'true');
      hint.innerHTML = `<span class="swipe-up">▲ ＋1</span><span class="swipe-down${off ? ' is-off' : ''}">${off ? (allowZero ? '▼ 0枚' : '▼ 最後の1枚') : '▼ −1'}</span>`;
      el.append(hint);
      navigator.vibrate?.(15);
    }, HOLD_MS);
  }, { passive: true });
  grid.addEventListener('touchmove', e => {
    if (!g) return;
    const t = e.touches[0], dx = t.clientX - g.x, dy = t.clientY - g.y;
    if (!g.held) {
      // moved before the hold: this is a scroll, leave it alone
      if (Math.abs(dx) > MOVE_TOLERANCE || Math.abs(dy) > MOVE_TOLERANCE) reset();
      return;
    }
    e.preventDefault(); // held: the finger moves the card, not the page
    g.dy = dy;
    const lim = TRIGGER + 16;
    g.el.style.transform = `translateY(${Math.max(-lim, Math.min(dy, lim))}px)`;
    g.el.classList.toggle('is-swipe-up', dy <= -TRIGGER);
    g.el.classList.toggle('is-swipe-down', dy >= TRIGGER);
  }, { passive: false });
  const end = () => {
    if (!g) return;
    const { held, dy, name, el } = g;
    reset();
    if (!held) return;
    suppressClick = true; setTimeout(() => { suppressClick = false; }, 400);
    if (Math.abs(dy) < TRIGGER) return;
    const n = Number(list()[name]) || 0;
    const title = String(name).replace(/[(（][^()（）]*[)）]\s*$/, '').trim();
    if (dy > 0 && n <= (allowZero ? 0 : 1)) {
      if (!allowZero) showCollectionSwipeNote('最後の1枚はカード詳細から0にできます');
      el.classList.add('is-swipe-denied'); setTimeout(() => el.classList.remove('is-swipe-denied'), 400);
      return;
    }
    if (dy < 0 && n >= 999) return;
    const next = dy < 0 ? n + 1 : n - 1;
    if (next > 0) list()[name] = next; else delete list()[name];
    if (which === 'favorite') saveFavorite(); else saveCollection();
    document.dispatchEvent(new CustomEvent('tcg:lists-changed', { detail: { list: which, name } }));
    updateCountBadge(el, next);
    if (options.onChange) options.onChange(name, next);
    showCollectionSwipeNote(`${title}：${next}枚`);
  };
  grid.addEventListener('touchend', end);
  grid.addEventListener('touchcancel', reset);
  // a hold-and-swipe must not also open the card detail (or add a card in the drawer)
  grid.addEventListener('click', e => { if (suppressClick) { e.stopPropagation(); e.preventDefault(); suppressClick = false; } }, true);
  grid.addEventListener('contextmenu', e => { if (e.target.closest('.card-item') && 'ontouchstart' in window) e.preventDefault(); });
}
// 検索結果・カード追加画面のカードに、コレクションの枚数のバッジを付ける（0枚なら付けない）。
// コレクション一覧の大きいバッジ（常に表示）はそのまま。
function updateCountBadge(el, n) {
  let badge = el.querySelector('.card-count-badge');
  if (!badge && n > 0) {
    badge = document.createElement('div'); badge.className = 'card-count-badge is-owned-count';
    el.prepend(badge);
  }
  if (!badge) return;
  if (n > 0 || !badge.classList.contains('is-owned-count')) badge.textContent = `×${n}`;
  else badge.remove();
  if (badge.classList.contains('is-owned-count')) badge.title = `コレクションに${n}枚`;
}
function refreshCountBadges(container) {
  if (!container) return;
  container.querySelectorAll('.card-item[data-card-name]').forEach(el => updateCountBadge(el, Number(userCollection[el.dataset.cardName]) || 0));
}
document.addEventListener('tcg:collection-saved', () => {
  refreshCountBadges(document.getElementById('search-results-grid'));
  refreshCountBadges(document.getElementById('drawer-search-results'));
});
document.addEventListener('tcg:data-synced', () => {
  refreshCountBadges(document.getElementById('search-results-grid'));
  refreshCountBadges(document.getElementById('drawer-search-results'));
});
function showCollectionSwipeNote(text) {
  let note = document.getElementById('collection-swipe-note');
  if (!note) {
    note = document.createElement('div'); note.id = 'collection-swipe-note'; note.className = 'collection-swipe-note';
    note.setAttribute('role', 'status'); document.body.append(note);
  }
  note.textContent = text; note.classList.add('is-shown');
  clearTimeout(note._timer); note._timer = setTimeout(() => note.classList.remove('is-shown'), 1600);
}

// 検索欄の右端に「×」を付ける。押すと中の文字を消して、そのまま打ち直せる。
// 文字が空のときは CSS（:placeholder-shown）で隠れる。
(() => {
  const SEARCH_BOXES = ['search-input', 'sub-search-input', 'collection-search-input', 'favorite-search-input', 'drawer-search-input', 'deck-query'];
  const attach = () => SEARCH_BOXES.forEach(id => {
    const box = document.getElementById(id);
    if (!box || box.dataset.clearButton) return;
    box.dataset.clearButton = '1';
    const btn = document.createElement('button');
    btn.type = 'button'; btn.className = 'search-clear-btn'; btn.textContent = '×';
    btn.setAttribute('aria-label', '検索ワードを消す');
    // keep the keyboard open: don't let the tap take focus away from the box
    btn.addEventListener('mousedown', e => e.preventDefault());
    btn.addEventListener('click', () => {
      box.value = '';
      box.dispatchEvent(new Event('input', { bubbles: true }));
      box.focus();
    });
    const anchor = box.closest('label') || box;
    anchor.after(btn);
  });
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', attach); else attach();
})();

// カードを探す画面の詳細条件に「カードタイプ」を入れる（文明の条件の上）。
(() => {
  const setup = () => {
    const place = (selectId, onChange) => {
      const section = document.getElementById(selectId)?.closest('.margin-bottom-16');
      if (!section) return null;
      const filter = createCardTypeFilter(onChange);
      filter.node.classList.add('margin-bottom-16');
      section.before(filter.node);
      return filter;
    };
    mainTypeFilter = place('civMatchMode', () => renderSearchResults(document.getElementById('search-input')?.value || '', true));
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', setup); else setup();
})();
