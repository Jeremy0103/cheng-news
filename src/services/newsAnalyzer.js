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
      '曬恩愛', '放閃', '同框放閃', '豪宅曝光', '名車曝光', '身價曝光', '片酬曝光',
      '爆約會', '約會被拍', '約會照', '熱戀', '戀情曝光', '戀情', '腳踏兩條船', '不倫戀', '婚外情', '劈腿',
      '粉絲活動', '女團成員', '男團成員', '偶像團體', '乃木坂', 'AKB48',
      '最正美女', '美女老師', '曬照', '暈喊', '零偽裝', '美照', '男友生日',
      '女友生日', '約會中', '熱戀中', '同框約會', '深夜約會', '被拍到約會',
      '暫停工作', '急道歉', '道歉文', '退團', '畢業公演', '握手會', '應援活動', '網瘋猜', '老公出手', '回贈', '命理師示警', '命理師', '曬合照', '伴手禮', '光顧'
    ],
    threshold: 1,
    requiresNoPublicValue: true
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
    category: '星座命理、博弈與焦慮行銷',
    keywords: [
      '開箱實測超好用', '補教名師警告', '不看後悔', '這樣吃瘦十公斤', '星座運勢',
      '生肖運勢', '本周運勢', '財運爆棚', '貴人運', '命理師警告', '塔羅占卜',
      '大樂透開獎', '威力彩頭獎', '今彩539', '命理師示警', '命理師'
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

/**
 * 強公共價值訊號：當八卦關鍵字出現在具制度性後果的報導中（國會聽證、
 * 國安與反情報、司法調查、公職與公司治理、市場衝擊），事件本身已是
 * 公共事務，不得僅因婚外情／外遇等字眼攔截。例如輝達執行長黃仁勳
 * 在美國國會作證承認婚外情，牽涉晶片出口管制與安全許可，屬世界級
 * 重大新聞。判定分兩層：
 *  A. 制度性後果訊號出現即豁免；
 *  B. 重大公眾人物（具名領袖或公職／企業領袖角色）加上後果訊號才豁免，
 *     避免一般名人緋聞被角色詞誤放。
 */
const PUBLIC_CONSEQUENCE_SIGNALS = [
  '國會', '聽證會', '聽證', '證詞', '偽證', '國安', '國家安全', '情報委員會',
  '反情報', '間諜', '共諜', '出口管制', '晶片管制', '安全許可', '勒索',
  '檢調', '檢方', '起訴', '法院判決', '判決確定', '彈劾', '罷免案',
  '公司治理', '董事會', '股東會', '市值蒸發', '股價重挫', '股價大跌',
  '辭去', '請辭', '辭職', '下台負責', '金管會', '證交所', '調查局',
  '監察院', '廉政', '貪污', '賄賂', '利益衝突', '濫用職權', '性騷擾調查',
  '職場性騷擾', '權勢性交', 'MeToo', 'metoo'
];

const MAJOR_PUBLIC_FIGURES = [
  '黃仁勳', '蘇姿丰', '馬斯克', '川普', '習近平', '賴清德', '蔡英文',
  '庫克', '祖克柏', '貝佐斯', '比爾蓋茲', '巴菲特', '魏哲家', '張忠謀',
  '劉揚偉', '郭台銘', '林百里', '王雪紅', '施振榮', '蔡明介', '黃崇仁',
  '拜登', '賀錦麗', '普丁', '澤倫斯基', '高市早苗', '石破茂', '馬克宏',
  '蕭美琴', '卓榮泰', '韓國瑜', '柯文哲', '朱立倫', '蔣萬安', '盧秀燕'
];

const PUBLIC_ROLE_RE = /(總統|副總統|首相|總理|部長|立委|立法委員|議員|市長|縣長|執行長|董事長|創辦人|檢察總長|大法官|央行總裁|金管會主委)/;

function hasStrongPublicValue(combined = '') {
  const hasConsequence = PUBLIC_CONSEQUENCE_SIGNALS.some(s => combined.includes(s));
  if (hasConsequence) return true;
  const hasFigure = MAJOR_PUBLIC_FIGURES.some(n => combined.includes(n)) || PUBLIC_ROLE_RE.test(combined);
  if (!hasFigure) return false;
  // Figure + any institutional/market consequence context
  return /(國會|聽證|國安|情報|調查|法院|檢方|辭職|請辭|股價|市值|董事會|政策|法案|選舉|管制|許可|晶片|輝達|Nvidia|NVIDIA|公司|企業|政府|委員會)/.test(combined);
}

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
  /綜合|中心|小組|編輯|本報訊|即時新聞|網路|社群|電子報|特派員?$|編譯|整理|專題組|新聞部|記者群|外電/i,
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
  // Idol/celebrity dating gossip pattern: 爆/被爆 + 戀愛/約會/男友/女友 in the title
  if (/(爆|被爆|直擊|被拍).{0,8}(戀|約會|男友|女友|緋聞)/.test(title) && /(男星|女星|女團|男團|偶像|成員|藝人|歌手|演員|乃木坂|AKB|TWICE|BLACKPINK)/.test(title)) {
    return {
      isNoise: true,
      reasonCategory: '藝人八卦、離婚小三、露身材與腥羶色',
      reasonDetail: '標題為偶像／藝人戀愛八卦，無公共利益，依編輯憲章排除。',
      detectedKeywords: ['戀愛八卦']
    };
  }
  const hasPrimary = PRIMARY_INVESTIGATION_SIGNALS.some(s => combined.includes(s));
  const hasPolicy = POLICY_SUBSTANCE_SIGNALS.some(s => combined.includes(s));
  const hasPublicValue = hasStrongPublicValue(combined);

  // Protect flagship investigative/public feature outlets unless blatant entertainment/horoscope
  const isProtectedPublic = ['twreporter', 'pts-all', 'pansci'].includes(source.id);

  for (const rule of NOISE_RULES) {
    const matched = rule.keywords.filter(kw => combined.toLowerCase().includes(kw.toLowerCase()));
    if (matched.length >= rule.threshold) {
      if (isProtectedPublic && rule.category.includes('社群')) continue;
      if (rule.requiresNoPrimarySignal && hasPrimary) continue;
      if (rule.requiresNoPolicySignal && hasPolicy) continue;
      if (rule.requiresNoPublicValue && hasPublicValue) continue;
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
 * 原始來源分類對照：把各家媒體的版面分類（RSS category 標籤或文章頁
 * article:section）對應到本站分類。來源分類是編輯台的人工判斷，優先於
 * 關鍵字計分；但仍讓位於標題強訊號與事故攔截（來源也可能把案件放進
 * 生活版）。對照以精確比對為主、包含比對為輔，並做簡轉繁正規化。
 */
const SOURCE_CATEGORY_MAP = [
  ['consumer', ['消費', '消費中心', '車市', '汽車', '房產', '地產', '房市', '美食', '餐飲', '旅遊', '購物', '零售', '百貨', '電商', '生活消費', '消費生活', '3C消費', 'travel', 'auto', 'cars', 'estate', 'property', 'food', 'shopping', 'consumer']],
  ['politics', ['政治', '政治中心', '要聞政治', '兩岸', '軍事', '國防', '國會', '選舉', '政治要聞', '國內政治', 'politics', 'military']],
  ['finance', ['財經', '財經中心', '股市', '證券', '產業', '經濟', '金融', '商業', '產經', '投資', '理財', '財經要聞', '經濟要聞', 'business', 'finance', 'economy']],
  ['world', ['國際', '國際中心', '全球', '世界', '外交', '國際要聞', '兩岸國際', '德國', '人權', '國際社會', '大陸', '拉美', '邦交國', '加勒比海', 'world', 'global', 'international']],
  ['tech', ['科技', '科技中心', '資訊', '3C', '科學', '網路', '數位', 'AI', '科技創新', '資訊科技', 'technology', 'tech', 'science']],
  ['env', ['生活', '生活中心', '健康', '醫療', '氣象', '環境', '交通', '民生', '氣候環境', '生活健康', '醫藥', 'life', 'health', 'environment']],
  ['education', ['教育', '文教', '校園', '升學', '教育中心', 'education']],
  ['sports', ['體育', '運動', '體育中心', '運動中心', '棒球', '籃球', '足球', '體育要聞', 'sport', 'sports']],
  ['culture', ['藝文', '娛樂', '娛樂中心', '影劇', '音樂', '文化', '藝文中心', '流行', '電影', '戲劇', '動漫', '遊戲', '寵物', '新奇', '藝文流行', '影視', '影像', 'art', 'entertainment', 'culture']],
  ['society', ['地方', '地方中心', '區域', '縣市', '北北基', '桃竹苗', '中彰投', '雲嘉南', '高屏', '宜花東', '離島', '地方要聞', 'local', 'taipei', 'taoyuan', 'kaohsiung', 'taichung', 'tainan', 'hsinchucity', 'hsinchu', 'keelung', 'chiayi', 'nantou', 'yunlin', 'pingtung', 'yilan', 'hualien', 'taitung', 'miaoli', 'changhua', 'newtaipei']],
  ['society', ['社會', '社會中心', '司法', '治安', '警政', '法務', '意外', '災害', '社會要聞', 'society']]
];
const SIMPLIFIED_SECTION_CHARS = { '经': '經', '济': '濟', '国': '國', '际': '際', '产': '產', '业': '業', '证': '證', '券': '券', '车': '車', '产': '產', '环': '環', '气': '氣', '候': '候', '创': '創', '闻': '聞', '广': '廣', '角': '角', '评': '評', '论': '論', '军': '軍', '两': '兩', '体': '體', '运': '運', '动': '動', '娱': '娛', '乐': '樂', '艺': '藝', '术': '術', '医': '醫', '疗': '療', '药': '藥', '购': '購', '物': '物', '饮': '飲', '食': '食', '游': '遊', '戏': '戲', '网': '網', '络': '絡', '数': '數', '据': '據', '电': '電', '脑': '腦', '机': '機', '区': '區', '县': '縣', '镇': '鎮', '乡': '鄉' };
function normalizeSourceCategory(raw = '') {
  const cleaned = String(raw || '')
    .replace(/[《》【】\[\]\s]/g, '')
    .split('')
    .map(ch => SIMPLIFIED_SECTION_CHARS[ch] || ch)
    .join('')
    .trim();
  return /^[\x00-\x7F]+$/.test(cleaned) ? cleaned.toLowerCase() : cleaned;
}
export function mapSourceCategory(categories = [], sourceSection = '') {
  const candidates = [];
  if (sourceSection) candidates.push(sourceSection);
  for (const c of categories || []) candidates.push(c);
  const normalized = candidates.map(normalizeSourceCategory).filter(Boolean);
  // Exact match first (in candidate order)
  for (const cand of normalized) {
    for (const [catId, labels] of SOURCE_CATEGORY_MAP) {
      if (labels.includes(cand)) return catId;
    }
  }
  // Contains match only for the outlet's section label (e.g. 生活消費中心);
  // topic tags are too loose for substring matching （區域代理人 ≠ 地方）.
  const sectionNorm = normalizeSourceCategory(sourceSection);
  if (sectionNorm) {
    for (const [catId, labels] of SOURCE_CATEGORY_MAP) {
      if (labels.some(l => l.length >= 2 && sectionNorm.includes(l))) return catId;
    }
  }
  return null;
}

/**
 * 2. 12 大分類智慧歸類（特別強化教育、體育、藝文流行、地方與人文、社會）
 */
export function classifyCategory(title = '', summary = '', categories = [], defaultCategory = 'env', sourceId = '', sourceSection = '') {
  const text = `${title} ${summary} ${categories.join(' ')}`;


  // Accidents, crime, disputes and public-safety incidents belong to 「社會」,
  // never to 「地方與人文」.
  const isIncidentOrDisaster = /大火|火警|火災|死亡|遺體|墜樓|車禍|撞死|自撞|翻覆|肇事|追撞|連環撞|猛撞|撞分隔島|撞護欄|撞爛|對撞|擦撞|竊盜|偷竊|偷拍|詐欺|詐騙|吸金|通緝|起訴|收押|羈押|聲押|檢調|搜索|喝花酒|槍擊|毒品|拒檢|電擊|辣椒水|糾紛|休診|倒閉|捲款|人間蒸發|尋仇|鬥毆|砍傷|刺傷|命案|刑案|竊案|破獲|逮捕|落網|判刑|緩刑|易科罰金|酒駕|肇逃|失火|爆炸案|氣爆|溺斃|墜谷|失聯|搜救|傷亡|送醫不治|OHCA|圍毆|毆打|走私|吸安|染毒|墜落|落海|身亡|喪命|罹難|縱火|搶劫|綁架|恐嚇|勒索|車手|判無罪|詐團|賄選|落跑/.test(text);

  const rules = [
    {
      id: 'society',
      words: ['警方', '警局', '警察', '派出所', '檢方', '地檢署', '法院', '判決', '起訴', '羈押', '聲押', '收押', '通緝', '逮捕', '落網', '破獲', '竊盜', '偷拍', '詐騙', '吸金', '車禍', '自撞', '翻覆', '酒駕', '肇逃', '火警', '火災', '命案', '糾紛', '消費糾紛', '休診', '倒閉', '捲款', '拒檢', '電擊', '鬥毆', '尋仇', '傷亡', '搜救', '消防局', '救護車', '送醫', '毒品', '槍擊', '遺體', '墜樓', '提告', '訴訟', '求償', '賠償', '終止收養', '監護權', '吸安', '染毒', '警紀', '警官', '督察', '免職', '緩起訴', '偵辦', '查緝', '走私', '偷渡', '洗錢', '賭博', '簽賭', '性騷擾', '性侵', '猥褻', '跟騷', '家暴', '虐童', '圍毆', '毆打', '恐嚇', '勒索', '綁架', '搶劫', '縱火', '墜落', '失足', '落海', '溺水', '山難', '受困', '身亡', '喪命', '罹難', '客訴', '退費', '退款', '違規', '開罰', '罰款', '罰單', '取締', '稽查', '查扣', '沒入', '吊銷', '詐團', '車手', '假訊息', '嫌犯', '警匪', '擒', '追逐', '交保']
    },
    {
      id: 'education',
      words: ['108課綱', '課綱', '教改', '大學', '高中', '國中', '國小', '偏鄉小校', '學生', '師資', '教育部', '校園', '學習', '學測', '會考', '技職', '特教', '幼兒園', '老師', '教授', '心理輔導', '閱讀習慣', '學校', '校長', '教師', '霸凌', '性平', '輔導', '諮商', '課後', '補習', '安親', '托嬰', '教保', '考試', '升學', '招生', '獎學金', '留學', '交換生', '畢業', '開學', '寒假', '暑假', '營養午餐', '校車', '制服', '研究所', '博士', '碩士', '學位', '科展', '奧林匹亞', '青少年', '兒童', '親子', '家長', '家庭教育', '生命教育', '品格', '生涯', '職涯', '產學', '實習', '論文競賽', 'EMBA', '反霸凌', '反詐宣導', '校園宣導', '語文', '雙語', '雙語政策', '雙語教育', '雙語教學', 'EMI', '全英語授課', '英語教育', '英文教育', '雙語學校', '競賽', '朗讀', '作文', '演講', '比賽', '測驗', '檢定', '論文決賽', '團隊', '特優', '桌遊', '防詐']
    },
    {
      id: 'sports',
      words: ['羽球', '棒球', '中職', 'MLB', 'NBA', '網球', '桌球', 'WTT', '奧運', '亞運', '世足', '經典賽', '世界盃', '投手', '全壘打', '職籃', 'PLG', 'TPBL', '運動科學', '奪金', '金牌', '四強', '決賽', '球團', '教練團', 'BWF', '球后', '封后', '霹靂舞', '世錦賽', '錦標賽', '拳擊', '拳后', '田徑', '游泳', '體操', '舉重', '射箭', '擊劍', '柔道', '跆拳道', '馬拉松', '路跑', '賽車', 'F1', '足球', '籃球', '排球', '高爾夫', '滑板', '攀岩', '衝浪', '世大運', '亞錦賽', '公開賽', '挑戰賽', '巡迴賽', '球員', '選手', '國家隊', '代表隊', '晉級', '奪冠', '亞軍', '季軍', '冠軍', '摘金', '摘銀', '摘銅', '破紀錄', '熱身賽', '交流賽', '開幕戰', '季後賽', '總冠軍賽', '洋將', '旅外', '大聯盟', '日職', '韓職', '職棒', '聯賽', '賽事', '球場', '球賽', '運動員', '教練', '裁判', '體育', '運動會', '全運會', '世中運', '帕運']
    },
    {
      id: 'society',
      words: ['台北', '新北', '基隆', '桃園', '新竹', '苗栗', '台中', '彰化', '南投', '雲林', '嘉義', '台南', '高雄', '屏東', '宜蘭', '花蓮', '台東', '澎湖', '金門', '馬祖', '行動圖書車', '職人', '匠師', '傳統工藝', '社區營造', '偏鄉', '志工', '義診', '修鞋', '暖心', '無償', '捐贈', '公益', '長輩共餐', '地方創生', '老街', '農民', '漁村', '小鎮', '國寶', '傳藝', '手作', '守護', '善舉', '部落', '原鄉', '拜師', '傳承', '老店', '書屋', '奉獻', '回饋故鄉', '圖書館', '開館', '整修', '修復', '歷史建築', '停業', '歇業', '熄燈', '店家', '市場', '社區', '里長', '鄰里', '鄉鎮', '村落', '農會', '漁會', '地方政府', '縣市政府', '鄉公所', '區公所', '觀光', '景點', '步道', '公園', '綠地', '河濱', '海岸', '山林', '古道', '鐵道', '車站', '商圈', '廟宇', '古蹟', '文化資產', '保存', '活化', '再利用', '青年返鄉', '移居', '長輩', '老人', '銀髮', '慈善', '捐款', '募款', '食物銀行', '弱勢', '身障', '無障礙', '原住民', '客家', '新住民', '移民節', '漁民', '果農', '茶農', '稻米', '茶葉', '漁港', '農村', '山區', '海邊', '拓寬', '通車', '道路', '橋梁', '公共工程', '金路獎', '金質獎']
    },
    {
      id: 'culture',
      words: ['電影', '影集', '影評', '金馬', '金曲', '金鐘', '獨立樂團', '演唱會', '音樂節', '音樂祭', '美食祭', '燈季', '燈會', '火舞', '兩廳院', '藝術節', '影展', '書展', '劇團', '舞團', '合唱團', '文化交流', '動物園', '水族館', '植物園', '免費入園', '動畫', '動漫', '漫畫', '遊戲', 'DLC', '展覽', '美術館', '博物館', '文學', '小說', '劇場', '舞台劇', '紀錄片', '導演', '攝影', 'VR', '沉浸式', '聲優', '新番', '設計展', '策展', '交響樂團', '鋼琴大師', '巡演', '樂團', '音樂會', '演奏會', '歌劇', '特展', '聯展', '個展', '書法', '繪畫', '攝影展', '故宮', '文化部', '文資', '工藝', '設計', '時尚', '專輯', '歌手', '藝人', '演員', '票房', '收視', '綜藝', '偶像劇', '韓劇', '日劇', '美劇', '電競', '樂園', '遊樂園', '耶誕', '跨年', '煙火', '祭典', '廟會', '遶境', '媽祖', '信仰', '宗教', '教會', '基督教', '基督徒', '宣教', '福音', '牧師', '主日學', '聖經', '神學院', '教堂', '彌撒', '天主教', '佛教', '道教', '清真寺', '寺廟', '宮廟', '進香', '神父', '修女', '傳教', '佈道', '禮拜', '崇拜', '詩歌', '聖詩', '書店', '出版', '新書', '作家', '繪本', '童書', '詩', '文學獎', '咖啡廳', '餐廳', '美食', '夜市', '市集', '流浪貓', '流浪狗', '動物', '寵物', '演出', '放映', '開演', '首演', '巡迴演出', '新聞獎', '媒體識讀', '銅管樂團', '民謠', '合唱', '耶誕城', '演唱', '購物', '熱潮', '多巴胺', '微短劇', '短劇', '影視', '紙風車', '藝術工程', '專訪', '勵志', '硬舉', '挑戰自我', '人生故事', '病友', '抗癌', '續命', '捐骨髓', '製作人', '生活風格', '潮流', '流行文化', '消費趨勢', '網購', '生活趨勢']
    },
    {
      id: 'consumer',
      words: ['消費', '車市', '汽車', '車款', '休旅', 'MPV', 'SUV', '油電', '電動車', '賓士', 'BMW', 'Mazda', '豐田', 'TOYOTA', '本田', 'HONDA', '日產', '福特', '新車', '改款', '車展', '接單', '車價', '售價', '經銷商', '房市', '房價', '房貸', '租屋', '租金', '預售屋', '成屋', '中古屋', '建案', '推案', '餐廳', '美食', '早午餐', '手搖', '飲料店', '咖啡店', '開幕', '展店', '停業', '歇業', '熄燈', '老店', '百貨', '商場', '零售', '電商', '網購', '促銷', '折扣', '優惠', '特價', '半價', '買一送一', '買1送1', '下殺', '機票', '飯店', '住宿', '民宿', '旅遊', '超商', '超市', '量販', '藥妝', '家電', '價格', '漲價', '降價', '消費券', '振興券', '連鎖', '加盟', '門票', '訂房', '訂票']
    },
    {
      id: 'tech',
      words: ['AI', '人工智慧', '半導體', '台積電', '晶片', '算力', '量子', '資安', '駭客', '大模型', 'LLM', '機器人', '太空', '衛星', '生技', '臨床', '新藥', '醫療科技', '科學家', '研究發現', '論文', '開源', '封裝', '晶圓', '光刻', 'EUV', 'GPU', 'CPU', '伺服器', '資料中心', '雲端', '軟體', '程式', '演算法', '網攻', '勒索軟體', '個資', '隱私', '社群平台', '手機', 'iPhone', 'Android', '電腦', '筆電', '平板', '穿戴', '智慧手錶', '自駕', '自動駕駛', '火箭', '天文', '望遠鏡', '黑洞', '宇宙', '物理', '化學', '生物', '基因', '細胞', '病毒', '細菌', '疫苗研發', '臨床試驗', '醫療器材', '手術', '診斷', '治療', '癌症', '失智', '材料', '奈米', '充電', '電池', '儲能', '隔熱紙', '天文台', '天文研究', 'Google', '圖像', '模型', '去背', '修圖', '生成式', 'ChatGPT', 'Gemini', 'OpenAI', '微軟', '蘋果', 'Apple', 'Meta', '輝達', 'NVIDIA', '英特爾', 'AMD', '聯發科', '鴻海', '廣達', '緯創', '聊天機器人']
    },
    {
      id: 'finance',
      words: ['央行', '利率', '通膨', 'GDP', '出口', '關稅', '台股', '股市', '碳費', '製造業', '供應鏈', '中小企業', '營收', '財報', '金管會', '銀行', '匯率', '新台幣', '景氣', '投資', '產發署', '航空公司', '免稅品', '商場開幕', '百貨', '美股', '股價', '漲停', '跌停', '盤中', '開盤', '收盤', '指數', '期貨', '選擇權', 'ETF', '債券', '殖利率', '升息', '降息', '房貸', '租金', '物價', 'CPI', '失業率', '薪資', '就業', '零售', '餐飲業', '觀光業', '旅宿', '機票', '油價', '電價', '天然氣', '鋼鐵', '石化', '紡織', '食品業', '連鎖', '加盟', '台積電股價', '半導體股', '投顧', '法人', '外資', '投信', '散戶', '存股', '股息', '配息', '除息', '上市', '上櫃', '興櫃', '併購', '合併', '訂單', '出貨', '產能', '擴廠', '建廠']
    },
    {
      id: 'world',
      words: ['美國', '日本', '韓國', '歐盟', '歐洲', '德國', '英國', '法國', '烏克蘭', '俄國', '中東', '以色列', '印太', '東協', '聯合國', '川普', '白宮', '東京', '首爾', '北京', '外交', '駐外', '南非', '巴拿馬', '出兵', '武力', '戰略', '西半球', '商務部', '禁令', '海地', '薩爾瓦多', '停火', '和平協議', '軍演', '台海', '塞爾維亞', '波蘭', '捷克', '匈牙利', '希臘', '土耳其', '埃及', '印度', '泰國', '越南', '菲律賓', '印尼', '馬來西亞', '新加坡', '澳洲', '紐西蘭', '加拿大', '墨西哥', '巴西', '阿根廷', '伊朗', '伊拉克', '巴基斯坦', '緬甸', '柬埔寨', '蒙古', '北韓', '南韓', '香港', '加薩', '黎巴嫩', '敘利亞', '西班牙', '義大利', '荷蘭', '瑞士', '奧地利', '芬蘭', '瑞典', '挪威', '丹麥', '國際', '海外', '全球', '峰會', 'G7', 'G20', '北約', '安理會', '制裁', '貿易戰', '晶片管制', '出口管制', '軍援', '武器', '飛彈', '核武', '核試', '邊境', '難民', '總理', '首相', '外長', '國務卿', '條約', '協定', '談判', '國是訪問', '建交', '斷交', '大使', '代表處', '僑界', '台商', '戰爭', '衝突', '人道', '救援物資', '地震救援', '紐約', '華盛頓', '華府', '洛杉磯', '倫敦', '巴黎', '柏林', '雪梨', '曼谷', '馬尼拉', '河內', '吉隆坡', '雅加達', '耶路撒冷', '開羅', '莫斯科', '基輔', '貝爾格勒', '維也納', '布魯塞爾', '日內瓦', '渥太華', '坎培拉', '中國', '中共', '大陸', '移民', '僑民', '華人', '華裔', '台僑', '海外華人']
    },
    {
      id: 'politics',
      words: ['立法院', '行政院', '總統', '立委', '修法', '法案', '三讀', '公聽會', '預算', '財劃法', '內閣', '市長', '縣長', '議會', '補選', '政黨', '民進黨', '國民黨', '民眾黨', '審計部', '監察院', '憲法', '兩岸', '雙城論壇', '台辦', '國台辦', '陸委會', '海基會', '教召', '國防部', '顧立雄', '國防', '軍艦', '戰機', 'F-16', '後備', '動員', '兵役', '選舉', '候選人', '民調', '黨團', '市議會', '縣市長', '部長', '署長', '院長', '發言人', '政策', '補償機制', '外交部', '使館', '領事', '邦交', '軍購', '演習', '共諜', '統戰', '滲透', '認知作戰', '國安', '情報', '無人機標案', '標案', '採購', '小內閣', '副市長', '市府', '縣府', '政府', '公務', '行政', '司法', '檢察', '大法官', '憲法法庭', '罷免', '公投', '全民安全包', '民防', '避難包', '黑客松獎', '頒獎典禮']
    },
    {
      id: 'env',
      words: ['健康', '醫療', '防癌', '癌症', '養生', '營養', '保健', '醫院', '醫師', '水庫', '缺水', '氣象', '颱風', '地震', '氣候', '碳排', '再生能源', '台電', '電網', '光電', '核電', '交通', '公車', '高鐵', '台鐵', '捷運', 'TPASS', '人本交通', '行人安全', '行人地獄', '零死亡', '人行道', '行穿線', '庇護島', '通學步道', '道路安全', '交通安全', '行人優先', '食安', '農藥', '長照', '健保', '勞保', '工時', '住宅', '社宅', '空污', '公共安全', '消防', '防災', '污染', '廢棄物', '清污', '整治', '河川', '溪流', '廢水', '垃圾', '回收', '掩埋', '焚化', '濕地', '保育', '物種', '棲地', '水質', '土壤', '環境部', '東北季風', '寒流', '低溫', '高溫', '豪雨', '乾旱', '機場', '航班', '誤點', '停駛', '跳電', '停電', '缺電', '運量', '接駁', '公路', '停車', 'YouBike', '客運', '渡輪', '港口', '氣象署', '降雨', '梅雨', '鋒面', '聖嬰', '反聖嬰', '暖化', '碳中和', '淨零', '綠能', '風電', '太陽能', '地熱', '氫能', '電池回收', '塑膠', '減塑', '海洋', '漁業', '農業', '農產', '蛋價', '菜價', '豬價', '疫苗', '疫情', '流感', '登革熱', '禽流感', '醫院', '診所', '托育', '育兒', '租屋', '都更', '危老', '疏散', '避難', '警報', '特報', '微電網', '儲備物資', '防災意識', '清潔人員', '環保局', '楓紅', '雲海', '入園', '國家公園', '風景區']
    }
  ];

  let bestCat = defaultCategory === 'local' ? 'society' : defaultCategory;
  let bestScore = 0;

  for (const r of rules) {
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
  const chosen = bestScore >= 2 ? bestCat : (defaultCategory === 'local' ? 'society' : defaultCategory);
  if (isIncidentOrDisaster) {
    // Strong incident signals in the title go to 社會 even if another rule scored higher,
    // unless the title itself carries strong politics/policy signals.
    const titleIncident = /偷拍|吸金|詐騙|車禍|追撞|連環撞|自撞|翻覆|命案|火警|槍擊|拒檢|電擊|聲押|羈押|通緝|竊盜|酒駕|肇逃|鬥毆|休診|捲款|圍毆|毆打|走私|吸安|染毒|墜樓|墜谷|墜機|落海|身亡|縱火|搶劫|起訴|逮捕|破獲|竊案|攔截|查緝|非法|警匪|擒獲|車手|判刑|賄選|落跑|判無罪|詐團|猛撞|撞分隔島|撞護欄|撞爛|對撞|擦撞|撞車|撞擊事故/.test(title);
    const strongPoliticsTitle = /立法院|立委|總統|選舉|國防部|教召|民進黨|國民黨|民眾黨|修法|法案|預算|政策|外交部|雙城論壇/.test(title);
    if (titleIncident && !strongPoliticsTitle && !/防詐|反詐|防制詐騙|桌遊|宣導|破解詐騙|詐騙防制|晶片|半導體|伺服器|出口管制/.test(title)) return 'society';
  }

  // High-precision title overrides for common misplacements (ordered).
  const strongSportsInTitle = /羽球|棒球|中職|MLB|NBA|WTT|ITTF|BWF|ATP|WTA|網球|桌球|奧運|亞運|世界盃|經典賽|全壘打|職籃|TPBL|PLG|奪金|金牌|封后|球后|賽事|聯賽|季後賽|世錦賽|錦標賽|霹靂舞|拳擊|田徑|馬拉松|世大運|亞錦賽|公開賽|總冠軍賽|奪冠|摘金|晉級|國家隊|代表隊|洋將|職棒|大聯盟|日職|交流賽|熱身賽|U12|U15|U18|U23|UBA|HBL|運動科學|運科中心|國家運科|超前安|再見安|完封勝|完投|鋁棒|木棒聯賽/.test(title);
  // A sports word used as a metaphor in a politics/policy title (e.g. a
  // vice-presidential speech calling resilience a "marathon") must not
  // pull the story into sports.
  if (strongSportsInTitle && !/立法院|預算|體育署|立委|修法|蕭美琴|賴清德|總統|副總統|數位韌性|全社會防衛|韌性|政策|政府|國安|外交/.test(title)) return 'sports';
  // Food-safety inspections are domestic consumer/environment news even
  // when the title names the exporting countries.
  if (/農藥超標|蘇丹紅|食安|食品.*(超標|檢驗|抽驗|不合格)|進口(水果|食品|農產品|水產)|進口.*(超標|檢驗|不合格|攔截)|抽驗.*(食品|油脂|蔬果|水果)/.test(title)) return 'env';
  // Social-welfare legislation belongs to society, not arts/politics,
  // even when the law's name appears in book-title brackets.
  if (/社會救助|虛擬所得|家戶合計|低收入戶|中低收入|社會福利|社福|身心障礙者權益|老人福利|兒少福利/.test(title)) return 'society';
  // University-student stories (entrepreneurship, research, competitions)
  // are education even when written as human-interest features.
  if (/大[一二三四]生|大學生|視障生|學生創業|校園創業|學生團隊|大專生/.test(title)) return 'education';
  if (/戰爭|停火|和平協議|軍援|制裁|核武|飛彈/.test(title) && /烏克蘭|俄|以色列|加薩|台海|軍演|北約|歐盟|美國|日本|伊朗|北韓/.test(title)) return 'world';
  // Pedestrian-first traffic safety (人本交通 / 交通零死亡願景) -> env
  if (/人本交通|交通零死亡|零死亡願景|行人安全|行人地獄|行人優先|人行空間|人行道|行穿線|庇護島|通學步道|道路安全|交通安全|標線改善|路口改善|行人庇護/.test(title)) return 'env';
  // Bilingual policy & bilingual education -> education
  if (/雙語政策|雙語國家|雙語教育|雙語教學|雙語學校|雙語課程|全英語授課|EMI課程|英語授課/.test(title)) return 'education';
  // Faith & religion trends (台灣與全球基督教趨勢) -> culture
  if (/基督教|基督徒|教會|宣教|宣教士|傳福音|福音派|福音書|牧師|主日學|主日崇拜|聖經|神學院|教堂|彌撒|天主教|宗教趨勢|信仰趨勢|宗教自由報告/.test(title)) return 'culture';
  if (/航空(公司)?(結束|停飛|合併|破產|重整|營運|首航|增班|減班|開航)|航空公司/.test(title)) {
    return /韓|日航|全日空|美航|聯合航空|達美|英國航空|法航|德航|新加坡航空|泰航|越航|菲航|國泰航空|阿聯酋|卡達航空|土耳其航空/.test(title) ? 'world' : 'finance';
  }
  if (/iCloud|訂閱服務|串流訂閱|影音訂閱|訂閱方案/.test(title)) return 'consumer';
  if (/文化資產|文資|祭歌|祭典|樂團|演唱會|音樂會|演奏會|歌劇|舞台劇|影展|書展|特展|聯展|個展|美術館|博物館|展期|延長展期|觀展|入館人次|參觀人次|故宮|書法|繪本|文學獎|電影|影集|專輯|歌手|舞團|劇團|合唱團|交響|巡演|演出|放映|開演|首演|燈會|燈季|火舞|音樂祭|美食祭|藝術節|兩廳院|文化交流|咖啡廳|流浪貓|流浪狗|動物園|耶誕城|新聞獎|銅管樂團|民謠|合唱|詩寫|微短劇|短劇|紙風車|藝術工程|專訪|勵志|硬舉|挑戰自我|人生故事|續命|製作人|購物熱潮|多巴胺|遊戲|電玩|Switch|PS5|Xbox|文史|褒揚|演員|藝人|影星|成名|轉型演員|代言人回顧/.test(title)) return 'culture';
  if (/紐約|華盛頓|華府|洛杉磯|倫敦|巴黎|柏林|東京|首爾|北京|雪梨|曼谷|莫斯科|基輔|耶路撒冷|開羅|維也納|布魯塞爾|馬尼拉|河內|吉隆坡|雅加達/.test(title) && /市長|總理|總統|首相|外長|國會|政府|遇害|遊行|選舉|大使|代表處/.test(title)) return 'world';
  if (/缺電|停電|跳電|電價|水庫|缺水|停水|供水|限水|空污|空氣污染|碳排|污染排放/.test(title)) return 'env';
  // Relief/consumer loans are finance even when the title says 勞工
  // (勞工紓困貸款); student loans stay with education below.
  if (/紓困貸款|勞保貸款|貸款開放|信貸|融資|借款|貸款利率|貸款方案/.test(title) && !/學生貸款/.test(title)) return 'finance';
  if (/教召|國防部|顧立雄|國防政策|國防預算|國防安全|國防自主|軍艦|戰機|F-16|後備軍人|動員|兵役|軍購|統戰|國安|情報|演習|無人機標案|民進黨|國民黨|民眾黨|立法院|立委|內閣|小內閣|總統府|總統大選|總統候選人|總統令|總統宣布|總統出席|總統接見|總統談話|總統表示|總統強調|總統指示|總統裁示|總統視察|總統頒|總統主持|市長|縣長|議長|副議長|市議會|縣議會|選舉|候選人|罷免|公投|賴清德|蕭美琴|卓榮泰|鄭麗君|柯文哲|朱立倫|黃國昌|韓國瑜|盧秀燕|何欣純|侯友宜|蔣萬安|陳其邁|黃偉哲|張善政|謝國樑|高虹安|外交部|雙城論壇|台辦|藍營|綠營|白營|黨內初選|難民法|庇護申請|政治庇護|許淑華|劉建國|全民安全包|經費|預算|勞權|勞動部|勞工|勞教|修法|法案|三讀|公聽會|投票箱|民調|投票/.test(title)) return 'politics';
  if (/《[^》]{2,30}》/.test(title) && !/戰爭|政治|自決|道德|正義|憲法|法律|總統|選舉|AI|科技|晶片|半導體|全球洞察|經濟|金融|股市|扭蛋|壽司|餐廳|美食|聯名|限定商品|搶客|法》|修法|公聽會|法案|條例|辦法/.test(title)) return 'culture';
  if (/裁員|資遣|無薪假|歇業資遣/.test(title) && !/演員|藝人|歌手|專訪|人生|成名/.test(title)) return 'finance';
  if (/天文|望遠鏡|黑洞|宇宙|星系|彗星|流星雨|日食|月食|星雲/.test(title)) return 'tech';
  // University research findings are science news, not campus news
  if (/(大學|研究所|研究院)/.test(title) && /(研究|監測|實驗|發現|論文|開發|研發|生態|習性|觀測|調查報告)/.test(title)) return 'tech';
  if (/霸凌成案|校園霸凌|私校霸凌|霸凌.*(學校|校園|學生|教師|私校)|校園|學校|大學|高中生|高中校|高級中學|高中職|高中部|國中生|國中校|國民中學|國中部|國小生|國小校|國民小學|國小部|幼兒園|學生會|學生團體|在校學生|學生權益|學生自治|學生宿舍|學生貸款|教師|校長|課綱|學測|會考|招生|畢業|科展|營養午餐|反霸凌|反詐宣導|語文競賽|論文決賽|論文競賽|朗讀|作文比賽|演講比賽|防詐|桌遊|姊妹校|職探|國中小|領隊|導遊|考照|教育部|校事會議|教評會|教師法|校長遴選|私校退場|學雜費/.test(title)) return 'education';
  if (/台股|美股|股價|漲停|跌停|盤中|開盤|收盤|指數|期貨|升息|降息|央行|關稅|財報|營收|投顧|法人|聯準會|目標價|市占率|市占|族群|類股|綠海|這檔|逆勢上漲|匯率|新台幣|通膨|GDP|出口|貿易/.test(title)) return 'finance';
  if (/人工智慧|ChatGPT|Gemini|OpenAI|輝達|NVIDIA|半導體|晶片|量子|機器人|圖像模型|大模型|資安|駭客|網路攻擊|網攻|勒索軟體|Google.*模型|AI模型|生成式|天文|望遠鏡|宇宙|黑洞|iPhone|智慧眼鏡|智慧手錶|平板電腦|筆記型電腦|摺疊手機|手機發表|新機發表/.test(title) || /(^|[^A-Za-z])AI([^A-Za-z]|$)/.test(title)) return 'tech';
  if (/攔截|查緝|走私|起訴|逮捕|破獲|竊案|非法|車手|判無罪|賄選|判刑|詐團|虐童|兒虐|保母|共諜|間諜案/.test(title)) return 'society';
  if (/長照|照護機構|安養中心|養護機構|護理之家/.test(title)) return 'env';
  if (!/商務部|禁令|制裁|反制|約談/.test(title) && /麥當勞|肯德基|速食|扭蛋|壽司|拉麵|火鍋|燒肉|吃到飽|限時回歸|新登場|新品上市|開賣|買一送一|買1送1|下殺|第二杯|限時優惠|限時下殺|折扣|優惠|促銷|特價|半價|免費多一杯|星冰樂|必買清單|手刀搶|餐廳|美食|早午餐|手搖|飲料店|開幕|展店|停業|歇業|熄燈|老店|車市|汽車|休旅|MPV|SUV|油電|電動車|賓士|BMW|Mazda|豐田|TOYOTA|本田|HONDA|日產|福特|新車|改款|車展|接單|車價|售價|房市|房價|房貸|租屋|租金|預售屋|成屋|中古屋|建案|推案|百貨|商場|零售|電商|網購|機票|飯店|住宿(?!型)|民宿|超商|超市|量販|藥妝|家電|價格戰|漲價|降價|消費券|振興券|物調券|搭配食用|飲食方式|吃法|食譜|櫻花季|賞櫻|花季|賞花|花海|螢火蟲季/.test(title)) return 'consumer';
  if (/道路施工|匝道.{0,6}封閉|分時封閉|封閉.{0,6}匝道|改道|交通管制|道路拓寬|新闢道路|道路開闢|高架橋施工|橋梁施工|隧道施工|路面施工|封路/.test(title)) return 'env';
  if (/圖書館|開館|修復竣工|修復工程|彩繪竣工|建築修復|歷史建築|社區營造|里長(?!城)|地方創生|青年返鄉|移民節|文化資產|活化|步道|商圈|公共工程|金路獎|金質獎|橋梁養護|聖誕節|泡泡秀|入園|景點|觀光活動|楓紅|雲海/.test(title)) return 'society';
  if (/高鐵|台鐵|捷運|航班|誤點|停駛|跳電|停電|缺電|運量|接駁|YouBike|公車|客運|地震|豪雨|寒流|冷空氣|東北季風|氣象|污染|廢棄物|回收|水庫|微電網|電網|食安|禽流感|登革熱|流感|疫情|疫苗|聖嬰|反聖嬰|暖化|氣候|WMO|氣象組織|淨零|碳排|再生能源|光電|風電|鐵道|鐵路|世界衛生組織|WHO|防災|儲備物資/.test(title)) return 'env';
  if (/颱風/.test(title) && /警報|特報|登陸|侵襲|豪雨|停班|停課|路徑|生成|增強|襲台|逼近/.test(title)) return 'env';
  if (/機場/.test(title) && /航班|旅客|起降|跑道|航廈|誤點|取消|延誤/.test(title)) return 'env';
  if (/戰爭/.test(title) && /道德|正義|政治|自決|倫理|哲學|思想/.test(title)) return 'politics';
  if (chosen === 'sports' && /副總統|總統|數位韌性|全社會防衛|國安|外交|政策演說/.test(title)) return 'politics';
  if (chosen === 'sports' && !strongSportsInTitle && !/賽|球|選手|教練|聯盟|錦標/.test(title)) return 'culture';

  // Original source section (RSS category tags / article:section) outranks
  // keyword scoring: it is the outlet's own editorial placement.
  const fromSource = mapSourceCategory(categories, sourceSection);
  if (fromSource) return fromSource;

  // Specialized source fast-paths (after title overrides so strong title
  // signals can correct a source-feed mismatch)
  if (sourceId === 'blow-music' || sourceId === 'gnn-anime') return 'culture';
  if (sourceId === 'cna-sport' || sourceId === 'ltn-sports') return 'sports';
  if (sourceId === 'cna-politics' || sourceId === 'ltn-politics') return 'politics';
  if (sourceId === 'cna-finance' || sourceId === 'ltn-business' || sourceId === 'money-udn') return 'finance';
  if (sourceId === 'cna-world') return 'world';
  if (sourceId === 'cna-tech' || sourceId === 'technews') return 'tech';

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
  const generalMatch = summary.match(/[〔\[（(]?記者\s*([\u4e00-\u9fa5]{2,4})(?:[、,]\s*([\u4e00-\u9fa5]{2,4}))?\s*[／/\s]/);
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
    if (/^[會節團日]/.test(clean)) continue; // 記者會／記者節／記者團 are not names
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
  if (/這件事|這東西|這招|這產業|這幾座|他竟|她竟|背後原因|真相曝光|關鍵曝光|原因曝光|結局曝光|重大宣布|神級|免費送|大逆轉|很反常|注意[：:]/.test(originalTitle)) {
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

  // Baseline cleanup applied to every title (also the fallback when the
  // LLM rewrite is unavailable): strip media tags, sensational prefixes
  // and punctuation hooks so no displayed title keeps clickbait devices.
  calm = calm
    .replace(/\[(影|圖|影片|照片|圖輯)\]/g, '')
    .replace(/^(獨／|獨家／|獨家》|快訊／|快訊：|快訊》|直擊／|直擊》|特稿／|影／|圖／|影音／)/, '')
    .replace(/^(快訊|獨家|突發|震撼|重磅|直擊|曝光|注意|驚|太扯|傻眼|洋蔥慎入|完蛋了)[！!／/：:\s]+/, '')
    .replace(/[！!]+/g, '：')
    .replace(/[？?](?=[^？?\s])/g, '：')
    .replace(/\.\.\.|…+/g, '')
    .replace(/驚悚/g, '')
    .replace(/慘死/g, '身亡')
    .replace(/夾殺/g, '夾擊身亡')
    .replace(/「臟器外露」|臟器外露/g, '')
    .replace(/破表/g, '創新高')
    .replace(/股匯雙殺/g, '股匯同步走弱')
    .replace(/大逃殺/g, '賣壓')
    .replace(/狂飆/g, '大幅上漲')
    .replace(/狂撈/g, '不法獲利')
    .replace(/肥羊/g, '受害者')
    .replace(/(日媒|韓媒|外媒|媒體)曝/g, '$1指出')
    .replace(/([他她])曝/g, '$1表示')
    .replace(/專家曝/g, '專家指出')
    .replace(/密友曝/g, '友人表示')
    .replace(/不忍出面了?/g, '出面回應')
    .replace(/狂男/g, '男子')
    .replace(/狂女/g, '女子')
    .replace(/：竟/g, '：')
    .replace(/(重大|重磅|震撼)(宣布|公布|發表)/g, '$2')
    .replace(/(\d+)\s*神級/g, '$1項')
    .replace(/神級/g, '')
    .replace(/免費送/g, '免費提供')
    .replace(/大逆轉/g, '出現轉折')
    .replace(/[，、\s]*(關鍵|原因|真相|結局|內幕)?曝光/g, '')
    .replace(/很反常/g, '')
    .replace(/注意[：:]/g, '：')
    .replace(/淪凶宅/g, '成為凶宅')
    .replace(/：+/g, '：')
    .replace(/：\s+(?=[\u4e00-\u9fa5])/g, '：')
    .replace(/：$/, '')
    .trim();
  if (/[？?]$/.test(calm)) calm = calm.replace(/嗎[？?]$/, '').replace(/[？?]$/, '').trim();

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
  sourceSection = '',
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
  const category = classifyCategory(title, cleanSummary, categories, source.defaultCategory, source.id, sourceSection);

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
    sourceSection: sourceSection || '',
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
