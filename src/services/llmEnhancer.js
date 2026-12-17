/**
 * 可選式 LLM 強化轉接器（Gemini / OpenAI Compatible）
 * 未設定 API Key 時自動以零成本、零失敗模式跳過，完全使用本地台灣語意引擎。
 */

export function getLlmStatus() {
  if (process.env.GEMINI_API_KEY) {
    return { enabled: true, provider: 'gemini', model: process.env.LLM_MODEL || 'gemini-3.1-flash-lite' };
  }
  if (process.env.OPENAI_API_KEY) {
    return { enabled: true, provider: 'openai', model: process.env.LLM_MODEL || 'gpt-4o-mini' };
  }
  return { enabled: false, provider: 'local-nlp', model: 'cheng-tw-heuristic-v1' };
}

export async function enhanceAnalysisWithLlm(title, body, baselineResult) {
  const status = getLlmStatus();
  if (!status.enabled) {
    return { ...baselineResult, llmUsed: false, llmProvider: status.provider };
  }

  const prompt = `你是台灣公共新聞編輯（NHK 風格，嚴守中立客觀、去聳動、重事實查證）。
請分析以下新聞，回傳純 JSON（不要 markdown code fence）：
{
  "calmTitle": "還原成一句冷靜、無情緒、交代清楚主詞的 NHK 式繁體中文標題",
  "clickbaitTags": ["偵測到的操弄手法，無則空陣列"],
  "facts": ["條列 2-3 句無加工客觀事實"],
  "missingAngles": "一句話指出報導可能缺少的另一面觀點或待查證資料"
}

原標題：${title}
內文：${body.slice(0, 1500)}`;

  try {
    let rawJsonText = '';
    if (status.provider === 'gemini') {
      const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${status.model}:generateContent?key=${process.env.GEMINI_API_KEY}`;
      const resp = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: { temperature: 0.2, responseMimeType: 'application/json' }
        })
      });
      if (!resp.ok) throw new Error(`Gemini HTTP ${resp.status}`);
      const data = await resp.json();
      rawJsonText = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
    } else if (status.provider === 'openai') {
      const resp = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${process.env.OPENAI_API_KEY}`
        },
        body: JSON.stringify({
          model: status.model,
          temperature: 0.2,
          response_format: { type: 'json_object' },
          messages: [{ role: 'user', content: prompt }]
        })
      });
      if (!resp.ok) throw new Error(`OpenAI HTTP ${resp.status}`);
      const data = await resp.json();
      rawJsonText = data?.choices?.[0]?.message?.content || '';
    }

    const parsed = JSON.parse(rawJsonText.replace(/```json|```/g, '').trim());
    return {
      ...baselineResult,
      calmTitle: parsed.calmTitle || baselineResult.calmTitle,
      clickbaitTags: Array.isArray(parsed.clickbaitTags) ? parsed.clickbaitTags : baselineResult.clickbaitTags,
      facts: Array.isArray(parsed.facts) && parsed.facts.length > 0 ? parsed.facts : baselineResult.facts,
      missingAngles: parsed.missingAngles || baselineResult.missingAngles,
      llmUsed: true,
      llmProvider: status.provider
    };
  } catch {
    return { ...baselineResult, llmUsed: false, llmProvider: 'local-nlp-fallback' };
  }
}

/**
 * 全站標題平實改寫：以批次方式呼叫 Gemini，把每篇新聞標題改寫成符合
 * 新聞倫理的平實版本。改寫結果需通過 validateRewrittenTitle 檢查
 * （禁用聳動詞、數字不得超出原文、長度與繁體檢查），不合格者退回
 * 規則式清理。LLM 不可用或額度用盡時整批回傳空結果，由呼叫端後備。
 */
