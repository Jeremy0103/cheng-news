import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { getDb } from '../src/db/database.js';
import { parseFeedXml } from '../src/services/rssParser.js';
import {
  evaluateNoiseFilter,
  classifyCategory,
  extractJournalist,
  desensationalizeTitle,
  analyzeArticle
} from '../src/services/newsAnalyzer.js';
import { rebuildEventClusters, rebuildJournalistScores, mapWithConcurrency } from '../src/services/ingestionService.js';
import { createApp } from '../src/server.js';
import { CATEGORY_MAP } from '../src/config/categories.js';
import { validateRewrittenTitle, isPlainTitle, getRewriteUsage } from '../src/services/llmEnhancer.js';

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
  assert.equal(classifyCategory('屏東行動圖書車 15 年：退休司機守護偏鄉閱讀', '地方職人與志工'), 'society');
  // Fire/disaster must NOT go into local warm stories
  assert.equal(classifyCategory('新北中和鐵皮屋大火尋獲遺體', '消防人員現場搜救', [], 'local'), 'society');
});

test('Category classifier regression: 2026-12-14 misplacement audit cases', () => {
  const cases = [
    ['獨／台中平價義大利麵「養機場」一中店1月停業！網友：青春的回憶', 'consumer'],
    ['教召改1年14天挨批評擾民 民進黨團呼籲國防部完善補償機制', 'politics'],
    ['高鐵椅背「長出小蘑菇」！韓國旅客問用途 官方揭密了', 'env'],
    ['台灣賓士「改款新7人座休旅」暖身登台！接單資訊搶先曝光', 'consumer'],
    ['霹靂舞世錦賽巔峰對決 舞林高手施展舞技', 'sports'],
    ['「Mazda 5經典MPV」傳復活回歸！共享CX-5最新油電動力', 'consumer'],
    ['動物咖啡廳商機大 日首度啟動全國調查', 'culture'],
    ['首爾梨泰院都更區 數百流浪貓陷生存危機', 'culture'],
    ['美股啟動每週五天 每天23小時全天交易', 'finance'],
    ['駐奧大使劉玄詠邀維也納銅管樂團訪台 詮釋寶島意象', 'culture'],
    ['新北青山國中小樂團赴新加坡演出 台星民謠交織驚豔全場', 'culture'],
    ['顧立雄籲民眾：屋頂別裝設不合法的衛星系統基準站', 'politics'],
    ['南韓掀多巴胺購物熱潮 下單不用花錢', 'culture'],
    ['中市橋梁養護7連霸獲「金路獎」六都第一 公共工程6案獲金質獎創歷年最佳紀錄', 'society'],
    ['世紀民生奪國防部2.47億元無人機標案', 'politics'],
    ['泰晤士報：英國考慮看齊歐盟，大幅提高中國汽車進口關稅', 'finance'],
    ['中國北斗基準站全台已設47處 顧立雄：國防部密切掌握', 'politics'],
    ['華爾街日報》中國審查部門整治富豪戀等「低俗」微短劇套路', 'culture'],
    ['颱風延期半年 紙風車368藝術工程重返花蓮連演3天', 'culture'],
    ['兩手腕動刀雙膝換關節 91歲嬤硬舉50公斤挑戰自我', 'culture'],
    ['議員質疑台中私校霸凌成案率增 市府：一致標準督導', 'education'],
    ['旗山里長當選人遭圍毆，嫌犯1至5萬交保：司法如何接住熟人社會的恐懼？', 'society'],
    ['住台北教召竟抽中「金馬獎」！他崩潰喊「要怎麼去」 退將曝背後作戰考量', 'politics'],
    ['專訪／雷同沈玉琳！資深製作人急性白血病狂燒200萬 妹捐骨髓幫續命', 'culture'],
    ['台北移民節 移民署「十八骰仔」懷舊童玩寓教於樂', 'society'],
    ['海巡攔截「中國直送」非法禽流感疫苗 4萬毫升可供12.5萬隻家禽施打', 'society'],
    ['塞爾維亞炸藥工廠爆炸 已14死逾千傷、6千人被迫撤離', 'world'],
    ['育秀AI論文決賽 Reddy Ibrachim等3人團隊特優', 'education'],
    ['116年勞教經費提高至9900萬元 張善政：保障勞權', 'politics'],
    ['WMO示警全球70年來最強聖嬰 估持續至明年3月機率近100%', 'env'],
    ['防詐不死背公式 台師大推桌遊見人性弱點破解詐騙', 'education'],
    ['賴總統出席四語共響文化美食音樂祭 持續打造開放包容社會', 'culture'],
    ['基隆辦全國語文競賽 入口設計引討論增氣球標語優化', 'education'],
    ['屏東聖誕節泡泡秀噴到狂流淚 縣府籲民眾避免接觸眼睛', 'society'],
    ['Google發表新圖像模型 可一鍵去背精準修圖', 'tech'],
    ['颱風樺加沙逼近 台灣東部豪雨特報 停班停課資訊一次看', 'env'],
    ['桃園機場航班大亂 旅客苦等4小時', 'env']
  ];
  for (const [title, expected] of cases) {
    assert.equal(classifyCategory(title, '', [], 'env', ''), expected, title);
  }
  const cases2 = [
    ['旗山里長當選人遭圍毆，嫌犯1至5萬交保：司法如何接住熟人社會的恐懼？', 'society'],
    ['英國防災意識抬頭 民間出現儲備物資潮', 'env'],
    ['美聯準會官員卡西卡里：未見AI產業完全泡沫化跡象', 'finance'],
    ['遊戲帶旺 Switch 2 日本銷量飆增 1.7 倍、PS5 翻倍', 'culture'],
    ['《健康，從腳掌開始！》：膝蓋痛、足弓塌陷，元兇竟是「太平坦的路面」？', 'culture'],
    ['葉浩／戰爭從來不是道德真空──戰爭威脅下重讀華瑟的《正義與不正義的戰爭》（上）', 'politics'],
    ['天文台只有9個人？台灣天文研究最難的不是宇宙而是這個！', 'tech'],
    ['澎湖文史專家高啟進老師逝世 澎湖縣政府特頒褒揚狀', 'culture'],
    ['「Taiwan」登世界衛生組織文件 年輕病友協會倡議獲採納', 'env'],
    ['以色列新總理擬赴美會川普 外長宣布與西班牙愛爾蘭修復關係', 'world'],
    ['LTN投票箱》台北車站禁「坐躺臥」新規定 你的看法是？', 'politics'],
    ['神救援！海巡上尉休假買鹹酥雞 路見警匪追逐勇擒嫌犯', 'society'],
    ['歷史建築彰化梨春園修復彩繪竣工 北管傳承再添亮點', 'society']
  ];
  for (const [title, expected] of cases2) {
    assert.equal(classifyCategory(title, '', [], 'env', ''), expected, title);
  }
  assert.equal(classifyCategory('PCB族群遇亂流 雙雄墜落綠海！「這檔」逆勢上漲獨撐大局', '', [], 'env', ''), 'finance');
  assert.equal(classifyCategory('53歲科技業科長疑被裁員 墜22樓身亡', '', [], 'env', ''), 'society');
  assert.equal(evaluateNoiseFilter('子瑜光顧台南早午餐店！店家曬合照公開菜單 她的伴手禮也曝光', '').isNoise, true);
  // Original source section (RSS tags / article:section) outranks keyword scoring
  assert.equal(classifyCategory('某則標題看不出分類的新聞', '', [], 'env', '', '政治'), 'politics');
  assert.equal(classifyCategory('某則標題看不出分類的新聞', '', ['社會', '監察院'], 'env', ''), 'society');
  assert.equal(classifyCategory('某則標題看不出分類的新聞', '', [], 'env', '', '全球'), 'world');
  assert.equal(classifyCategory('某則標題看不出分類的新聞', '', [], 'env', '', '科技创新'), 'tech');
  assert.equal(classifyCategory('日本超商結完帳「又被要求付錢」！旅遊達人曝1關鍵', '', [], 'env', '', '生活'), 'consumer');
  // Strong title signals and incidents still beat the source section
  assert.equal(classifyCategory('霹靂舞世錦賽巔峰對決 舞林高手施展舞技', '', [], 'env', '', '生活'), 'sports');
  assert.equal(classifyCategory('旗山里長當選人遭圍毆，嫌犯1至5萬交保', '', [], 'env', '', '地方'), 'society');
  // Round: source-section edge cases from the local ingestion audit
  assert.equal(classifyCategory('薩爾瓦多出兵海地：武力清剿之外，台灣如何成為美國西半球戰略關鍵拼圖？', '', ['拉美', '邦交國', '區域代理人'], 'env', ''), 'world');
  assert.equal(classifyCategory('萬里長城悄悄下沉！一座瞭望塔降逾5公分 地下採煤釀坍塌危機', '', [], 'env', '', '大陸'), 'world');
  assert.equal(classifyCategory('蘋果明年新品大爆發 iPhone 18領軍 平價機種最遲3月先上陣', '', [], 'env', '', '全球'), 'tech');
  assert.equal(classifyCategory('林昀儒、鄭怡靜惜敗中國對手 WTT香港年終總決賽收下亞軍', '', [], 'env', '', '文教科技'), 'sports');
  assert.equal(classifyCategory('臉書徵才騙馬男來台當車手 「幕後黑手」二審判無罪', '', [], 'env', '', 'Kaohsiung'), 'society');
  assert.equal(classifyCategory('張忠謀示警台灣缺電 盧秀燕指是事實希望政府正視', '', [], 'env', '', 'Taichung'), 'env');
  assert.equal(classifyCategory('藏壽司攜手《超人力霸王》 21款限定扭蛋搶客', '', [], 'env', '', 'business'), 'consumer');
  assert.equal(classifyCategory('高雄國際姊妹校6年增近1倍 歐美紐澳大增40校', '', [], 'env', '', 'Kaohsiung'), 'education');
  assert.equal(classifyCategory('泰晤士報：英國考慮看齊歐盟，大幅提高中國汽車進口關稅', '', [], 'env', ''), 'finance');
  // Round 2026-12-15: live spot-check misplacements
  assert.equal(classifyCategory('進口水果注意：越南榴槤、日本草莓農藥超標，中國桂花驗出蘇丹紅', '', [], 'env', '', '國際'), 'env');
  assert.equal(classifyCategory('蕭美琴：數位韌性為全社會工程，台灣將持續以科技強化防線，馬拉松式長跑不能停', '', [], 'env', ''), 'politics');
  assert.equal(classifyCategory('《社會救助法》公聽會凝聚共識：廢除不合時宜的「虛擬所得」與「家戶合計」規定', '', [], 'env', ''), 'society');
  assert.equal(classifyCategory('清大視障生大二創業登蝦皮銷售冠軍 靠3D列印助盲友「摸」見世界', '', [], 'env', ''), 'education');
  assert.equal(classifyCategory('教育部研議校事會議回歸教評會，教團籲改革調查模式', '', [], 'env', '', '生活'), 'education');
  assert.equal(classifyCategory('新北U18顏承君超前安 新北藍隊擊敗澳洲維多利亞', '', [], 'env', ''), 'sports');
  // Plain-title rule fallback: clickbait devices found live on 2026-12-15
  assert.ok(!desensationalizeTitle('Apple重大宣布：iCloud+升級不漲價「3神級服務」免費送').calmTitle.includes('神級'));
  assert.ok(!desensationalizeTitle('Apple重大宣布：iCloud+升級不漲價「3神級服務」免費送').calmTitle.includes('重大宣布'));
  // Fallback cleanup: sensational verbs and 獨家》 prefixes
  assert.ok(!desensationalizeTitle('台股3萬8回來了！台積電狂飆 指數漲逾1200點').calmTitle.includes('狂飆'));
  assert.ok(!desensationalizeTitle('獨家》台中94億焚化廠BOT涉圖利').calmTitle.startsWith('獨家》'));
  assert.ok(!desensationalizeTitle('3萬年輕人變肥羊！詐團狂撈1534萬').calmTitle.includes('肥羊'));
  assert.ok(!desensationalizeTitle('出租2月房客輕生淪凶宅 房東獲賠188萬大逆轉 二審撤銷關鍵曝光').calmTitle.includes('曝光'));
  assert.ok(!desensationalizeTitle('今年全球14起規模7地震 台灣「有感次數16年最少」很反常').calmTitle.includes('反常'));
  // Gossip stays noise even when the source files it under entertainment
  assert.equal(evaluateNoiseFilter('爆約會「大11歲日男星」！21歲乃木坂46成員急道歉', '').isNoise, true);
  assert.equal(evaluateNoiseFilter('神秘人砸120萬買下Dior外套回贈！網瘋猜老公出手 賈永婕回應了', '').isNoise, true);
  assert.equal(evaluateNoiseFilter('2027轉型年來了！命理師示警「3種人」恐被市場淘汰', '').isNoise, true);
  // Idol dating gossip and promos are noise, not world/culture news
  assert.equal(evaluateNoiseFilter('爆約會「大11歲日男星」！21歲乃木坂46成員急道歉：將暫停工作', '').isNoise, true);
  assert.equal(evaluateNoiseFilter('男友生日當天缺席粉絲活動！人氣女團成員爆熱戀大10歲男星 下場曝光', '').isNoise, true);
  assert.equal(evaluateNoiseFilter('「最正美女老師」被爆腳踏兩條船 莊敬高職：楊師教學認真', '').isNoise, true);
  // Promotions now route to the consumer category instead of noise
  assert.equal(evaluateNoiseFilter('連鎖咖啡買1送1！星冰樂免費多一杯 熱飲下殺5折', '').isNoise, false);
  assert.equal(classifyCategory('連鎖咖啡買1送1！星冰樂免費多一杯 熱飲下殺5折', '', [], 'env', ''), 'consumer');
  assert.equal(classifyCategory('房市交易量縮 預售屋推案量創三年新低', '', [], 'env', ''), 'consumer');
  assert.equal(classifyCategory('學者看央行17日升息半碼機率高 房市管制維持審慎基調', '', [], 'env', ''), 'finance');
  assert.equal(evaluateNoiseFilter('本周運勢大公開 星座財運爆棚', '').isNoise, true);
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
    // Stability observability (2026-12-16 Render exit 134): memory + uptime exposed
    assert.ok(health.memory.rssMB > 0);
    assert.ok(health.memory.heapUsedMB > 0);
    assert.ok(health.uptimeSec >= 0);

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

test('RSS parser extracts article images from media tags and content HTML', () => {
  const xml = `
    <rss><channel>
      <item>
        <title>測試新聞標題</title>
        <link>https://example.com/news/1</link>
        <description>摘要文字</description>
        <media:content url="https://example.com/img/hero.jpg" medium="image" width="1200" />
      </item>
      <item>
        <title>第二則新聞</title>
        <link>https://example.com/news/2</link>
        <description><![CDATA[<p>內文</p><img src="https://example.com/img/inline.png" />]]></description>
      </item>
      <item>
        <title>第三則新聞</title>
        <link>https://example.com/news/3</link>
        <description>無圖摘要</description>
        <media:content url="https://example.com/logo.png" medium="image" />
      </item>
    </channel></rss>
  `;
  const items = parseFeedXml(xml);
  assert.equal(items.length, 3);
  assert.equal(items[0].imageUrl, 'https://example.com/img/hero.jpg');
  assert.equal(items[1].imageUrl, 'https://example.com/img/inline.png');
  assert.equal(items[2].imageUrl, '');
});

test('Category classifier fixes common misplacements', () => {
  assert.equal(classifyCategory('彰化月影燈季登場 火舞團演出', '燈季活動吸引遊客', [], 'sports', 'cna-all'), 'culture');
  assert.equal(classifyCategory('四語共響美食音樂祭兩廳院登場 促進東南亞文化交流', '美食音樂祭活動', [], 'politics', 'pts-all'), 'culture');
  assert.equal(classifyCategory('葉浩／戰爭從來不是道德真空──戰爭威脅下重讀華瑟的《正義與不正義的戰爭》', '政治共同體的自決責任', [], 'env', 'twreporter'), 'politics');
});

test('Plain-title rewriting: validation and rule fallback', () => {
  // LLM rewrite validation: banned words, invented numbers, punctuation hooks
  assert.equal(validateRewrittenTitle('台中一中商圈平價義大利麵店「養機場」宣布1月停業', '獨／台中平價義大利麵「養機場」一中店1月停業！網友：青春的回憶', '台中一中商圈平價義大利麵店宣布停業'), true);
  assert.equal(validateRewrittenTitle('震驚！台中義大利麵店停業', '台中義大利麵店停業', ''), false);
  assert.equal(validateRewrittenTitle('台股大漲999點創新高', '台股早盤漲逾800點', '台股早盤漲逾800點'), false);
  assert.equal(validateRewrittenTitle('台股早盤上漲逾800點', '台股早盤漲逾800點', ''), true);
  assert.equal(validateRewrittenTitle('這件事背後原因曝光', '某事件引發討論', ''), false);
  assert.equal(validateRewrittenTitle('高雄46歲男子卸貨時遭夾擊身亡', '快訊／高雄驚悚車禍！46歲男路邊卸貨遭夾殺...「臟器外露」慘死', '高雄一名46歲男子卸貨時遭夾擊身亡'), true);
  assert.equal(validateRewrittenTitle('教召改為每年14天引發批評，民進黨團籲國防部完善補償機制', '教召改1年14天挨批評擾民 民進黨團呼籲國防部完善補償機制', ''), true);

  // Rule fallback always cleans clickbait devices, even without detected tags
  const cleaned = desensationalizeTitle('快訊／高雄驚悚車禍！46歲男路邊卸貨遭夾殺...「臟器外露」慘死[影]', '');
  assert.ok(!cleaned.calmTitle.includes('！') && !cleaned.calmTitle.includes('[影]') && !cleaned.calmTitle.includes('快訊'));
  const plain = desensationalizeTitle('世界盃5人制棒球賽台灣擊敗古巴 奪隊史首冠', '');
  assert.equal(plain.calmTitle, '世界盔5人制棒球賽台灣擊敗古巴 奪隊史首冠'.replace('盔', '盃'));
  const q = desensationalizeTitle('台股真的沒救了嗎？', '');
  assert.ok(!/[？?]$/.test(q.calmTitle));
});

test('Live audit 2026-12-15: residual misplacements stay fixed', () => {
  assert.equal(classifyCategory('剴剴案惡保母姐妹再涉虐2童：男嬰遭綁手腳、1歲童臀部潰爛 檢聲請傳喚醫師', '', [], 'env', ''), 'society');
  assert.equal(classifyCategory('美越簽貿易協議：河內同意取消多數進口關稅，砸數十億美元加購農產品與波音客機', '', [], 'env', ''), 'finance');
  assert.equal(classifyCategory('不只知名主播：某電視集團爆大裁員「數百人丟工作」 教授揭：有些單位直接團滅', '', [], 'env', ''), 'finance');
  assert.equal(classifyCategory('UBA女一級預賽：文化大學李恩芯單場命中13記三分球，刷新賽史紀錄', '', [], 'env', ''), 'sports');
  assert.equal(classifyCategory('蘋果衝刺服務營收 iCloud+訂閱在台納入影音與遊戲', '', [], 'env', ''), 'consumer');
  assert.equal(classifyCategory('前主播林宸佑涉共諜案，法院更裁70萬元交保並增電子監控', '', [], 'env', ''), 'society');
  assert.equal(classifyCategory('2028藍營誰出戰：許淑華點名「她」機率較高 應及早整合', '', [], 'env', ''), 'politics');
  assert.equal(classifyCategory('台灣尚未制定難民法，內政部審查後未核准在台緬甸人庇護申請', '', [], 'env', ''), 'politics');
  assert.equal(classifyCategory('國家運動科學中心大樓規劃完成，預計119年啟用', '', [], 'env', ''), 'sports');
  assert.equal(classifyCategory('彰化縣首座住宿型長照大樓啟用，提供150床照護服務', '', [], 'env', ''), 'env');
  assert.equal(classifyCategory('澳洲超市伍爾沃斯遭網路攻擊，導致部分生鮮供應中斷', '', [], 'env', ''), 'tech');
  assert.equal(classifyCategory('蕭副總統：數位韌性是沒有終點的馬拉松 台灣用科技築防線', '', [], 'env', ''), 'politics');
  assert.equal(classifyCategory('進口水果注意！越南榴槤、日本草莓農藥超標 中國桂花驗出蘇丹紅', '', [], 'env', ''), 'env');
  const fb = desensationalizeTitle('股匯雙殺：台幣重貶1.24角 專家曝大逃殺3主因', '');
  assert.ok(!/雙殺|大逃殺|專家曝/.test(fb.calmTitle));
});

test('Interest topics route to their categories (2026-12-15)', () => {
  assert.equal(classifyCategory('交通部推動人本交通改善計畫，兩年內完成百處行穿線退縮', '', [], 'env', ''), 'env');
  assert.equal(classifyCategory('民間團體呼籲交通零死亡願景入法，行人地獄問題待解', '', [], 'env', ''), 'env');
  assert.equal(classifyCategory('教育部檢討雙語政策，偏鄉雙語師資缺口擴大', '', [], 'env', ''), 'education');
  assert.equal(classifyCategory('全球基督教人口成長趨緩，亞洲教會宣教模式轉型', '', [], 'env', ''), 'culture');
  assert.equal(classifyCategory('酒駕肇事撞死騎士，檢方聲押駕駛', '', [], 'env', ''), 'society');
  assert.equal(classifyCategory('社區營造獲獎，青年返鄉推動地方創生', '', [], 'env', ''), 'society');
  assert.equal(classifyCategory('立法院三讀通過宗教團體法修正案', '', [], 'env', ''), 'politics');
});

test('Live spot-check 2026-12-15 evening: exhibition, crash, university research', () => {
  assert.equal(classifyCategory('「埃及之王：法老」吸75萬人次 奇美延長展期', '', [], 'env', ''), 'culture');
  assert.equal(classifyCategory('統聯客運國道追撞大貨車13傷 車頭遭壓扁、駕駛一度受困', '', [], 'env', ''), 'society');
  assert.equal(classifyCategory('AI監測蜂巢生態 捷克理工大學揭開蜜蜂鮮為人知習性', '', [], 'env', ''), 'tech');
});

test('Journalist extraction rejects non-person desk entities', () => {
  const book = extractJournalist('精選書摘', '某本書摘錄', '摘要內容', '關鍵評論網');
  assert.equal(book.isAnonymous, true);
  const reader = extractJournalist('讀者投書', '投書標題', '摘要內容', '關鍵評論網');
  assert.equal(reader.isAnonymous, true);
  const real = extractJournalist('郭怜妤', '標題', '摘要內容', '公視新聞');
  assert.equal(real.isAnonymous, false);
  assert.equal(real.name, '郭怜妤');
});

test('Summary residue from RSS templates is stripped', () => {
  const analyzed = analyzeArticle({
    title: '某樂團發表新作',
    summary: '樂團宣布新專輯。The post 某樂團發表新作 appeared first on Blow 吹音樂. 閱讀全文 …',
    url: 'https://example.com/a',
    source: { id: 'blow-music', outlet: 'Blow 吹音樂', spectrum: 'independent', spectrumLabel: '獨立音樂文化', defaultCategory: 'culture', isFeatureSource: true, credibilityPrior: 80 }
  });
  assert.ok(!analyzed.summary.includes('appeared first on'));
  assert.ok(!analyzed.summary.includes('閱讀全文'));
});

test('Weekly scores spread instead of clustering at one value', () => {
  const strong = analyzeArticle({
    title: '深度調查：偏鄉醫療人力缺口十年追蹤',
    summary: '記者實地走訪 12 個偏鄉衛生所，訪談 30 位醫師與居民。衛福部統計顯示偏鄉每萬人醫師數僅都會區三分之一。學者指出制度誘因不足，地方政府表示將擴大公費醫師名額。研究團隊追蹤十年數據，發現缺口逐年擴大。',
    url: 'https://example.com/strong',
    author: '王小明',
    source: { id: 'twreporter', outlet: '報導者', spectrum: 'independent', spectrumLabel: '獨立深度調查', defaultCategory: 'env', isFeatureSource: true, credibilityPrior: 88 }
  });
  const weak = analyzeArticle({
    title: '某品牌新品上市',
    summary: '品牌宣布推出新產品，歡迎消費者選購。',
    url: 'https://example.com/weak',
    source: { id: 'manual', outlet: '測試來源', spectrum: 'unknown', spectrumLabel: '待檢視來源', defaultCategory: 'culture', isFeatureSource: false, credibilityPrior: 70 }
  });
  assert.ok(strong.weeklyAiScore > weak.weeklyAiScore + 5, `strong=${strong.weeklyAiScore} weak=${weak.weeklyAiScore}`);
});

test('Feed supports time sort and article OG page renders meta', async () => {
  const db = getDb(':memory:');
  const insert = db.prepare(`
    INSERT INTO articles (id, source_id, outlet, spectrum, spectrum_label, category, original_title, calm_title, summary, url, published_at, fetched_at, image_url)
    VALUES (?, 'test', '測試媒體', 'public', '公共媒體', 'politics', ?, ?, '摘要內容測試', ?, ?, ?, ?)
  `);
  insert.run('art_old', '舊新聞標題', '舊新聞標題', 'https://example.com/old', '2026-12-13T00:00:00.000Z', '2026-12-13T01:00:00.000Z', '');
  insert.run('art_new', '新新聞標題', '新新聞標題', 'https://example.com/new', '2026-12-14T00:00:00.000Z', '2026-12-14T01:00:00.000Z', 'https://example.com/new.jpg');

  const app = createApp(db);
  const server = app.listen(0);
  const port = server.address().port;
  try {
    const feedRes = await fetch(`http://127.0.0.1:${port}/api/feed?sort=time&limit=2`);
    const feed = await feedRes.json();
    assert.equal(feed.items[0].id, 'art_new');
    assert.equal(feed.items[0].imageUrl, 'https://example.com/new.jpg');

    const ogRes = await fetch(`http://127.0.0.1:${port}/a/art_new`);
    const ogHtml = await ogRes.text();
    assert.ok(ogHtml.includes('og:title'));
    assert.ok(ogHtml.includes('新新聞標題'));
    assert.ok(ogHtml.includes('https://example.com/new.jpg'));

    const sitemapRes = await fetch(`http://127.0.0.1:${port}/sitemap.xml`);
    const sitemap = await sitemapRes.text();
    assert.ok(sitemap.includes('/a/art_new'));
  } finally {
    server.close();
  }
});

test('Clustering merges same-event variants via entity grams (union-find)', async () => {
  const { getDb } = await import('../src/db/database.js');
  const { rebuildEventClusters } = await import('../src/services/ingestionService.js');
  const db = getDb(':memory:');
  const ins = db.prepare(`INSERT INTO articles (id, source_id, outlet, spectrum, spectrum_label, category, original_title, calm_title, summary, url, published_at, fetched_at, overall_quality_score) VALUES (?, 't', ?, 'public', '公共', 'sports', ?, ?, '摘要', ?, '2026-12-14T00:00:00Z', '2026-12-14T00:00:00Z', 85)`);
  ins.run('a1', '中央社', '高志綱讚日本隊意志力堅韌 盼台日交流賽用表現壓迫到極限', '高志綱讚日本隊意志力堅韌 盼台日交流賽用表現壓迫到極限', 'https://example.com/a1');
  ins.run('a2', '公視新聞', '台日交流賽是否納入旅外大聯盟球員 高志綱：詢問協調中', '台日交流賽是否納入旅外大聯盟球員 高志綱：詢問協調中', 'https://example.com/a2');
  ins.run('a3', '自由時報', '林昀儒鄭怡靜攜手奪亞軍', '林昀儒鄭怡靜攜手奪亞軍', 'https://example.com/a3');
  ins.run('a4', '中央社', '林昀儒鄭怡靜不敵中國組合 WTT香港總決賽混雙亞軍作收', '林昀儒鄭怡靜不敵中國組合 WTT香港總決賽混雙亞軍作收', 'https://example.com/a4');
  ins.run('a5', '中央社', '台股收盤上漲200點', '台股收盤上漲200點', 'https://example.com/a5');
  const n = rebuildEventClusters(db);
  assert.ok(n >= 2, `expected >=2 clusters, got ${n}`);
  const rows = db.prepare('SELECT id, cluster_id FROM articles').all();
  const byId = Object.fromEntries(rows.map(r => [r.id, r.cluster_id]));
  assert.ok(byId.a1 && byId.a1 === byId.a2, '台日交流賽 variants should share a cluster');
  assert.ok(byId.a3 && byId.a3 === byId.a4, 'WTT pair should share a cluster');
  assert.equal(byId.a5, null, 'unrelated article stays unclustered');
});

test('Meta demo example restores an intercepted sensational headline', async () => {
  const { getDb } = await import('../src/db/database.js');
  const { createApp } = await import('../src/server.js');
  const db = getDb(':memory:');
  db.prepare(`INSERT INTO filtered_noise (id, source_id, outlet, original_title, url, reason_category, reason_detail, detected_keywords, filtered_at) VALUES ('n1', 't', '測試媒體', '快訊！夜市烤魷魚200元網友炸鍋 全網怒轟國旅沒救了', 'https://example.com/n1', 'clickbait', 'test', '[]', '2026-12-14T00:00:00Z')`).run();
  const app = createApp(db);
  const server = app.listen(0);
  try {
    const port = server.address().port;
    const meta = await (await fetch(`http://127.0.0.1:${port}/api/meta`)).json();
    assert.ok(meta.demoExample, 'demoExample should exist');
    assert.ok(meta.demoExample.tags.length > 0);
    assert.notEqual(meta.demoExample.calmTitle, meta.demoExample.originalTitle);
    assert.ok(!meta.demoExample.calmTitle.includes('炸鍋'));
  } finally {
    server.close();
  }
});

test('News sitemap parser extracts titles, dates and images', async () => {
  const { parseFeedXml } = await import('../src/services/rssParser.js');
  const xml = `<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:news="http://www.google.com/schemas/sitemap-news/0.9" xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">
  <url><loc>https://example.com/a1</loc><news:news><news:publication_date>2026-12-14T01:00:00+08:00</news:publication_date><news:title>台中捷運綠線延伸核定</news:title></news:news><image:image><image:loc>https://example.com/a1.jpg</image:loc></image:image></url>
  <url><loc>https://example.com/a2</loc><news:news><news:publication_date>2026-12-14T02:00:00+08:00</news:publication_date><news:title>台股收盤上漲</news:title></news:news></url>
  </urlset>`;
  const items = parseFeedXml(xml);
  assert.equal(items.length, 2);
  assert.equal(items[0].title, '台股收盤上漲'); // sorted newest first
  assert.equal(items[1].imageUrl, 'https://example.com/a1.jpg');
});

test('Google News titles have outlet suffix stripped and LIVE streams are noise', async () => {
  const { parseFeedXml } = await import('../src/services/rssParser.js');
  const { evaluateNoiseFilter } = await import('../src/services/newsAnalyzer.js');
  const xml = `<rss><channel><item><title>北市電動機車補助將截止 最高領4.9萬 - TVBS新聞</title><link>https://news.google.com/rss/articles/ABC</link><description>&lt;a href="x"&gt;北市電動機車補助將截止&lt;/a&gt;</description><pubDate>Sun, 14 Dec 2026 01:00:00 GMT</pubDate></item></channel></rss>`;
  const items = parseFeedXml(xml, { googleNews: true });
  assert.equal(items[0].title, '北市電動機車補助將截止 最高領4.9萬');
  assert.equal(items[0].summary, '');
  assert.ok(evaluateNoiseFilter('【LIVE】冬至前降溫訊號明顯', '', {}).isNoise);
});

test('Batch2 APIs: servicebar, morning digest, event follows, push subscribe', async () => {
  const { createApp } = await import('../src/server.js');
  const { getDb } = await import('../src/db/database.js');
  const db = getDb(':memory:');
  const now = new Date().toISOString();
  db.prepare(`INSERT INTO event_clusters (id, canonical_title, category, outlet_count, spectrum_count, updated_at) VALUES ('clu_t1', '台中捷運藍線動工', 'env', 3, 2, ?)`).run(now);
  const ins = db.prepare(`INSERT INTO articles (id, source_id, outlet, spectrum, spectrum_label, category, original_title, calm_title, summary, url, journalist_id, journalist_name, is_anonymous, published_at, fetched_at, cluster_id, is_weekly_feature) VALUES (?, 'cna-local', '中央社', 'public', '公共通訊社', 'env', ?, ?, ?, ?, '', '測試記者', 0, ?, ?, 'clu_t1', 0)`);
  ins.run('art_t1', '台中捷運藍線動工 交通局發布公告', '台中捷運藍線動工 交通局發布公告', '台中捷運藍線今日動工，交通局發布施工管制公告。', 'https://example.com/1', now, now);
  ins.run('art_t2', '國1竹北段追撞塞車', '國1竹北段追撞塞車', '國道一號竹北段追撞事故造成回堵，警方進行交通管制。', 'https://example.com/2', now, now);

  const app = createApp(db);
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const sb = await (await fetch(`${base}/api/servicebar?lat=24.137&lon=120.686`)).json();
    assert.ok(sb.weather && typeof sb.weather.place === 'string' && sb.weather.place.length > 0);
    assert.equal(sb.weather.source, 'gps');
    assert.ok(sb.groups.traffic.some(i => i.id === 'art_t2'));
    assert.ok(sb.groups.notice.some(i => i.id === 'art_t1'));

    const mo = await (await fetch(`${base}/api/morning`)).json();
    assert.ok(mo.top.length >= 1);
    assert.ok(mo.shareText.includes('澄訊'));

    // Client-owned follows: resolve cluster members, then ask for status.
    const clusterInfo = await (await fetch(`${base}/api/events/cluster/clu_t1`)).json();
    assert.ok(clusterInfo.memberIds.length >= 2);
    const myFollow = { key: 'clu_t1', clusterId: 'clu_t1', title: clusterInfo.title, knownArticleIds: clusterInfo.memberIds, followedAt: Date.now() };
    const status0 = await (await fetch(`${base}/api/events/status`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ follows: [myFollow] }) })).json();
    assert.equal(status0.totalUnseen, 0);
    ins.run('art_t3', '捷運藍線施工進度更新', '捷運藍線施工進度更新', '捷運藍線施工進度更新，預計提前完工。', 'https://example.com/3', now, now);
    const status1 = await (await fetch(`${base}/api/events/status`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ follows: [myFollow] }) })).json();
    assert.equal(status1.totalUnseen, 1);
    assert.equal(status1.follows[0].newArticles[0].id, 'art_t3');
    myFollow.knownArticleIds = status1.follows[0].memberIds;
    const status2 = await (await fetch(`${base}/api/events/status`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ follows: [myFollow] }) })).json();
    assert.equal(status2.totalUnseen, 0);

    const sub = await (await fetch(`${base}/api/push/subscribe`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ subscription: { endpoint: 'https://example.com/push/1', keys: { p256dh: 'x', auth: 'y' } }, follows: [myFollow] }) })).json();
    assert.equal(sub.ok, true);
  } finally {
    server.close();
  }
});

