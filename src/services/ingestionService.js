import crypto from 'node:crypto';
import { NEWS_SOURCES } from '../config/sources.js';
import { BEAT_WEIGHTS, CATEGORY_MAP } from '../config/categories.js';
import { fetchFeed, stripHtml } from './rssParser.js';
import { analyzeArticle } from './newsAnalyzer.js';
import { rewriteTitlesBatch, isPlainTitle } from './llmEnhancer.js';

// Worker-pool map that preserves input order while capping how many
// async jobs run at once. Ingestion runs on a 512MB Render free instance,
// so unbounded Promise.all fan-outs (24+ feeds, OG fetches) can spike
// memory hard enough to abort the process (exit 134); cap them instead.
export async function mapWithConcurrency(items, limit, fn) {
  const results = new Array(items.length);
  let cursor = 0;
  async function worker() {
    while (cursor < items.length) {
      const i = cursor++;
      results[i] = await fn(items[i], i);
    }
  }
  const workers = Math.max(1, Math.min(limit, items.length));
  await Promise.all(Array.from({ length: workers }, () => worker()));
  return results;
}

const CJK_STOPWORDS = new Set([
  '中央', '央社', '社記', '記者', '台北', '新北', '高雄', '台中', '台灣', '報導',
  '表示', '指出', '今日', '今天', '昨日', '昨天', '今年', '明年', '目前', '相關',
  '可能', '持續', '進行', '完成', '公布', '宣布', '透過', '針對', '強調', '呼籲',
  '認為', '希望', '提供', '推動', '協助', '影響', '問題', '發展', '未來', '社會'
]);

export function extractBigrams(text = '') {
  const clean = text.replace(/[^\u4e00-\u9fa5A-Za-z0-9]/g, ' ');
  const grams = new Set();

  // Extract CJK bigrams
  const cjkChunks = clean.match(/[\u4e00-\u9fa5]{2,}/g) || [];
  for (const chunk of cjkChunks) {
    for (let i = 0; i < chunk.length - 1; i++) {
      const bg = chunk.slice(i, i + 2);
      if (!CJK_STOPWORDS.has(bg)) grams.add(bg);
    }
  }

  // Extract English / numeric tokens (e.g., AI, TPASS, BWF, MLB, 108)
  const alnum = clean.match(/[A-Za-z]{2,}|\d{3,4}/g) || [];
  for (const tok of alnum) {
    grams.add(tok.toUpperCase());
  }
  return grams;
}

/**
 * Entity grams: CJK trigrams (names, event names) + alphanumeric tokens (WTT, MLB)
 */
export function extractEntityGrams(text = '') {
  const clean = text.replace(/[^\u4e00-\u9fa5A-Za-z0-9]/g, ' ');
  const grams = new Set();
  const cjkChunks = clean.match(/[\u4e00-\u9fa5]{3,}/g) || [];
  for (const chunk of cjkChunks) {
    for (let i = 0; i < chunk.length - 2; i++) {
      grams.add(chunk.slice(i, i + 3));
    }
  }
  const alnum = clean.match(/[A-Za-z]{2,}|\d{3,4}/g) || [];
  for (const tok of alnum) grams.add(tok.toUpperCase());
  return grams;
}

function bigramOverlapScore(setA, setB) {
  if (setA.size === 0 || setB.size === 0) return { shared: 0, score: 0 };
  let shared = 0;
  const [smaller, larger] = setA.size <= setB.size ? [setA, setB] : [setB, setA];
  for (const g of smaller) {
    if (larger.has(g)) shared++;
  }
  const denom = Math.min(setA.size, setB.size);
  const score = denom > 0 ? shared / denom : 0;
  return { shared, score };
}

/**
 * 跨媒體同事件聚類：把不同媒體報導的同一則事件串連起來，供「跨立場照妖鏡」並排呈現
 */