const REWRITE_BANNED = [
  '震驚', '傻眼', '崩潰', '驚呆', '嚇傻', '看傻', '淚崩', '完蛋', '沒救', '曝光', '揭密',
  '真相大白', '竟然', '沒想到', '炸鍋', '氣炸', '怒轟', '狂酸', '狠嗆', '痛批', '開砲',
  '下場', '這招', '這東西', '這件事', '背後原因', '原因曝光', '原因揭曉', '結局曝光',
  '神逆轉', '大洗牌', '打趴', '橫空出世', '網友', '全網', '外媒驚呆', '日網', '韓網',
  '慘死', '慘了', '驚悚', '太扯', '洋蔥', '慎入', '注意了', '快看',
  '一次看', '懶人包', '必知', '破表', '搶客', '逆轉', '幕後黑手', '臟器外露', '夾殺',
  '大逃殺', '專家曝', '密友曝', '不忍出面', '狂男', '狂女', '竟不算', '竟是', '雙殺',
  '不看後悔', '必看', '瘋傳', '熱議', '引爆', '轟動', '超狂', '狂推', '爆紅',
  '重大宣布', '重磅', '神級', '免費送', '大逆轉', '反常', '注意：', '淪凶宅', '關鍵曝光'
];
const SIMPLIFIED_MARKERS = ['这', '个', '们', '国', '时', '过', '还', '进', '远', '运', '车', '马', '门', '问', '间', '开', '关', '闻', '阅', '乐', '书', '长', '万', '与', '为', '无', '发', '现', '点', '头', '边', '达', '选', '适', '递', '迟', '逊', '逻', '郑', '邓', '赵', '钱', '孙', '刘', '张', '黄', '吴', '杨', '韩', '叶', '吕', '萧', '冯', '蒋', '贾', '闫', '谭', '邹', '陆', '钟', '汤', '贺', '赖', '龚', '龙', '凤', '桥', '滨', '汇', '园', '场', '庙', '岭', '芦', '岛', '屿', '盐', '东', '门', '庆', '乐', '丽', '宝', '华', '兴', '义', '兰', '罗', '苏', '陈'];

function extractNumbers(text = '') {
  const normalized = String(text).replace(/[０-９]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0)).replace(/,/g, '');
  return (normalized.match(/\d+(?:\.\d+)?/g) || []).map(n => String(parseFloat(n)));
}

const CN_DIGITS = { '零': 0, '一': 1, '二': 2, '兩': 2, '三': 3, '四': 4, '五': 5, '六': 6, '七': 7, '八': 8, '九': 9 };
function chineseNumbers(text = '') {
  const out = new Set();
  const t = String(text);
  for (const m of t.matchAll(/[一二兩三四五六七八九十百千萬億]+/g)) {
    const seq = m[0];
    // simple forms: 三 / 十三 / 三十 / 三百 / 三千 / 三萬 / 十萬
    let val = null;
    const digitOf = ch => CN_DIGITS[ch];
    if (/^[一二兩三四五六七八九]$/.test(seq)) val = digitOf(seq);
    else if (/^十[一二兩三四五六七八九]?$/.test(seq)) val = 10 + (seq[1] ? digitOf(seq[1]) : 0);
    else if (/^[一二兩三四五六七八九]十[一二兩三四五六七八九]?$/.test(seq)) val = digitOf(seq[0]) * 10 + (seq[2] ? digitOf(seq[2]) : 0);
    else if (/^[一二兩三四五六七八九][百千萬億]$/.test(seq)) val = digitOf(seq[0]) * ({ '百': 100, '千': 1000, '萬': 10000, '億': 100000000 })[seq[1]];
    else if (/^十[萬億]$/.test(seq)) val = seq[1] === '萬' ? 100000 : 1000000000;
    if (val !== null) out.add(String(val));
  }
  return out;
}

function allowedNumbers(originalTitle = '', summary = '') {
  const src = `${originalTitle} ${summary}`;
  const allowed = new Set([...extractNumbers(originalTitle), ...extractNumbers(summary), ...chineseNumbers(src)]);
  // 萬/億 scaling variants: 1.7萬 may be rewritten as 17000 and vice versa
  for (const n of [...allowed]) {
    const v = parseFloat(n);
    if (!Number.isFinite(v)) continue;
    if (/萬/.test(src)) { allowed.add(String(v * 10000)); allowed.add(String(v / 10000)); }
    if (/億/.test(src)) { allowed.add(String(v * 100000000)); allowed.add(String(v / 100000000)); }
  }
  return allowed;
}

export function validateRewrittenTitle(rewritten = '', originalTitle = '', summary = '') {
  const t = String(rewritten || '').trim();
  if (t.length < 6 || t.length > 60) return false;
  if (/[！!？?]$/.test(t)) return false;
  if (/[！!]/.test(t)) return false;
  for (const w of REWRITE_BANNED) {
    if (t.includes(w)) return false;
  }
  for (const ch of SIMPLIFIED_MARKERS) {
    if (t.includes(ch)) return false;
  }
  const allowed = allowedNumbers(originalTitle, summary);
  for (const n of extractNumbers(t)) {
    if (!allowed.has(n)) return false;
  }
  return true;
}