test('Society category: incidents and local stories share 地方與社會', () => {
  assert.equal(classifyCategory('台中大遠百偷拍狼！22歲日籍男聲押', '', [], 'local', 'ltn-life'), 'society');
  assert.equal(classifyCategory('高雄醫美診所休診引消費者恐慌 衛生局介入查察', '', [], 'local', 'cna-life'), 'society');
  assert.equal(classifyCategory('她拒檢遭噴辣椒水、電擊倒地！執法影片惹議', '', [], 'local', 'ebc-realtime'), 'society');
  assert.equal(classifyCategory('新竹縣表揚典範志工 服務時數高達7萬小時', '', [], 'local', 'ltn-life'), 'society');
  assert.equal(CATEGORY_MAP.society.label, '地方與社會');
  assert.equal(CATEGORY_MAP.env.label, '交通與環境');
  assert.equal(CATEGORY_MAP.education.label, '教育與雙語');
  assert.equal(CATEGORY_MAP.culture.label, '藝文與信仰');
  assert.equal(CATEGORY_MAP.local, undefined);
});

test('Interest topics: chip search shows all matches and honours terms beyond the eighth', async () => {
  // The chip handler must temporarily lift the named-journalist filter;
  // otherwise a topic tap shows only the filtered subset.
  const appJs = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  const handler = appJs.slice(appJs.indexOf("unbound('[data-topic-q]')"));
  assert.ok(handler.includes('state.topicMode = true'));
  assert.ok(handler.includes('state.onlyTopJournalists = false'));
  assert.ok(handler.includes('state.onlyFollowed = false'));

  const db = getDb(':memory:');
  const now = new Date().toISOString();
  const ins = db.prepare(`INSERT INTO articles (id, source_id, outlet, spectrum, spectrum_label, category, original_title, calm_title, summary, url, journalist_id, journalist_name, is_anonymous, published_at, fetched_at, is_weekly_feature) VALUES (?, 'test-src', '測試媒體', 'public', '公共', ?, ?, ?, ?, ?, '', '', 1, ?, ?, 0)`);
  ins.run('topic_1', 'env', '市府推動行人優先 路口改善工程完工', '市府推動行人優先，路口改善工程完工', '市府完成路口改善工程。', 'https://example.com/t1', now, now);
  ins.run('topic_2', 'education', '大學全英語課程擴大 雙語教學邁入新階段', '大學全英語課程擴大，雙語教學邁入新階段', '大學擴大全英語課程。', 'https://example.com/t2', now, now);

  const app = createApp(db);
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const trafficQ = encodeURIComponent('人本交通|行人安全|行人地獄|行穿線|人行道|通學步道|庇護島|行人優先|人行空間|路口改善');
    const traffic = await (await fetch(`${base}/api/feed?category=home&q=${trafficQ}&onlyTopJournalists=0&limit=36`)).json();
    assert.ok(traffic.items.some(i => i.id === 'topic_1'), 'ninth/tenth chip terms must match');

    const bilingualQ = encodeURIComponent('雙語政策|雙語教育|雙語|EMI|英語授課|全英語|英語教育|沉浸式英語|雙語教學');
    const bilingual = await (await fetch(`${base}/api/feed?category=home&q=${bilingualQ}&onlyTopJournalists=0&limit=36`)).json();
    assert.ok(bilingual.items.some(i => i.id === 'topic_2'), 'bilingual chip terms must match anonymous reports when the filter is lifted');
  } finally {
    server.close();
  }
});

