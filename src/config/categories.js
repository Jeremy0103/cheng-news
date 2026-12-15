/**
 * 澄訊 CHENG NEWS — 10 大新聞分類定義與 AI 品質過濾紅線（2026-12-15 精簡：地方與社會合併；交通、雙語、信仰納入分類名）
 */
export const CATEGORIES = [
  {
    id: 'home',
    label: '焦點頭條',
    group: 'core',
    include: '跨領域重大公共新聞、高品質實地採訪與優質認證記者報導',
    exclude: '低公共價值八卦、行車記錄器畫面、社群搬運文、抖音快文化'
  },
  {
    id: 'politics',
    label: '政治與政策',
    group: 'hard',
    include: '法案審議、中央與地方預算、公共政策影響評估、立院公聽會與施政實況',
    exclude: '單一政治人物臉書互嗆截圖、無脈絡口水戰、未經查證的匿名放話與政論剪輯'
  },
  {
    id: 'finance',
    label: '財經與產業',
    group: 'hard',
    include: '總體經濟數據、台灣產業供應鏈、碳費與能源轉型成本、居住與民生消費結構',
    exclude: '個股喊盤報明牌、投顧業配文、聳動「台股崩盤／暴漲」標題黨'
  },
  {
    id: 'world',
    label: '國際與地緣',
    group: 'hard',
    include: '重要國際政經變局、亞太區域安全、跨國產業政策與駐外記者實地報導',
    exclude: '未求證的社群謠言、純搬運外網留言的「外媒驚呆／各國羨慕台灣」農場文'
  },
  {
    id: 'tech',
    label: '科技與科學',
    group: 'hard',
    include: 'AI 與半導體技術演進、本土科研突破、資安與醫療科學實證研究',
    exclude: '3C 廠商公關新聞稿直接複製貼上、誇大其詞的「這項技術將毀滅人類」文'
  },
  {
    id: 'env',
    label: '交通與環境',
    group: 'hard',
    include: '人本交通與交通零死亡願景、道路安全與運輸政策、水資源與氣候調適、食安檢驗數據、城鄉基礎建設、長照與公共衛生',
    exclude: '行車記錄器三寶糾紛、監視器畫面、社區鄰里吵架與社底街頭尋仇'
  },
  {
    id: 'education',
    label: '教育與雙語',
    group: 'hard',
    include: '臺灣雙語政策與雙語教育現場、課綱實務觀察、校園師生處境、高教與技職發展、青少年心理與 AI 時代學習法',
    exclude: '販賣家長升學焦慮的行銷文、補教業配、抄 Dcard 引戰「戰校／戰系」的廢文'
  },
  {
    id: 'sports',
    label: '國內外體育',
    group: 'soft',
    include: '賽事結果與戰術數據分析、台灣與旅外選手深度專訪、運動科學與體壇制度改革',
    exclude: '啦啦隊身材炒作、運動員私生活狗仔偷拍、拿少數留言硬掰的「日韓網炸鍋」文'
  },
  {
    id: 'culture',
    label: '藝文與信仰',
    group: 'soft',
    include: '獨立與主流音樂、電影與影集評論、展覽設計、台灣與全球基督教及宗教趨勢、信仰與公共生活',
    exclude: '抖音／短影音快文化挑戰、網紅互撕炒作、藝人離婚／小三／露身材八卦、宣傳通稿'
  },
  {
    id: 'consumer',
    label: '消費生活',
    group: 'soft',
    include: '車市與房市行情、餐飲與零售動態、價格比較與促銷資訊、旅遊消費與生活用品資訊',
    exclude: '未揭露業配與誇大療效宣傳、販賣焦慮的行銷文、星座命理與博弈內容'
  },
  {
    id: 'society',
    label: '地方與社會',
    group: 'hard',
    include: '治安與司法案件、事故災害、公共安全事件，以及地方人物紀實、社區營造、地方創生與地方公共事務',
    exclude: '未查證的爆料指控、監視器與行車記錄器畫面拼湊、煽情獵奇的案情渲染、未求證的「感動萬人」農場文'
  }
];

export const CATEGORY_MAP = Object.fromEntries(CATEGORIES.map(c => [c.id, c]));

/**
 * 依路線動態調整的記者五維度專業工法權重
 */
export const BEAT_WEIGHTS = {
  politics: {
    verify: 0.30, title: 0.20, balance: 0.30, publicVal: 0.10, depth: 0.10,
    note: '政治政策線權重：一手公報/查證 (30%)、多方平衡 (30%)、標題誠實 (20%)、公共價值 (10%)、路線深耕 (10%)'
  },
  finance: {
    verify: 0.35, title: 0.20, balance: 0.15, publicVal: 0.15, depth: 0.15,
    note: '財經產業線權重：數據與一手查證 (35%)、標題誠實 (20%)、多方觀點 (15%)、公共影響 (15%)、路線深耕 (15%)'
  },
  world: {
    verify: 0.35, title: 0.20, balance: 0.20, publicVal: 0.15, depth: 0.10,
    note: '國際地緣線權重：外文一手查證 (35%)、標題誠實 (20%)、多方平衡 (20%)、公共影響 (15%)、路線深耕 (10%)'
  },
  tech: {
    verify: 0.35, title: 0.20, balance: 0.15, publicVal: 0.15, depth: 0.15,
    note: '科技科學線權重：研究/實證查證 (35%)、標題誠實 (20%)、脈絡平衡 (15%)、社會價值 (15%)、專業深耕 (15%)'
  },
  env: {
    verify: 0.35, title: 0.15, balance: 0.20, publicVal: 0.20, depth: 0.10,
    note: '交通環境線權重：田野實地查證 (35%)、多方利害平衡 (20%)、公共價值 (20%)、標題誠實 (15%)、長期追蹤 (10%)'
  },
  education: {
    verify: 0.35, title: 0.20, balance: 0.20, publicVal: 0.15, depth: 0.10,
    note: '教育雙語線權重：校園現場實訪 (35%)、無焦慮標題誠實 (20%)、多元師生視角 (20%)、公共價值 (15%)、深耕 (10%)'
  },
  sports: {
    verify: 0.35, title: 0.25, balance: 0.15, publicVal: 0.10, depth: 0.15,
    note: '國內外體育線權重：賽事數據與採訪 (35%)、零花邊標題誠實 (25%)、專業脈絡 (15%)、深耕 (15%)、公共性 (10%)'
  },
  culture: {
    verify: 0.30, title: 0.20, balance: 0.15, publicVal: 0.15, depth: 0.20,
    note: '藝文信仰線權重：實訪與非通稿獨立性 (30%)、標題誠實 (20%)、文化脈絡深耕 (20%)、公共文化價值 (15%)、觀點平衡 (15%)'
  },
  society: {
    verify: 0.40, title: 0.25, balance: 0.15, publicVal: 0.10, depth: 0.10,
    note: '地方社會線權重：一手查證與官方說法核對 (40%)、標題誠實不獵奇 (25%)、多方說法平衡 (15%)、公共安全價值 (10%)、路線深耕 (10%)'
  },
  consumer: {
    verify: 0.30, title: 0.25, balance: 0.10, publicVal: 0.20, depth: 0.15,
    note: '消費生活線權重：價格與規格查證 (30%)、標題誠實不誇大 (25%)、實用公共價值 (20%)、路線深耕 (15%)、觀點平衡 (10%)'
  }
};