export function rebuildEventClusters(db) {
  const rows = db.prepare(`
    SELECT id, outlet, spectrum, category, calm_title, original_title, summary, overall_quality_score, published_at
    FROM articles
    ORDER BY published_at DESC
    LIMIT 350
  `).all();

  const tokenized = rows.map(r => ({
    ...r,
    grams: extractBigrams(`${r.calm_title} ${r.original_title}`),
    entities: extractEntityGrams(`${r.calm_title} ${r.original_title}`)
  }));

  // Union-find over all pairs: single-linkage so A~B and B~C merge into one event
  const parent = tokenized.map((_, i) => i);
  const find = (x) => {
    while (parent[x] !== x) {
      parent[x] = parent[parent[x]];
      x = parent[x];
    }
    return x;
  };
  const union = (a, b) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  };

  for (let i = 0; i < tokenized.length; i++) {
    for (let j = i + 1; j < tokenized.length; j++) {
      const a = tokenized[i];
      const b = tokenized[j];
      if (find(i) === find(j)) continue;
      const { shared, score } = bigramOverlapScore(a.grams, b.grams);
      let sharedEntities = 0;
      const [smallE, largeE] = a.entities.size <= b.entities.size ? [a.entities, b.entities] : [b.entities, a.entities];
      for (const e of smallE) if (largeE.has(e)) sharedEntities++;
      const match =
        (shared >= 4 && score >= 0.30) ||
        (shared >= 3 && score >= 0.45) ||
        sharedEntities >= 2 ||
        (sharedEntities >= 1 && shared >= 3 && score >= 0.25);
      if (match) union(i, j);
    }
  }

  const groups = new Map();
  tokenized.forEach((r, i) => {
    const root = find(i);
    if (!groups.has(root)) groups.set(root, []);
    groups.get(root).push(r);
  });

  const clusters = [];
  for (const members of groups.values()) {
    const outlets = new Set(members.map(m => m.outlet));
    if (outlets.size < 2) continue;
    // Pick the highest quality calm headline as canonical title
    const best = [...members].sort((a, b) => b.overall_quality_score - a.overall_quality_score)[0];
    const spectrums = new Set(members.map(m => m.spectrum));
    const clusterId = 'clu_' + crypto.createHash('md5').update(best.id).digest('hex').slice(0, 10);
    clusters.push({
      id: clusterId,
      canonicalTitle: best.calm_title,
      category: best.category,
      outletCount: outlets.size,
      spectrumCount: spectrums.size,
      memberIds: members.map(m => m.id)
    });
  }

  db.exec('BEGIN');
  try {
    db.exec('DELETE FROM event_clusters');
    db.exec('UPDATE articles SET cluster_id = NULL');

    const insCluster = db.prepare(`
      INSERT INTO event_clusters (id, canonical_title, category, outlet_count, spectrum_count, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    const updArticle = db.prepare('UPDATE articles SET cluster_id = ? WHERE id = ?');
    const now = new Date().toISOString();

    for (const c of clusters) {
      insCluster.run(c.id, c.canonicalTitle, c.category, c.outletCount, c.spectrumCount, now);
      for (const artId of c.memberIds) {
        updArticle.run(c.id, artId);
      }
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  return clusters.length;
}

/**
 * 優質記者五維度評比與曝光加權重算（排除所有匿名單位）
 */
export function rebuildJournalistScores(db) {
  const rows = db.prepare(`
    SELECT
      journalist_id,
      journalist_name,
      outlet,
      category,
      verify_score,
      title_honesty_score,
      balance_score,
      public_value_score,
      depth_score,
      clickbait_tags,
      source_breakdown
    FROM articles
    WHERE is_anonymous = 0 AND journalist_id IS NOT NULL
  `).all();

  const grouped = new Map();
  for (const r of rows) {
    if (!grouped.has(r.journalist_id)) {
      grouped.set(r.journalist_id, {
        id: r.journalist_id,
        name: r.journalist_name,
        outlet: r.outlet,
        items: [],
        beatCounts: {}
      });
    }
    const g = grouped.get(r.journalist_id);
    g.items.push(r);
    g.beatCounts[r.category] = (g.beatCounts[r.category] || 0) + 1;
  }

  const now = new Date().toISOString();
  db.exec('BEGIN');
  try {
    db.exec('DELETE FROM journalists');
    const ins = db.prepare(`
      INSERT INTO journalists (
        id, name, outlet, primary_beat, articles_count, score, boost_pct, verified_rate,
        metric_verify, metric_title, metric_balance, metric_public, metric_depth,
        badges, weight_note, bio, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    for (const g of grouped.values()) {
      const n = g.items.length;
      const primaryBeatId = Object.entries(g.beatCounts).sort((a, b) => b[1] - a[1])[0][0];
      const beatLabel = (CATEGORY_MAP[primaryBeatId] && CATEGORY_MAP[primaryBeatId].label) || '綜合公共線';
      const weights = BEAT_WEIGHTS[primaryBeatId] || BEAT_WEIGHTS.env;

      const avg = fn => Math.round(g.items.reduce((acc, it) => acc + fn(it), 0) / n);
      const mVerify = avg(x => x.verify_score);
      const mTitle = avg(x => x.title_honesty_score);
      const mBalance = avg(x => x.balance_score);
      const mPublic = avg(x => x.public_value_score);
      // Slight bonus for consistent beat focus across multiple articles
      const beatConcentration = (g.beatCounts[primaryBeatId] || 1) / n;
      const mDepth = Math.min(98, Math.round(avg(x => x.depth_score) + (n >= 2 ? 4 : 0) + beatConcentration * 4));

      const rawComposite = Math.min(
        98,
        Math.round(
          mVerify * weights.verify +
          mTitle * weights.title +
          mBalance * weights.balance +
          mPublic * weights.publicVal +
          mDepth * weights.depth
        )
      );
      // Bayesian shrinkage toward the mean so single-article reporters
      // do not top the ranking on one lucky piece.
      const composite = Math.round((rawComposite * n + 76 * 2) / (n + 2));

      // Verified rate from source_breakdown primary + official
      const verifiedRate = avg(x => {
        try {
          const sb = JSON.parse(x.source_breakdown || '{}');
          return (sb.primary || 0) + (sb.official || 0);
        } catch {
          return 75;
        }
      });

      const zeroClickbait = g.items.every(x => {
        try { return JSON.parse(x.clickbait_tags || '[]').length === 0; } catch { return true; }
      });

      const badges = [];
      if (zeroClickbait) badges.push('零釣魚標題紀錄');
      if (mVerify >= 86) badges.push('高一手查證密度');
      if (n >= 3) badges.push(`本期穩定產出 ${n} 篇`);
      if (beatConcentration >= 0.8 && n >= 2) badges.push(`深耕${beatLabel}`);
      if (badges.length === 0) badges.push('具名負責記者');

      const boostPct = composite >= 90 ? 35 : composite >= 85 ? 25 : composite >= 80 ? 15 : 0;
      const bio = `現任 ${g.outlet} 具名記者，本期主跑「${beatLabel}」路線，累計入選 ${n} 篇符合澄訊公共品質標準之報導，平均一手與官方查證比例達 ${verifiedRate}%。`;

      ins.run(
        g.id, g.name, g.outlet, primaryBeatId, n, composite, boostPct, verifiedRate,
        mVerify, mTitle, mBalance, mPublic, mDepth,
        JSON.stringify(badges), weights.note, bio, now
      );
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  return grouped.size;
}

/**
 * 輕量抓取原文章頁面的 og meta（圖片、摘要、作者），僅讀取頁首片段
 */
export async function fetchOgMeta(targetUrl, timeoutMs = 6000) {
  const empty = { image: '', description: '', author: '', section: '' };
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(targetUrl, {
      signal: ctrl.signal,
      redirect: 'follow',
      headers: {
        'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
        'Accept': 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'zh-TW,zh;q=0.9,en;q=0.8'
      }
    });
    if (!res.ok) return empty;
    const html = (await res.text()).slice(0, 160000);
    const metaVal = (attr, name) => {
      const r1 = new RegExp(`<meta[^>]*${attr}=["']${name}["'][^>]*content=["']([^"']+)["']`, 'i');
      const r2 = new RegExp(`<meta[^>]*content=["']([^"']+)["'][^>]*${attr}=["']${name}["']`, 'i');
      return html.match(r1)?.[1] || html.match(r2)?.[1] || '';
    };
    let img = metaVal('property', 'og:image') || metaVal('name', 'twitter:image') || '';
    img = stripHtml(img).trim();
    if (img.startsWith('//')) img = `https:${img}`;
    if (img && !/^https?:\/\//i.test(img)) {
      try { img = new URL(img, targetUrl).toString(); } catch { img = ''; }
    }
    if (/logo|avatar|icon|placeholder|noimage|default[-_]?image/i.test(img)) img = '';
    const description = stripHtml(metaVal('property', 'og:description') || metaVal('name', 'description') || '').trim();
    let author = stripHtml(metaVal('property', 'article:author') || metaVal('name', 'author') || '').trim();
    // Desk-level meta authors （三立新聞網、生活中心…) and profile URLs
    // (UDN/ETtoday put a reporter or Facebook link in meta author) are not
    // bylines; keep looking.
    if (/^https?:\/\//.test(author) || /新聞網|新聞中心|電子報|編輯|中心|綜合|即時/.test(author)) author = '';
    if (!author) {
      // JSON-LD author (SETN/UDN/LTN embed the byline here)
      const ldIdx = html.search(/"author"\s*:/);
      if (ldIdx >= 0) {
        const window_ = html.slice(ldIdx, ldIdx + 600);
        const ld = window_.match(/"name"\s*:\s*"([^"]{2,20})"/) || window_.match(/"author"\s*:\s*"([^"]{2,20})"/);
        if (ld && !/新聞網|新聞中心|電子報|編輯|中心|綜合/.test(ld[1])) author = stripHtml(ld[1]).trim();
      }
    }
    if (!author) {
      // Reporter profile link (SETN links the byline name)
      const rep = html.match(/\/reporter\/[^"]*"[^>]*>\s*([\u4e00-\u9fa5]{2,4})\s*</);
      if (rep) author = rep[1];
    }
    if (!author) {
      // Byline text in the page body: 記者XXX／台北報導、記者XXX報導、文／XXX、採訪／XXX
      const text = stripHtml(html);
      const byline = text.match(/記者\s*([\u4e00-\u9fa5]{2,4})(?:[、,]\s*([\u4e00-\u9fa5]{2,4}))?\s*[／/]/)
        || text.match(/記者\s*([\u4e00-\u9fa5]{2,4})\s*報導/)
        || text.match(/(?:文|採訪)[／/]([\u4e00-\u9fa5]{2,4})/);
      if (byline && !/^[會節團日]/.test(byline[1])) author = byline[1];
    }
    let section = stripHtml(metaVal('property', 'article:section') || '').trim();
    if (!section) {
      const m = html.match(/"articleSection"\s*:\s*(?:\[\s*)?"([^"]{1,30})"/);
      if (m) section = stripHtml(m[1]).trim();
    }
    return { image: img, description, author, section };
  } catch {
    return empty;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * RSS 未附圖時，輕量抓取原文章頁面的 og:image 作為封面圖（僅讀取頁首片段）
 */
export async function fetchOgImage(targetUrl, timeoutMs = 6000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(targetUrl, {
      signal: ctrl.signal,
      redirect: 'follow',
      headers: {
        'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
        'Accept': 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'zh-TW,zh;q=0.9,en;q=0.8'
      }
    });
    if (!res.ok) return '';
    const html = (await res.text()).slice(0, 120000);
    const metaVal = (attr, name) => {
      const r1 = new RegExp(`<meta[^>]*${attr}=["']${name}["'][^>]*content=["']([^"']+)["']`, 'i');
      const r2 = new RegExp(`<meta[^>]*content=["']([^"']+)["'][^>]*${attr}=["']${name}["']`, 'i');
      return html.match(r1)?.[1] || html.match(r2)?.[1] || '';
    };
    let img = metaVal('property', 'og:image') || metaVal('name', 'twitter:image') || '';
    img = stripHtml(img).trim();
    if (img.startsWith('//')) img = `https:${img}`;
    if (img && !/^https?:\/\//i.test(img)) {
      try { img = new URL(img, targetUrl).toString(); } catch { img = ''; }
    }
    if (/logo|avatar|icon|placeholder|noimage|default[-_]?image/i.test(img)) return '';
    return img;
  } catch {
    return '';
  } finally {
    clearTimeout(timer);
  }
}

async function fillMissingImages(db, analyzedItems) {
  const existing = new Map(
    db.prepare("SELECT url, image_url FROM articles WHERE image_url != ''").all().map(r => [r.url, r.image_url])
  );
  const needFetch = [];
  for (const a of analyzedItems) {
    if (a.imageUrl) continue;
    if (existing.has(a.url)) {
      a.imageUrl = existing.get(a.url);
    } else {
      needFetch.push(a);
    }
  }
  const CONCURRENCY = 4;
  let cursor = 0;
  async function worker() {
    while (cursor < needFetch.length) {
      const item = needFetch[cursor++];
      item.imageUrl = await fetchOgImage(item.url);
    }
  }
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, needFetch.length) }, () => worker()));
}

function logMemory(label) {
  const m = process.memoryUsage();
  const mb = n => Math.round(n / 1048576);
  console.log(`[澄訊 CHENG NEWS] memory(${label}): rss=${mb(m.rss)}MB heapUsed=${mb(m.heapUsed)}MB heapTotal=${mb(m.heapTotal)}MB`);
}

// Never let two ingestion runs overlap (scheduled tick vs manual refresh):
// stacked runs multiply peak memory on the small free instance.
let ingestionInFlight = false;

export async function runFullIngestion(db, opts = {}) {
  if (ingestionInFlight) return { skipped: true, reason: 'already-running' };
  ingestionInFlight = true;
  try {
    return await runFullIngestionInner(db, opts);
  } finally {
    ingestionInFlight = false;
    logMemory('ingestion');
  }
}

/**
 * 執行完整 RSS 抓取、過濾、分析、聚類與記者評分管線
 */
async function runFullIngestionInner(db, { maxPerFeed = 18 } = {}) {
  const startedAt = new Date().toISOString();
  const feedResults = await mapWithConcurrency(NEWS_SOURCES, 6, src => fetchFeed(src, 8000));

  let totalFetched = 0;
  let passedCount = 0;
  let filteredCount = 0;
  const now = new Date().toISOString();

  const upsertArticle = db.prepare(`
    INSERT INTO articles (
      id, source_id, outlet, spectrum, spectrum_label, category,
      original_title, calm_title, clickbait_tags, summary, url, published_at, fetched_at,
      journalist_id, journalist_name, is_anonymous,
      public_value_score, verify_score, title_honesty_score, balance_score, depth_score, overall_quality_score,
      source_breakdown, xray_segments, missing_angles, facts, primary_sources,
      is_weekly_feature, weekly_ai_score, weekly_briefing, read_minutes, image_url, source_section, title_rewritten
    ) VALUES (
      ?, ?, ?, ?, ?, ?,
      ?, ?, ?, ?, ?, ?, ?,
      ?, ?, ?,
      ?, ?, ?, ?, ?, ?,
      ?, ?, ?, ?, ?,
      ?, ?, ?, ?, ?, ?, ?
    )
    ON CONFLICT(url) DO UPDATE SET
      category = excluded.category,
      calm_title = excluded.calm_title,
      clickbait_tags = excluded.clickbait_tags,
      summary = excluded.summary,
      journalist_id = excluded.journalist_id,
      journalist_name = excluded.journalist_name,
      is_anonymous = excluded.is_anonymous,
      public_value_score = excluded.public_value_score,
      verify_score = excluded.verify_score,
      title_honesty_score = excluded.title_honesty_score,
      balance_score = excluded.balance_score,
      depth_score = excluded.depth_score,
      overall_quality_score = excluded.overall_quality_score,
      source_breakdown = excluded.source_breakdown,
      xray_segments = excluded.xray_segments,
      missing_angles = excluded.missing_angles,
      facts = excluded.facts,
      primary_sources = excluded.primary_sources,
      is_weekly_feature = excluded.is_weekly_feature,
      weekly_ai_score = excluded.weekly_ai_score,
      weekly_briefing = excluded.weekly_briefing,
      read_minutes = excluded.read_minutes,
      image_url = COALESCE(NULLIF(excluded.image_url, ''), articles.image_url),
      source_section = COALESCE(NULLIF(excluded.source_section, ''), articles.source_section),
      title_rewritten = MAX(excluded.title_rewritten, articles.title_rewritten),
      fetched_at = excluded.fetched_at
  `);

  const upsertNoise = db.prepare(`
    INSERT INTO filtered_noise (
      id, source_id, outlet, original_title, url, reason_category, reason_detail, detected_keywords, filtered_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(url) DO NOTHING
  `);

  // Phase 0: enrich thin items (sitemap / Google News sources) with og meta before analysis
  const slicedFeeds = feedResults
    .filter(res => res.items && res.items.length > 0)
    .map(res => ({ source: res.source, items: res.items.slice(0, maxPerFeed) }));
  // Reuse previously fetched source sections so re-ingestion keeps the
  // outlet's own placement without refetching every article page.
  const knownSections = new Map();
  try {
    for (const r of db.prepare("SELECT url, source_section FROM articles WHERE source_section != ''").all()) {
      knownSections.set(r.url, r.source_section);
    }
  } catch { /* column may not exist on very old DBs */ }
  const knownAuthors = new Map();
  try {
    for (const r of db.prepare("SELECT url, journalist_name FROM articles WHERE is_anonymous = 0 AND journalist_name != ''").all()) {
      knownAuthors.set(r.url, r.journalist_name);
    }
  } catch { /* older DBs */ }
  const enrichTargets = [];
  const MAX_AUTHOR_FETCHES = 150;
  let authorFetches = 0;
  for (const f of slicedFeeds) {
    for (const item of f.items) {
      item.sourceSection = knownSections.get(item.link) || '';
      if (!item.author && knownAuthors.has(item.link)) item.author = knownAuthors.get(item.link);
      const needsSection = !item.sourceSection && !(item.categories && item.categories.length);
      const thinSummary = (item.summary || '').length < 50;
      // Many outlets (SETN/UDN/TVBS…) carry the byline only on the article
      // page, not in RSS. Fetch the page when no byline is detectable yet.
      const needsAuthor = !item.author
        && !/[〔\[（(]?記者[\u4e00-\u9fa5]{2,4}[／/\s]/.test(item.summary || '')
        && !/[（(]中央社記者/.test(item.summary || '');
      if (/news\.google\.com/.test(item.link)) continue;
      if (thinSummary || needsSection) {
        enrichTargets.push(item);
      } else if (needsAuthor && authorFetches < MAX_AUTHOR_FETCHES) {
        authorFetches++;
        enrichTargets.push(item);
      }
    }
  }
  {
    let cursor = 0;
    async function enrichWorker() {
      while (cursor < enrichTargets.length) {
        const item = enrichTargets[cursor++];
        const meta = await fetchOgMeta(item.link);
        if (meta.description && meta.description.length > (item.summary || '').length) item.summary = meta.description;
        if (!item.imageUrl && meta.image) item.imageUrl = meta.image;
        if (!item.author && meta.author) item.author = meta.author;
        if (!item.sourceSection && meta.section) item.sourceSection = meta.section;
      }
    }
    await Promise.all(Array.from({ length: Math.min(4, enrichTargets.length) }, () => enrichWorker()));
  }

  // Phase 1: analyze everything first so cover images can be filled before writing
  const analyzedPassed = [];
  const analyzedNoise = [];
  for (const res of slicedFeeds) {
    const slice = res.items;
    for (const item of slice) {
      totalFetched++;
      const analyzed = analyzeArticle({
        title: item.title,
        summary: item.summary,
        url: item.link,
        publishedAt: item.publishedAt,
        author: item.author,
        categories: item.categories,
        sourceSection: item.sourceSection || '',
        imageUrl: item.imageUrl || '',
        source: res.source
      });
      if (analyzed.noise.isNoise) {
        analyzedNoise.push({ analyzed, item, source: res.source });
      } else {
        analyzedPassed.push(analyzed);
      }
    }
  }
  filteredCount = analyzedNoise.length;
  passedCount = analyzedPassed.length;

  // Phase 1.5: rewrite every published title into a plain, ethical version.
  // Stored rewrites are reused across ingestion cycles; new articles go
  // through the LLM batch rewriter, with rule-based cleanup as fallback.
  {
    const knownRewrites = new Map();
    try {
      for (const r of db.prepare("SELECT url, calm_title FROM articles WHERE title_rewritten = 1").all()) {
        knownRewrites.set(r.url, r.calm_title);
      }
    } catch { /* column may not exist on very old DBs */ }
    const needRewrite = [];
    for (const analyzed of analyzedPassed) {
      const known = knownRewrites.get(analyzed.url);
      if (known) {
        analyzed.calmTitle = known;
        analyzed.titleRewritten = 1;
      } else if (isPlainTitle(analyzed.originalTitle, analyzed.summary, analyzed.clickbaitTags)) {
        // Already plain: publish the rule-cleaned title without an LLM call.
        analyzed.titleRewritten = 1;
      } else {
        analyzed.titleRewritten = 0;
        needRewrite.push({ id: analyzed.id, title: analyzed.originalTitle, summary: analyzed.summary });
      }
    }
    if (needRewrite.length > 0) {
      try {
        const rewrites = await rewriteTitlesBatch(needRewrite);
        for (const analyzed of analyzedPassed) {
          const rewritten = rewrites.get(analyzed.id);
          if (rewritten) {
            analyzed.calmTitle = rewritten;
            analyzed.titleRewritten = 1;
          }
        }
      } catch { /* rule-based calmTitle already set by the analyzer */ }
    }
  }

  // Phase 2: fill cover images from article og:image where RSS had none
  await fillMissingImages(db, analyzedPassed);

  // Phase 3: write
  db.exec('BEGIN');
  try {
    const deleteArticleByUrl = db.prepare('DELETE FROM articles WHERE url = ?');
    for (const { analyzed, item, source } of analyzedNoise) {
      // An item newly classified as noise must leave the published feed even
      // if an earlier ingestion had already published it.
      deleteArticleByUrl.run(item.link);
      const noiseId = 'noi_' + crypto.createHash('md5').update(item.link).digest('hex').slice(0, 12);
      upsertNoise.run(
        noiseId,
        source.id,
        source.outlet,
        item.title,
        item.link,
        analyzed.noise.reasonCategory,
        analyzed.noise.reasonDetail,
        JSON.stringify(analyzed.noise.detectedKeywords),
        now
      );
    }
    for (const analyzed of analyzedPassed) {
          upsertArticle.run(
            analyzed.id,
            analyzed.sourceId,
            analyzed.outlet,
            analyzed.spectrum,
            analyzed.spectrumLabel,
            analyzed.category,
            analyzed.originalTitle,
            analyzed.calmTitle,
            JSON.stringify(analyzed.clickbaitTags),
            analyzed.summary,
            analyzed.url,
            analyzed.publishedAt,
            now,
            analyzed.journalist.id,
            analyzed.journalist.name,
            analyzed.journalist.isAnonymous ? 1 : 0,
            analyzed.scores.publicValue,
            analyzed.scores.verify,
            analyzed.scores.titleHonesty,
            analyzed.scores.balance,
            analyzed.scores.depth,
            analyzed.scores.overall,
            JSON.stringify(analyzed.sourceBreakdown),
            JSON.stringify(analyzed.xraySegments),
            analyzed.missingAngles,
            JSON.stringify(analyzed.facts),
            JSON.stringify(analyzed.primarySources),
            analyzed.isWeeklyFeature ? 1 : 0,
            analyzed.weeklyAiScore,
            JSON.stringify(analyzed.weeklyBriefing),
            analyzed.readMinutes,
            analyzed.imageUrl || '',
            analyzed.sourceSection || '',
            analyzed.titleRewritten ? 1 : 0
          );
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  const clustersCount = rebuildEventClusters(db);
  const journalistsCount = rebuildJournalistScores(db);
  const finishedAt = new Date().toISOString();

  db.prepare(`
    INSERT INTO ingest_runs (started_at, finished_at, total_fetched, passed_count, filtered_count, clusters_count, journalists_count)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(startedAt, finishedAt, totalFetched, passedCount, filteredCount, clustersCount, journalistsCount);

  return {
    startedAt,
    finishedAt,
    sourcesAttempted: NEWS_SOURCES.length,
    sourcesSucceeded: feedResults.filter(r => !r.error && r.items.length > 0).length,
    totalFetched,
    passedCount,
    filteredCount,
    clustersCount,
    journalistsCount
  };
}

/**
 * 供「新聞卸妝室」輸入網址時自動擷取新聞標題、內文段落與記者（嚴格僅供即時分析使用，不對外公開全文轉載）
 */
export async function fetchUrlMetadata(rawInput) {
  const str = String(rawInput || '').trim();
  const extracted = str.match(/https?:\/\/[^\s"'<>]+/i)?.[0]
    || (/^[a-z0-9.-]+\.[a-z]{2,}\/\S+/i.test(str) ? `https://${str}` : '');
  const targetUrl = extracted.replace(/[.,;!?，。；！？）】」』]+$/, '');

  if (!/^https?:\/\//i.test(targetUrl)) {
    throw new Error('請貼上有效的新聞網址（例如 https://news.pts.org.tw/...）');
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 9000);
  try {
    const res = await fetch(targetUrl, {
      signal: ctrl.signal,
      redirect: 'follow',
      headers: {
        'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'zh-TW,zh;q=0.9,en;q=0.8'
      }
    });
    if (!res.ok) {
      if (res.status === 401 || res.status === 403 || res.status === 429) {
        throw new Error(`該媒體網站暫時阻擋自動讀取（HTTP ${res.status}），請切換至「手動貼文字」分頁貼上內容即可分析`);
      }
      throw new Error(`無法讀取該網址（HTTP ${res.status}）`);
    }

    const html = (await res.text()).slice(0, 350000);

    const metaVal = (attr, name) => {
      const r1 = new RegExp(`<meta[^>]*${attr}=["']${name}["'][^>]*content=["']([^"']+)["']`, 'i');
      const r2 = new RegExp(`<meta[^>]*content=["']([^"']+)["'][^>]*${attr}=["']${name}["']`, 'i');
      return html.match(r1)?.[1] || html.match(r2)?.[1] || '';
    };

    const rawTitle = metaVal('property', 'og:title')
      || metaVal('name', 'twitter:title')
      || html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || '';
    const ogDesc = metaVal('property', 'og:description') || metaVal('name', 'description') || '';
    const ogSite = metaVal('property', 'og:site_name') || '';
    let author = stripHtml(metaVal('name', 'author') || metaVal('property', 'article:author') || '');

    // Clean trailing site name from title (e.g. "標題 | 聯合新聞網" -> "標題")
    let cleanTitle = stripHtml(rawTitle)
      .replace(/\s*[|｜\-–—]\s*(聯合新聞網|自由時報電子報|自由時報|中央社|公視新聞網|ETtoday新聞雲|關鍵評論網|報導者|科技新報|Yahoo奇摩新聞|LINE TODAY).*$/i, '')
      .trim();

    // 1. Try JSON-LD NewsArticle / Article for clean articleBody & headline
    let bodyText = '';
    const ldBlocks = html.match(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi) || [];
    for (const blk of ldBlocks) {
      const jsonStr = blk.replace(/^<script[^>]*>|<\/script>$/gi, '').trim();
      try {
        const parsed = JSON.parse(jsonStr);
        const candidates = Array.isArray(parsed) ? parsed : (parsed['@graph'] || [parsed]);
        for (const node of candidates) {
          if (!node || typeof node !== 'object') continue;
          if (!cleanTitle && node.headline) cleanTitle = stripHtml(node.headline);
          if (node.articleBody && typeof node.articleBody === 'string' && node.articleBody.length > bodyText.length) {
            bodyText = stripHtml(node.articleBody);
          }
          if (!author && node.author) {
            const aNode = Array.isArray(node.author) ? node.author[0] : node.author;
            if (typeof aNode === 'string') author = stripHtml(aNode);
            else if (aNode?.name) author = stripHtml(aNode.name);
          }
        }
      } catch {
        // Ignore malformed JSON-LD blocks
      }
    }

    // 2. Fallback / supplement via <article> or main <p> paragraphs
    if (bodyText.length < 160) {
      const articleRegion = html.match(/<article[\s\S]*?<\/article>/i)?.[0]
        || html
          .replace(/<header[\s\S]*?<\/header>/gi, ' ')
          .replace(/<nav[\s\S]*?<\/nav>/gi, ' ')
          .replace(/<footer[\s\S]*?<\/footer>/gi, ' ')
          .replace(/<aside[\s\S]*?<\/aside>/gi, ' ');

      const pMatches = articleRegion.match(/<p(?:\s[^>]*)?>([\s\S]*?)<\/p>/gi) || [];
      const paragraphs = [];
      for (const p of pMatches) {
        const txt = stripHtml(p);
        if (txt.length < 18) continue;
        if (/Copyright|版權所有|訂閱|延伸閱讀|相關新聞|Cookies|隱私權|廣告|點我看更多|免費加入/i.test(txt)) continue;
        paragraphs.push(txt);
        if (paragraphs.join('\n').length >= 1800) break;
      }
      const joined = paragraphs.join('\n');
      if (joined.length > bodyText.length) bodyText = joined;
    }

    const finalBody = (bodyText || stripHtml(ogDesc)).slice(0, 2200).trim();
    if (!cleanTitle && !finalBody) {
      throw new Error('無法從此網址解析出新聞標題或內文，請改用「手動貼文字」分頁貼上內容');
    }

    return {
      title: cleanTitle || finalBody.slice(0, 48),
      summary: finalBody || cleanTitle,
      outlet: stripHtml(ogSite) || new URL(targetUrl).hostname.replace(/^www\./, ''),
      author
    };
  } finally {
    clearTimeout(timer);
  }
}