test('mapWithConcurrency caps parallel jobs and preserves order (Render 512MB stability)', async () => {
  let active = 0;
  let maxActive = 0;
  const items = Array.from({ length: 20 }, (_, i) => i);
  const results = await mapWithConcurrency(items, 4, async (n) => {
    active++;
    maxActive = Math.max(maxActive, active);
    await new Promise(r => setTimeout(r, 5));
    active--;
    return n * 2;
  });
  assert.deepEqual(results, items.map(n => n * 2));
  assert.ok(maxActive <= 4, `max concurrency ${maxActive} must stay within the cap`);
  assert.deepEqual(await mapWithConcurrency([], 4, async n => n), []);
});

test('Byline and title-rewrite validation regressions (2026-12-17)', () => {
  // Page-level author (e.g. SETN JSON-LD byline 李鴻典) counts as named
  const setn = extractJournalist('李鴻典', '移工懷孕產子可獲補助', '家務移工集結訴求調薪。', '三立新聞網');
  assert.equal(setn.isAnonymous, false);
  assert.equal(setn.name, '李鴻典');
  // 記者會 is a press conference, not a name
  const pressConf = extractJournalist('', '市府記者會公布新制', '記者會後市長受訪表示將推動。', '自由時報');
  assert.equal(pressConf.isAnonymous, true);

  // Validator must not reject traditional glyphs that merely resemble simplified ones
  assert.ok(validateRewrittenTitle('台中后里5公里路段完成改善', '后里5公里路改善了', '市府完成改善。'));
  assert.ok(validateRewrittenTitle('魏姓男子涉嫌詐騙遭逮', '魏男詐騙被逮', '警方逮捕魏姓男子。'));
  // 萬 scaling and Chinese numerals are equivalent numbers
  assert.ok(validateRewrittenTitle('留鄉津貼每月17000元', '留鄉津貼月領1.7萬元', '每月發放。'));
  assert.ok(validateRewrittenTitle('3大巨頭加入協議', '三大巨頭加入協議', '協議擴大。'));
  // Invented numbers still rejected
  assert.ok(!validateRewrittenTitle('留鄉津貼每月20000元', '留鄉津貼月領1.7萬元', '每月發放。'));
});

