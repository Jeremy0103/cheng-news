import express from 'express';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getDb } from './db/database.js';
import { CATEGORIES, CATEGORY_MAP } from './config/categories.js';
import { NEWS_SOURCES } from './config/sources.js';
import { runFullIngestion, fetchUrlMetadata } from './services/ingestionService.js';
import { analyzeArticle, desensationalizeTitle } from './services/newsAnalyzer.js';
import { getLlmStatus, enhanceAnalysisWithLlm, getRewriteUsage } from './services/llmEnhancer.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PUBLIC_DIR = path.resolve(__dirname, '..', 'public');

function safeJson(str, fallback) {
  try {
    return JSON.parse(str);
  } catch {
    return fallback;
  }
}

function escapeHtmlAttr(str = '') {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function whyItMatters(row) {
  const text = `${row.calm_title} ${row.summary}`;
  if (row.category === 'env') {
    if (/人本交通|行人|零死亡|行穿線|庇護島|通學|道路安全|交通安全/.test(text)) return '關係行人安全與交通零死亡願景的落實進度';
    if (/颱風|豪雨|氣象|寒流|低溫|高溫|地震|停班|停課/.test(text)) return '影響近日天氣、交通與停班停課安排';
    if (/交通|捷運|高鐵|台鐵|公車|道路|橋/.test(text)) return '牽動日常通勤與交通建設進度';
    return '關係環境、民生與公共安全';
  }
  if (row.category === 'finance') {
    if (/利率|央行|房貸|匯率|通膨|物價/.test(text)) return '可能影響房貸、物價與投資成本';
    return '牽動產業、就業與消費成本';
  }
  if (row.category === 'politics') return '涉及法規、預算與公共權益，影響日常生活';
  if (row.category === 'education') {
    if (/雙語|EMI|英語授課|英文教育/.test(text)) return '牽動臺灣雙語政策的落實與校園現場負擔';
    return '與學生、家長與校園政策直接有關';
  }
  if (row.category === 'sports') return '台灣選手與重要賽事的最新進展';
  if (row.category === 'culture') {
    if (/基督教|教會|宣教|福音|牧師|信仰|宗教/.test(text)) return '台灣與全球信仰趨勢與教會公共參與的最新動向';
    return '藝文活動與流行文化的最新動向';
  }
  if (row.category === 'society') {
    if (/社區營造|地方創生|職人|志工|青年返鄉|圖書館|老街/.test(text)) return '地方人物、社區與公共事務的現場紀實';
    return '涉及公共安全與權益保障的事件進展';
  }
  if (row.category === 'world') return '牽動區域局勢與台灣的對外關係';
  if (row.category === 'tech') return '科技產業與生活應用的最新變化';
  if (row.category === 'consumer') return '牽動購車、購屋與日常消費的價格與選擇';
  return '值得花三分鐘了解的公共議題';
}

function serializeArticle(row, journalistMap = new Map(), clusterCountMap = new Map(), lite = false) {
  const j = row.journalist_id ? journalistMap.get(row.journalist_id) : null;
  const clusterCount = row.cluster_id ? (clusterCountMap.get(row.cluster_id) || 1) : 1;
  return {
    id: row.id,
    sourceId: row.source_id,
    outlet: row.outlet,
    spectrum: row.spectrum,
    spectrumLabel: row.spectrum_label,
    category: row.category,
    categoryLabel: (CATEGORY_MAP[row.category] && CATEGORY_MAP[row.category].label) || row.category,
    originalTitle: row.original_title,
    calmTitle: row.calm_title,
    clickbaitTags: safeJson(row.clickbait_tags, []),
    summary: row.summary,
    url: row.url,
    imageUrl: row.image_url || '',
    whyItMatters: whyItMatters(row),
    publishedAt: row.published_at,
    fetchedAt: row.fetched_at,
    journalistId: row.journalist_id,
    journalistName: row.journalist_name,
    isAnonymous: Boolean(row.is_anonymous),
    journalistScore: j ? j.score : null,
    journalistBoost: j ? j.boost_pct : 0,
    scores: {
      publicValue: row.public_value_score,
      verify: row.verify_score,
      titleHonesty: row.title_honesty_score,
      balance: row.balance_score,
      depth: row.depth_score,
      overall: row.overall_quality_score
    },
    // Detail-only fields are omitted from feed lists (lite) to keep the
    // first paint fast; the article endpoint returns the full record.
    ...(lite ? {
      sourceBreakdown: safeJson(row.source_breakdown, {})
    } : {
      sourceBreakdown: safeJson(row.source_breakdown, {}),
      xraySegments: safeJson(row.xray_segments, []),
      missingAngles: row.missing_angles,
      primarySources: safeJson(row.primary_sources, []),
      weeklyBriefing: safeJson(row.weekly_briefing, {})
    }),
    facts: safeJson(row.facts, []),
    isWeeklyFeature: Boolean(row.is_weekly_feature),
    weeklyAiScore: row.weekly_ai_score,
    readMinutes: row.read_minutes,
    clusterId: row.cluster_id,
    clusterOutletCount: clusterCount
  };
}

function serializeJournalist(row) {
  return {
    id: row.id,
    name: row.name,
    outlet: row.outlet,
    primaryBeat: row.primary_beat,
    primaryBeatLabel: (CATEGORY_MAP[row.primary_beat] && CATEGORY_MAP[row.primary_beat].label) || row.primary_beat,
    articlesCount: row.articles_count,
    score: row.score,
    boostPct: row.boost_pct,
    verifiedRate: row.verified_rate,
    metrics: {
      verify: row.metric_verify,
      title: row.metric_title,
      balance: row.metric_balance,
      publicVal: row.metric_public,
      depth: row.metric_depth
    },
    badges: safeJson(row.badges, []),
    weightNote: row.weight_note,
    bio: row.bio,
    updatedAt: row.updated_at
  };
}

export function createApp(customDb = null) {
  const app = express();
  const db = customDb || getDb();
  let isIngesting = false;

  // Category merge migration (2026-12-15): 地方與人文 + 社會 -> 地方與社會 (society)
  try {
    db.prepare("UPDATE articles SET category = 'society' WHERE category = 'local'").run();
    db.prepare("UPDATE journalists SET primary_beat = 'society' WHERE primary_beat = 'local'").run();
  } catch { /* tables may not exist yet on first boot */ }

  // Response caches: ingestion refreshes every 30 min, so short TTLs are safe
  // and keep first paint fast while ingestion writes are in flight.
  const responseCache = new Map();
  const cachedJson = (key, ttlMs, res, build) => {
    const hit = responseCache.get(key);
    if (hit && Date.now() - hit.at < ttlMs) return res.json(hit.body);
    const body = build();
    responseCache.set(key, { body, at: Date.now() });
    return res.json(body);
  };
  const clearResponseCache = () => responseCache.clear();

  let mapsCache = { at: 0, jMap: new Map(), cMap: new Map() };
  const getMaps = () => {
    if (Date.now() - mapsCache.at < 60000) return mapsCache;
    const journalists = db.prepare('SELECT * FROM journalists').all();
    const clusters = db.prepare('SELECT id, outlet_count FROM event_clusters').all();
    mapsCache = {
      at: Date.now(),
      jMap: new Map(journalists.map(j => [j.id, j])),
      cMap: new Map(clusters.map(c => [c.id, c.outlet_count]))
    };
    return mapsCache;
  };

  app.use(express.json({ limit: '1mb' }));
  // gzip JSON/text responses (feed payloads shrink ~75%)
  app.use((req, res, next) => {
    if (!/gzip/.test(req.headers['accept-encoding'] || '')) return next();
    const origJson = res.json.bind(res);
    res.json = (body) => {
      const text = JSON.stringify(body);
      if (text.length < 1024) return origJson(body);
      const buf = zlib.gzipSync(text);
      res.setHeader('Content-Encoding', 'gzip');
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Vary', 'Accept-Encoding');
      return res.send(buf);
    };
    next();
  });
  app.use(express.static(PUBLIC_DIR, {
    etag: true,
    setHeaders: (res, filePath) => {
      // Versioned assets (?v=...) are immutable; everything else revalidates.
      if (/[?&]v=/.test(res.req?.originalUrl || '')) {
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      } else {
        res.setHeader('Cache-Control', 'no-cache');
      }
    }
  }));

  // Health & status
  app.get('/api/health', (_req, res) => {
    const articlesCount = db.prepare('SELECT COUNT(*) as c FROM articles').get().c;
    const noiseCount = db.prepare('SELECT COUNT(*) as c FROM filtered_noise').get().c;
    const journalistsCount = db.prepare('SELECT COUNT(*) as c FROM journalists').get().c;
    const clustersCount = db.prepare('SELECT COUNT(*) as c FROM event_clusters').get().c;
    const lastRun = db.prepare('SELECT * FROM ingest_runs ORDER BY id DESC LIMIT 1').get() || null;

    const mem = process.memoryUsage();
    const mb = n => Math.round(n / 1048576);
    res.json({
      status: 'ok',
      app: '澄訊 CHENG NEWS',
      articlesCount,
      noiseCount,
      journalistsCount,
      clustersCount,
      lastRun,
      isIngesting,
      memory: { rssMB: mb(mem.rss), heapUsedMB: mb(mem.heapUsed), heapTotalMB: mb(mem.heapTotal) },
      uptimeSec: Math.round(process.uptime()),
      llm: {
        ...getLlmStatus(),
        usage: {
          rewrite: getRewriteUsage(),
          analyzeCallsToday: (() => {
            try {
              const row = db.prepare('SELECT call_count FROM llm_daily_usage WHERE day = ?').get(new Date().toISOString().slice(0, 10));
              return row ? row.call_count : 0;
            } catch { return 0; }
          })()
        }
      }
    });
  });

  // Meta bootstrap endpoint
  app.get('/api/meta', (_req, res) => {
    // Follow/bookmark lists are owned by the client and synced via the
    // user's sync code. These legacy lists are returned once so existing
    // users' lists migrate into their sync store on first load.
    const followed = db.prepare('SELECT journalist_id FROM user_follows').all().map(r => r.journalist_id);
    const bookmarks = db.prepare('SELECT article_id FROM user_bookmarks').all().map(r => r.article_id);
    const legacyEventFollows = db.prepare('SELECT cluster_id, canonical_title, known_article_ids, followed_at FROM event_follows').all()
      .map(r => ({ key: r.cluster_id, clusterId: r.cluster_id, title: r.canonical_title, knownArticleIds: safeJson(r.known_article_ids, []), followedAt: Date.parse(r.followed_at) || Date.now() }));
    const noiseCount = db.prepare('SELECT COUNT(*) as c FROM filtered_noise').get().c;
    const articlesCount = db.prepare('SELECT COUNT(*) as c FROM articles').get().c;
    const journalistsCount = db.prepare('SELECT COUNT(*) as c FROM journalists').get().c;
    const clustersCount = db.prepare('SELECT COUNT(*) as c FROM event_clusters').get().c;
    const lastRun = db.prepare('SELECT * FROM ingest_runs ORDER BY id DESC LIMIT 1').get() || null;

    // Title-restoration demo: a real intercepted sensational headline, restored by the same rules
    let demoExample = null;
    const noiseRows = db.prepare('SELECT original_title, outlet FROM filtered_noise ORDER BY filtered_at DESC LIMIT 120').all();
    for (const n of noiseRows) {
      if (!n.original_title || n.original_title.length < 12) continue;
      const { calmTitle, clickbaitTags } = desensationalizeTitle(n.original_title, '');
      if (clickbaitTags.length >= 2 && calmTitle !== n.original_title && calmTitle.length >= 8) {
        demoExample = { originalTitle: n.original_title, calmTitle, tags: clickbaitTags, outlet: n.outlet };
        break;
      }
      if (!demoExample && clickbaitTags.length > 0 && calmTitle !== n.original_title && calmTitle.length >= 8) {
        demoExample = { originalTitle: n.original_title, calmTitle, tags: clickbaitTags, outlet: n.outlet };
      }
    }

    res.json({
      categories: CATEGORIES,
      sourcesCount: NEWS_SOURCES.length,
      demoExample,
      followedJournalists: followed,
      bookmarkedArticles: bookmarks,
      legacyEventFollows,
      stats: { articlesCount, noiseCount, journalistsCount, clustersCount },
      lastRun,
      llm: getLlmStatus()
    });
  });

  // Main News Feed (weighted by public value, quality, journalist boost, and recency)
  // ---- 民生服務條：天氣（Open-Meteo）＋警報／交通／公共公告彙整 ----
  const WMO_TEXT = { 0: '晴', 1: '晴時多雲', 2: '多雲', 3: '陰', 45: '霧', 48: '霧', 51: '毛毛雨', 53: '毛毛雨', 55: '毛毛雨', 61: '小雨', 63: '雨', 65: '大雨', 66: '凍雨', 67: '凍雨', 71: '雪', 73: '雪', 75: '雪', 80: '陣雨', 81: '陣雨', 82: '強陣雨', 95: '雷雨', 96: '雷雨', 99: '雷雨' };
  const TW_PLACES = [
    ['台北', 25.033, 121.565], ['新北', 25.012, 121.465], ['基隆', 25.128, 121.742],
    ['桃園', 24.993, 121.301], ['新竹', 24.804, 120.971], ['苗栗', 24.560, 120.822],
    ['台中', 24.137, 120.686], ['彰化', 24.051, 120.516], ['南投', 23.915, 120.686],
    ['雲林', 23.709, 120.431], ['嘉義', 23.480, 120.449], ['台南', 22.999, 120.227],
    ['高雄', 22.627, 120.301], ['屏東', 22.673, 120.487], ['宜蘭', 24.702, 121.738],
    ['花蓮', 23.976, 121.604], ['台東', 22.755, 121.144], ['澎湖', 23.571, 119.579],
    ['金門', 24.437, 118.318], ['連江', 26.160, 119.949]
  ];
  function nearestTwPlace(lat, lon) {
    let best = null;
    let bestD = Infinity;
    for (const [name, la, lo] of TW_PLACES) {
      const d = (la - lat) ** 2 + (lo - lon) ** 2;
      if (d < bestD) { bestD = d; best = name; }
    }
    return best;
  }
  const SIMPLIFIED_TO_TRADITIONAL = { '区': '區', '达': '達', '湾': '灣', '县': '縣', '镇': '鎮', '乡': '鄉', '庄': '莊', '冈': '岡', '凤': '鳳', '龙': '龍', '桥': '橋', '滨': '濱', '汇': '匯', '园': '園', '场': '場', '庙': '廟', '岭': '嶺', '坜': '壢', '芦': '蘆', '洲': '洲', '岛': '島', '屿': '嶼', '港': '港', '盐': '鹽', '埔': '埔', '头': '頭', '东': '東', '西': '西', '门': '門', '车': '車', '马': '馬', '台': '台', '中': '中', '国': '國', '广': '廣', '庆': '慶', '丰': '豐', '万': '萬', '长': '長', '乐': '樂', '云': '雲', '丽': '麗', '宝': '寶', '华': '華', '兴': '興', '义': '義', '兰': '蘭', '罗': '羅', '苏': '蘇', '杨': '楊', '刘': '劉', '陈': '陳', '黄': '黃', '张': '張', '吴': '吳', '郑': '鄭', '谢': '謝', '韩': '韓', '叶': '葉', '余': '余', '吕': '呂', '吕': '呂', '萧': '蕭', '邓': '鄧', '冯': '馮', '于': '於', '董': '董', '蒋': '蔣', '蔡': '蔡', '贾': '賈', '魏': '魏', '薛': '薛', '闫': '閆', '潘': '潘', '杜': '杜', '戴': '戴', '夏': '夏', '钟': '鍾', '汪': '汪', '田': '田', '任': '任', '姜': '姜', '范': '范', '方': '方', '石': '石', '姚': '姚', '谭': '譚', '廖': '廖', '邹': '鄒', '熊': '熊', '金': '金', '陆': '陸', '郝': '郝', '孔': '孔', '白': '白', '崔': '崔', '康': '康', '毛': '毛', '邱': '邱', '秦': '秦', '江': '江', '史': '史', '顾': '顧', '侯': '侯', '邵': '邵', '孟': '孟', '龙': '龍', '万': '萬', '段': '段', '雷': '雷', '钱': '錢', '汤': '湯', '尹': '尹', '黎': '黎', '易': '易', '常': '常', '武': '武', '莫': '莫', '贺': '賀', '赖': '賴', '龚': '龔', '文': '文' };
  function normalizePlace(name) {
    return String(name || '').split('').map(ch => SIMPLIFIED_TO_TRADITIONAL[ch] || ch).join('');
  }
  async function reversePlaceName(lat, lon) {
    try {
      const r = await fetch(`https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${lat}&longitude=${lon}&localityLanguage=zh`, { signal: AbortSignal.timeout(8000) });
      if (r.ok) {
        const j = await r.json();
        const name = j.city || j.locality || j.principalSubdivision || '';
        if (name) return normalizePlace(String(name).replace(/(市|縣|市|县)$/, ''));
      }
    } catch { /* fall through */ }
    return nearestTwPlace(lat, lon) || '所在地';
  }
  const weatherCacheByKey = new Map();
  async function fetchWeatherFor(lat, lon) {
    const key = `${lat.toFixed(2)},${lon.toFixed(2)}`;
    const hit = weatherCacheByKey.get(key);
    if (hit && Date.now() - hit.at < 20 * 60 * 1000) return hit.data;
    let got = null;
    for (let attempt = 0; attempt < 2 && !got; attempt++) {
      try {
        const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&current=temperature_2m,weather_code,relative_humidity_2m,wind_speed_10m&hourly=precipitation_probability&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max&timezone=Asia%2FTaipei&forecast_days=1`;
        const r = await fetch(url, { signal: AbortSignal.timeout(12000) });
        if (!r.ok) continue;
        const j = await r.json();
        const hourIdx = Math.min(23, new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Taipei' })).getHours());
        const nextHours = (j.hourly?.precipitation_probability || []).slice(hourIdx, hourIdx + 6).filter(v => v != null);
        const dailyProb = j.daily?.precipitation_probability_max?.[0];
        got = {
          temp: Math.round(j.current?.temperature_2m ?? 0),
          text: WMO_TEXT[j.current?.weather_code] || '—',
          hi: Math.round(j.daily?.temperature_2m_max?.[0] ?? 0),
          lo: Math.round(j.daily?.temperature_2m_min?.[0] ?? 0),
          precipProb: nextHours.length ? Math.max(...nextHours) : (dailyProb != null ? Math.round(dailyProb) : null),
          humidity: j.current?.relative_humidity_2m != null ? Math.round(j.current.relative_humidity_2m) : null,
          wind: j.current?.wind_speed_10m != null ? Math.round(j.current.wind_speed_10m) : null
        };
      } catch { /* retry */ }
    }
    if (!got) {
      try {
        const r = await fetch(`https://wttr.in/${lat},${lon}?format=j1`, { signal: AbortSignal.timeout(12000), headers: { 'User-Agent': 'curl/8.0' } });
        if (r.ok) {
          const j = await r.json();
          const cur = j.current_condition?.[0] || {};
          const day = j.weather?.[0] || {};
          const desc = String(cur.weatherDesc?.[0]?.value || '');
          const text = /thunder/i.test(desc) ? '雷雨' : /rain|drizzle|shower/i.test(desc) ? '雨' : /cloud|overcast/i.test(desc) ? '多雲' : /sun|clear/i.test(desc) ? '晴' : '—';
          got = {
            temp: Number(cur.temp_C ?? 0),
            text,
            hi: Number(day.maxtempC ?? 0),
            lo: Number(day.mintempC ?? 0),
            precipProb: Number(day.hourly?.[4]?.chanceofrain ?? NaN) || null,
            humidity: Number(cur.humidity ?? NaN) || null,
            wind: Number(cur.windspeedKmph ?? NaN) || null
          };
        }
      } catch { /* keep null */ }
    }
    if (got) weatherCacheByKey.set(key, { at: Date.now(), data: got });
    return got;
  }
  async function resolveWeather(req) {
    const qLat = parseFloat(req.query?.lat);
    const qLon = parseFloat(req.query?.lon);
    if (Number.isFinite(qLat) && Number.isFinite(qLon) && Math.abs(qLat) <= 90 && Math.abs(qLon) <= 180) {
      const [w, place] = await Promise.all([fetchWeatherFor(qLat, qLon), reversePlaceName(qLat, qLon)]);
      if (w) return { ...w, place, source: 'gps' };
    }
    // IP-based fallback
    try {
      const fwd = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
      const ip = fwd || req.ip || '';
      if (ip && !/^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|::1|::ffff:127\.)/.test(ip)) {
        const r = await fetch(`http://ip-api.com/json/${encodeURIComponent(ip)}?fields=status,lat,lon,city,regionName,countryCode&lang=zh-CN`, { signal: AbortSignal.timeout(8000) });
        if (r.ok) {
          const j = await r.json();
          // Taiwan news site: an IP geolocated outside Taiwan (VPN, proxy,
          // foreign checker) must not present a foreign city as the
          // reader's local weather; fall through to the Taipei default.
          if (j.status === 'success' && j.countryCode === 'TW' && Number.isFinite(j.lat) && Number.isFinite(j.lon)) {
            const w = await fetchWeatherFor(j.lat, j.lon);
            if (w) return { ...w, place: normalizePlace(String(j.city || j.regionName || nearestTwPlace(j.lat, j.lon) || '所在地').replace(/(市|縣|市|县)$/, '')), source: 'ip' };
          }
        }
      }
    } catch { /* fall through */ }
    const w = await fetchWeatherFor(25.033, 121.565);
    return w ? { ...w, place: '台北', source: 'default' } : null;
  }
  function weatherLineOf(w) {
    if (!w) return '天氣資料暫時無法取得';
    const parts = [`${w.place} ${w.text} ${w.temp}°C`, `今日 ${w.lo}–${w.hi}°C`];
    if (w.precipProb != null) parts.push(`降雨機率 ${w.precipProb}%`);
    return parts.join('・');
  }

  const SERVICE_GROUPS = [
    { key: 'weather', label: '天氣警報', titleOnly: false, re: /警報|特報|颱風|豪雨|寒流|低溫特報|高溫特報|地震|停班|停課|強風特報|大雨特報/ },
    { key: 'traffic', label: '交通', titleOnly: true, re: /塞車|回堵|封路|封閉.*(道|路|橋)|停駛|誤點|延誤|交通管制|車道管制|追撞|壅塞|改道|停航|取消航班|國道.*(施工|封閉|事故)|施工.*(封閉|改道|管制)/ },
    { key: 'notice', label: '公共公告', titleOnly: true, re: /停水|停電|公告|服務調整|營運調整|暫停服務|維護作業|檢修|停班|停課|施工公告/ }
  ];

  app.get('/api/servicebar', async (req, res) => {
    const weather = await resolveWeather(req);
    const rows = db.prepare(`SELECT id, calm_title, summary, outlet, published_at FROM articles WHERE published_at >= datetime('now', '-36 hours') ORDER BY published_at DESC LIMIT 300`).all();
    const groups = {};
    const used = new Set();
    for (const g of SERVICE_GROUPS) {
      groups[g.key] = rows
        .filter(r => !used.has(r.id) && g.re.test(g.titleOnly ? r.calm_title : `${r.calm_title} ${r.summary}`))
        .slice(0, 4)
        .map(r => {
          used.add(r.id);
          return { id: r.id, title: r.calm_title, outlet: r.outlet, publishedAt: r.published_at };
        });
    }
    res.json({ weather, groups, updatedAt: new Date().toISOString() });
  });

  // ---- 每日「早安澄訊」摘要 ----
  function taipeiNow() {
    return new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Taipei' }));
  }
  app.get('/api/morning', async (req, res) => {
    const now = taipeiNow();
    const hour = now.getHours();
    const greeting = hour < 11 ? '早安' : hour < 17 ? '午安' : '晚安';
    const dateLabel = `${now.getMonth() + 1} 月 ${now.getDate()} 日`;
    const weather = await resolveWeather(req);
    const topRows = db.prepare(`SELECT a.*, c.outlet_count AS cluster_outlet_count FROM articles a LEFT JOIN event_clusters c ON c.id = a.cluster_id WHERE a.published_at >= datetime('now', '-24 hours') ORDER BY a.overall_quality_score DESC, a.published_at DESC LIMIT 60`).all();
    const seenClusters = new Set();
    const top = [];
    const topGrams = [];
    for (const r of topRows) {
      const key = r.cluster_id || r.id;
      if (seenClusters.has(key)) continue;
      // Also dedupe near-identical stories that clustering split apart
      const grams = titleBigrams(r.calm_title);
      const dup = topGrams.some(prev => {
        let shared = 0;
        for (const g of grams) if (prev.has(g)) shared++;
        return shared / Math.max(1, Math.min(prev.size, grams.size)) >= 0.4;
      });
      if (dup) continue;
      seenClusters.add(key);
      topGrams.push(grams);
      top.push({ id: r.id, title: r.calm_title, outlet: r.outlet, category: r.category, imageUrl: r.image_url || '', why: whyItMatters(r), clusterOutletCount: r.cluster_outlet_count || 1 });
      if (top.length >= 5) break;
    }
    const yesterday = db.prepare(`SELECT c.canonical_title, c.outlet_count, c.spectrum_count, (SELECT a.id FROM articles a WHERE a.cluster_id = c.id ORDER BY a.overall_quality_score DESC LIMIT 1) AS rep_id FROM event_clusters c WHERE c.outlet_count >= 3 AND EXISTS (SELECT 1 FROM articles a2 WHERE a2.cluster_id = c.id AND a2.published_at BETWEEN datetime('now', '-48 hours') AND datetime('now', '-10 hours')) ORDER BY c.outlet_count DESC, c.spectrum_count DESC LIMIT 3`).all()
      .map(r => ({ id: r.rep_id, title: r.canonical_title, outletCount: r.outlet_count, spectrumCount: r.spectrum_count }));
    const weatherLine = weatherLineOf(weather);
    const shareText = `【${greeting}澄訊】${dateLabel}\n天氣：${weatherLine}\n今日必讀：\n${top.map((t, i) => `${i + 1}. ${t.title}（${t.outlet}）`).join('\n')}\n— 澄訊 CHENG NEWS 冷靜看新聞 https://cheng-news.onrender.com`;
    res.json({ greeting, dateLabel, weather, weatherLine, top, yesterday, shareText });
  });

  // ---- 事件追蹤 ----
  function titleBigrams(t = '') {
    const s = String(t).replace(/[\s\p{P}]/gu, '');
    const grams = new Set();
    for (let i = 0; i + 2 <= s.length; i++) grams.add(s.slice(i, i + 2));
    return grams;
  }
  function matchClusterForFollow(follow) {
    const clusterId = follow.clusterId || follow.cluster_id || '';
    const title = follow.title || follow.canonical_title || '';
    if (clusterId) {
      const byId = db.prepare('SELECT * FROM event_clusters WHERE id = ?').get(clusterId);
      if (byId) return byId;
    }
    const target = titleBigrams(title);
    let best = null;
    let bestScore = 0;
    for (const c of db.prepare('SELECT * FROM event_clusters').all()) {
      const grams = titleBigrams(c.canonical_title);
      let shared = 0;
      for (const g of grams) if (target.has(g)) shared++;
      const score = shared / Math.max(1, Math.min(target.size, grams.size));
      if (score > bestScore) { bestScore = score; best = c; }
    }
    return bestScore >= 0.35 ? best : null;
  }
  // Event follows live on the client (synced via the user's sync code);
  // the server only computes current status for the follows it is given.
  function followView(follow) {
    const cluster = matchClusterForFollow(follow);
    const known = new Set(Array.isArray(follow.knownArticleIds) ? follow.knownArticleIds : safeJson(follow.known_article_ids, []));
    let members = [];
    if (cluster) {
      members = db.prepare('SELECT id, calm_title, outlet, spectrum_label, published_at, image_url FROM articles WHERE cluster_id = ? ORDER BY published_at DESC').all(cluster.id);
    }
    const newArticles = members.filter(m => !known.has(m.id)).map(m => ({ id: m.id, title: m.calm_title, outlet: m.outlet, spectrumLabel: m.spectrum_label, publishedAt: m.published_at, imageUrl: m.image_url || '' }));
    return {
      key: follow.key || follow.id || (cluster ? cluster.id : ''),
      matched: Boolean(cluster),
      clusterId: cluster ? cluster.id : (follow.clusterId || follow.cluster_id || ''),
      title: cluster ? cluster.canonical_title : (follow.title || follow.canonical_title || ''),
      category: cluster ? cluster.category : (follow.category || ''),
      outletCount: cluster ? cluster.outlet_count : 1,
      spectrumCount: cluster ? cluster.spectrum_count : 1,
      memberCount: members.length,
      memberIds: members.map(m => m.id),
      newArticles,
      unseenCount: newArticles.length,
      followedAt: follow.followedAt || follow.followed_at || null
    };
  }

  app.post('/api/events/status', (req, res) => {
    const follows = Array.isArray(req.body?.follows) ? req.body.follows.slice(0, 100) : [];
    const views = follows.map(followView);
    res.json({ follows: views, totalUnseen: views.reduce((s, v) => s + v.unseenCount, 0) });
  });

  // Validate sync-list references so stale entries (e.g. from testing or
  // rotated-out articles) can be pruned on the client.
  app.post('/api/sync/prune', (req, res) => {
    const journalistIds = Array.isArray(req.body?.journalistIds) ? req.body.journalistIds.slice(0, 200) : [];
    const articleIds = Array.isArray(req.body?.articleIds) ? req.body.articleIds.slice(0, 200) : [];
    const validJournalists = journalistIds.filter(id => db.prepare('SELECT 1 FROM journalists WHERE id = ?').get(id));
    const validArticles = articleIds.filter(id => db.prepare('SELECT 1 FROM articles WHERE id = ?').get(id));
    res.json({ validJournalists, validArticles });
  });

  // Resolve a cluster's current member ids (used when a follow is created).
  app.get('/api/events/cluster/:clusterId', (req, res) => {
    const cluster = db.prepare('SELECT * FROM event_clusters WHERE id = ?').get(req.params.clusterId);
    if (!cluster) return res.status(404).json({ error: '找不到這個事件' });
    const memberIds = db.prepare('SELECT id FROM articles WHERE cluster_id = ?').all(cluster.id).map(r => r.id);
    res.json({ clusterId: cluster.id, title: cluster.canonical_title, category: cluster.category, outletCount: cluster.outlet_count, spectrumCount: cluster.spectrum_count, memberIds });
  });

  // ---- Web Push ----
  const VAPID_PUBLIC = process.env.VAPID_PUBLIC_KEY || '';
  const VAPID_PRIVATE = process.env.VAPID_PRIVATE_KEY || '';
  let webpush = null;
  let webpushTried = false;
  async function loadWebpush() {
    if (webpushTried) return webpush;
    webpushTried = true;
    if (!VAPID_PUBLIC || !VAPID_PRIVATE) return null;
    try {
      const mod = await import('web-push');
      webpush = mod.default || mod;
      webpush.setVapidDetails(process.env.VAPID_SUBJECT || 'mailto:cheng-news@example.com', VAPID_PUBLIC, VAPID_PRIVATE);
    } catch { webpush = null; }
    return webpush;
  }
  const pushConfigured = Boolean(VAPID_PUBLIC && VAPID_PRIVATE);
  async function sendPushToAll(payload) {
    if (!(await loadWebpush())) return 0;
    const subs = db.prepare('SELECT endpoint, subscription_json FROM push_subscriptions').all();
    let sent = 0;
    for (const s of subs) {
      try {
        await webpush.sendNotification(safeJson(s.subscription_json, null), JSON.stringify(payload));
        sent++;
      } catch (err) {
        if (err.statusCode === 404 || err.statusCode === 410) db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ?').run(s.endpoint);
      }
    }
    return sent;
  }
  async function sendPushToOne(subRow, payload) {
    try {
      await webpush.sendNotification(safeJson(subRow.subscription_json, null), JSON.stringify(payload));
      return true;
    } catch (err) {
      if (err.statusCode === 404 || err.statusCode === 410) db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ?').run(subRow.endpoint);
      return false;
    }
  }
  async function notifyEventUpdates() {
    if (!(await loadWebpush())) return;
    // Followed events with new articles — follows arrive with each device's
    // push subscription (the canonical lists live in the user's sync store).
    for (const s of db.prepare('SELECT endpoint, subscription_json, follows_json FROM push_subscriptions').all()) {
      const follows = safeJson(s.follows_json, []);
      const subKey = crypto.createHash('sha256').update(s.endpoint).digest('hex').slice(0, 12);
      for (const f of follows) {
        const view = followView(f);
        if (view.newArticles.length > 0) {
          const key = `follow:${subKey}:${view.key}:${view.newArticles.map(a => a.id).sort().join(',')}`;
          const done = db.prepare('SELECT 1 FROM pushed_events WHERE cluster_key = ?').get(key);
          if (!done) {
            await sendPushToOne(s, { title: '追蹤事件有新進展', body: `${view.title}（新增 ${view.newArticles.length} 篇報導）`, url: `/#/article/${view.newArticles[0].id}` });
            db.prepare('INSERT OR IGNORE INTO pushed_events (cluster_key, pushed_at) VALUES (?, ?)').run(key, new Date().toISOString());
          }
        }
      }
    }
    // Major public events: >=4 outlets across >=3 spectrums
    const majors = db.prepare(`SELECT c.* FROM event_clusters c WHERE c.outlet_count >= 4 AND c.spectrum_count >= 3 AND EXISTS (SELECT 1 FROM articles a WHERE a.cluster_id = c.id AND a.published_at >= datetime('now', '-6 hours'))`).all();
    for (const c of majors) {
      const done = db.prepare('SELECT 1 FROM pushed_events WHERE cluster_key = ?').get(`major:${c.id}`);
      if (done) continue;
      const rep = db.prepare('SELECT id FROM articles WHERE cluster_id = ? ORDER BY overall_quality_score DESC LIMIT 1').get(c.id);
      await sendPushToAll({ title: '重大公共事件', body: `${c.canonical_title}（${c.outlet_count} 家媒體、${c.spectrum_count} 種立場對照）`, url: rep ? `/#/article/${rep.id}` : '/' });
      db.prepare('INSERT OR IGNORE INTO pushed_events (cluster_key, pushed_at) VALUES (?, ?)').run(`major:${c.id}`, new Date().toISOString());
    }
  }

  app.get('/api/push/vapid-public', async (_req, res) => {
    res.json({ enabled: Boolean(await loadWebpush()), configured: pushConfigured, publicKey: VAPID_PUBLIC });
  });
  app.post('/api/push/subscribe', (req, res) => {
    const sub = req.body?.subscription;
    if (!sub?.endpoint) return res.status(400).json({ error: '缺少訂閱資訊' });
    const follows = Array.isArray(req.body?.follows) ? req.body.follows.slice(0, 100) : [];
    db.prepare('INSERT OR REPLACE INTO push_subscriptions (endpoint, subscription_json, follows_json, created_at) VALUES (?, ?, ?, ?)').run(sub.endpoint, JSON.stringify(sub), JSON.stringify(follows), new Date().toISOString());
    res.json({ ok: true, pushEnabled: pushConfigured });
  });
  app.post('/api/push/unsubscribe', (req, res) => {
    const endpoint = String(req.body?.endpoint || '');
    if (endpoint) db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ?').run(endpoint);
    res.json({ ok: true });
  });

  app.locals.notifyEventUpdates = notifyEventUpdates;

  app.get('/api/feed', (req, res) => {
    const {
      category = 'home',
      onlyTopJournalists = '0',
      onlyFollowed = '0',
      q = '',
      sort = 'quality',
      limit = '48',
      offset = '0'
    } = req.query;

    const maxLimit = Math.min(120, Math.max(1, Number(limit) || 48));
    const maxOffset = Math.min(600, Math.max(0, Number(offset) || 0));
    const cacheKey = `feed:${category}:${onlyTopJournalists}:${onlyFollowed}:${req.query.followedIds || ''}:${q}:${sort}:${maxLimit}:${maxOffset}`;
    const hit = responseCache.get(cacheKey);
    if (hit && Date.now() - hit.at < 45000) return res.json(hit.body);
    const where = [];
    const params = [];

    if (category && category !== 'home') {
      where.push('a.category = ?');
      params.push(category);
    }
    if (onlyTopJournalists === '1') {
      where.push('a.is_anonymous = 0 AND COALESCE(j.score, 0) >= 80');
    }
    if (onlyFollowed === '1') {
      const followedIds = String(req.query.followedIds || '').split(',').map(s => s.trim()).filter(Boolean).slice(0, 200);
      if (followedIds.length) {
        where.push(`a.journalist_id IN (${followedIds.map(() => '?').join(',')})`);
        params.push(...followedIds);
      } else {
        where.push('1 = 0');
      }
    }
    if (q && String(q).trim()) {
      // '|' separates alternative terms (interest-topic chips use this)
      const terms = String(q).split('|').map(t => t.trim()).filter(Boolean).slice(0, 12);
      const groups = terms.map(() => '(a.calm_title LIKE ? OR a.original_title LIKE ? OR a.summary LIKE ? OR a.outlet LIKE ? OR a.journalist_name LIKE ?)');
      where.push(`(${groups.join(' OR ')})`);
      for (const t of terms) {
        const pattern = `%${t}%`;
        params.push(pattern, pattern, pattern, pattern, pattern);
      }
    }

    const whereClause = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';

    // Ranking: Quality + Journalist Exposure Boost + Multi-outlet Event Cluster Bonus + Recency
    const orderClause = sort === 'time'
      ? 'ORDER BY a.published_at DESC, rank_score DESC'
      : 'ORDER BY rank_score DESC, a.published_at DESC';
    const rows = db.prepare(`
      SELECT a.*,
        (a.overall_quality_score
          + COALESCE(j.boost_pct, 0) * 0.45
          + CASE WHEN a.is_anonymous = 0 THEN 6 ELSE -5 END
          + CASE WHEN a.cluster_id IS NOT NULL THEN 8 ELSE 0 END
          + CASE
              WHEN (julianday('now') - julianday(a.published_at)) * 24 <= 6 THEN 10
              WHEN (julianday('now') - julianday(a.published_at)) * 24 <= 24 THEN 5
              ELSE 0
            END
        ) AS rank_score
      FROM articles a
      LEFT JOIN journalists j ON a.journalist_id = j.id
      ${whereClause}
      ${orderClause}
      LIMIT ? OFFSET ?
    `).all(...params, maxLimit, maxOffset);

    const { jMap, cMap } = getMaps();
    const items = rows.map(r => serializeArticle(r, jMap, cMap, true));
    const body = { total: items.length, items };
    responseCache.set(cacheKey, { body, at: Date.now() });
    res.json(body);
  });

  // Single Article Detail + Cross-Spectrum Cluster Comparison
  app.get('/api/articles/:id', (req, res) => {
    const row = db.prepare('SELECT * FROM articles WHERE id = ?').get(req.params.id);
    if (!row) return res.status(404).json({ error: '找不到該則報導' });

    const journalists = db.prepare('SELECT * FROM journalists').all();
    const jMap = new Map(journalists.map(j => [j.id, j]));
    const clusters = db.prepare('SELECT id, outlet_count FROM event_clusters').all();
    const cMap = new Map(clusters.map(c => [c.id, c.outlet_count]));

    const article = serializeArticle(row, jMap, cMap);
    const journalist = row.journalist_id && jMap.has(row.journalist_id)
      ? serializeJournalist(jMap.get(row.journalist_id))
      : null;

    let clusterArticles = [];
    if (row.cluster_id) {
      const peers = db.prepare(`
        SELECT * FROM articles WHERE cluster_id = ? ORDER BY overall_quality_score DESC
      `).all(row.cluster_id);
      clusterArticles = peers.map(p => serializeArticle(p, jMap, cMap));
    }

    res.json({ article, journalist, clusterArticles });
  });

  // AI Weekly Curated Deep-Dive Features
  app.get('/api/weekly', (req, res) => {
    const onlySaved = req.query.onlySaved === '1';
    const savedIds = String(req.query.savedIds || '').split(',').map(s => s.trim()).filter(Boolean).slice(0, 200);
    const sql = onlySaved
      ? `SELECT * FROM articles WHERE id IN (${savedIds.map(() => '?').join(',') || "''"}) ORDER BY weekly_ai_score DESC, published_at DESC LIMIT 30`
      : `SELECT * FROM articles WHERE is_weekly_feature = 1 ORDER BY weekly_ai_score DESC, published_at DESC LIMIT 48`;

    let rows = onlySaved ? db.prepare(sql).all(...savedIds) : db.prepare(sql).all();
    if (!onlySaved) {
      // Cap per-outlet presence so one source cannot flood the weekly selection
      const perOutlet = new Map();
      rows = rows.filter(r => {
        const count = perOutlet.get(r.outlet) || 0;
        if (count >= 4) return false;
        perOutlet.set(r.outlet, count + 1);
        return true;
      }).slice(0, 16);
    }
    const { jMap, cMap } = getMaps();
    res.json({
      total: rows.length,
      items: rows.map(r => serializeArticle(r, jMap, cMap))
    });
  });

  // Quality Journalists Directory & Leaderboard
  app.get('/api/journalists', (req, res) => {
    const { beat = 'all', limit = '40' } = req.query;
    const jHit = responseCache.get(`journalists:${beat}:${limit}`);
    if (jHit && Date.now() - jHit.at < 120000) return res.json(jHit.body);
    const maxLimit = Math.min(100, Math.max(1, Number(limit) || 40));
    const rows = beat && beat !== 'all'
      ? db.prepare('SELECT * FROM journalists WHERE primary_beat = ? ORDER BY score DESC, articles_count DESC LIMIT ?').all(beat, maxLimit)
      : db.prepare('SELECT * FROM journalists ORDER BY score DESC, articles_count DESC LIMIT ?').all(maxLimit);

    const body = { total: rows.length, items: rows.map(serializeJournalist) };
    responseCache.set(`journalists:${beat}:${limit}`, { body, at: Date.now() });
    res.json(body);
  });

  // Single Journalist Profile + Their Articles
  app.get('/api/journalists/:id', (req, res) => {
    const jRow = db.prepare('SELECT * FROM journalists WHERE id = ?').get(req.params.id);
    if (!jRow) return res.status(404).json({ error: '找不到該位記者檔案' });

    const articlesRows = db.prepare(`
      SELECT * FROM articles WHERE journalist_id = ? ORDER BY published_at DESC LIMIT 20
    `).all(jRow.id);

    const jMap = new Map([[jRow.id, jRow]]);
    const clusters = db.prepare('SELECT id, outlet_count FROM event_clusters').all();
    const cMap = new Map(clusters.map(c => [c.id, c.outlet_count]));

    res.json({
      journalist: serializeJournalist(jRow),
      articles: articlesRows.map(r => serializeArticle(r, jMap, cMap))
    });
  });

  // Follow / Unfollow Journalist
  app.post('/api/journalists/:id/follow', (req, res) => {
    const exists = db.prepare('SELECT id FROM journalists WHERE id = ?').get(req.params.id);
    if (!exists) return res.status(404).json({ error: '找不到該位記者' });
    db.prepare('INSERT OR IGNORE INTO user_follows (journalist_id, created_at) VALUES (?, ?)').run(req.params.id, new Date().toISOString());
    const followed = db.prepare('SELECT journalist_id FROM user_follows').all().map(r => r.journalist_id);
    res.json({ followed: true, followedJournalists: followed });
  });

  app.delete('/api/journalists/:id/follow', (req, res) => {
    db.prepare('DELETE FROM user_follows WHERE journalist_id = ?').run(req.params.id);
    const followed = db.prepare('SELECT journalist_id FROM user_follows').all().map(r => r.journalist_id);
    res.json({ followed: false, followedJournalists: followed });
  });

  // Bookmark / Unbookmark Weekly Feature or Article
  app.post('/api/bookmarks/:articleId', (req, res) => {
    const exists = db.prepare('SELECT id FROM articles WHERE id = ?').get(req.params.articleId);
    if (!exists) return res.status(404).json({ error: '找不到該篇文章' });
    db.prepare('INSERT OR IGNORE INTO user_bookmarks (article_id, created_at) VALUES (?, ?)').run(req.params.articleId, new Date().toISOString());
    const bookmarked = db.prepare('SELECT article_id FROM user_bookmarks').all().map(r => r.article_id);
    res.json({ bookmarked: true, bookmarkedArticles: bookmarked });
  });

  app.delete('/api/bookmarks/:articleId', (req, res) => {
    db.prepare('DELETE FROM user_bookmarks WHERE article_id = ?').run(req.params.articleId);
    const bookmarked = db.prepare('SELECT article_id FROM user_bookmarks').all().map(r => r.article_id);
    res.json({ bookmarked: false, bookmarkedArticles: bookmarked });
  });

  // Rate limiter state for public /api/analyze (per-IP 1-minute window)
  const ipAnalyzeTimestamps = new Map();
  const IP_LLM_MAX_PER_MIN = Number(process.env.IP_LLM_MAX_PER_MIN) || 5;
  const DAILY_LLM_LIMIT = Number(process.env.DAILY_LLM_LIMIT) || 200;

  function checkAndRecordIpQuota(ip) {
    const nowMs = Date.now();
    const recent = (ipAnalyzeTimestamps.get(ip) || []).filter(t => nowMs - t < 60_000);
    if (recent.length >= IP_LLM_MAX_PER_MIN) {
      ipAnalyzeTimestamps.set(ip, recent);
      return false;
    }
    recent.push(nowMs);
    ipAnalyzeTimestamps.set(ip, recent);
    return true;
  }

  function checkDailyLlmQuota() {
    const today = new Date().toISOString().slice(0, 10);
    const row = db.prepare('SELECT call_count FROM llm_daily_usage WHERE day = ?').get(today);
    return !row || row.call_count < DAILY_LLM_LIMIT;
  }

  function incrementDailyLlmQuota() {
    const today = new Date().toISOString().slice(0, 10);
    db.prepare(`
      INSERT INTO llm_daily_usage (day, call_count) VALUES (?, 1)
      ON CONFLICT(day) DO UPDATE SET call_count = call_count + 1
    `).run(today);
  }

  // Live De-Clickbait Analyzer (新聞卸妝室: accepts URL or title+body, with SQLite cache & quota guard)
  app.post('/api/analyze', async (req, res) => {
    try {
      let { url = '', title = '', body = '' } = req.body || {};
      const cleanUrl = String(url || '').trim();
      let cleanTitle = String(title || '').trim();
      let cleanBody = String(body || '').trim();
      let fetchedOutlet = '手動貼上來源';

      // Normalize URL even if user pasted LINE/FB share text containing a URL
      const extractedUrl = cleanUrl.match(/https?:\/\/[^\s"'<>]+/i)?.[0]
        || (/^[a-z0-9.-]+\.[a-z]{2,}\/\S+/i.test(cleanUrl) ? `https://${cleanUrl}` : cleanUrl);
      const normalizedUrl = extractedUrl.replace(/[.,;!?，。；！？）】」』]+$/, '');

      // Fast cache check by URL whenever a URL is provided
      const llmStatus = getLlmStatus();
      if (normalizedUrl) {
        const urlCacheKey = 'url:' + crypto.createHash('sha256').update(`${llmStatus.provider}:${normalizedUrl}`).digest('hex');
        const cached = db.prepare('SELECT result_json FROM analyze_cache WHERE cache_key = ?').get(urlCacheKey);
        if (cached) {
          db.prepare('UPDATE analyze_cache SET hit_count = hit_count + 1, last_hit_at = ? WHERE cache_key = ?')
            .run(new Date().toISOString(), urlCacheKey);
          return res.json({ result: { ...JSON.parse(cached.result_json), cacheHit: true } });
        }
      }

      let fetchedAuthor = '';
      if (normalizedUrl) {
        const meta = await fetchUrlMetadata(normalizedUrl);
        cleanTitle = meta.title || cleanTitle;
        cleanBody = meta.summary || cleanBody;
        fetchedOutlet = meta.outlet || fetchedOutlet;
        fetchedAuthor = meta.author || '';
      }

      if (!cleanTitle && !cleanBody) {
        return res.status(400).json({ error: '請提供新聞網址，或輸入新聞標題／內文' });
      }

      const contentKeySource = normalizedUrl
        ? `${llmStatus.provider}:url:${normalizedUrl}`
        : `${llmStatus.provider}:txt:${cleanTitle}||${cleanBody.slice(0, 1500)}`;
      const cacheKey = crypto.createHash('sha256').update(contentKeySource).digest('hex');

      const cached = db.prepare('SELECT result_json FROM analyze_cache WHERE cache_key = ?').get(cacheKey);
      if (cached) {
        db.prepare('UPDATE analyze_cache SET hit_count = hit_count + 1, last_hit_at = ? WHERE cache_key = ?')
          .run(new Date().toISOString(), cacheKey);
        return res.json({ result: { ...JSON.parse(cached.result_json), cacheHit: true } });
      }

      const baseline = analyzeArticle({
        title: cleanTitle || cleanBody.slice(0, 40),
        summary: cleanBody || cleanTitle,
        url: normalizedUrl,
        author: fetchedAuthor,
        source: {
          id: 'manual',
          outlet: fetchedOutlet,
          spectrum: 'unknown',
          spectrumLabel: '待檢視來源',
          defaultCategory: 'env',
          isFeatureSource: false,
          credibilityPrior: 76
        }
      });

      let enhanced = { ...baseline, llmUsed: false, llmProvider: llmStatus.provider, cacheHit: false };

      if (llmStatus.enabled) {
        const clientIp = req.headers['x-forwarded-for']?.split(',')[0]?.trim() || req.ip || 'unknown';
        const ipAllowed = checkAndRecordIpQuota(clientIp);
        const dailyAllowed = checkDailyLlmQuota();

        if (ipAllowed && dailyAllowed) {
          enhanced = await enhanceAnalysisWithLlm(baseline.originalTitle, baseline.summary, baseline);
          enhanced.cacheHit = false;
          if (enhanced.llmUsed) {
            incrementDailyLlmQuota();
          }
        } else {
          enhanced = {
            ...baseline,
            llmUsed: false,
            llmProvider: !dailyAllowed ? 'local-nlp-daily-cap' : 'local-nlp-rate-limit',
            quotaFallback: true,
            cacheHit: false
          };
        }
      }

      const nowIso = new Date().toISOString();
      db.prepare(`
        INSERT INTO analyze_cache (cache_key, result_json, llm_used, hit_count, created_at, last_hit_at)
        VALUES (?, ?, ?, 1, ?, ?)
        ON CONFLICT(cache_key) DO UPDATE SET
          result_json = excluded.result_json,
          llm_used = excluded.llm_used,
          last_hit_at = excluded.last_hit_at
      `).run(cacheKey, JSON.stringify(enhanced), enhanced.llmUsed ? 1 : 0, nowIso, nowIso);

      // Also store under URL key if URL was provided
      if (normalizedUrl) {
        const urlCacheKey = 'url:' + crypto.createHash('sha256').update(`${llmStatus.provider}:${normalizedUrl}`).digest('hex');
        db.prepare(`
          INSERT INTO analyze_cache (cache_key, result_json, llm_used, hit_count, created_at, last_hit_at)
          VALUES (?, ?, ?, 1, ?, ?)
          ON CONFLICT(cache_key) DO NOTHING
        `).run(urlCacheKey, JSON.stringify(enhanced), enhanced.llmUsed ? 1 : 0, nowIso, nowIso);
      }

      res.json({ result: enhanced });
    } catch (err) {
      res.status(400).json({ error: err.message || '分析過程發生錯誤' });
    }
  });

  // Transparency & Public Correction Log
  app.get('/api/transparency', (_req, res) => {
    const noiseBreakdown = db.prepare(`
      SELECT reason_category as label, COUNT(*) as count
      FROM filtered_noise
      GROUP BY reason_category
      ORDER BY count DESC
    `).all();

    const totalNoise = noiseBreakdown.reduce((acc, r) => acc + r.count, 0);
    const breakdownWithPct = noiseBreakdown.map(r => ({
      ...r,
      pct: totalNoise > 0 ? Math.round((r.count / totalNoise) * 100) : 0
    }));

    const recentBlocked = db.prepare(`
      SELECT id, outlet, original_title, url, reason_category, reason_detail, detected_keywords, filtered_at
      FROM filtered_noise
      ORDER BY filtered_at DESC
      LIMIT 20
    `).all().map(r => ({
      ...r,
      detectedKeywords: safeJson(r.detected_keywords, [])
    }));

    const corrections = db.prepare('SELECT * FROM correction_logs ORDER BY id DESC LIMIT 30').all();
    const recentRuns = db.prepare('SELECT * FROM ingest_runs ORDER BY id DESC LIMIT 10').all();

    res.json({
      totalNoise,
      noiseBreakdown: breakdownWithPct,
      recentBlocked,
      corrections,
      recentRuns,
      sources: NEWS_SOURCES.map(s => ({
        id: s.id,
        outlet: s.outlet,
        spectrumLabel: s.spectrumLabel,
        isFeatureSource: s.isFeatureSource
      }))
    });
  });

  // Submit Public Evidence-Backed Correction Report
  app.post('/api/corrections', (req, res) => {
    const { type = '事實勘誤回報', targetTitle = '', evidenceUrl = '', detail = '' } = req.body || {};
    if (!detail || detail.trim().length < 8) {
      return res.status(400).json({ error: '請提供至少 8 字以上的具體勘誤說明與佐證依據' });
    }
    const createdAt = new Date().toISOString();
    const info = db.prepare(`
      INSERT INTO correction_logs (type, target_title, evidence_url, detail, status, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(type.trim(), targetTitle.trim(), evidenceUrl.trim(), detail.trim(), '已受理・待查核覆核', createdAt);

    const created = db.prepare('SELECT * FROM correction_logs WHERE id = ?').get(info.lastInsertRowid);
    res.status(201).json({ correction: created });
  });

  // Trigger Live Multi-Source RSS Refresh
  app.post('/api/ingest/refresh', async (_req, res) => {
    if (isIngesting) {
      return res.status(409).json({ error: '新聞來源同步正在進行中，請稍候再試' });
    }
    isIngesting = true;
    try {
      const stats = await runFullIngestion(db);
      clearResponseCache();
      mapsCache = { at: 0, jMap: new Map(), cMap: new Map() };
      notifyEventUpdates().catch(() => {});
      res.json({ ok: true, stats });
    } catch (err) {
      res.status(500).json({ error: err.message || '同步失敗' });
    } finally {
      isIngesting = false;
    }
  });

  // Shareable article page with Open Graph meta (LINE / Facebook previews),
  // then hands human visitors over to the SPA article view.
  app.get('/a/:id', (req, res) => {
    const row = db.prepare('SELECT * FROM articles WHERE id = ?').get(req.params.id);
    const proto = req.headers['x-forwarded-proto']?.split(',')[0] || req.protocol || 'https';
    const host = req.headers['x-forwarded-host'] || req.headers.host || 'cheng-news.onrender.com';
    const base = `${proto}://${host}`;

    let html;
    try {
      html = fs.readFileSync(path.join(PUBLIC_DIR, 'index.html'), 'utf8');
    } catch {
      return res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
    }

    if (!row) {
      return res.status(404).send(html);
    }

    const ogTitle = `${row.calm_title}｜澄訊 CHENG NEWS`;
    const ogDesc = String(row.summary || '').slice(0, 140);
    const ogImage = row.image_url && /^https?:\/\//i.test(row.image_url)
      ? row.image_url
      : `${base}/og-default.png`;
    const ogUrl = `${base}/a/${row.id}`;

    const metaTags = [
      `<meta property="og:type" content="article" />`,
      `<meta property="og:site_name" content="澄訊 CHENG NEWS" />`,
      `<meta property="og:title" content="${escapeHtmlAttr(ogTitle)}" />`,
      `<meta property="og:description" content="${escapeHtmlAttr(ogDesc)}" />`,
      `<meta property="og:image" content="${escapeHtmlAttr(ogImage)}" />`,
      `<meta property="og:url" content="${escapeHtmlAttr(ogUrl)}" />`,
      `<meta name="twitter:card" content="summary_large_image" />`,
      `<meta name="twitter:title" content="${escapeHtmlAttr(ogTitle)}" />`,
      `<meta name="twitter:description" content="${escapeHtmlAttr(ogDesc)}" />`,
      `<meta name="twitter:image" content="${escapeHtmlAttr(ogImage)}" />`,
      `<link rel="canonical" href="${escapeHtmlAttr(ogUrl)}" />`,
      `<script>location.replace('/#/article/${row.id}');</script>`
    ].join('\n    ');

    html = html
      .replace(/<title>[\s\S]*?<\/title>/i, `<title>${escapeHtmlAttr(ogTitle)}</title>`)
      .replace(/<meta name="description"[^>]*>/i, `<meta name="description" content="${escapeHtmlAttr(ogDesc)}" />\n    ${metaTags}`);

    res.setHeader('Cache-Control', 'public, max-age=300');
    res.send(html);
  });

  app.get('/sitemap.xml', (req, res) => {
    const proto = req.headers['x-forwarded-proto']?.split(',')[0] || req.protocol || 'https';
    const host = req.headers['x-forwarded-host'] || req.headers.host || 'cheng-news.onrender.com';
    const base = `${proto}://${host}`;
    const rows = db.prepare('SELECT id, published_at FROM articles ORDER BY published_at DESC LIMIT 300').all();
    const urls = [
      `<url><loc>${base}/</loc><changefreq>hourly</changefreq><priority>1.0</priority></url>`,
      ...rows.map(r => `<url><loc>${base}/a/${r.id}</loc><lastmod>${String(r.published_at).slice(0, 10)}</lastmod><changefreq>daily</changefreq><priority>0.7</priority></url>`)
    ];
    res.setHeader('Content-Type', 'application/xml; charset=utf-8');
    res.send(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('\n')}\n</urlset>`);
  });

  app.get('/robots.txt', (req, res) => {
    const proto = req.headers['x-forwarded-proto']?.split(',')[0] || req.protocol || 'https';
    const host = req.headers['x-forwarded-host'] || req.headers.host || 'cheng-news.onrender.com';
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.send(`User-agent: *\nAllow: /\nSitemap: ${proto}://${host}/sitemap.xml\n`);
  });

  // SPA fallback
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api/')) return next();
    res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
  });

  return app;
}

// Start standalone HTTP server when executed directly
if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  const PORT = Number(process.env.PORT) || 3456;
  const db = getDb();
  const app = createApp(db);

  app.listen(PORT, async () => {
    console.log(`[澄訊 CHENG NEWS] Web 應用程式已啟動：http://localhost:${PORT}`);
    const count = db.prepare('SELECT COUNT(*) as c FROM articles').get().c;
    if (count === 0) {
      console.log('[澄訊 CHENG NEWS] 資料庫為空，啟動首次台灣新聞來源同步...');
      try {
        const stats = await runFullIngestion(db);
        console.log('[澄訊 CHENG NEWS] 首次同步完成：', stats);
      } catch (e) {
        console.error('[澄訊 CHENG NEWS] 首次同步失敗：', e.message);
      }
    }

    // Periodic background refresh every 30 minutes
    setInterval(async () => {
      try {
        await runFullIngestion(db);
        await app.locals.notifyEventUpdates?.().catch(() => {});
      } catch (e) {
        console.error('[澄訊 CHENG NEWS] 排程同步失敗：', e.message);
      }
    }, 30 * 60 * 1000).unref();
  });
}
