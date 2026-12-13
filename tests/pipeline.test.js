import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { getDb } from '../src/db/database.js';
import { parseFeedXml } from '../src/services/rssParser.js';
import {
  evaluateNoiseFilter,
  classifyCategory,
  extractJournalist,
  desensationalizeTitle,
  analyzeArticle
} from '../src/services/newsAnalyzer.js';
import { rebuildEventClusters, rebuildJournalistScores } from '../src/services/ingestionService.js';
import { createApp } from '../src/server.js';

test('RSS & Atom XML parser extracts valid entries and skips empty placeholders', () => {
  const sampleAtom = `
    <feed>
      <entry>
        <title><![CDATA[請AI助理代勞訂票 專家提醒資安風險]]></title>
        <link rel="alternate" href="https://news.pts.org.tw/article/999" />
        <author><name><![CDATA[郭怜妤、邱福財]]></name></author>
        <summary><![CDATA[專家提醒使用者應謹慎開放權限。]]></summary>
        <updated>2026-12-13T10:00:00+08:00</updated>
      </entry>
      <entry>
        <title><![CDATA[]]></title>
        <link rel="alternate" href="" />
      </entry>
    </feed>
  `;
  const items = parseFeedXml(sampleAtom);
  assert.equal(items.length, 1);
  assert.equal(items[0].author, '郭怜妤、邱福財');
  assert.equal(items[0].link, 'https://news.pts.org.tw/article/999');
});

test('Noise filter blocks low-public-value clickbait/gossip/dashcam/TikTok and passes substantive journalism', () => {
  const dashcam = evaluateNoiseFilter('行車記錄器曝光！三寶逼車嗆警當街球棒隊尋仇', '監視器畫面拍下雙方互毆');
  assert.equal(dashcam.isNoise, true);
  assert.match(dashcam.reasonCategory, /行車記錄器/);

  const gossip = evaluateNoiseFilter('女星離婚小三曝光！比基尼爆乳辣照流出', '狗仔直擊');
  assert.equal(gossip.isNoise, true);
  assert.match(gossip.reasonCategory, /藝人八卦/);

  const tiktok = evaluateNoiseFilter('抖音科目三短影音挑戰爆紅 網紅互撕開戰', '流量密碼');
  assert.equal(tiktok.isNoise, true);
  assert.match(tiktok.reasonCategory, /抖音/);

  const socialRepost = evaluateNoiseFilter('全網氣炸！Threads熱議夜市烤魷魚價格 網看傻', '網友紛紛在爆料公社留言');
  assert.equal(socialRepost.isNoise, true);
  assert.match(socialRepost.reasonCategory, /抄襲社群/);

  const substantive = evaluateNoiseFilter(
    '立法院完成財劃法公聽會 財政部與地方就分配公式交換意見',
    '根據財政部公開試算報告，學者分析中央與地方事權移轉仍待協商。'
  );
  assert.equal(substantive.isNoise, false);
});

test('Journalist extractor cleanly parses CNA/PTS/TheReporter names and flags anonymous desks', () => {
  const cna = extractJournalist('', '碳費試算報告公布', '（中央社記者蘇思云台北13日電）環境部今日公布試算結果。', '中央社');
  assert.equal(cna.isAnonymous, false);
  assert.equal(cna.name, '蘇思云');

  const pts = extractJournalist('郭怜妤、邱福財', 'AI資安風險', '公視報導', '公視新聞');
  assert.equal(pts.isAnonymous, false);
  assert.equal(pts.name, '郭怜妤');

  const reporter = extractJournalist('', '蔡旻螢／走進風景之後', '深度評論', '報導者');
  assert.equal(reporter.isAnonymous, false);
  assert.equal(reporter.name, '蔡旻螢');

  const anon1 = extractJournalist('TechNews 編輯台', '晶片市場動態', '綜合外電報導', '科技新報');
  assert.equal(anon1.isAnonymous, true);

  const anon2 = extractJournalist('生活中心', '今日天氣', '綜合報導', 'ETtoday 新聞雲');
  assert.equal(anon2.isAnonymous, true);
});

test('Category classifier routes education, sports, culture, and local warm stories accurately', () => {
  assert.equal(classifyCategory('108課綱施行六週年：偏鄉高中師資調查', '教育部統計'), 'education');
  assert.equal(classifyCategory('台灣羽球男雙世界巡迴賽四強戰術數據分析', 'BWF 技術統計'), 'sports');
  assert.equal(classifyCategory('台灣獨立樂團赴東京音樂節巡演觀察', '電影與音樂文化'), 'culture');
  assert.equal(classifyCategory('屏東行動圖書車 15 年：退休司機守護偏鄉閱讀', '地方職人與志工'), 'local');
  // Fire/disaster must NOT go into local warm stories
  assert.equal(classifyCategory('新北中和鐵皮屋大火尋獲遺體', '消防人員現場搜救', [], 'local'), 'env');
});