test('Plain titles skip LLM rewrite; usage counter is exposed', () => {
  assert.equal(isPlainTitle('中央社：文化部預算案公視解凍2.8億元', '文化部預算審查。', []), true);
  assert.equal(isPlainTitle('台股3萬8回來了！台積電狂飆', '台股上漲。', []), false);
  assert.equal(isPlainTitle('朝鲜一周多来三次发射导弹 意欲何为？', '北韓試射飛彈。', []), false);
  assert.equal(isPlainTitle('平實標題但有操弄標籤', '摘要。', ['聳動前綴']), false);
  const usage = getRewriteUsage();
  assert.equal(typeof usage.callsToday, 'number');
  assert.equal(usage.dailyCap, 400);
});

test('Gossip filter exempts major public-value stories (Jensen Huang case)', () => {
  // CNA: congressional testimony + national security context -> passes
  const cna = evaluateNoiseFilter(
    '紐時：黃仁勳認與更多外籍人士有性關係 包括台灣女性',
    '輝達執行長黃仁勳在國會閉門聽證會承認曾與外籍人士發生婚外情，議員檢視其證詞是否矛盾，並追問行為是否可能遭到勒索或受外國情報機構操控，牽涉晶片出口管制與安全許可。',
    { id: 'cna' }
  );
  assert.equal(cna.isNoise, false);
  // Gossip-framed headline, same major story -> passes (title will be plain-rewritten)
  const ebc = evaluateNoiseFilter(
    '神秘台灣女到底是誰？黃仁勳婚外情名單再增 至少偷吃5女',
    '黃仁勳在眾議院情報委員會機密聽證承認與外籍女子發生性關係，國會持續關注證詞與國安風險，輝達晶片流向中國調查亦受檢視。',
    { id: 'ebc' }
  );
  assert.equal(ebc.isNoise, false);
  // Public official under investigation -> passes
  const official = evaluateNoiseFilter(
    '立委外遇風波擴大 檢方分案調查',
    '檢方接獲檢舉分案調查，立法院紀律委員會將開會討論。',
    { id: 'ltn' }
  );
  assert.equal(official.isNoise, false);
  // Pure entertainment gossip -> still filtered
  const gossip = evaluateNoiseFilter(
    '女星離婚撕破臉 小三曝光怒控前夫偷吃',
    '兩人婚變傳聞延燒，狗仔直擊男方與小三約會，女星發文怒控。',
    { id: 'setn' }
  );
  assert.equal(gossip.isNoise, true);
  // CEO affair with no institutional consequence -> still filtered
  const ceoGossip = evaluateNoiseFilter(
    '知名執行長偷吃嫩模 婚外情曝光',
    '狗仔拍到兩人深夜約會，婚姻狀況引發熱議。',
    { id: 'ettoday' }
  );
  assert.equal(ceoGossip.isNoise, true);
});

