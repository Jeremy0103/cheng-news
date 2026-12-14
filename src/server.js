import express from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getDb } from './db/database.js';
import { CATEGORIES, CATEGORY_MAP } from './config/categories.js';
import { NEWS_SOURCES } from './config/sources.js';
import { runFullIngestion, fetchUrlMetadata } from './services/ingestionService.js';
import { analyzeArticle, desensationalizeTitle } from './services/newsAnalyzer.js';
import { getLlmStatus, enhanceAnalysisWithLlm } from './services/llmEnhancer.js';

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
    if (/颱風|豪雨|氣象|寒流|低溫|高溫|地震|停班|停課/.test(text)) return '影響近日天氣、交通與停班停課安排';
    if (/交通|捷運|高鐵|台鐵|公車|道路|橋/.test(text)) return '牽動日常通勤與交通建設進度';
    return '關係環境、民生與公共安全';
  }
  if (row.category === 'finance') {
    if (/利率|央行|房貸|匯率|通膨|物價/.test(text)) return '可能影響房貸、物價與投資成本';
    return '牽動產業、就業與消費成本';
  }
  if (row.category === 'politics') return '涉及法規、預算與公共權益，影響日常生活';
  if (row.category === 'education') return '與學生、家長與校園政策直接有關';
  if (row.category === 'sports') return '台灣選手與重要賽事的最新進展';
  if (row.category === 'culture') return '藝文活動與流行文化的最新動向';
  if (row.category === 'local') return '在地社區與人物的真實故事';
  if (row.category === 'world') return '牽動區域局勢與台灣的對外關係';
  if (row.category === 'tech') return '科技產業與生活應用的最新變化';
  return '值得花三分鐘了解的公共議題';
}

function serializeArticle(row, journalistMap = new Map(), clusterCountMap = new Map()) {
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
    sourceBreakdown: safeJson(row.source_breakdown, {}),
    xraySegments: safeJson(row.xray_segments, []),
    missingAngles: row.missing_angles,
    facts: safeJson(row.facts, []),
    primarySources: safeJson(row.primary_sources, []),
    isWeeklyFeature: Boolean(row.is_weekly_feature),
    weeklyAiScore: row.weekly_ai_score,
    weeklyBriefing: safeJson(row.weekly_briefing, {}),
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

  app.use(express.json({ limit: '1mb' }));
  app.use(express.static(PUBLIC_DIR, {
    etag: true,
    setHeaders: (res) => {
      res.setHeader('Cache-Control', 'no-cache');
    }
  }));

  // Health & status
  app.get('/api/health', (_req, res) => {
    const articlesCount = db.prepare('SELECT COUNT(*) as c FROM articles').get().c;
    const noiseCount = db.prepare('SELECT COUNT(*) as c FROM filtered_noise').get().c;
    const journalistsCount = db.prepare('SELECT COUNT(*) as c FROM journalists').get().c;
    const clustersCount = db.prepare('SELECT COUNT(*) as c FROM event_clusters').get().c;
    const lastRun = db.prepare('SELECT * FROM ingest_runs ORDER BY id DESC LIMIT 1').get() || null;

    res.json({
      status: 'ok',
      app: '澄訊 CHENG NEWS',
      articlesCount,
      noiseCount,
      journalistsCount,
      clustersCount,
      lastRun,
      isIngesting,
      llm: getLlmStatus()
    });
  });

  // Meta bootstrap endpoint
  app.get('/api/meta', (_req, res) => {
    const followed = db.prepare('SELECT journalist_id FROM user_follows').all().map(r => r.journalist_id);
    const bookmarks = db.prepare('SELECT article_id FROM user_bookmarks').all().map(r => r.article_id);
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
      stats: { articlesCount, noiseCount, journalistsCount, clustersCount },
      lastRun,
      llm: getLlmStatus()
    });
  });

  // Main News Feed (weighted by public value, quality, journalist boost, and recency)
  app.get('/api/feed', (req, res) => {
    const {
      category = 'home',
      onlyTopJournalists = '0',
      onlyFollowed = '0',
      q = '',
      sort = 'quality',
      limit = '48'
    } = req.query;

    const maxLimit = Math.min(120, Math.max(1, Number(limit) || 48));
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
      where.push('a.journalist_id IN (SELECT journalist_id FROM user_follows)');
    }
    if (q && String(q).trim()) {
      const pattern = `%${String(q).trim()}%`;
      where.push('(a.calm_title LIKE ? OR a.original_title LIKE ? OR a.summary LIKE ? OR a.outlet LIKE ? OR a.journalist_name LIKE ?)');
      params.push(pattern, pattern, pattern, pattern, pattern);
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
      LIMIT ?
    `).all(...params, maxLimit);

    const journalists = db.prepare('SELECT * FROM journalists').all();
    const jMap = new Map(journalists.map(j => [j.id, j]));
    const clusters = db.prepare('SELECT id, outlet_count FROM event_clusters').all();
    const cMap = new Map(clusters.map(c => [c.id, c.outlet_count]));

    const items = rows.map(r => serializeArticle(r, jMap, cMap));
    res.json({ total: items.length, items });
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
    const sql = onlySaved
      ? `SELECT a.* FROM articles a INNER JOIN user_bookmarks b ON a.id = b.article_id ORDER BY a.weekly_ai_score DESC, a.published_at DESC LIMIT 30`
      : `SELECT * FROM articles WHERE is_weekly_feature = 1 ORDER BY weekly_ai_score DESC, published_at DESC LIMIT 48`;

    let rows = db.prepare(sql).all();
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
    const journalists = db.prepare('SELECT * FROM journalists').all();
    const jMap = new Map(journalists.map(j => [j.id, j]));
    const clusters = db.prepare('SELECT id, outlet_count FROM event_clusters').all();
    const cMap = new Map(clusters.map(c => [c.id, c.outlet_count]));

    res.json({
      total: rows.length,
      items: rows.map(r => serializeArticle(r, jMap, cMap))
    });
  });

  // Quality Journalists Directory & Leaderboard
  app.get('/api/journalists', (req, res) => {
    const { beat = 'all', limit = '40' } = req.query;
    const maxLimit = Math.min(100, Math.max(1, Number(limit) || 40));
    const rows = beat && beat !== 'all'
      ? db.prepare('SELECT * FROM journalists WHERE primary_beat = ? ORDER BY score DESC, articles_count DESC LIMIT ?').all(beat, maxLimit)
      : db.prepare('SELECT * FROM journalists ORDER BY score DESC, articles_count DESC LIMIT ?').all(maxLimit);

    res.json({ total: rows.length, items: rows.map(serializeJournalist) });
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
      } catch (e) {
        console.error('[澄訊 CHENG NEWS] 排程同步失敗：', e.message);
      }
    }, 30 * 60 * 1000).unref();
  });
}
