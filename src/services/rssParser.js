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

const IMAGE_SKIP_PATTERNS = [/logo/i, /avatar/i, /icon/i, /placeholder/i, /noimage/i, /default[-_]?image/i, /tracking/i, /pixel/i, /1x1/i, /spacer/i, /blank\.(gif|png)/i];

function normalizeImageUrl(rawUrl = '', baseLink = '') {
  if (!rawUrl) return '';
  let url = decodeHtmlEntities(String(rawUrl).trim());
  if (!url || url.startsWith('data:')) return '';
  if (url.startsWith('//')) url = `https:${url}`;
  if (!/^https?:\/\//i.test(url)) {
    try {
      url = new URL(url, baseLink).toString();
    } catch {
      return '';
    }
  }
  if (IMAGE_SKIP_PATTERNS.some(re => re.test(url))) return '';
  return url;
}

function extractAttr(tagText = '', attr = '') {
  const m = tagText.match(new RegExp(`${attr}=["']([^"']+)["']`, 'i'));
  return m ? m[1] : '';
}

export function extractImageUrl(block = '', link = '') {
  // media:content (prefer medium="image" or image mime type, largest width when known)
  const mediaContents = block.match(/<media:content\b[^>]*>/gi) || [];
  let bestMedia = '';
  let bestWidth = -1;
  for (const tag of mediaContents) {
    const medium = extractAttr(tag, 'medium');
    const type = extractAttr(tag, 'type');
    if (medium && medium !== 'image') continue;
    if (type && !/^image\//i.test(type)) continue;
    const url = normalizeImageUrl(extractAttr(tag, 'url'), link);
    if (!url) continue;
    const width = Number(extractAttr(tag, 'width')) || 0;
    if (width > bestWidth) {
      bestWidth = width;
      bestMedia = url;
    }
  }
  if (bestMedia) return bestMedia;

  const mediaThumb = block.match(/<media:thumbnail\b[^>]*>/i);
  if (mediaThumb) {
    const url = normalizeImageUrl(extractAttr(mediaThumb[0], 'url'), link);
    if (url) return url;
  }

  // enclosure / Atom link rel="enclosure" with image type
  const enclosures = block.match(/<(?:enclosure|link)\b[^>]*>/gi) || [];
  for (const tag of enclosures) {
    const type = extractAttr(tag, 'type');
    if (!/^image\//i.test(type)) continue;
    const url = normalizeImageUrl(extractAttr(tag, 'url') || extractAttr(tag, 'href'), link);
    if (url) return url;
  }

  const itunesImage = block.match(/<itunes:image\b[^>]*>/i);
  if (itunesImage) {
    const url = normalizeImageUrl(extractAttr(itunesImage[0], 'href'), link);
    if (url) return url;
  }

  // First meaningful <img> inside content:encoded / description / content
  const imgTags = block.match(/<img\b[^>]*>/gi) || [];
  for (const tag of imgTags) {
    const width = Number(extractAttr(tag, 'width')) || 0;
    const height = Number(extractAttr(tag, 'height')) || 0;
    if ((width > 0 && width <= 2) || (height > 0 && height <= 2)) continue;
    const src = extractAttr(tag, 'src') || extractAttr(tag, 'data-src');
    const url = normalizeImageUrl(src, link);
    if (url) return url;
  }

  return '';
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

export function parseFeedXml(xmlText = '', source = {}) {
  if (!xmlText || typeof xmlText !== 'string') return [];

  // Google News sitemap format (<urlset> with <news:title>)
  if (/<urlset[\s>]/i.test(xmlText)) {
    return parseNewsSitemap(xmlText);
  }

  const blocks = xmlText.match(/<(item|entry)(?:\s[^>]*)?>[\s\S]*?<\/\1>/gi) || [];
  const items = [];

  for (const block of blocks) {
    const isAtom = /^<entry/i.test(block);
    const rawTitle = stripHtml(extractTag(block, 'title'));
    let link = isAtom ? extractAtomLink(block) : decodeHtmlEntities(extractTag(block, 'link').trim());

    if (!rawTitle || !link || !/^https?:\/\//i.test(link)) {
      continue;
    }

    // Bing News RSS: decode the apiclick redirect to the real article URL and
    // keep only items from the intended outlet.
    if (link.includes('bing.com/news/apiclick')) {
      try {
        const real = new URL(link).searchParams.get('url');
        if (real) link = real;
      } catch { /* keep original link */ }
    }
    if (source.bingFilter) {
      const bingSource = stripHtml(extractTag(block, 'News:Source'));
      if (!bingSource.includes(source.bingFilter)) continue;
    }
    if (source.bingFilterHost) {
      try {
        if (new URL(link).hostname !== source.bingFilterHost) continue;
      } catch { continue; }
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

    const categories = [...extractAllTags(block, 'category'), ...extractAllTags(block, 'dc:subject')];

    let title = rawTitle;
    let cleanSummary = summary;
    if (source.googleNews) {
      // Google News titles carry " - 媒體名" (sometimes " - 分類 - 媒體名") suffixes
      title = title.replace(/\s*-\s*[^-]{2,14}$/, '').replace(/\s*-\s*[^-]{2,14}$/, '').trim() || rawTitle;
      if (cleanSummary.startsWith(rawTitle.slice(0, 20))) cleanSummary = '';
      if (cleanSummary.length < 30) cleanSummary = '';
    }

    items.push({
      title,
      link,
      summary: cleanSummary,
      publishedAt,
      author,
      categories,
      imageUrl: extractImageUrl(block, link)
    });
  }

  return items;
}

/**
 * Parse a Google News sitemap (<urlset> with <news:title> / <news:publication_date>)
 */
export function parseNewsSitemap(xmlText = '') {
  const blocks = xmlText.match(/<url(?:\s[^>]*)?>[\s\S]*?<\/url>/gi) || [];
  const items = [];
  for (const block of blocks) {
    const title = stripHtml(extractTag(block, 'news:title'));
    const link = decodeHtmlEntities(extractTag(block, 'loc').trim());
    if (!title || !link || !/^https?:\/\//i.test(link)) continue;
    const rawDate = extractTag(block, 'news:publication_date') || extractTag(block, 'lastmod');
    const imgLoc = extractTag(block, 'image:loc');
    items.push({
      title,
      link,
      summary: '',
      publishedAt: parseDateSafe(rawDate),
      author: '',
      categories: [],
      imageUrl: imgLoc ? decodeHtmlEntities(imgLoc.trim()) : ''
    });
  }
  items.sort((a, b) => new Date(b.publishedAt) - new Date(a.publishedAt));
  return items;
}

export async function fetchFeed(source, timeoutMs = 8000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  // Bing News returns an empty channel for zh-TW market requests; omit the
  // language header for Bing so its default market serves the results.
  const isBing = source.url.includes('bing.com');
  const headers = isBing
    ? {
        'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
        'Accept': '*/*'
      }
    : {
        'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
        'Accept': 'application/rss+xml, application/atom+xml, application/xml, text/xml, */*',
        'Accept-Language': 'zh-TW,zh;q=0.9,en;q=0.8'
      };
  try {
    const res = await fetch(source.url, {
      signal: ctrl.signal,
      headers
    });
    if (!res.ok) {
      return { source, items: [], error: `HTTP ${res.status}` };
    }
    const xml = await res.text();
    const items = parseFeedXml(xml, source);
    if (items.length === 0 && (source.bingFilter || source.bingFilterHost)) {
      // Bing sometimes returns an empty channel under rapid requests; retry once.
      await new Promise(r => setTimeout(r, 1500));
      const retry = await fetch(source.url, {
        headers,
        signal: AbortSignal.timeout(8000)
      });
      if (retry.ok) {
        const retryItems = parseFeedXml(await retry.text(), source);
        if (retryItems.length) return { source, items: retryItems, error: null };
      }
    }
    return { source, items, error: null };
  } catch (err) {
    return { source, items: [], error: err.message || 'fetch failed' };
  } finally {
    clearTimeout(timer);
  }
}