test('Classification boundary fixes 2026-12-18', () => {
  const c = (t, s = '') => classifyCategory(t, s, [], 'env', 'setn', '');
  assert.equal(c('劉思慕分享成名歷程，曾歷經裁員與負債後轉型演員', '演員專訪'), 'culture');
  assert.equal(c('台積電宣布裁員計畫 影響千名員工', '公司宣布裁員'), 'finance');
  assert.equal(c('韓亞航空結束獨立營運，韓佳人發文回顧擔任代言人時期', '韓亞航空結束營運'), 'world');
  assert.equal(c('長榮航空增班東京航線', '航空增班'), 'finance');
  assert.equal(c('賓士猛撞台74匝道分隔島！台中25歲男脾臟破裂 車頭撞爛送醫搶救', '撞分隔島送醫'), 'society');
  assert.equal(c('116年度勞保紓困貸款開放申請', '勞保紓困貸款'), 'finance');
  assert.equal(c('民眾分享將可樂果與橘子搭配食用之飲食方式', '搭配食用'), 'consumer');
  assert.equal(c('台中海線發放物調券', '發放物調券'), 'consumer');
  assert.equal(c('淡北道路施工、關渡匝道分時封閉', '道路施工匝道封閉'), 'env');
  assert.equal(c('武陵櫻花季明年2/13登場', '櫻花季交管'), 'consumer');
});
