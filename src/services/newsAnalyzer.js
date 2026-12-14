import crypto from 'node:crypto';
import { BEAT_WEIGHTS } from '../config/categories.js';

/**
 * 澄訊 CHENG NEWS — 台灣新聞媒體識讀語意分析引擎
 * 負責：
 * 1. 低公共價值噪音過濾（行車記錄器、八卦、抖音快文化、抄社群無查證、社底尋仇、業配）
 * 2. 11 大分類智慧歸類（含教育、體育、藝文流行、地方與人文、社會）
 * 3. 具名記者識別 vs. 匿名流量中心（生活中心／網搜小組／綜合報導）分離
 * 4. 釣魚標題偵測與 NHK 式平實標題還原
 * 5. 五維度專業工法評分、X 光標註與每週優質專題評選
 */

const NOISE_RULES = [
  {
    category: '行車記錄器、監視器畫面與社底街頭尋仇',
    keywords: [
      '行車記錄器', '行車紀錄器', '三寶', '監視器畫面', '監視器曝光', '監視器拍下',
      '球棒隊', '尋仇', '砸店', '街頭鬥毆', '當街砍', '持刀砍', '討債', '逼車',
      '攔車嗆', '屁孩', '改管', '酒駕自撞', '自撞電線桿', '互毆畫面', '大打出手',
      '宮廟陣頭衝突', '黑衣人砸', '惡煞', '囂張嗆警'
    ],
    threshold: 1
  },
  {
    category: '藝人八卦、離婚小三、露身材與腥羶色',
    keywords: [
      '離婚', '婚變', '小三', '偷吃', '外遇', '劈腿', '出軌', '認愛', '緋聞',
      '爆乳', '露奶', '深溝', '辣照', '比基尼', '走光', '性感寫真', '火辣身材',
      '啦啦隊女神', '啦啦隊性感', '啦啦隊辣跳', '女星崩壞', '男星偷吃', '豪門婚',
      '床照', '約砲', '包養', '私密照', '素顏曝光', '機場穿搭', '激吻', '姐弟戀',
      '舊愛', '前夫開撕', '前妻怒控', '狗仔直擊', '被拍到進出',
      '自嘲沒戲拍', '沒戲拍', '我演她媽', '空運保時捷', '保時捷戰車', '飆富士賽道',
      '曬恩愛', '放閃', '同框放閃', '豪宅曝光', '名車曝光', '身價曝光', '片酬曝光'
    ],
    threshold: 1
  },
  {
    category: '抖音／短影音快文化與網紅互撕',
    keywords: [
      '抖音', 'TikTok', '抖陰', '科目三', '短影音挑戰', '網紅互撕', '網紅開戰',
      '網紅翻車', '網紅公審', '直播主互嗆', 'YouTuber開撕', '炎上道歉',
      '流量密碼', '實況主吵架', '帶貨翻車', '網美公審'
    ],
    threshold: 1
  },
  {
    category: '抄襲社群貼文無實地查證（Threads / PTT / Dcard / 爆料公社）',
    keywords: [
      '爆料公社', '靠北', 'Threads熱議', '脆友熱議', '脆友驚呼', 'PTT熱議',
      'Dcard熱議', '批踢踢熱議', '全網氣炸', '全網暴動', '全網看傻', '網看傻',
      '網驚呼', '網怒轟', '網推爆', '網友全笑翻', '老司機秒懂', '內行人曝',
      '鄉民推爆', '日網驚呆', '韓網炸鍋', '陸網崩潰', '網酸爆', '他貼出這張照'
    ],
    threshold: 1,
    requiresNoPrimarySignal: true
  },
  {
    category: '未揭露商稿業配與促銷焦慮行銷',
    keywords: [
      '買一送一', '限時下殺', '限時優惠', '必買清單', '手刀搶', '折扣碼', '推薦碼',
      '開箱實測超好用', '補教名師警告', '不看後悔', '這樣吃瘦十公斤', '星座運勢',
      '生肖運勢', '本周運勢', '財運爆棚', '貴人運', '命理師警告', '塔羅占卜',
      '大樂透開獎', '威力彩頭獎', '今彩539'
    ],
    threshold: 1
  },
  {
    category: '純政治口水與無政策實質的臉書互嗆',
    keywords: [
      '來亂一下', '臉書開嗆', '臉書互嗆', '側翼狂酸', '網軍出征', '點名開砲',
      '怒嗆廢物', '狠酸對方', '反嗆無恥', '口水戰開打', '小商人點名', '隔空開火'
    ],
    threshold: 1,
    requiresNoPolicySignal: true
  }
];

const PRIMARY_INVESTIGATION_SIGNALS = [
  '記者實地', '實地走訪', '公報', '統計', '白皮書', '審計部', '立法院', '行政院',
  '財政部', '教育部', '衛福部', '經濟部', '交通部', '環境部', '水利署', '金管會',
  '國防部', '外交部', '中央銀行', '主計總處', '司法院', '最高法院', '判決書',
  '研究團隊', '期刊', '教授指出', '學者分析', '數據顯示', '調查報告', '公聽會',
  '記者會', '專訪', '現場採訪', '受訪表示', '受訪指出', '田野調查', '年度報告'
];