test('De-clickbaiter strips sensational prefixes/emotion words and tags techniques', () => {
  const res = desensationalizeTitle('快訊／全網氣炸！綠委痛批掏空國庫、藍委反嗆戰翻');
  assert.equal(res.wasClickbait, true);
  assert.ok(res.clickbaitTags.length >= 2);
  assert.ok(!res.calmTitle.startsWith('快訊／'));
  assert.ok(!res.calmTitle.includes('氣炸'));
});

test('End-to-end Express REST API works with SQLite persistence, clustering, follows, and corrections', async () => {
  const db = getDb(':memory:');
  const now = new Date().toISOString();

  // Seed two cross-outlet articles on the same event
  const a1 = analyzeArticle({
    title: '立法院財委會完成財劃法公聽會 朝野討論統籌分配公式',
    summary: '（中央社記者王揚宇台北13日電）立法院財政委員會今日召開財劃法修正草案公聽會，財政部與各縣市代表交換意見。',
    url: 'https://example.org/cna-1',
    publishedAt: now,
    source: { id: 'cna-politics', outlet: '中央社', spectrum: 'public', spectrumLabel: '公共通訊社', defaultCategory: 'politics', isFeatureSource: false, credibilityPrior: 90 }
  });
  const a2 = analyzeArticle({
    title: '快訊／財劃法公聽會戰翻！朝野討論統籌分配公式與財政部試算',
    summary: '〔記者林思妤／台北報導〕立法院財政委員會召開財劃法公聽會，雙方針對統籌分配公式激烈攻防。',
    url: 'https://example.org/ltn-1',
    publishedAt: now,
    source: { id: 'ltn-politics', outlet: '自由時報', spectrum: 'green_leaning', spectrumLabel: '偏綠主流媒體', defaultCategory: 'politics', isFeatureSource: false, credibilityPrior: 78 }
  });

  const ins = db.prepare(`
    INSERT INTO articles (
      id, source_id, outlet, spectrum, spectrum_label, category,
      original_title, calm_title, clickbait_tags, summary, url, published_at, fetched_at,
      journalist_id, journalist_name, is_anonymous,
      public_value_score, verify_score, title_honesty_score, balance_score, depth_score, overall_quality_score,
      source_breakdown, xray_segments, missing_angles, facts, primary_sources,
      is_weekly_feature, weekly_ai_score, weekly_briefing, read_minutes
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  for (const a of [a1, a2]) {
    ins.run(
      a.id, a.sourceId, a.outlet, a.spectrum, a.spectrumLabel, a.category,
      a.originalTitle, a.calmTitle, JSON.stringify(a.clickbaitTags), a.summary, a.url, a.publishedAt, now,
      a.journalist.id, a.journalist.name, a.journalist.isAnonymous ? 1 : 0,
      a.scores.publicValue, a.scores.verify, a.scores.titleHonesty, a.scores.balance, a.scores.depth, a.scores.overall,
      JSON.stringify(a.sourceBreakdown), JSON.stringify(a.xraySegments), a.missingAngles, JSON.stringify(a.facts), JSON.stringify(a.primarySources),
      1, 90, JSON.stringify(a.weeklyBriefing), a.readMinutes
    );
  }

  const clusters = rebuildEventClusters(db);
  const jCount = rebuildJournalistScores(db);
  assert.equal(clusters, 1);
  assert.equal(jCount, 2);

  const app = createApp(db);
  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;

  try {
    const health = await (await fetch(`${base}/api/health`)).json();
    assert.equal(health.status, 'ok');
    assert.equal(health.articlesCount, 2);
    assert.equal(health.journalistsCount, 2);

    const detail = await (await fetch(`${base}/api/articles/${a1.id}`)).json();
    assert.equal(detail.clusterArticles.length, 2);

    // Follow journalist
    const followRes = await (await fetch(`${base}/api/journalists/${a1.journalist.id}/follow`, { method: 'POST' })).json();
    assert.equal(followRes.followed, true);
    assert.ok(followRes.followedJournalists.includes(a1.journalist.id));

    // Bookmark weekly feature
    const bmRes = await (await fetch(`${base}/api/bookmarks/${a1.id}`, { method: 'POST' })).json();
    assert.equal(bmRes.bookmarked, true);

    // Live analyzer endpoint (first call caches, second call hits SQLite cache)
    const analyzePayload = { title: '全網氣炸！Threads熱議烤魷魚太貴', body: '網友在爆料公社痛批盤子' };
    const analyzeRes1 = await (await fetch(`${base}/api/analyze`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(analyzePayload)
    })).json();
    assert.equal(analyzeRes1.result.noise.isNoise, true);
    assert.equal(analyzeRes1.result.cacheHit, false);

    const analyzeRes2 = await (await fetch(`${base}/api/analyze`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(analyzePayload)
    })).json();
    assert.equal(analyzeRes2.result.cacheHit, true);

    // Public correction log submission
    const corrRes = await (await fetch(`${base}/api/corrections`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: '事實勘誤回報', targetTitle: '測試條目', detail: '附上立法院公報原文修正具體數據。' })
    })).json();
    assert.equal(corrRes.correction.type, '事實勘誤回報');
  } finally {
    server.close();
  }
});