const REWRITE_PROMPT = `你是台灣新聞編輯，負責把新聞標題改寫成符合新聞學倫理的平實版本。逐則改寫以下標題，嚴守規則：

1. 交代清楚：誰（用具體名稱或身分，不用「他／她／這名男子」等模糊指稱，除非摘要未具名）、做什麼、結果或影響。
2. 只用原標題與摘要出現的事實，不推論、不補未提及的數字或結論；數字、日期、人名、機構名、比分照錄。
3. 不用情緒與聳動詞：震驚、傻眼、崩潰、怒、狂、狠、爆（爆炸／爆發除外）、驚呆、淚崩、完蛋、沒救、慘死、驚悚。
4. 不用懸念與釣魚手法：曝光、揭密、真相、原因曝光、這招、這東西、背後原因、結局、下場、竟然、沒想到。
5. 不用問句與驚嘆號；不用「網友」反應當新聞主體（除非新聞主體就是輿論反應）。
6. 觀點型標題保留觀點歸屬（「某人認為／指出…」），不把意見寫成事實；批評用中性動詞（批評、質疑、呼籲），不用痛批、怒嗆、開砲。
7. 原標題已平實者，僅微調標點與贅字，不改變用詞與事實。
8. 長度以 12–40 字為原則，最多 48 字；繁體中文、台灣用語；專有名詞與引號內的正式名稱保留。
9. 體育賽事保留比分與勝負；財經保留指數、漲跌與金額數字。
10. 保留原標題的關鍵事實（程度、規模、比較基準、傷亡與影響數字），不得刪減核心資訊；摘要補充的事實可納入，但不得取代原標題主軸。
11. 引號內的煽情引言（如「幕後黑手」「臟器外露」）改寫為事實描述，不保留煽情引言；血腥細節以「身亡／重傷」等中性詞取代。
12. 不用「一次看／懶人包／必知／總整理」等彙整釣魚詞，直接寫出事件本身。

範例：
原標題：台股出現「罕見現象」！阮慕驊訝異密集程度超越金融海嘯：30年沒見過
改寫：阮慕驊：台股近期走勢罕見，密集程度逾30年未見
原標題：獨／台中平價義大利麵「養機場」一中店1月停業！網友：青春的回憶
改寫：台中一中商圈平價義大利麵店「養機場」宣布1月停業
原標題：教召改1年14天挨批評擾民 民進黨團呼籲國防部完善補償機制
改寫：教召改為每年14天引發批評，民進黨團籲國防部完善補償機制
原標題：快訊／高雄驚悚車禍！46歲男路邊卸貨遭夾殺...「臟器外露」慘死
改寫：高雄46歲男子卸貨時遭夾擊身亡
原標題：世界盃5人制棒球賽台灣擊敗勁敵古巴 抱回隊史首冠[影]
改寫：世界盃5人制棒球賽：台灣擊敗古巴，奪隊史首冠
原標題：學者看央行17日升息半碼機率高 房市管制維持審慎基調
改寫：學者：央行17日升息半碼機率高，房市管制維持審慎

回傳純 JSON 陣列（不要 markdown code fence），格式：[{"id":"...","calmTitle":"..."}]
待改寫標題（JSON）：`;

let rewriteCallsToday = 0;
let rewriteEstTokensToday = 0;
let rewriteDayKey = '';
const REWRITE_DAILY_CAP = 400;

const CLICKBAIT_HINT = /[！!？?]|曝|狂|驚|傻眼|網友|真相|下場|竟|獨家|快訊|震撼|神級|懶人包|一次看|這招|背後原因|結局|必看|瘋傳|熱議/;

/**
 * A title is plain when the rule engine found no manipulation tags and the
 * title would pass rewrite validation as its own rewrite. Plain titles
 * skip the LLM entirely (rule-cleaned form is published as-is).
 */
export function isPlainTitle(title = '', summary = '', clickbaitTags = []) {
  const t = String(title || '').trim();
  if (!t) return false;
  if (Array.isArray(clickbaitTags) && clickbaitTags.length > 0) return false;
  if (CLICKBAIT_HINT.test(t)) return false;
  return validateRewrittenTitle(t, t, summary);
}