const POLICY_SUBSTANCE_SIGNALS = [
  '條例', '修法', '法案', '預算', '政策', '公聽會', '委員會', '三讀', '補助',
  '稅制', '關稅', '外交', '國防', '憲法法庭', '公報', '民調數據', '施政報告'
];

const EMOTION_CLICKBAIT_WORDS = [
  '驚呆', '嚇傻', '氣炸', '怒轟', '狂酸', '痛批', '反嗆', '戰翻', '暴動', '崩潰',
  '慘了', '完蛋了', '沒救了', '哭了', '淚崩', '洋蔥慎入', '打趴', '打臉', '神逆轉',
  '太不科學', '血汗真相', '大暴走', '出大招', '大洗牌', '開火', '吵翻天', '超扯',
  '傻眼', '震驚', '轟動', '嚇壞', '驚爆', '踢爆', '重磅', '核彈級', '史上最慘',
  '網嗨翻', '網看傻', '全場僵掉', '盤子', '掏空', '轟', '嗆', '遭爆', '釣出',
  '翻舊帳', '槓上', '怒', '狂', '炸鍋', '酸爆'
];

const VAGUE_SOURCE_WORDS = [
  '據了解', '知情人士', '有網友', '不少網友', '全網', '網傳', '傳出', '疑似',
  '這件事', '這東西', '這產業', '這幾座', '這招', '曝光', '某陣營', '未取得', '外傳'
];

const SOCIAL_REPOST_WORDS = [
  'Threads', 'PTT', 'Dcard', '爆料公社', '臉書社團', 'IG限時動態', '留言',
  '網友紛紛', '貼文曝光', '脆友', '鄉民', '酸民', '網美'
];

const ANONYMOUS_DESK_PATTERNS = [
  /綜合|中心|小組|編輯|本報訊|即時新聞|網路|社群|特派員?$|編譯|整理|專題組|新聞部|記者群|外電/i,
  /書摘|投書|讀者|產研|研究院|研究所|雜誌|週刊|月刊|編輯部|主筆室|資料來源|採訪中心|編譯中心|即時中心|生活中心|社會中心|政治中心|財經中心|國際中心|運動中心|娛樂中心/i,
  /(報社|通訊社|電視台|新聞網|雜誌社|出版社|基金會|協會|學會)$/,
  /^(TechNews|PanSci|吹編輯|公視|中央社|自由時報|經濟日報|新頭殼|ETtoday|關鍵評論網|巴哈姆特|德國之聲|報導者)/i
];

