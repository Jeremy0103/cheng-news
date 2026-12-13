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
