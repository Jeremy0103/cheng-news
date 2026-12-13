/**
 * 輕量且強健的 RSS 2.0 / RDF / Atom XML 解析器
 * 專為處理台灣各大新聞台常見格式差異（CDATA、空白預留項目、非常規日期格式、Atom author）設計。
 */

const ENTITY_MAP = {
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&apos;': "'",
  '&nbsp;': ' ',
  '&#39;': "'"
};

export function decodeHtmlEntities(str = '') {
  if (!str) return '';
  return str
    .replace(/&(amp|lt|gt|quot|apos|nbsp|#39);/g, m => ENTITY_MAP[m] || m)
    .replace(/&#(\d+);/g, (_, num) => {
      const code = Number(num);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    })
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    });
}

export function stripCdata(str = '') {
  return str.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').trim();
}

export function stripHtml(str = '') {
  if (!str) return '';
  const cleaned = decodeHtmlEntities(stripCdata(str))
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/《詳全文\.\.\.》|繼續閱讀|點我觀看完整報導/g, '')
    .replace(/[ \t\u3000]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n')
    .trim();
  return cleaned;
}

function extractTag(block, tagName) {
  const escaped = tagName.replace(':', '\\:');
  const re = new RegExp(`<${escaped}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${escaped}>`, 'i');
  const m = block.match(re);
  return m ? stripCdata(m[1]) : '';
}

function extractAllTags(block, tagName) {
  const escaped = tagName.replace(':', '\\:');
  const re = new RegExp(`<${escaped}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${escaped}>`, 'gi');
  const out = [];
  let m;
  while ((m = re.exec(block)) !== null) {
    const val = stripHtml(m[1]);
    if (val) out.push(val);
  }
  return out;
}

function extractAtomLink(block) {
  const altMatch = block.match(/<link[^>]*rel=["']alternate["'][^>]*href=["']([^"']+)["'][^>]*\/?>/i)
    || block.match(/<link[^>]*href=["']([^"']+)["'][^>]*rel=["']alternate["'][^>]*\/?>/i)
    || block.match(/<link[^>]*href=["']([^"']+)["'][^>]*\/?>/i);
  if (altMatch) return decodeHtmlEntities(altMatch[1].trim());
  const textLink = extractTag(block, 'link');
  return decodeHtmlEntities(textLink.trim());
}

export function parseDateSafe(rawDate) {
  if (!rawDate) return new Date().toISOString();
  const normalized = rawDate
    .replace(/,\s*(\d)/, ', $1')
    .replace(/\s+/g, ' ')
    .trim();
  const ts = Date.parse(normalized);
  if (!Number.isNaN(ts) && ts > Date.parse('2020-01-01T00:00:00Z')) {
    return new Date(ts).toISOString();
  }
  return new Date().toISOString();
}

export function parseFeedXml(xmlText = '') {
  if (!xmlText || typeof xmlText !== 'string') return [];

  const blocks = xmlText.match(/<(item|entry)(?:\s[^>]*)?>[\s\S]*?<\/\1>/gi) || [];
  const items = [];

  for (const block of blocks) {
    const isAtom = /^<entry/i.test(block);
    const rawTitle = stripHtml(extractTag(block, 'title'));
    const link = isAtom ? extractAtomLink(block) : decodeHtmlEntities(extractTag(block, 'link').trim());

    if (!rawTitle || !link || !/^https?:\/\//i.test(link)) {
      continue;
    }

    const rawDesc = isAtom
      ? (extractTag(block, 'summary') || extractTag(block, 'content'))
      : (extractTag(block, 'description') || extractTag(block, 'content:encoded'));
    const summary = stripHtml(rawDesc);

    const rawDate = isAtom
      ? (extractTag(block, 'published') || extractTag(block, 'updated'))
      : (extractTag(block, 'pubDate') || extractTag(block, 'dc:date'));
    const publishedAt = parseDateSafe(rawDate);

    // Author extraction (Atom <author><name>, RSS <dc:creator>, <author>)
    let author = '';
    const authorBlock = extractTag(block, 'author');
    if (authorBlock) {
      const innerName = extractTag(authorBlock, 'name');
      author = stripHtml(innerName || authorBlock);
    }
    if (!author) {
      author = stripHtml(extractTag(block, 'dc:creator'));
    }

    const categories = extractAllTags(block, 'category');

    items.push({
      title: rawTitle,
      link,
      summary,
      publishedAt,
      author,
      categories
    });
  }

  return items;
}

export async function fetchFeed(source, timeoutMs = 8000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(source.url, {
      signal: ctrl.signal,
      headers: {
        'User-Agent': 'ChengNews/1.0 (+https://chengnews.local; Public-Interest News Aggregator)',
        'Accept': 'application/rss+xml, application/atom+xml, application/xml, text/xml, */*'
      }
    });
    if (!res.ok) {
      return { source, items: [], error: `HTTP ${res.status}` };
    }
    const xml = await res.text();
    const items = parseFeedXml(xml);
    return { source, items, error: null };
  } catch (err) {
    return { source, items: [], error: err.message || 'fetch failed' };
  } finally {
    clearTimeout(timer);
  }
}