export function cleanSummaryText(text = '') {
  return String(text || '')
    .replace(/The post .*? appeared first on [^.。]*\.?/gi, ' ')
    .replace(/閱讀全文\s*[.…]*/g, ' ')
    .replace(/Continue reading[.…]*/gi, ' ')
    .replace(/《詳全文\.\.\.》|繼續閱讀|點我觀看完整報導/g, ' ')
    .replace(/\.{4,}/g, '…')
    .replace(/…{2,}/g, '…')
    .replace(/[ \t\u3000]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n')
    .trim();
}

/**
 * 1. 判斷是否屬於應過濾的低公共價值噪音
 */
export function evaluateNoiseFilter(title = '', summary = '', source = {}) {
  // Live-stream placeholders are not articles
  if (/【LIVE】|24小時直播|直播中｜|LIVE直播/i.test(title)) {
    return {
      isNoise: true,
      reasonCategory: '直播串流（非新聞報導）',
      reasonDetail: '標題為直播串流入口，非具查證內容的新聞報導，依編輯憲章排除。',
      detectedKeywords: ['LIVE']
    };
  }
  const combined = `${title} ${summary}`;
  const hasPrimary = PRIMARY_INVESTIGATION_SIGNALS.some(s => combined.includes(s));
  const hasPolicy = POLICY_SUBSTANCE_SIGNALS.some(s => combined.includes(s));

  // Protect flagship investigative/public feature outlets unless blatant entertainment/horoscope
  const isProtectedPublic = ['twreporter', 'pts-all', 'pansci'].includes(source.id);

  for (const rule of NOISE_RULES) {
    const matched = rule.keywords.filter(kw => combined.toLowerCase().includes(kw.toLowerCase()));
    if (matched.length >= rule.threshold) {
      if (isProtectedPublic && rule.category.includes('社群')) continue;
      if (rule.requiresNoPrimarySignal && hasPrimary) continue;
      if (rule.requiresNoPolicySignal && hasPolicy) continue;
      return {
        isNoise: true,
        reasonCategory: rule.category,
        reasonDetail: `偵測到「${matched.slice(0, 3).join('、')}」等低公共價值或未求證特徵，依編輯憲章自動排除於冷靜首頁。`,
        detectedKeywords: matched.slice(0, 5)
      };
    }
  }

  // Secondary check: pure social-media compilation with zero investigative signals
  const socialHits = SOCIAL_REPOST_WORDS.filter(w => combined.includes(w));
  if (socialHits.length >= 2 && !hasPrimary && !isProtectedPublic) {
    return {
      isNoise: true,
      reasonCategory: '抄襲社群貼文無實地查證（Threads / PTT / Dcard / 爆料公社）',
      reasonDetail: `內容高度仰賴社群轉述（${socialHits.join('、')}），未見一手採訪或官方查證來源。`,
      detectedKeywords: socialHits
    };
  }

  return { isNoise: false, reasonCategory: null, reasonDetail: '', detectedKeywords: [] };
}

/**
 * 2. 11 大分類智慧歸類（特別強化教育、體育、藝文流行、地方與人文、社會）
 */
export function classifyCategory(title = '', summary = '', categories = [], defaultCategory = 'env', sourceId = '') {
  const text = `${title} ${summary} ${categories.join(' ')}`;

  // Specialized source fast-paths
  if (sourceId === 'blow-music' || sourceId === 'gnn-anime') return 'culture';
  if (sourceId === 'cna-sport' || sourceId === 'ltn-sports') return 'sports';
  if (sourceId === 'cna-politics' || sourceId === 'ltn-politics') return 'politics';
  if (sourceId === 'cna-finance' || sourceId === 'ltn-business' || sourceId === 'money-udn') return 'finance';
  if (sourceId === 'cna-world') return 'world';
  if (sourceId === 'cna-tech' || sourceId === 'technews') return 'tech';

  // Accidents, crime, disputes and public-safety incidents belong to 「社會」,
  // never to 「地方與人文」.
  const isIncidentOrDisaster = /大火|火警|火災|死亡|遺體|墜樓|車禍|撞死|自撞|翻覆|竊盜|偷竊|偷拍|詐欺|詐騙|吸金|通緝|起訴|收押|羈押|聲押|檢調|搜索|喝花酒|槍擊|毒品|拒檢|電擊|辣椒水|糾紛|休診|倒閉|捲款|人間蒸發|尋仇|鬥毆|砍傷|刺傷|命案|刑案|竊案|破獲|逮捕|落網|判刑|緩刑|易科罰金|酒駕|肇逃|失火|爆炸案|氣爆|溺斃|墜谷|失聯|搜救|傷亡|送醫不治|OHCA/.test(text);

  const rules = [
    {
      id: 'society',
      words: ['警方', '警局', '警察', '派出所', '檢方', '地檢署', '法院', '判決', '起訴', '羈押', '聲押', '收押', '通緝', '逮捕', '落網', '破獲', '竊盜', '偷拍', '詐騙', '吸金', '車禍', '自撞', '翻覆', '酒駕', '肇逃', '火警', '火災', '命案', '糾紛', '消費糾紛', '休診', '倒閉', '捲款', '拒檢', '電擊', '鬥毆', '尋仇', '傷亡', '搜救', '消防局', '救護車', '送醫', '毒品', '槍擊', '遺體', '墜樓', '提告', '訴訟', '求償', '賠償', '終止收養', '監護權']
    },
    {
      id: 'education',
      words: ['108課綱', '課綱', '教改', '大學', '高中', '國中', '國小', '偏鄉小校', '學生', '師資', '教育部', '校園', '學習', '學測', '會考', '技職', '特教', '幼兒園', '老師', '教授', '心理輔導', '閱讀習慣']
    },
    {
      id: 'sports',
      words: ['羽球', '棒球', '中職', 'MLB', 'NBA', '網球', '桌球', 'WTT', '奧運', '亞運', '世足', '經典賽', '世界盃', '投手', '全壘打', '職籃', 'PLG', 'TPBL', '運動科學', '奪金', '金牌', '四強', '決賽', '球團', '教練團', 'BWF', '球后', '封后']
    },
    {
      id: 'local',
      words: ['行動圖書車', '職人', '匠師', '傳統工藝', '社區營造', '偏鄉', '志工', '義診', '修鞋', '暖心', '無償', '捐贈', '公益', '長輩共餐', '地方創生', '老街', '農民', '漁村', '小鎮', '國寶', '傳藝', '手作', '守護', '善舉', '部落', '原鄉', '拜師', '傳承', '老店', '書屋', '奉獻', '回饋故鄉']
    },
    {
      id: 'culture',
      words: ['電影', '影集', '影評', '金馬', '金曲', '金鐘', '獨立樂團', '演唱會', '音樂節', '音樂祭', '美食祭', '燈季', '燈會', '火舞', '兩廳院', '藝術節', '影展', '書展', '劇團', '舞團', '合唱團', '文化交流', '動物園', '水族館', '植物園', '免費入園', '動畫', '動漫', '漫畫', '遊戲', 'DLC', '展覽', '美術館', '博物館', '文學', '小說', '劇場', '舞台劇', '紀錄片', '導演', '攝影', 'VR', '沉浸式', '聲優', '新番', '設計展', '策展', '交響樂團', '鋼琴大師', '巡演']
    },
    {
      id: 'tech',
      words: ['AI', '人工智慧', '半導體', '台積電', '晶片', '算力', '量子', '資安', '駭客', '大模型', 'LLM', '機器人', '太空', '衛星', '生技', '臨床', '新藥', '醫療科技', '科學家', '研究發現', '論文', '開源']
    },
    {
      id: 'finance',
      words: ['央行', '利率', '通膨', 'GDP', '出口', '關稅', '台股', '股市', '房市', '房價', '碳費', '製造業', '供應鏈', '中小企業', '營收', '財報', '金管會', '銀行', '匯率', '新台幣', '景氣', '投資', '產發署', '航空公司', '免稅品', '商場開幕', '百貨']
    },
    {
      id: 'world',
      words: ['美國', '日本', '韓國', '歐盟', '歐洲', '德國', '英國', '法國', '烏克蘭', '俄國', '中東', '以色列', '印太', '東協', '聯合國', '川普', '白宮', '東京', '首爾', '北京', '外交', '駐外', '南非', '巴拿馬', '停火', '和平協議', '軍演', '台海', '塞爾維亞', '波蘭', '捷克', '匈牙利', '希臘', '土耳其', '埃及', '印度', '泰國', '越南', '菲律賓', '印尼', '馬來西亞', '新加坡', '澳洲', '紐西蘭', '加拿大', '墨西哥', '巴西', '阿根廷', '伊朗', '伊拉克', '巴基斯坦', '緬甸', '柬埔寨', '蒙古', '北韓', '香港', '加薩', '黎巴嫩', '敘利亞', '西班牙', '義大利', '荷蘭', '瑞士', '奧地利', '芬蘭', '瑞典', '挪威', '丹麥', '國際', '海外', '全球']
    },
    {
      id: 'politics',
      words: ['立法院', '行政院', '總統', '立委', '修法', '法案', '三讀', '公聽會', '預算', '財劃法', '內閣', '市長', '縣長', '議會', '補選', '政黨', '民進黨', '國民黨', '民眾黨', '審計部', '監察院', '憲法', '兩岸', '雙城論壇', '台辦', '國台辦', '陸委會', '海基會']
    },
    {
      id: 'env',
      words: ['水庫', '缺水', '氣象', '颱風', '地震', '氣候', '碳排', '再生能源', '台電', '電網', '光電', '核電', '交通', '公車', '高鐵', '台鐵', '捷運', 'TPASS', '食安', '農藥', '長照', '健保', '勞保', '工時', '住宅', '社宅', '空污', '公共安全', '消防', '防災', '污染', '廢棄物', '清污', '整治', '河川', '溪流', '廢水', '垃圾', '回收', '掩埋', '焚化', '濕地', '保育', '物種', '棲地', '水質', '土壤', '環境部', '東北季風', '寒流', '低溫', '高溫', '豪雨', '乾旱']
    }
  ];

  let bestCat = (defaultCategory === 'local' && isIncidentOrDisaster) ? 'society' : defaultCategory;
  let bestScore = 0;

  for (const r of rules) {
    if (r.id === 'local' && isIncidentOrDisaster) continue;
    let score = 0;
    for (const w of r.words) {
      if (title.includes(w)) score += 3;
      else if (text.includes(w)) score += 1;
    }
    if (score > bestScore) {
      bestScore = score;
      bestCat = r.id;
    }
  }

  // Require at least score >= 2 to override source's curated default category
  const chosen = bestScore >= 2 ? bestCat : bestCat;
  if (chosen === 'local' && isIncidentOrDisaster) return 'society';
  if (isIncidentOrDisaster && chosen !== 'politics') {
    // Strong incident signals in the title go to 社會 even if another rule scored higher,
    // unless the story is clearly a policy/politics piece.
    const titleIncident = /偷拍|吸金|詐騙|車禍|自撞|翻覆|命案|火警|槍擊|拒檢|電擊|聲押|羈押|通緝|竊盜|酒駕|肇逃|鬥毆|休診|捲款/.test(title);
    if (titleIncident) return 'society';
  }

  // High-precision title overrides for common misplacements
  const strongSportsInTitle = /羽球|棒球|中職|MLB|NBA|網球|桌球|奧運|亞運|世界盃|經典賽|全壘打|職籃|TPBL|PLG|奪金|金牌|封后|球后|賽事|聯賽|季後賽/.test(title);
  if (!strongSportsInTitle && /燈季|燈會|火舞|音樂祭|美食祭|藝術節|影展|書展|兩廳院|文化交流|劇團|舞團|合唱團/.test(title)) {
    return 'culture';
  }
  if (/戰爭/.test(title) && /道德|正義|政治|自決|倫理|哲學|思想/.test(title)) {
    return 'politics';
  }
  if (/戰爭|停火|和平協議/.test(title) && /烏克蘭|俄|以色列|加薩|台海|軍演|北約|歐盟|美國|日本/.test(title)) {
    return 'world';
  }
  if (chosen === 'sports' && !strongSportsInTitle && !/賽|球|選手|教練|聯盟|錦標/.test(title)) {
    return 'culture';
  }

  return chosen;
}

const CNA_DATELINE_PLACES = '台北|新北|桃園|台中|台南|高雄|基隆|新竹|嘉義|屏東|花蓮|台東|宜蘭|彰化|南投|雲林|苗栗|澎湖|金門|馬祖|東京|首爾|華盛頓|華府|紐約|洛杉磯|舊金山|倫敦|巴黎|柏林|北京|上海|香港|澳門|新加坡|曼谷|雪梨|墨爾本|約翰尼斯堡|日內瓦|布魯塞爾|馬尼拉|河內|吉隆坡|雅加達|新德里|坎培拉|渥太華|多倫多|溫哥華|羅馬|馬德里|法蘭克福|芝加哥|西雅圖|休士頓|聖保羅|墨西哥城|開羅|耶路撒冷|綜合';

/**
 * 3. 從台灣常見新聞格式中擷取具名記者，並分離匿名流量單位
 */
export function extractJournalist(rawAuthor = '', title = '', summary = '', outlet = '') {
  const candidates = [];

  // Pattern A: CNA (中央社記者李依璇約翰尼斯堡13日專電) / (中央社記者蘇思云台北13日電)
  const cnaRe = new RegExp(`[（(]中央社記者([\\u4e00-\\u9fa5]{2,4}?)(?:[、,]([\\u4e00-\\u9fa5]{2,4}?))?(?=${CNA_DATELINE_PLACES}|\\d+日|外電|專電|電)`);
  const cnaMatch = summary.match(cnaRe);
  if (cnaMatch) {
    candidates.push(cnaMatch[1]);
  } else {
    // Fallback for uncommon overseas city names: take first 3 chars after 中央社記者 if followed by another 2+ chars + 日
    const cnaFallback = summary.match(/[（(]中央社記者([\u4e00-\u9fa5]{2,3})[\u4e00-\u9fa5]{2,6}\d+日/);
    if (cnaFallback) candidates.push(cnaFallback[1]);
  }

  // Pattern B: LTN / UDN / General 〔記者XXX／台北報導〕 or 記者XXX／...報導
  const generalMatch = summary.match(/[〔\[（(]?記者([\u4e00-\u9fa5]{2,4})(?:[、,]([\u4e00-\u9fa5]{2,4}))?[／/\s]/);
  if (generalMatch) candidates.push(generalMatch[1]);

  // Pattern C: The Reporter title prefix "蔡旻螢／走進風景之後"
  const reporterTitleMatch = title.match(/^([\u4e00-\u9fa5]{2,4})[／/]/);
  if (reporterTitleMatch && outlet === '報導者') {
    candidates.push(reporterTitleMatch[1]);
  }

  // Pattern D: Atom <author><name> or <dc:creator> (e.g., PTS "郭怜妤、邱福財")
  if (rawAuthor) {
    const first = rawAuthor
      .replace(/^記者/, '')
      .split(/[、,，/／|&]/)[0]
      .trim();
    if (first) candidates.push(first);
  }

  for (const name of candidates) {
    const clean = name.replace(/記者|特派員|編譯|報導|攝影|文／/g, '').trim();
    if (!clean || clean.length < 2 || clean.length > 5) continue;
    if (ANONYMOUS_DESK_PATTERNS.some(re => re.test(clean))) continue;
    // Must look like a real CJK personal name (2-4 chars) or proper Latin name
    if (/^[\u4e00-\u9fa5]{2,4}$/.test(clean)) {
      const id = 'j_' + crypto.createHash('md5').update(`${outlet}:${clean}`).digest('hex').slice(0, 10);
      return { id, name: clean, isAnonymous: false };
    }
  }

  return { id: null, name: `${outlet}新聞中心（未具名）`, isAnonymous: true };
}

/**
 * 4. 釣魚標題偵測與 NHK 式平實標題改寫
 */
export function desensationalizeTitle(originalTitle = '', summary = '') {
  const tags = [];
  let calm = originalTitle.trim();

  // Remove sensational prefixes
  const prefixRe = /^(快訊|獨家|突發|震撼|重磅|直擊|曝光|注意|驚|太扯|傻眼|洋蔥慎入|完蛋了)[！!／/：:\s]+/g;
  if (prefixRe.test(calm)) {
    tags.push('聳動前綴（快訊／驚／獨家）');
    calm = calm.replace(prefixRe, '').trim();
  }

  // Detect emotion words in title
  const emoInTitle = EMOTION_CLICKBAIT_WORDS.filter(w => originalTitle.includes(w));
  if (emoInTitle.length > 0) {
    tags.push(`情緒煽動詞（${emoInTitle.slice(0, 3).join('／')}）`);
  }

  // Detect clickbait question mark disclaimer
  if (/[？?]$/.test(originalTitle) || /[？?]\s/.test(originalTitle)) {
    if (emoInTitle.length > 0 || /真的|恐|沒救|完蛋|崩潰|嗎[？?]/.test(originalTitle)) {
      tags.push('問號免責釣魚法');
    }
  }

  // Detect omitted subject / curiosity gap
  if (/這件事|這東西|這招|這產業|這幾座|他竟|她竟|背後原因|真相曝光/.test(originalTitle)) {
    tags.push('釣魚懸念／省略主詞');
  }

  // Detect fake consensus
  if (/全網|網看傻|網氣炸|網怒|網推爆|網驚|網酸|網友問|網友熱議|網友炸鍋|外媒驚呆|日網|韓網/.test(originalTitle)) {
    tags.push('以少數網友充當民意');
  }

  // Exclamation-driven sensationalism (when other techniques are present)
  if (/[！!]/.test(originalTitle) && tags.length > 0) {
    tags.push('驚嘆號煽動');
  }

  // Calm replacement rules for sensational phrasing
  if (tags.length > 0) {
    calm = calm
      .replace(/[！!]+/g, '：')
      .replace(/全網(氣炸|暴動|看傻|崩潰|怒喊|怒轟|炸鍋|慌了|瘋傳)/g, '引發社群討論')
      .replace(/(炸鍋|暴動)/g, '熱議')
      .replace(/網(怒喊|怒轟|看傻|驚呼|嗨翻|酸爆|笑翻|酸)[：: ]*/g, '部分網友討論')
      .replace(/網友問/g, '部分網友提問')
      .replace(/釣出/g, '引出')
      .replace(/PO(?=[\u4e00-\u9fa5])/g, '分享')
      .replace(/(痛批|怒嗆|狂酸|狠酸|反嗆|開砲|轟|嗆)/g, '批評')
      .replace(/(戰翻|吵翻天|大暴走|引爆口水戰)/g, '出現分歧討論')
      .replace(/(嚇傻|驚呆|嚇壞|震驚|看傻)/g, '引發關注')
      .replace(/(慘了|完蛋了|沒救了|崩潰)/g, '面臨挑戰')
      .replace(/(哭了|淚崩|逼哭[千萬百十]*人)/g, '引發共鳴')
      .replace(/(打趴|橫空出世|神逆轉|出大招|大洗牌)/g, '出現明顯進展')
      .replace(/：+/g, '：')
      .replace(/：$/g, '')
      .trim();

    // Question-mark disclaimer: turn the hedged question into a plain statement
    if (tags.includes('問號免責釣魚法')) {
      calm = calm.replace(/嗎[？?]$/, '').replace(/[？?]$/, '').trim();
    }

    // If title had heavy curiosity gap ("這東西"/"這件事") and summary has concrete first sentence, blend fact
    if (/這東西|這件事|這招/.test(calm) && summary.length > 20) {
      const firstSentence = summary.split(/[。！？\n]/)[0].replace(/^[（(][^）)]+[）)]/, '').trim();
      if (firstSentence.length >= 12 && firstSentence.length <= 58) {
        calm = firstSentence;
      }
    }
  }

  return {
    calmTitle: calm || originalTitle,
    clickbaitTags: tags,
    wasClickbait: tags.length > 0
  };
}

/**
 * 5. 生成文章 X 光標註片段與一手公開資料參考連結
 */
function buildXraySegments(text = '') {
  const clean = text.slice(0, 320);
  if (!clean) return [];

  // Build token list by scanning sentences/clauses
  const clauses = clean.split(/([，。；！？\n])/).filter(Boolean);
  const segments = [];

  for (let i = 0; i < clauses.length; i += 2) {
    const clause = clauses[i] + (clauses[i + 1] || '');
    const hasEmotion = EMOTION_CLICKBAIT_WORDS.some(w => clause.includes(w));
    const hasVague = VAGUE_SOURCE_WORDS.some(w => clause.includes(w)) || SOCIAL_REPOST_WORDS.some(w => clause.includes(w));
    const hasFact = /\d+%|\d+[億萬千百]|\d+月\d+日|\d+年/.test(clause) || PRIMARY_INVESTIGATION_SIGNALS.some(w => clause.includes(w));

    let type = 'plain';
    if (hasEmotion) type = 'emotion';
    else if (hasVague) type = 'vague';
    else if (hasFact) type = 'fact';

    segments.push({ text: clause, type });
  }
  return segments;
}

function inferPrimarySources(category, text, outlet, originalUrl) {
  const sources = [];
  if (text.includes('立法院') || text.includes('法案') || text.includes('三讀') || text.includes('預算')) {
    sources.push({ title: '立法院議事暨公報資訊網（法案與公聽會原件）', type: '官方議事錄', url: 'https://lis.ly.gov.tw/' });
  }
  if (text.includes('財政部') || text.includes('稅') || text.includes('GDP') || text.includes('出口') || text.includes('主計')) {
    sources.push({ title: '行政院主計總處／財政部統計資料庫', type: '政府公開數據', url: 'https://www.stat.gov.tw/' });
  }
  if (text.includes('水庫') || text.includes('缺水') || text.includes('氣象') || text.includes('颱風') || text.includes('地震')) {
    sources.push({ title: '中央氣象署／經濟部水利署即時公開資料', type: '官方觀測資料', url: 'https://www.cwa.gov.tw/' });
  }
  if (text.includes('教育部') || text.includes('課綱') || text.includes('大學') || text.includes('學校')) {
    sources.push({ title: '教育部全球資訊網政策公告與統計處', type: '官方教育統計', url: 'https://www.edu.tw/' });
  }
  if (text.includes('碳費') || text.includes('環境部') || text.includes('再生能源') || text.includes('台電')) {
    sources.push({ title: '環境部公開資訊／台電電力供需公開資料', type: '官方能源數據', url: 'https://www.moenv.gov.tw/' });
  }
  if (text.includes('衛福部') || text.includes('健保') || text.includes('醫院') || text.includes('食安')) {
    sources.push({ title: '衛生福利部公開統計與食藥署公告', type: '官方衛福資料', url: 'https://www.mohw.gov.tw/' });
  }
  if (category === 'sports') {
    sources.push({ title: '官方聯盟／國際總會公開賽事技術統計頁', type: '賽事官方統計', url: originalUrl || '#' });
  }
  if (originalUrl) {
    sources.push({ title: `原媒體報導頁面（${outlet}）— 支持原創採訪`, type: '原創媒體導流', url: originalUrl });
  }
  return sources.slice(0, 3);
}

/**
 * 6. 完整單篇文章分析（用於 RSS 管線與「新聞卸妝室」即時分析）
 */
export function analyzeArticle({
  title,
  summary = '',
  url = '',
  publishedAt = new Date().toISOString(),
  author = '',
  categories = [],
  imageUrl = '',
  source = {
    id: 'manual',
    outlet: '手動貼上來源',
    spectrum: 'unknown',
    spectrumLabel: '待檢視來源',
    defaultCategory: 'env',
    isFeatureSource: false,
    credibilityPrior: 75
  }
}) {
  const cleanSummary = cleanSummaryText(summary || title);
  const combined = `${title} ${cleanSummary}`;

  // Step 1: Noise check
  const noise = evaluateNoiseFilter(title, cleanSummary, source);

  // Step 2: Category classification
  const category = classifyCategory(title, cleanSummary, categories, source.defaultCategory, source.id);

  // Step 3: Journalist extraction
  const journalist = extractJournalist(author, title, cleanSummary, source.outlet);

  // Step 4: De-clickbait title
  const { calmTitle, clickbaitTags, wasClickbait } = desensationalizeTitle(title, cleanSummary);

  // Step 5: Compute Source Breakdown & 5-Dimension Professional Scores
  const primaryHits = PRIMARY_INVESTIGATION_SIGNALS.filter(w => combined.includes(w)).length;
  const emotionHits = EMOTION_CLICKBAIT_WORDS.filter(w => combined.includes(w)).length;
  const vagueHits = VAGUE_SOURCE_WORDS.filter(w => combined.includes(w)).length;
  const socialHits = SOCIAL_REPOST_WORDS.filter(w => combined.includes(w)).length;
  const hasNumbers = (combined.match(/\d+(?:\.\d+)?[%億萬千百個名家歲元]/g) || []).length;
  const hasMultiView = /不過|然而|另一方面|同時|學者|專家|指出.*也|反對.*支持|雙方/.test(combined);

  const prior = source.credibilityPrior || 76;

  // Scores clamped 35..98
  const clamp = (v, min = 35, max = 98) => Math.max(min, Math.min(max, Math.round(v)));

  const verifyScore = clamp(
    (prior - 8)
    + primaryHits * 5
    + Math.min(10, hasNumbers * 3)
    + (journalist.isAnonymous ? -12 : 6)
    - socialHits * 10
    - vagueHits * 4
  );

  const titleHasSpecifics = /\d/.test(title) || /[：:]\s*\S{4,}/.test(title);
  const titleHonestyScore = clamp(
    92
    - clickbaitTags.length * 14
    - emotionHits * 5
    - (vagueHits > 0 && title.includes('這') ? 10 : 0)
    - (title.length > 46 ? 3 : 0)
    + (titleHasSpecifics ? 3 : 0)
    - (wasClickbait ? 4 : 0)
  );

  const balanceScore = clamp(
    (prior - 10)
    + (hasMultiView ? 12 : 0)
    + (source.spectrum === 'public' || source.spectrum === 'independent' ? 6 : 0)
    - emotionHits * 5
  );

  const publicValueScore = clamp(
    (category === 'politics' || category === 'env' || category === 'finance' || category === 'education' ? 84 : 78)
    + (primaryHits > 0 ? 6 : 0)
    + (source.isFeatureSource ? 8 : 0)
    - socialHits * 10
    - (noise.isNoise ? 40 : 0)
  );

  const depthScore = clamp(
    68
    + Math.min(18, Math.floor(cleanSummary.length / 22))
    + (source.isFeatureSource ? 12 : 0)
    + (hasNumbers >= 2 ? 6 : 0)
    - (journalist.isAnonymous ? 8 : 4)
  );

  const weights = BEAT_WEIGHTS[category] || BEAT_WEIGHTS.env;
  const overallQualityScore = clamp(
    verifyScore * weights.verify +
    titleHonestyScore * weights.title +
    balanceScore * weights.balance +
    publicValueScore * weights.publicVal +
    depthScore * weights.depth
  );

  // Source breakdown percentages summing to 100
  let socialPct = Math.min(85, socialHits * 25 + (noise.isNoise && noise.reasonCategory.includes('社群') ? 40 : 0));
  let officialPct = Math.min(45, (combined.match(/部|署|院|府|公報|統計|報告|協會/g) || []).length * 8);
  let expertPct = Math.min(25, (combined.match(/學者|專家|教授|醫師|律師|分析師|教練/g) || []).length * 10);
  let primaryPct = Math.max(5, 100 - socialPct - officialPct - expertPct);
  // Re-normalize
  const sumPct = primaryPct + officialPct + expertPct + socialPct;
  const sourceBreakdown = {
    primary: Math.round((primaryPct / sumPct) * 100),
    official: Math.round((officialPct / sumPct) * 100),
    expert: Math.round((expertPct / sumPct) * 100),
    social: 0
  };
  sourceBreakdown.social = Math.max(0, 100 - sourceBreakdown.primary - sourceBreakdown.official - sourceBreakdown.expert);

  // Extract clean factual sentences
  const rawSentences = cleanSummary
    .replace(/^[（(][^）)]{4,35}[）)]/, '')
    .split(/[。！？\n]+/)
    .map(s => s.trim())
    .filter(s => s.length >= 10);
  const facts = rawSentences.slice(0, 5);
  if (facts.length === 0) facts.push(calmTitle);

  const missingAngles = !hasMultiView
    ? '本篇摘要以單一事件陳述為主，建議搭配跨媒體照妖鏡或點擊原媒體全文檢視利害關係人與不同觀點回應。'
    : '已包含多方脈絡或專家觀察，後續可持續追蹤政策落地進度與官方公開數據更新。';

  // Weekly feature qualification (AI Curator) — score spreads with depth/verify/overall
  const primarySources = inferPrimarySources(category, combined, source.outlet, url);

  const weeklyAiScore = clamp(
    overallQualityScore * 0.40
    + depthScore * 0.28
    + verifyScore * 0.22
    + (source.isFeatureSource ? 4 : 0)
    + Math.min(4, cleanSummary.length / 90)
    + facts.length * 0.4
    + primarySources.length * 0.3
    + (balanceScore - 75) * 0.06
    + (publicValueScore - 80) * 0.05
    + (titleHonestyScore >= 88 ? 2 : titleHonestyScore < 70 ? -8 : 0)
    - (journalist.isAnonymous ? 6 : 0)
  );
  const isWeeklyFeature = !noise.isNoise && (
    (source.isFeatureSource && weeklyAiScore >= 78) ||
    (!journalist.isAnonymous && weeklyAiScore >= 84 && overallQualityScore >= 82)
  );

  const weeklyBriefing = isWeeklyFeature ? {
    coreQuestion: `聚焦「${calmTitle.slice(0, 42)}」，檢視其背後的結構性成因與對台灣社會的長期影響。`,
    keyFindings: facts.length >= 2 ? facts : [calmTitle, cleanSummary.slice(0, 90)],
    tags: [
      source.spectrumLabel,
      journalist.isAnonymous ? '專題團隊製作' : `具名記者：${journalist.name}`,
      verifyScore >= 85 ? '高查證密度' : '脈絡深度觀察'
    ],
    sourcesSummary: officialPct > 15
      ? '結合公開數據／官方報告與實地採訪整理'
      : '以實地專訪、文化／產業脈絡與第一手觀察為主'
  } : {};

  const readMinutes = Math.max(2, Math.min(15, Math.round((cleanSummary.length / 75) + (source.isFeatureSource ? 6 : 2))));
  const id = 'art_' + crypto.createHash('md5').update(url || `${title}:${publishedAt}`).digest('hex').slice(0, 12);

  return {
    id,
    sourceId: source.id,
    outlet: source.outlet,
    spectrum: source.spectrum,
    spectrumLabel: source.spectrumLabel,
    category,
    originalTitle: title,
    calmTitle,
    clickbaitTags,
    wasClickbait,
    summary: cleanSummary.slice(0, 360),
    url,
    imageUrl: imageUrl || '',
    publishedAt,
    journalist,
    scores: {
      publicValue: publicValueScore,
      verify: verifyScore,
      titleHonesty: titleHonestyScore,
      balance: balanceScore,
      depth: depthScore,
      overall: overallQualityScore
    },
    sourceBreakdown,
    xraySegments: buildXraySegments(cleanSummary),
    missingAngles,
    facts,
    primarySources,
    isWeeklyFeature,
    weeklyAiScore,
    weeklyBriefing,
    readMinutes,
    noise
  };
}
