/**
 * 台灣多光譜公開 RSS / Atom 新聞來源清單
 * 原則：僅透過公開 RSS 擷取標題、摘要與導流連結，深度閱讀導回原媒體頁面。
 */
export const NEWS_SOURCES = [
  // === 公廣與公共通訊社 ===
  {
    id: 'pts-all',
    outlet: '公視新聞',
    spectrum: 'public',
    spectrumLabel: '公廣／獨立媒體',
    defaultCategory: 'politics',
    url: 'https://news.pts.org.tw/xml/newsfeed.xml',
    isFeatureSource: false,
    credibilityPrior: 92
  },
  {
    id: 'cna-politics',
    outlet: '中央社',
    spectrum: 'public',
    spectrumLabel: '公共通訊社',
    defaultCategory: 'politics',
    url: 'https://feeds.feedburner.com/rsscna/politics',
    isFeatureSource: false,
    credibilityPrior: 90
  },
  {
    id: 'cna-finance',
    outlet: '中央社',
    spectrum: 'public',
    spectrumLabel: '公共通訊社',
    defaultCategory: 'finance',
    url: 'https://feeds.feedburner.com/rsscna/finance',
    isFeatureSource: false,
    credibilityPrior: 90
  },
  {
    id: 'cna-world',
    outlet: '中央社',
    spectrum: 'public',
    spectrumLabel: '公共通訊社',
    defaultCategory: 'world',
    url: 'https://feeds.feedburner.com/rsscna/intworld',
    isFeatureSource: false,
    credibilityPrior: 90
  },
  {
    id: 'cna-tech',
    outlet: '中央社',
    spectrum: 'public',
    spectrumLabel: '公共通訊社',
    defaultCategory: 'tech',
    url: 'https://feeds.feedburner.com/rsscna/technology',
    isFeatureSource: false,
    credibilityPrior: 90
  },
  {
    id: 'cna-life',
    outlet: '中央社',
    spectrum: 'public',
    spectrumLabel: '公共通訊社',
    defaultCategory: 'env',
    url: 'https://feeds.feedburner.com/rsscna/lifehealth',
    isFeatureSource: false,
    credibilityPrior: 89
  },
  {
    id: 'cna-culture',
    outlet: '中央社',
    spectrum: 'public',
    spectrumLabel: '公共通訊社',
    defaultCategory: 'culture',
    url: 'https://feeds.feedburner.com/rsscna/culture',
    isFeatureSource: false,
    credibilityPrior: 89
  },
  {
    id: 'cna-sport',
    outlet: '中央社',
    spectrum: 'public',
    spectrumLabel: '公共通訊社',
    defaultCategory: 'sports',
    url: 'https://feeds.feedburner.com/rsscna/sport',
    isFeatureSource: false,
    credibilityPrior: 89
  },
  {
    id: 'cna-local',
    outlet: '中央社',
    spectrum: 'public',
    spectrumLabel: '公共通訊社',
    defaultCategory: 'local',
    url: 'https://feeds.feedburner.com/rsscna/local',
    isFeatureSource: false,
    credibilityPrior: 89
  },

  // === 獨立深度專題、科普與藝文音樂動漫媒體 ===
  {
    id: 'twreporter',
    outlet: '報導者',
    spectrum: 'independent',
    spectrumLabel: '獨立深度調查',
    defaultCategory: 'env',
    url: 'https://www.twreporter.org/a/rss2.xml',
    isFeatureSource: true,
    credibilityPrior: 96
  },
  {
    id: 'tnl-all',
    outlet: '關鍵評論網',
    spectrum: 'independent',
    spectrumLabel: '獨立評論／專題',
    defaultCategory: 'education',
    url: 'https://feeds.feedburner.com/TheNewsLens',
    isFeatureSource: true,
    credibilityPrior: 86
  },
  {
    id: 'pansci',
    outlet: 'PanSci 泛科學',
    spectrum: 'independent',
    spectrumLabel: '科學教育媒體',
    defaultCategory: 'tech',
    url: 'https://pansci.asia/feed',
    isFeatureSource: true,
    credibilityPrior: 90
  },
  {
    id: 'technews',
    outlet: '科技新報',
    spectrum: 'independent',
    spectrumLabel: '科技產業媒體',
    defaultCategory: 'tech',
    url: 'https://technews.tw/feed/',
    isFeatureSource: true,
    credibilityPrior: 85
  },
  {
    id: 'blow-music',
    outlet: 'Blow 吹音樂',
    spectrum: 'independent',
    spectrumLabel: '獨立音樂文化',
    defaultCategory: 'culture',
    url: 'https://blow.streetvoice.com/feed/',
    isFeatureSource: true,
    credibilityPrior: 89
  },
  {
    id: 'gnn-anime',
    outlet: '巴哈姆特 GNN',
    spectrum: 'independent',
    spectrumLabel: '動漫遊戲專業媒體',
    defaultCategory: 'culture',
    url: 'https://gnn.gamer.com.tw/rss.xml',
    isFeatureSource: false,
    credibilityPrior: 84
  },

  // === 國際外媒繁中視角 ===
  {
    id: 'dw-zh',
    outlet: '德國之聲 DW',
    spectrum: 'intl',
    spectrumLabel: '國際外媒視角',
    defaultCategory: 'world',
    url: 'https://rss.dw.com/rdf/rss-chi-all',
    isFeatureSource: true,
    credibilityPrior: 90
  },

  // === 跨政治光譜主流與商業媒體（供跨立場照妖鏡與噪音過濾實證） ===
  {
    id: 'money-udn',
    outlet: '經濟日報',
    spectrum: 'blue_leaning',
    spectrumLabel: '主流財經（聯合報系）',
    defaultCategory: 'finance',
    url: 'https://money.udn.com/rssfeed/news/1001/5591?ch=money',
    isFeatureSource: false,
    credibilityPrior: 82
  },
  {
    id: 'ltn-politics',
    outlet: '自由時報',
    spectrum: 'green_leaning',
    spectrumLabel: '偏綠主流媒體',
    defaultCategory: 'politics',
    url: 'https://news.ltn.com.tw/rss/politics.xml',
    isFeatureSource: false,
    credibilityPrior: 76
  },
  {
    id: 'ltn-business',
    outlet: '自由時報',
    spectrum: 'green_leaning',
    spectrumLabel: '偏綠主流媒體',
    defaultCategory: 'finance',
    url: 'https://news.ltn.com.tw/rss/business.xml',
    isFeatureSource: false,
    credibilityPrior: 78
  },
  {
    id: 'ltn-sports',
    outlet: '自由時報',
    spectrum: 'green_leaning',
    spectrumLabel: '偏綠主流媒體',
    defaultCategory: 'sports',
    url: 'https://news.ltn.com.tw/rss/sports.xml',
    isFeatureSource: false,
    credibilityPrior: 77
  },
  {
    id: 'ltn-art',
    outlet: '自由時報',
    spectrum: 'green_leaning',
    spectrumLabel: '偏綠主流媒體',
    defaultCategory: 'culture',
    url: 'https://news.ltn.com.tw/rss/art.xml',
    isFeatureSource: false,
    credibilityPrior: 80
  },
  {
    id: 'ltn-local',
    outlet: '自由時報',
    spectrum: 'green_leaning',
    spectrumLabel: '偏綠主流媒體',
    defaultCategory: 'local',
    url: 'https://news.ltn.com.tw/rss/local.xml',
    isFeatureSource: false,
    credibilityPrior: 77
  },
  {
    id: 'newtalk-all',
    outlet: '新頭殼 Newtalk',
    spectrum: 'green_leaning',
    spectrumLabel: '偏綠網路媒體',
    defaultCategory: 'politics',
    url: 'https://newtalk.tw/rss/all',
    isFeatureSource: false,
    credibilityPrior: 74
  },
  {
    id: 'ettoday-realtime',
    outlet: 'ETtoday 新聞雲',
    spectrum: 'commercial',
    spectrumLabel: '高流量商業媒體',
    defaultCategory: 'env',
    url: 'https://feeds.feedburner.com/ettoday/realtime',
    isFeatureSource: false,
    credibilityPrior: 70
  },

  // === 第二批：補齊跨立場對照面（同樣套用編輯憲章篩選） ===
  {
    id: 'udn-headlines',
    outlet: '聯合新聞網',
    spectrum: 'blue_leaning',
    spectrumLabel: '偏藍主流媒體（聯合報系）',
    defaultCategory: 'politics',
    url: 'https://udn.com/sitemap/gnews_contents/2/1',
    isFeatureSource: false,
    credibilityPrior: 78
  },
  {
    id: 'storm-news',
    outlet: '風傳媒',
    spectrum: 'blue_leaning',
    spectrumLabel: '偏藍評論媒體（風傳媒）',
    defaultCategory: 'politics',
    url: 'https://www.storm.mg/api/getRss/channel_id/2?path=https%3A%2F%2Fwww.storm.mg%2Farticle',
    isFeatureSource: true,
    credibilityPrior: 78
  },
  {
    id: 'tvbs-sitemap',
    outlet: 'TVBS 新聞網',
    spectrum: 'blue_leaning',
    spectrumLabel: '偏藍主流媒體（TVBS）',
    defaultCategory: 'politics',
    url: 'https://news.tvbs.com.tw/sitemap/news-sitemap',
    isFeatureSource: false,
    credibilityPrior: 76
  },
  {
    id: 'ebc-sitemap',
    outlet: '東森新聞',
    spectrum: 'commercial',
    spectrumLabel: '高流量商業媒體（東森）',
    defaultCategory: 'env',
    url: 'https://news.ebc.net.tw/sitemap/realtime.xml',
    isFeatureSource: false,
    credibilityPrior: 70
  },
  {
    id: 'setn-sitemap',
    outlet: '三立新聞網',
    spectrum: 'green_leaning',
    spectrumLabel: '偏綠主流媒體（三立）',
    defaultCategory: 'politics',
    url: 'https://www.setn.com/sitemapGoogleNews.xml',
    isFeatureSource: false,
    credibilityPrior: 72
  },
  {
    // 民視官網有 Cloudflare 防護、Google News 對雲端主機 IP 無回應，改用 Bing 新聞彙整（MSN 轉載）
    id: 'ftv-bing',
    outlet: '民視新聞網',
    spectrum: 'green_leaning',
    spectrumLabel: '偏綠主流媒體（民視）',
    defaultCategory: 'politics',
    url: 'https://www.bing.com/news/search?q=%E6%B0%91%E8%A6%96%E6%96%B0%E8%81%9E%E7%B6%B2&format=rss',
    isFeatureSource: false,
    credibilityPrior: 72,
    bingFilter: '民視'
  },
  {
    // 中時官網同樣有 Cloudflare 防護，改用 Bing 新聞彙整（連結為中時原文）
    id: 'chinatimes-bing',
    outlet: '中時新聞網',
    spectrum: 'blue_leaning',
    spectrumLabel: '偏藍主流媒體（中時）',
    defaultCategory: 'politics',
    url: 'https://www.bing.com/news/search?q=chinatimes.com&format=rss',
    isFeatureSource: false,
    credibilityPrior: 74,
    bingFilterHost: 'www.chinatimes.com'
  },
  // === 宗教媒體（基督教趨勢） ===
  {
    id: 'tcnn',
    outlet: '台灣教會公報',
    spectrum: 'religious',
    spectrumLabel: '宗教媒體',
    defaultCategory: 'culture',
    url: 'https://tcnn.org.tw/feed',
    isFeatureSource: false,
    credibilityPrior: 78
  }
];