export function getRewriteUsage() {
  const dayKey = new Date().toISOString().slice(0, 10);
  if (dayKey !== rewriteDayKey) return { callsToday: 0, estTokensToday: 0, dailyCap: REWRITE_DAILY_CAP, day: dayKey };
  return { callsToday: rewriteCallsToday, estTokensToday: rewriteEstTokensToday, dailyCap: REWRITE_DAILY_CAP, day: rewriteDayKey };
}

async function callGeminiJson(prompt) {
  const status = getLlmStatus();
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${status.model}:generateContent?key=${process.env.GEMINI_API_KEY}`;
  const resp = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [{ parts: [{ text: prompt }] }],
      generationConfig: { temperature: 0.2, responseMimeType: 'application/json' }
    })
  });
  if (!resp.ok) {
    const err = new Error(`Gemini HTTP ${resp.status}`);
    err.status = resp.status;
    throw err;
  }
  const data = await resp.json();
  const text = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
  rewriteEstTokensToday += prompt.length + text.length;
  return text;
}

export async function rewriteTitlesBatch(items = []) {
  const status = getLlmStatus();
  const results = new Map();
  if (!status.enabled || status.provider !== 'gemini' || items.length === 0) return results;
  const dayKey = new Date().toISOString().slice(0, 10);
  if (dayKey !== rewriteDayKey) { rewriteDayKey = dayKey; rewriteCallsToday = 0; rewriteEstTokensToday = 0; }

  // Titles still carrying clickbait markers go first so a rate-limit
  // pause never starves the ones readers actually notice.
  const ordered = [...items].sort((a, b) => (CLICKBAIT_HINT.test(b.title) ? 1 : 0) - (CLICKBAIT_HINT.test(a.title) ? 1 : 0));

  const BATCH = 20;
  const batches = [];
  for (let i = 0; i < ordered.length; i += BATCH) batches.push(ordered.slice(i, i + BATCH));

  let cursor = 0;
  let rateLimited = false;
  let pauses = 0;
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function runBatch(batch) {
    const payload = batch.map(it => ({ id: it.id, title: it.title, summary: String(it.summary || '').slice(0, 220) }));
    rewriteCallsToday++;
    const raw = await callGeminiJson(REWRITE_PROMPT + JSON.stringify(payload));
    const parsed = JSON.parse(raw.replace(/```json|```/g, '').trim());
    if (Array.isArray(parsed)) {
      for (const row of parsed) {
        const src = batch.find(b => b.id === row.id);
        if (src && validateRewrittenTitle(row.calmTitle, src.title, src.summary)) {
          results.set(src.id, String(row.calmTitle).trim());
        }
      }
    }
  }
  async function worker() {
    while (cursor < batches.length && !rateLimited) {
      if (rewriteCallsToday >= REWRITE_DAILY_CAP) return;
      const batch = batches[cursor++];
      try {
        await runBatch(batch);
      } catch (e) {
        if (e.status === 429) {
          // Free-tier minute quota: pause once or twice and keep going
          // with this batch instead of abandoning the whole cycle.
          if (pauses < 2) {
            pauses++;
            await sleep(20000);
            try { await runBatch(batch); } catch (e2) { if (e2.status === 429) rateLimited = true; }
          } else {
            rateLimited = true;
          }
        }
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(3, batches.length) }, () => worker()));

  // Retry pass: smaller batches for items the first pass missed (parse gaps)
  const missed = ordered.filter(it => !results.has(it.id));
  if (missed.length > 0 && !rateLimited && rewriteCallsToday < REWRITE_DAILY_CAP) {
    const retryBatches = [];
    for (let i = 0; i < missed.length; i += 8) retryBatches.push(missed.slice(i, i + 8));
    for (const batch of retryBatches) {
      if (rewriteCallsToday >= REWRITE_DAILY_CAP) break;
      const payload = batch.map(it => ({ id: it.id, title: it.title, summary: String(it.summary || '').slice(0, 220) }));
      try {
        rewriteCallsToday++;
        const raw = await callGeminiJson(REWRITE_PROMPT + JSON.stringify(payload));
        const parsed = JSON.parse(raw.replace(/```json|```/g, '').trim());
        if (Array.isArray(parsed)) {
          for (const row of parsed) {
            const src = batch.find(b => b.id === row.id);
            if (src && validateRewrittenTitle(row.calmTitle, src.title, src.summary)) {
              results.set(src.id, String(row.calmTitle).trim());
            }
          }
        }
      } catch (e) {
        if (e.status === 429) break;
      }
    }
  }
  return results;
}
