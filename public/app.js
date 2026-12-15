/**
 * 澄訊 CHENG NEWS — 前端應用主邏輯（串接真實後端 SQLite & 台灣多光譜 RSS API）
 */

const SPECIAL_TABS = [
  { id: 'weekly', label: '每週專題', group: 'special' },
  { id: 'journalists', label: '優質記者', group: 'special' },
  { id: 'analyzer', label: '新聞卸妝室', group: 'special' },
  { id: 'about', label: '關於澄訊', group: 'special' }
];

const CATEGORY_HUES = {
  politics: 222, finance: 160, world: 262, tech: 199, env: 130,
  education: 36, sports: 12, culture: 322, local: 84, home: 222
};

const ANALYZER_PRESETS = [
  {
    id: 'p1',
    label: '案例 1：抄社群充民意農場文',
    title: '全網氣炸！他去夜市買這東西結帳驚呆　網怒喊：國旅真的沒救了',
    body: '近日有網友在 Threads 發文抱怨，週末到南部某觀光夜市買了一份烤魷魚，結帳時竟然要價 200 元，讓他當場嚇傻直呼太扯。貼文曝光後瞬間引發全網暴動，不少網友紛紛留言痛批「難怪大家都出國」、「國旅真的沒救了」、「根本把台灣人當盤子」。不過也有知情人士透露，近期原物料確實漲價。'
  },
  {
    id: 'p2',
    label: '案例 2：政治口水衝突標題',
    title: '快訊／在野黨再度大暴走！綠委痛批掏空台灣　藍委反嗆執政無能現場戰翻',
    body: '立法院今日審查年度預算案，朝野再度爆發激烈口角衝突。某陣營立委痛批對手提案根本是惡意杯葛、掏空國家未來，現場氣氛火爆。據了解，雙方協商破局，不少網友看直播後怒轟浪費納稅人的錢。'
  },
  {
    id: 'p3',
    label: '案例 3：高查證品質報導（對照組）',
    title: '彰化縣推動跨校共聘師資試辦滿一年：6 所偏鄉高中多元選修開課數增加 35%',
    body: '根據彰化縣教育處公布的年度評估報告，針對 6 所非都會區高中試辦的「跨校巡迴共聘」制度，已讓程式設計、第二外語等選修課開課數成長 35%。記者實地訪談 3 所學校校長與 8 名修課學生，學生表示課程選擇變多，然而跨校教師也指出巡迴交通時間壓縮備課彈性，建議下學年增設線上混成輔助時數。'
  }
];

const state = {
  activeTab: 'home',
  categories: [],
  followedJournalists: new Set(),
  bookmarkedArticles: new Set(),
  showClickbait: false,
  onlyTopJournalists: true,
  onlyFollowed: false,
  sortMode: 'quality',
  searchQuery: '',
  searchLabel: '',
  topicMode: false,
  topicPrevFilters: null,
  journalistBeat: 'all',
  weeklyOnlySaved: false,
  metaStats: { articlesCount: 0, noiseCount: 0, journalistsCount: 0, clustersCount: 0 },
  lastRun: null,
  llm: null,
  analyzerMode: 'url',
  analyzerPresetUrl: '',
  analyzerTitle: ANALYZER_PRESETS[0].title,
  analyzerBody: ANALYZER_PRESETS[0].body,
  analyzerResult: null,
  analyzerError: '',
  analyzerLoading: false,
  eventFollows: [],
  followedClusterIds: new Set(),
  unseenTotal: 0,
  pushState: 'unknown',
  theme: localStorage.getItem('cheng_theme') || 'light',
  syncEvents: [],
  syncStatus: 'local',
  syncLastAt: 0
};

// =========================================================================
// CROSS-DEVICE SYNC (sync code → Cloudflare KV store)
// The code is the key: lists are stored under SHA-256(code) in the
// cheng-sync Worker. The raw code never leaves the device except in the
// user's own sync link.
// =========================================================================
const SYNC_BASE = 'https://cheng-sync.tongki-id.workers.dev';
const SYNC_CODE_KEY = 'cheng_sync_code';
const SYNC_DATA_KEY = 'cheng_sync_data';
const SYNC_MIGRATED_KEY = 'cheng_sync_migrated';

function emptySyncData() {
  return { version: 1, journalists: [], events: [], bookmarks: [], removed: { journalists: {}, events: {}, bookmarks: {} } };
}

let syncData = emptySyncData();
try {
  const cached = JSON.parse(localStorage.getItem(SYNC_DATA_KEY) || 'null');
  if (cached && cached.version === 1) syncData = cached;
} catch { /* fresh start */ }

function getSyncCode() {
  return localStorage.getItem(SYNC_CODE_KEY) || '';
}

function normalizeSyncCode(code) {
  return String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function formatSyncCode(code) {
  const n = normalizeSyncCode(code);
  return n.replace(/(.{4})(?=.)/g, '$1-');
}

function generateSyncCode() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return [...bytes].map(b => alphabet[b % alphabet.length]).join('');
}

async function syncKeyFor(code) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`cheng-news:${normalizeSyncCode(code)}`));
  return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('');
}

function mergeSyncData(a, b) {
  const out = emptySyncData();
  const mergeList = (la, lb, removed, keyOf) => {
    const map = new Map();
    for (const item of [...(la || []), ...(lb || [])]) {
      const k = keyOf(item);
      const prev = map.get(k);
      if (!prev || (item.at || item.followedAt || 0) >= (prev.at || prev.followedAt || 0)) map.set(k, item);
    }
    return [...map.entries()]
      .filter(([k, item]) => !(removed[k] && removed[k] >= (item.at || item.followedAt || 0)))
      .map(([, item]) => item);
  };
  for (const coll of ['journalists', 'events', 'bookmarks']) {
    out.removed[coll] = { ...(a.removed?.[coll] || {}) };
    for (const [k, ts] of Object.entries(b.removed?.[coll] || {})) {
      out.removed[coll][k] = Math.max(out.removed[coll][k] || 0, ts);
    }
  }
  out.journalists = mergeList(a.journalists, b.journalists, out.removed.journalists, i => i.id);
  out.bookmarks = mergeList(a.bookmarks, b.bookmarks, out.removed.bookmarks, i => i.id);
  out.events = mergeList(a.events, b.events, out.removed.events, i => i.key);
  return out;
}

function applySyncToState() {
  state.followedJournalists = new Set(syncData.journalists.map(j => j.id));
  state.bookmarkedArticles = new Set(syncData.bookmarks.map(b => b.id));
  state.syncEvents = syncData.events;
  state.followedClusterIds = new Set(syncData.events.map(e => e.clusterId).filter(Boolean));
  const fb = document.getElementById('followedCountBadge');
  if (fb) fb.textContent = state.followedJournalists.size;
  const sb = document.getElementById('savedCountBadge');
  if (sb) sb.textContent = state.bookmarkedArticles.size;
}

function saveSyncLocal() {
  localStorage.setItem(SYNC_DATA_KEY, JSON.stringify(syncData));
  applySyncToState();
}

let syncPushTimer = null;
function scheduleSyncPush() {
  saveSyncLocal();
  if (!getSyncCode()) return;
  clearTimeout(syncPushTimer);
  syncPushTimer = setTimeout(pushSync, 800);
}

async function pushSync() {
  const code = getSyncCode();
  if (!code) return;
  try {
    const key = await syncKeyFor(code);
    const res = await fetch(`${SYNC_BASE}/v1/${key}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(syncData)
    });
    if (res.ok) {
      state.syncStatus = 'synced';
      state.syncLastAt = Date.now();
    } else {
      state.syncStatus = 'error';
    }
  } catch {
    state.syncStatus = 'error';
  }
}

async function pullSync() {
  const code = getSyncCode();
  if (!code) return false;
  try {
    const key = await syncKeyFor(code);
    const res = await fetch(`${SYNC_BASE}/v1/${key}`);
    if (!res.ok) { state.syncStatus = 'error'; return false; }
    const body = await res.json();
    if (body.found && body.data) {
      syncData = mergeSyncData(syncData, body.data);
      saveSyncLocal();
      state.syncStatus = 'synced';
      state.syncLastAt = Date.now();
      return true;
    }
    state.syncStatus = 'synced';
    state.syncLastAt = Date.now();
    return false;
  } catch {
    state.syncStatus = 'error';
    return false;
  }
}

async function refreshPushFollows() {
  try {
    if (!('serviceWorker' in navigator)) return;
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription();
    if (!sub) return;
    await api('/api/push/subscribe', { method: 'POST', body: JSON.stringify({ subscription: sub.toJSON(), follows: state.syncEvents }) });
  } catch { /* non-critical */ }
}

function mutateSync(mutator) {
  mutator(syncData);
  scheduleSyncPush();
  refreshPushFollows();
}

function openSyncPanel() {
  const code = getSyncCode();
  const statusText = !code
    ? '尚未設定同步碼：目前名單只存在這台裝置。'
    : state.syncStatus === 'synced'
      ? `已同步${state.syncLastAt ? `（${formatRelativeTime(new Date(state.syncLastAt).toISOString())}）` : ''}`
      : '同步連線異常，名單仍保存在這台裝置，稍後會自動重試。';
  const html = `
    <div style="display:flex;flex-direction:column;gap:14px;">
      <p style="font-size:14px;line-height:1.7;">同步碼讓你的追蹤事件、追蹤記者與稍後讀名單在不同裝置間自動同步，不需要註冊帳號。同步碼就是鑰匙，請妥善保存，不要公開分享。</p>
      <div class="time-label" style="font-size:13px;">狀態：${escapeHtml(statusText)}</div>
      ${code ? `
        <div>
          <div class="time-label" style="font-size:12px;margin-bottom:6px;">你的同步碼</div>
          <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
            <code id="syncCodeText" style="font-size:17px;letter-spacing:1px;padding:8px 12px;border:1px solid var(--border);border-radius:8px;">${escapeHtml(formatSyncCode(code))}</code>
            <button class="btn btn-sm" id="btnCopySyncCode">複製同步碼</button>
            <button class="btn btn-sm" id="btnCopySyncLink">複製同步連結</button>
          </div>
          <div class="time-label" style="font-size:12px;margin-top:6px;">在另一台裝置打開同步連結，或在下方輸入同步碼，名單就會接上。</div>
        </div>
      ` : `
        <button class="btn btn-primary" id="btnCreateSyncCode">產生同步碼並開始同步</button>
      `}
      <div>
        <div class="time-label" style="font-size:12px;margin-bottom:6px;">已經有同步碼？在此輸入連結這台裝置</div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <input id="syncCodeInput" class="text-input" style="flex:1;min-width:180px;" placeholder="例如 AB3D-EF5G-HJ7K-MN9P" autocomplete="off" />
          <button class="btn" id="btnLinkSyncCode">連結同步碼</button>
        </div>
      </div>
      ${code ? '<button class="btn btn-sm" id="btnResetSyncCode" style="align-self:flex-start;">換一組新同步碼（舊碼立即失效）</button>' : ''}
    </div>`;
  openOverlay('跨裝置同步', html);

  const copyText = async (text, okMsg) => {
    try { await navigator.clipboard.writeText(text); showToast(okMsg); }
    catch { showToast('複製失敗，請手動選取文字複製'); }
  };
  document.getElementById('btnCopySyncCode')?.addEventListener('click', () => copyText(formatSyncCode(getSyncCode()), '同步碼已複製'));
  document.getElementById('btnCopySyncLink')?.addEventListener('click', () => copyText(`${location.origin}${location.pathname}?sync=${normalizeSyncCode(getSyncCode())}`, '同步連結已複製'));
  document.getElementById('btnCreateSyncCode')?.addEventListener('click', async () => {
    localStorage.setItem(SYNC_CODE_KEY, generateSyncCode());
    await pushSync();
    showToast('同步碼已建立，名單開始同步');
    openSyncPanel();
  });
  document.getElementById('btnLinkSyncCode')?.addEventListener('click', async () => {
    const input = document.getElementById('syncCodeInput');
    const code2 = normalizeSyncCode(input?.value || '');
    if (code2.length < 12) { showToast('同步碼格式不正確，請確認後再試'); return; }
    localStorage.setItem(SYNC_CODE_KEY, code2);
    await pullSync();
    await pushSync();
    await refreshEventFollows();
    showToast('已連結同步碼，名單同步完成');
    renderCurrentView();
    openSyncPanel();
  });
  document.getElementById('btnResetSyncCode')?.addEventListener('click', async () => {
    localStorage.setItem(SYNC_CODE_KEY, generateSyncCode());
    await pushSync();
    showToast('已換新同步碼，請在其他裝置重新輸入');
    openSyncPanel();
  });
}

// =========================================================================
// UTILITIES
// =========================================================================
function escapeHtml(str = '') {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatRelativeTime(iso) {
  if (!iso) return '';
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return iso;
  const diffMin = Math.floor((Date.now() - ts) / 60000);
  if (diffMin < 1) return '剛剛';
  if (diffMin < 60) return `${diffMin} 分鐘前`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr} 小時前`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay <= 7) return `${diffDay} 天前`;
  return new Date(ts).toLocaleDateString('zh-TW', { month: 'numeric', day: 'numeric' });
}

function showToast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(window.__toastTimer);
  window.__toastTimer = setTimeout(() => el.classList.add('hidden'), 2600);
}

async function api(url, opts = {}) {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
    ...opts
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

function applyTheme() {
  document.documentElement.setAttribute('data-theme', state.theme);
  const btn = document.getElementById('btnThemeToggle');
  if (btn) btn.textContent = state.theme === 'dark' ? '日間模式' : '夜間模式';
}

function buildRadarSVG(metrics) {
  const labels = [
    { text: '一手查證', val: metrics.verify },
    { text: '標題誠實', val: metrics.title },
    { text: '平衡脈絡', val: metrics.balance },
    { text: '公共文化', val: metrics.publicVal },
    { text: '路線深耕', val: metrics.depth }
  ];
  const cx = 148, cy = 128, r = 74;
  const step = (Math.PI * 2) / 5;
  const start = -Math.PI / 2;
  const pt = (i, ratio) => {
    const a = start + i * step;
    return [cx + Math.cos(a) * r * ratio, cy + Math.sin(a) * r * ratio];
  };

  const grids = [0.25, 0.5, 0.75, 1].map(lv => {
    const pts = labels.map((_, i) => pt(i, lv).map(n => n.toFixed(1)).join(',')).join(' ');
    return `<polygon points="${pts}" fill="none" stroke="var(--border-strong)" stroke-width="1" />`;
  }).join('');

  const axes = labels.map((_, i) => {
    const [x, y] = pt(i, 1);
    return `<line x1="${cx}" y1="${cy}" x2="${x.toFixed(1)}" y2="${y.toFixed(1)}" stroke="var(--border-strong)" stroke-width="1" />`;
  }).join('');

  const poly = labels.map((l, i) => pt(i, l.val / 100).map(n => n.toFixed(1)).join(',')).join(' ');
  const dots = labels.map((l, i) => {
    const [x, y] = pt(i, l.val / 100);
    return `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="3.5" fill="var(--primary)" />`;
  }).join('');

  const texts = labels.map((l, i) => {
    const [x, y] = pt(i, 1.3);
    const anchor = Math.abs(x - cx) < 12 ? 'middle' : (x > cx ? 'start' : 'end');
    const dy = y < cy - 50 ? -2 : (y > cy + 50 ? 10 : 4);
    return `<text x="${x.toFixed(1)}" y="${(y + dy).toFixed(1)}" text-anchor="${anchor}" fill="var(--fg)" font-size="12" font-weight="600">${l.text} ${l.val}</text>`;
  }).join('');

  return `
    <svg viewBox="0 0 296 256" style="width:100%;max-width:296px;display:block;margin:0 auto;" role="img" aria-label="記者五維度專業工法雷達圖">
      ${grids}${axes}
      <polygon points="${poly}" fill="color-mix(in srgb, var(--primary) 22%, transparent)" stroke="var(--primary)" stroke-width="2" />
      ${dots}${texts}
    </svg>
  `;
}

// =========================================================================
// BOOTSTRAP & META
// =========================================================================
async function loadMeta() {
  const data = await api('/api/meta');
  state.categories = data.categories;
  // One-time migration: seed the sync store from the legacy server-side lists.
  if (!localStorage.getItem(SYNC_MIGRATED_KEY)) {
    const now = Date.now();
    const legacy = emptySyncData();
    legacy.journalists = (data.followedJournalists || []).map(id => ({ id, at: now }));
    legacy.bookmarks = (data.bookmarkedArticles || []).map(id => ({ id, at: now }));
    legacy.events = (data.legacyEventFollows || []).map(e => ({ ...e, followedAt: e.followedAt || now }));
    syncData = mergeSyncData(syncData, legacy);
    localStorage.setItem(SYNC_MIGRATED_KEY, '1');
    saveSyncLocal();
    if (getSyncCode()) scheduleSyncPush();
  }
  applySyncToState();
  state.metaStats = data.stats;
  state.sourcesCount = data.sourcesCount;
  state.demoExample = data.demoExample || null;
  state.lastRun = data.lastRun;
  state.llm = data.llm;

  document.getElementById('headerNoiseCount').textContent = state.metaStats.noiseCount;
  document.getElementById('followedCountBadge').textContent = state.followedJournalists.size;
  document.getElementById('savedCountBadge').textContent = state.bookmarkedArticles.size;

  const btnFollow = document.getElementById('btnFollowedFeed');
  btnFollow.classList.toggle('active', state.onlyFollowed);

  const lastSyncStr = state.lastRun ? formatRelativeTime(state.lastRun.finished_at) : '尚未同步';
  document.getElementById('footerStatusText').textContent =
    `已串接 ${data.sourcesCount} 個台灣公開新聞源｜現存 ${state.metaStats.articlesCount} 篇入選報導、${state.metaStats.journalistsCount} 位具名記者、${state.metaStats.clustersCount} 組跨媒體對照事件｜最近同步：${lastSyncStr}｜語意引擎：${state.llm.provider}`;
}

function renderNav() {
  const nav = document.getElementById('mainNav');
  const allTabs = [...state.categories, ...SPECIAL_TABS];
  let html = '';
  allTabs.forEach((tab, idx) => {
    const prev = allTabs[idx - 1];
    if (prev && prev.group !== tab.group && (tab.group === 'soft' || tab.group === 'special')) {
      html += `<span class="nav-divider"></span>`;
    }
    html += `<button class="nav-tab ${state.activeTab === tab.id ? 'active' : ''}" data-tab="${tab.id}">${escapeHtml(tab.label)}</button>`;
  });
  nav.innerHTML = html;
  // Hide the scroll arrow when every tab already fits (desktop).
  const wrap = nav.closest('.main-nav-wrap');
  if (wrap) {
    const fits = nav.scrollWidth <= nav.clientWidth + 1;
    wrap.classList.toggle('nav-fits', fits);
    if (!fits) nav.querySelector('.nav-tab.active')?.scrollIntoView({ inline: 'nearest', block: 'nearest' });
  } else {
    nav.querySelector('.nav-tab.active')?.scrollIntoView({ inline: 'nearest', block: 'nearest' });
  }
  nav.querySelectorAll('.nav-tab').forEach(btn => {
    btn.addEventListener('click', () => {
      state.activeTab = btn.dataset.tab;
      state.onlyFollowed = false;
      state.weeklyOnlySaved = false;
      document.getElementById('btnFollowedFeed').classList.remove('active');
      renderNav();
      renderCurrentView();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });
  });
}

// =========================================================================
// ARTICLE CARD COMPONENT
// =========================================================================
function thumbHtml(a, cls = 'card-thumb') {
  if (a.imageUrl) {
    return `<img class="${cls}" src="${escapeHtml(a.imageUrl)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.outerHTML='<div class=\\'${cls} thumb-placeholder\\' style=\\'--h:${CATEGORY_HUES[a.category] || 222}\\'><span>${escapeHtml(a.categoryLabel)}</span></div>'" />`;
  }
  return `<div class="${cls} thumb-placeholder" style="--h:${CATEGORY_HUES[a.category] || 222}"><span>${escapeHtml(a.categoryLabel)}</span></div>`;
}

function verifyBadgeHtml(a) {
  const sb = a.sourceBreakdown || {};
  const verifyPct = (sb.primary || 0) + (sb.official || 0);
  if (a.clusterOutletCount >= 2) {
    return `<span class="badge badge-primary">同一事件・${a.clusterOutletCount} 家媒體對照</span>`;
  }
  if (verifyPct >= 80) return `<span class="badge badge-success" title="依據組成：一手採訪與官方資料合計 ${verifyPct}%">查證完整</span>`;
  if (verifyPct >= 60) return `<span class="badge badge-success" title="依據組成：一手採訪與官方資料合計 ${verifyPct}%">查證多數</span>`;
  return `<span class="badge badge-neutral" title="依據組成：一手採訪與官方資料合計 ${verifyPct}%">查證有限</span>`;
}

function groupClusterItems(items) {
  const seenClusters = new Set();
  const grouped = [];
  for (const item of items) {
    if (item.clusterId && item.clusterOutletCount >= 2) {
      if (seenClusters.has(item.clusterId)) continue;
      seenClusters.add(item.clusterId);
    }
    grouped.push(item);
  }
  return grouped;
}

function stripDateline(text = '') {
  return String(text).replace(/^[（(][^）)]{4,40}[）)]/, '').trim();
}

function articleShareUrl(articleId) {
  return `${window.location.origin}/a/${articleId}`;
}

function shareButtonsHtml(a) {
  const shareUrl = encodeURIComponent(articleShareUrl(a.id));
  const shareText = encodeURIComponent(`${a.calmTitle}｜澄訊 CHENG NEWS`);
  return `
    <div class="share-row">
      <span class="share-label">分享這則新聞：</span>
      <a class="btn btn-sm share-line" href="https://social-plugins.line.me/lineit/share?url=${shareUrl}" target="_blank" rel="noopener noreferrer">LINE</a>
      <a class="btn btn-sm share-fb" href="https://www.facebook.com/sharer/sharer.php?u=${shareUrl}" target="_blank" rel="noopener noreferrer">Facebook</a>
      <a class="btn btn-sm" href="https://www.threads.net/intent/post?text=${shareText}%20${shareUrl}" target="_blank" rel="noopener noreferrer">Threads</a>
      <button class="btn btn-sm" data-copy-link="${a.id}">複製連結</button>
    </div>
  `;
}

function renderArticleCard(a) {
  const hasClickbait = a.clickbaitTags && a.clickbaitTags.length > 0;
  const isFollowed = a.journalistId && state.followedJournalists.has(a.journalistId);

  return `
    <article class="card article-card" data-article-id="${a.id}">
      ${thumbHtml(a)}
      <div style="display:flex;flex-direction:column;gap:9px;">
        <div class="card-meta">
          <div class="card-meta-left">
            <span class="cat-label">${escapeHtml(a.categoryLabel)}</span>
            <span class="time-label">${formatRelativeTime(a.publishedAt)}</span>
            ${verifyBadgeHtml(a)}
          </div>
          <span class="time-label tabular">約 ${a.readMinutes} 分鐘</span>
        </div>

        <h3 class="article-title">${escapeHtml(a.calmTitle)}</h3>

        ${state.showClickbait ? `
          <div class="clickbait-box">
            <div class="clickbait-label">${hasClickbait ? '原媒體標題（偵測到聳動／釣魚手法）：' : '原媒體標題：'}</div>
            <p class="${hasClickbait ? 'clickbait-orig' : 'time-label'}" style="margin:0;font-size:12px;">${escapeHtml(a.originalTitle)}</p>
            ${hasClickbait ? `<div class="tag-row">${a.clickbaitTags.map(t => `<span class="badge badge-error">${escapeHtml(t)}</span>`).join('')}</div>` : ''}
          </div>
        ` : ''}

        <p class="article-summary">${escapeHtml(a.summary)}</p>
      </div>

      <div class="card-footer">
        ${!a.isAnonymous && a.journalistId ? `
          <button class="journalist-chip" data-journalist-id="${a.journalistId}">
            <span class="avatar">${escapeHtml(a.journalistName.slice(0, 1))}</span>
            <span>
              <strong>${escapeHtml(a.journalistName)}</strong>
              <span class="time-label">・${escapeHtml(a.outlet)}</span>
            </span>
            ${a.journalistScore ? `<span class="badge badge-success tabular" title="記者專業評分（查證、標題誠實、平衡、公共價值、深耕五維，經篇數校正）">專業評分 ${a.journalistScore}</span>` : ''}
          </button>
          <button class="btn btn-sm ${isFollowed ? 'btn-primary' : ''}" data-follow-id="${a.journalistId}">
            ${isFollowed ? '已追蹤' : '＋追蹤'}
          </button>
        ` : `
          <span class="time-label">${escapeHtml(a.outlet)}・<span class="badge badge-neutral">未具名單位</span></span>
        `}
        ${a.clusterId ? `<button class="btn btn-sm follow-event-btn ${state.followedClusterIds.has(a.clusterId) ? 'btn-primary' : ''}" data-follow-cluster="${a.clusterId}" title="有新報導時通知你">${state.followedClusterIds.has(a.clusterId) ? '已追蹤這件事' : '追蹤這件事'}</button>` : ''}
      </div>
    </article>
  `;
}

function renderControlBar() {
  return `
    <div class="control-bar">
      <div class="control-group">
        <label class="toggle-chip">
          <input id="toggleClickbait" type="checkbox" ${state.showClickbait ? 'checked' : ''} />
          <span>對照原媒體標題與釣魚手法</span>
        </label>
        <label class="toggle-chip">
          <input id="toggleTopJ" type="checkbox" ${state.onlyTopJournalists ? 'checked' : ''} />
          <span>僅顯示具名記者（專業 80 分+）</span>
        </label>
        <span class="sort-group" role="group" aria-label="排序方式">
          <button class="btn btn-sm ${state.sortMode === 'quality' ? 'btn-primary' : ''}" data-sort-mode="quality">品質優先</button>
          <button class="btn btn-sm ${state.sortMode === 'time' ? 'btn-primary' : ''}" data-sort-mode="time">最新優先</button>
        </span>
        ${state.onlyFollowed ? `
          <button id="btnClearFollowed" class="btn btn-primary btn-sm">目前瀏覽：已追蹤記者流 ✕</button>
        ` : ''}
      </div>
      <div class="rank-hint">${state.sortMode === 'time'
        ? '目前依<strong>發布時間</strong>由新到舊排序'
        : '排序權重：<strong>公共價值 × 報導查證 × 優質記者加權</strong>（非演算法點擊率）'}</div>
    </div>
  `;
}

// =========================================================================
// VIEWS
// =========================================================================
function renderMorningCard(m) {
  const lineShare = `https://social-plugins.line.me/lineit/share?text=${encodeURIComponent(m.shareText)}`;
  return `
    <section class="card morning-card" aria-label="每日摘要">
      <div class="morning-head">
        <div>
          <div class="morning-greet">${escapeHtml(m.greeting)}澄訊 <span class="time-label">${escapeHtml(m.dateLabel)}</span></div>
          <div class="morning-weather">${m.weatherLine.split('・').map(seg => `<span class="mw-seg">${escapeHtml(seg)}</span>`).join('')}</div>
        </div>
        <div class="morning-actions">
          <a class="btn btn-sm share-line" href="${lineShare}" target="_blank" rel="noopener noreferrer">LINE 分享摘要</a>
          <button class="btn btn-sm" id="btnCopyMorning">複製摘要</button>
          <button class="btn btn-sm" id="btnPushToggle">${state.pushState === 'on' ? '推播已開啟' : '開啟推播'}</button>
        </div>
      </div>
      <ol class="morning-top">
        ${m.top.slice(0, 3).map(t => `
          <li>
            <button class="morning-item" data-article-id="${t.id}">
              <span class="morning-title">${escapeHtml(t.title)}</span>
              <span class="time-label">${escapeHtml(t.outlet)}・${escapeHtml(t.why)}</span>
            </button>
          </li>
        `).join('')}
      </ol>
      ${m.yesterday && m.yesterday.length ? `
        <div class="morning-yesterday">
          <span class="time-label" style="font-weight:700;">昨日關注：</span>
          ${m.yesterday.map(y => `<button class="text-link" data-article-id="${y.id}">${escapeHtml(y.title)}（${y.outletCount} 家媒體）</button>`).join('・')}
        </div>
      ` : ''}
    </section>
  `;
}

function renderAnalyzerPromo() {
  return `
    <section class="card analyzer-promo" aria-label="新聞卸妝室">
      <div class="promo-head">
        <h2>長輩群組傳的新聞，先貼這裡看</h2>
        <p>把 LINE 群組轉傳的新聞連結貼上來，澄訊幫你還原平實標題、標出聳動手法，還能做成圖卡傳回群組。</p>
      </div>
      <form id="promoAnalyzeForm" class="promo-form">
        <input id="promoAnInput" type="text" inputmode="url" autocomplete="off" placeholder="貼上新聞網址（連同轉傳文字一起貼也可以）" />
        <button type="submit" class="btn btn-primary" id="btnPromoAnalyze">幫我看這則新聞</button>
      </form>
      <div id="promoAnalyzeResult"></div>
    </section>
  `;
}

let geoPromise = null;
function getGeoCoords() {
  if (geoPromise) return geoPromise;
  geoPromise = new Promise(resolve => {
    try {
      const saved = JSON.parse(localStorage.getItem('cheng_geo') || 'null');
      if (saved && Date.now() - saved.at < 24 * 3600 * 1000) return resolve(saved);
    } catch { /* ignore */ }
    if (!navigator.geolocation) return resolve(null);
    navigator.geolocation.getCurrentPosition(
      pos => {
        const g = { lat: pos.coords.latitude, lon: pos.coords.longitude, at: Date.now() };
        try { localStorage.setItem('cheng_geo', JSON.stringify(g)); } catch { /* ignore */ }
        resolve(g);
      },
      () => resolve(null),
      { timeout: 6000, maximumAge: 3600000 }
    );
  });
  return geoPromise;
}
async function geoQuery() {
  const g = await getGeoCoords().catch(() => null);
  return g ? `?lat=${g.lat.toFixed(4)}&lon=${g.lon.toFixed(4)}` : '';
}

function renderServiceBar(s) {
  const groupHtml = (key, label) => {
    const items = (s.groups && s.groups[key]) || [];
    if (!items.length) return '';
    return `
      <div class="service-group">
        <span class="service-label">${label}</span>
        ${items.map(i => `<button class="service-item" data-article-id="${i.id}">${escapeHtml(i.title)}<span class="time-label">（${escapeHtml(i.outlet)}）</span></button>`).join('')}
      </div>
    `;
  };
  const w = s.weather;
  const weatherHtml = w ? `
        <span class="weather-chip weather-main">${escapeHtml(w.place)} ${escapeHtml(w.text)} ${w.temp}°C</span>
        <span class="weather-chip">今日 ${w.lo}–${w.hi}°C</span>
        ${w.precipProb != null ? `<span class="weather-chip">降雨機率 ${w.precipProb}%</span>` : ''}
        ${w.humidity != null ? `<span class="weather-chip">濕度 ${w.humidity}%</span>` : ''}
        ${w.wind != null ? `<span class="weather-chip">風速 ${w.wind} km/h</span>` : ''}
        ${w.source !== 'gps' ? `<button class="text-link" id="btnUseGps" title="使用裝置定位取得所在地天氣">使用精確定位</button>` : ''}` : '<span class="weather-chip">天氣資料暫時無法取得</span>';
  return `
    <section class="card service-bar" aria-label="民生服務">
      <div class="service-weather">
        <span class="service-label">天氣</span>
        ${weatherHtml}
      </div>
      ${groupHtml('weather', '警報')}
      ${groupHtml('traffic', '交通')}
      ${groupHtml('notice', '公告')}
    </section>
  `;
}

function wrapCanvasText(ctx, text, maxWidth) {
  const lines = [];
  let line = '';
  for (const ch of String(text)) {
    if (ctx.measureText(line + ch).width > maxWidth && line) {
      lines.push(line);
      line = ch;
    } else {
      line += ch;
    }
  }
  if (line) lines.push(line);
  return lines;
}

function makeShareCard(r) {
  const W = 1200;
  const H = 630;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  const navy = '#0f2a5c';
  const red = '#b91c1c';
  const ink = '#1f2937';
  const muted = '#6b7280';
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = navy;
  ctx.fillRect(0, 0, W, 92);
  ctx.fillStyle = '#ffffff';
  ctx.font = 'bold 40px "Noto Serif TC", serif';
  ctx.fillText('澄訊 CHENG NEWS', 48, 60);
  ctx.font = '24px sans-serif';
  ctx.fillText('新聞卸妝室・標題還原', 700, 60);

  let y = 140;
  ctx.fillStyle = muted;
  ctx.font = '22px sans-serif';
  ctx.fillText('原標題：', 48, y);
  y += 34;
  ctx.font = '26px sans-serif';
  const origLines = wrapCanvasText(ctx, r.originalTitle || '', W - 96).slice(0, 2);
  for (const ln of origLines) {
    ctx.fillStyle = muted;
    ctx.fillText(ln, 48, y);
    const w = ctx.measureText(ln).width;
    ctx.strokeStyle = red;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(48, y - 8);
    ctx.lineTo(48 + w, y - 8);
    ctx.stroke();
    y += 36;
  }
  y += 10;
  ctx.fillStyle = navy;
  ctx.font = 'bold 22px sans-serif';
  ctx.fillText('還原後：', 48, y);
  y += 46;
  ctx.font = 'bold 40px "Noto Serif TC", serif';
  ctx.fillStyle = ink;
  for (const ln of wrapCanvasText(ctx, r.calmTitle || '', W - 96).slice(0, 3)) {
    ctx.fillText(ln, 48, y);
    y += 52;
  }
  y += 6;
  const tags = (r.clickbaitTags || []).slice(0, 4);
  if (tags.length) {
    ctx.font = '22px sans-serif';
    let x = 48;
    for (const t of tags) {
      const label = `手法：${t}`;
      const w = ctx.measureText(label).width + 28;
      if (x + w > W - 48) break;
      ctx.fillStyle = '#fef2f2';
      ctx.strokeStyle = red;
      ctx.beginPath();
      ctx.roundRect(x, y - 26, w, 38, 19);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = red;
      ctx.fillText(label, x + 14, y);
      x += w + 12;
    }
    y += 34;
  }
  const verdict = r.noise && r.noise.isNoise
    ? `澄訊攔截：${r.noise.reasonCategory}`
    : `綜合品質 ${r.scores?.overall ?? '—'} 分・查證 ${r.scores?.verify ?? '—'}・標題誠實 ${r.scores?.titleHonesty ?? '—'}・立場平衡 ${r.scores?.balance ?? '—'}`;
  ctx.font = 'bold 26px sans-serif';
  ctx.fillStyle = r.noise && r.noise.isNoise ? red : navy;
  ctx.fillText(verdict, 48, y + 16);
  ctx.font = '22px sans-serif';
  ctx.fillStyle = muted;
  const d = new Date();
  ctx.fillText(`cheng-news.onrender.com・冷靜看新聞・${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`, 48, H - 36);
  return canvas;
}

function shareCardText(r) {
  const verdict = r.noise && r.noise.isNoise ? `澄訊攔截：${r.noise.reasonCategory}` : `綜合品質 ${r.scores?.overall ?? '—'} 分`;
  return `【澄訊新聞卸妝室】\n原標題：${r.originalTitle}\n還原後：${r.calmTitle}\n${verdict}\n自己也查一次：https://cheng-news.onrender.com`;
}

function renderPromoResult(r) {
  const pass = r && !r.noise.isNoise && r.scores.overall >= 72;
  const lineShare = `https://social-plugins.line.me/lineit/share?text=${encodeURIComponent(shareCardText(r))}`;
  return `
    <div class="promo-result">
      <div class="${r.noise.isNoise ? 'badge-error' : pass ? 'badge-success' : 'badge-warning'}" style="padding:10px 12px;border-radius:5px;font-size:13px;font-weight:700;">
        ${r.noise.isNoise ? `系統攔截：${escapeHtml(r.noise.reasonCategory)}` : pass ? `通過品質標準（綜合品質 ${r.scores.overall} 分）` : `品質偏低（綜合品質 ${r.scores.overall} 分，建議交叉查證）`}
      </div>
      <div class="time-label" style="font-size:12px;">原標題：<s>${escapeHtml(r.originalTitle)}</s></div>
      <div class="serif" style="font-size:18px;font-weight:700;">${escapeHtml(r.calmTitle)}</div>
      ${(r.clickbaitTags || []).length ? `<div class="tag-row">${r.clickbaitTags.map(t => `<span class="badge badge-error">${escapeHtml(t)}</span>`).join('')}</div>` : ''}
      <div class="share-row">
        <button class="btn btn-sm btn-primary" id="btnMakeCard">製作分享圖卡</button>
        <a class="btn btn-sm share-line" href="${lineShare}" target="_blank" rel="noopener noreferrer">LINE 分享文字</a>
        <button class="btn btn-sm" data-jump-tab="analyzer">開啟完整卸妝室</button>
      </div>
      <div id="promoCardBox"></div>
    </div>
  `;
}

async function runPromoAnalyze(inputText) {
  const box = document.getElementById('promoAnalyzeResult');
  const btn = document.getElementById('btnPromoAnalyze');
  if (!box) return;
  btn.disabled = true;
  btn.textContent = '分析中…';
  box.innerHTML = '<div class="loading-box" style="border:none;">正在抓取並拆解這則新聞…</div>';
  try {
    const urlMatch = inputText.match(/https?:\/\/[^\s"'<>]+/i);
    const payload = urlMatch
      ? { url: inputText }
      : { title: inputText.split('\n')[0].slice(0, 120), body: inputText };
    const resp = await api('/api/analyze', { method: 'POST', body: JSON.stringify(payload) });
    const r = resp.result || resp;
    state.analyzerResult = r;
    box.innerHTML = renderPromoResult(r);
    bindPromoResultEvents(r);
  } catch (err) {
    box.innerHTML = `<div class="badge-error" style="padding:12px;border-radius:5px;font-size:13px;">${escapeHtml(err.message || '分析失敗，請改用完整卸妝室手動貼上內文。')}</div>`;
  } finally {
    btn.disabled = false;
    btn.textContent = '幫我看這則新聞';
  }
}

function bindPromoResultEvents(r) {
  document.getElementById('btnMakeCard')?.addEventListener('click', async () => {
    const cardBox = document.getElementById('promoCardBox');
    const canvas = makeShareCard(r);
    cardBox.innerHTML = '';
    canvas.style.width = '100%';
    canvas.style.border = '1px solid var(--border)';
    canvas.style.borderRadius = '6px';
    cardBox.appendChild(canvas);
    const actions = document.createElement('div');
    actions.className = 'share-row';
    actions.innerHTML = `<button class="btn btn-sm btn-primary" id="btnDownloadCard">下載圖卡 PNG</button><button class="btn btn-sm" id="btnShareCard">分享圖卡</button>`;
    cardBox.appendChild(actions);
    document.getElementById('btnDownloadCard').addEventListener('click', () => {
      const a = document.createElement('a');
      a.href = canvas.toDataURL('image/png');
      a.download = 'cheng-news-card.png';
      a.click();
    });
    document.getElementById('btnShareCard').addEventListener('click', async () => {
      try {
        const blob = await new Promise(res => canvas.toBlob(res, 'image/png'));
        const file = new File([blob], 'cheng-news-card.png', { type: 'image/png' });
        if (navigator.canShare && navigator.canShare({ files: [file] })) {
          await navigator.share({ files: [file], text: shareCardText(r) });
        } else {
          showToast('此裝置不支援直接分享圖片，請先下載圖卡再傳到 LINE');
        }
      } catch { /* user cancelled */ }
    });
  });
  document.querySelectorAll('#promoAnalyzeResult [data-jump-tab]').forEach(el => {
    el.addEventListener('click', () => {
      state.activeTab = 'analyzer';
      renderNav();
      renderCurrentView();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });
  });
}

async function pruneSyncData() {
  try {
    const res = await api('/api/sync/prune', {
      method: 'POST',
      body: JSON.stringify({
        journalistIds: syncData.journalists.map(j => j.id),
        articleIds: syncData.bookmarks.map(b => b.id)
      })
    });
    const validJ = new Set(res.validJournalists || []);
    const validA = new Set(res.validArticles || []);
    let changed = false;
    syncData.journalists = syncData.journalists.filter(j => {
      if (validJ.has(j.id)) return true;
      syncData.removed.journalists[j.id] = Date.now();
      changed = true;
      return false;
    });
    syncData.bookmarks = syncData.bookmarks.filter(b => {
      if (validA.has(b.id)) return true;
      syncData.removed.bookmarks[b.id] = Date.now();
      changed = true;
      return false;
    });
    if (changed) scheduleSyncPush();
    else applySyncToState();
  } catch { /* non-critical */ }
}

async function refreshEventFollows() {
  try {
    const res = await api('/api/events/status', { method: 'POST', body: JSON.stringify({ follows: state.syncEvents }) });
    state.eventFollows = res.follows || [];
    // Prune follows whose event no longer exists (only once ingestion has
    // clearly completed, so a fresh deploy never wipes real follows).
    if (state.metaStats.articlesCount > 200) {
      const dead = state.eventFollows.filter(f => !f.matched);
      if (dead.length) {
        mutateSync(d => {
          for (const f of dead) {
            d.events = d.events.filter(e => e.key !== f.key);
            d.removed.events[f.key] = Date.now();
          }
        });
        state.eventFollows = state.eventFollows.filter(f => f.matched);
      }
    }
    state.followedClusterIds = new Set(state.syncEvents.map(f => f.clusterId).filter(Boolean));
    state.unseenTotal = res.totalUnseen || 0;
    const badge = document.getElementById('eventBellBadge');
    if (badge) {
      badge.textContent = state.unseenTotal;
      badge.style.display = state.unseenTotal > 0 ? 'inline-flex' : 'none';
    }
  } catch { /* non-critical */ }
}

async function toggleEventFollow(clusterId) {
  const existing = state.syncEvents.find(f => f.clusterId === clusterId);
  if (existing) {
    mutateSync(d => {
      d.events = d.events.filter(e => e.key !== existing.key);
      d.removed.events[existing.key] = Date.now();
    });
    showToast('已取消追蹤這件事');
  } else {
    const info = await api(`/api/events/cluster/${clusterId}`);
    mutateSync(d => {
      d.events.push({
        key: info.clusterId,
        clusterId: info.clusterId,
        title: info.title,
        knownArticleIds: info.memberIds || [],
        followedAt: Date.now()
      });
      delete d.removed.events[info.clusterId];
    });
    showToast('已追蹤這件事，有新報導時會通知你');
  }
  await refreshEventFollows();
  renderCurrentView();
}

function openEventFollowsPanel() {
  const follows = state.eventFollows;
  const html = follows.length ? `
    <div style="display:flex;flex-direction:column;gap:14px;">
      ${follows.map(f => `
        <div class="card" style="padding:14px;">
          <div style="display:flex;justify-content:space-between;gap:8px;align-items:flex-start;">
            <strong class="serif" style="font-size:15px;">${escapeHtml(f.title)}</strong>
            <button class="btn btn-sm" data-unfollow-event="${f.key}">取消追蹤</button>
          </div>
          <div class="time-label" style="font-size:12px;margin:4px 0;">${f.outletCount} 家媒體・${f.spectrumCount} 種立場・共 ${f.memberCount} 篇</div>
          ${f.newArticles.length ? `
            <div style="display:flex;flex-direction:column;gap:6px;margin-top:8px;">
              <span class="badge badge-error">新進展 ${f.newArticles.length} 篇</span>
              ${f.newArticles.map(a => `
                <button class="service-item" data-follow-article="${a.id}" data-follow-id="${f.key}">
                  ${escapeHtml(a.title)}<span class="time-label">（${escapeHtml(a.outlet)}・${formatRelativeTime(a.publishedAt)}）</span>
                </button>
              `).join('')}
            </div>
          ` : '<div class="time-label" style="font-size:12px;">目前沒有新進展</div>'}
        </div>
      `).join('')}
      <button class="btn" id="btnPushTogglePanel">${state.pushState === 'on' ? '推播已開啟（點此關閉）' : '開啟推播通知'}</button>
    </div>
  ` : `
    <div style="display:flex;flex-direction:column;gap:12px;">
      <p style="font-size:14px;line-height:1.7;">你還沒有追蹤任何事件。在新聞卡片或文章頁按「追蹤這件事」，之後有新報導時，這裡會出現新進展，開啟推播後手機也會收到通知。</p>
      <button class="btn" id="btnPushTogglePanel">${state.pushState === 'on' ? '推播已開啟（點此關閉）' : '開啟推播通知'}</button>
    </div>
  `;
  openOverlay('我追蹤的事件', html);
  document.querySelectorAll('[data-unfollow-event]').forEach(el => {
    el.addEventListener('click', async () => {
      const key = el.dataset.unfollowEvent;
      mutateSync(d => {
        d.events = d.events.filter(e => e.key !== key);
        d.removed.events[key] = Date.now();
      });
      await refreshEventFollows();
      openEventFollowsPanel();
    });
  });
  document.querySelectorAll('[data-follow-article]').forEach(el => {
    el.addEventListener('click', async () => {
      const articleId = el.dataset.followArticle;
      const followKey = el.dataset.followId;
      const view = state.eventFollows.find(f => f.key === followKey);
      if (view) {
        mutateSync(d => {
          const ev = d.events.find(e => e.key === followKey);
          if (ev) {
            ev.knownArticleIds = view.memberIds || ev.knownArticleIds;
            ev.clusterId = view.clusterId || ev.clusterId;
            ev.title = view.title || ev.title;
          }
        });
      }
      await refreshEventFollows();
      openArticleDetail(articleId);
    });
  });
  document.getElementById('btnPushTogglePanel')?.addEventListener('click', togglePush);
}

function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - base64String.length % 4) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64);
  return Uint8Array.from([...raw].map(c => c.charCodeAt(0)));
}

async function togglePush() {
  try {
    if (!('serviceWorker' in navigator) || !('PushManager' in window)) {
      showToast('此瀏覽器不支援推播，請改用 Chrome 或將澄訊加入主畫面');
      return;
    }
    const reg = await navigator.serviceWorker.ready;
    const existing = await reg.pushManager.getSubscription();
    if (existing) {
      await api('/api/push/unsubscribe', { method: 'POST', body: JSON.stringify({ endpoint: existing.endpoint }) }).catch(() => {});
      await existing.unsubscribe();
      state.pushState = 'off';
      showToast('已關閉推播');
    } else {
      const { enabled, publicKey } = await api('/api/push/vapid-public');
      if (!enabled || !publicKey) {
        showToast('推播服務尚未啟用');
        return;
      }
      const permission = await Notification.requestPermission();
      if (permission !== 'granted') {
        showToast('未取得通知權限，無法開啟推播');
        return;
      }
      const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(publicKey) });
      await api('/api/push/subscribe', { method: 'POST', body: JSON.stringify({ subscription: sub.toJSON(), follows: state.syncEvents }) });
      state.pushState = 'on';
      showToast('推播已開啟：追蹤事件有新進展、重大公共事件時會通知你');
    }
    renderCurrentView();
  } catch (err) {
    showToast(`推播設定失敗：${err.message}`);
  }
}

async function renderHomeOrCategory(catId) {
  const main = document.getElementById('appMain');
  main.innerHTML = '<div class="loading-box">正在載入最新新聞流...</div>';

  const params = new URLSearchParams({
    category: catId,
    onlyTopJournalists: state.onlyTopJournalists ? '1' : '0',
    onlyFollowed: state.onlyFollowed ? '1' : '0',
    followedIds: state.onlyFollowed ? [...state.followedJournalists].join(',') : '',
    q: state.searchQuery,
    sort: state.sortMode,
    limit: '36'
  });

  // First paint waits only for the news feed itself; the morning card,
  // service bar, weekly rail and journalist picks fill in right after.
  const [feedData, tickerData] = await Promise.all([
    api(`/api/feed?${params.toString()}`),
    catId === 'home' && !state.searchQuery
      ? api('/api/feed?category=home&sort=time&onlyTopJournalists=0&limit=8')
      : Promise.resolve({ items: [] })
  ]);
  const extrasPromise = catId === 'home' && !state.searchQuery
    ? Promise.all([
        geoQuery().then(q => api(`/api/morning${q}`)).catch(() => null),
        geoQuery().then(q => api(`/api/servicebar${q}`)).catch(() => null),
        api('/api/weekly').catch(() => ({ items: [] })),
        api('/api/journalists?limit=4').catch(() => ({ items: [] }))
      ])
    : null;

  const rawItems = feedData.items || [];
  const items = groupClusterItems(rawItems);
  let html = '';

  // Fresh deploy: first ingestion may still be running — auto-refresh until articles arrive
  if (catId === 'home' && !state.searchQuery && rawItems.length === 0) {
    state.emptyRetries = (state.emptyRetries || 0) + 1;
    if (state.emptyRetries <= 8) {
      setTimeout(() => { if (state.activeTab === 'home') renderCurrentView(); }, 6000);
      html += `<div class="card loading-box">正在同步最新新聞，稍候自動載入…（第 ${state.emptyRetries} 次確認）</div>`;
    }
  } else {
    state.emptyRetries = 0;
  }

  // Morning digest card + analyzer promo (first screen; filled in phase 2)
  if (catId === 'home' && !state.searchQuery) {
    html += '<div id="morningSlot"></div>';
  }

  // Breaking-news ticker (latest first, regardless of quality sort)
  if (catId === 'home' && !state.searchQuery && (tickerData.items || []).length > 0) {
    const tickerItems = groupClusterItems(tickerData.items).slice(0, 6);
    html += `
      <section class="ticker-bar" aria-label="即時新聞">
        <span class="ticker-label">即時</span>
        <div class="ticker-items">
          ${tickerItems.map(t => `
            <button class="ticker-item" data-article-id="${t.id}">
              <span class="ticker-time tabular">${formatRelativeTime(t.publishedAt)}</span>
              <span class="ticker-title">${escapeHtml(t.calmTitle)}</span>
            </button>
          `).join('')}
        </div>
      </section>
    `;
  }

  // 民生服務條 (filled in phase 2)
  if (catId === 'home' && !state.searchQuery) {
    html += '<div id="serviceSlot"></div>';
  }

  // Search state banner
  if (state.searchQuery) {
    html += `
      <section class="card search-banner">
        <span>${state.topicMode ? '關注議題' : '搜尋'}「<strong>${escapeHtml(state.searchLabel || state.searchQuery)}</strong>」共 ${items.length} 則${state.topicMode ? '（已暫時關閉具名記者篩選，清除後恢復）' : state.onlyTopJournalists ? '（已套用具名記者篩選）' : ''}</span>
        <button id="btnClearSearch" class="btn btn-sm">清除搜尋</button>
      </section>
    `;
  }

  // Category Red-Line Transparency Banner
  if (catId !== 'home') {
    const meta = state.categories.find(c => c.id === catId);
    if (meta) {
      html += `
        <section class="card redline-banner">
          <div style="display:flex;justify-content:space-between;align-items:baseline;flex-wrap:wrap;gap:8px;">
            <h1>${escapeHtml(meta.label)}</h1>
            <span class="time-label">目前共 ${items.length} 則符合公共品質標準報導</span>
          </div>
          <details class="redline-details">
            <summary>本分類收錄標準（編輯憲章）</summary>
            <div class="redline-cols">
              <div class="redline-box"><strong style="color:var(--success);">優先收錄：</strong>${escapeHtml(meta.include)}</div>
              <div class="redline-box"><strong style="color:var(--error);">自動排除：</strong>${escapeHtml(meta.exclude)}</div>
            </div>
          </details>
        </section>
      `;
    }
  }

  html += renderControlBar();

  // Reader interest topics: one-tap entry into the four tracked themes
  if (catId === 'home' && !state.searchQuery) {
    html += `
      <section class="interest-chips" aria-label="關注議題">
        <span class="interest-label">關注議題</span>
        <button class="chip-btn" data-topic-q="人本交通|行人安全|行人地獄|行穿線|人行道|通學步道|庇護島|行人優先|人行空間|路口改善">人本交通</button>
        <button class="chip-btn" data-topic-q="零死亡|交通零死亡|Vision Zero|道路安全|交通安全|行人安全|交通死亡|路口改善|標線改善|酒駕防制">交通零死亡願景</button>
        <button class="chip-btn" data-topic-q="雙語政策|雙語教育|雙語教學|雙語學校|雙語師資|雙語|全英語授課|沉浸式英語|英語教育|英文教育">臺灣雙語政策</button>
        <button class="chip-btn" data-topic-q="基督教|基督徒|教會|宣教|傳福音|福音派|牧師|宣教師|傳道|信仰趨勢|基督教趨勢">台灣與全球基督教趨勢</button>
      </section>
    `;
  }

  if (items.length === 0) {
    html += `
      <div class="card loading-box">
        <p style="margin:0 0 8px;color:var(--fg);font-weight:600;">目前篩選條件下沒有符合的報導</p>
        <p style="margin:0;font-size:12px;">您可以清除搜尋條件、關閉「僅顯示已追蹤記者」，或前往「優質記者」追蹤更多路線的記者。</p>
      </div>
    `;
    main.innerHTML = html;
    bindFeedEvents();
    return;
  }

  if (catId === 'home') {
    // Prefer a multi-outlet cluster or high-quality named-journalist article as Hero
    const hero = items.find(a => a.clusterOutletCount >= 2 && !a.isAnonymous) || items[0];
    const rest = items.filter(a => a.id !== hero.id);
    const hardItems = rest.filter(a => ['politics', 'finance', 'world', 'tech', 'env', 'education'].includes(a.category));
    const softItems = rest.filter(a => ['sports', 'culture', 'society', 'consumer'].includes(a.category));
    const weeklyPreview = [];
    const topJournalists = [];
    const hFollowed = hero.journalistId && state.followedJournalists.has(hero.journalistId);

    html += `
      <section class="hero-grid">
        <article class="card hero-card" data-article-id="${hero.id}">
          ${thumbHtml(hero, 'hero-thumb')}
          <div style="display:flex;flex-direction:column;gap:12px;">
            <div class="card-meta-left">
              <span class="badge badge-solid">頭條焦點</span>
              <span class="cat-label">${escapeHtml(hero.categoryLabel)}</span>
              <span class="time-label">${formatRelativeTime(hero.publishedAt)}</span>
              ${verifyBadgeHtml(hero)}
              ${(hero.sourceBreakdown.primary || 0) >= 50 ? '<span class="badge badge-success">含實地採訪</span>' : ''}
              ${(hero.sourceBreakdown.official || 0) >= 20 ? '<span class="badge badge-primary">含官方資料</span>' : ''}
            </div>

            <h1 class="hero-title">${escapeHtml(hero.calmTitle)}</h1>

            ${state.showClickbait ? `
              <div class="clickbait-box">
                <div class="clickbait-label">原媒體標題對照：</div>
                <p style="margin:0;font-size:12px;" class="time-label">${escapeHtml(hero.originalTitle)}</p>
              </div>
            ` : ''}

            <p style="margin:0;color:var(--muted);font-size:14px;line-height:1.65;">${escapeHtml(hero.summary)}</p>

            ${hero.facts && hero.facts.length > 0 ? `
              <div>
                <div style="font-size:12px;font-weight:700;margin-bottom:5px;">重點事實：</div>
                <ul style="margin:0;padding-left:18px;font-size:13px;color:var(--muted);">
                  ${hero.facts.slice(0, 3).map(f => `<li style="margin-bottom:3px;">${escapeHtml(f)}</li>`).join('')}
                </ul>
              </div>
            ` : ''}
          </div>

          <div class="card-footer">
            ${!hero.isAnonymous && hero.journalistId ? `
              <button class="journalist-chip" data-journalist-id="${hero.journalistId}">
                <span class="avatar">${escapeHtml(hero.journalistName.slice(0, 1))}</span>
                <span><strong>${escapeHtml(hero.journalistName)}</strong><span class="time-label">・${escapeHtml(hero.outlet)}</span></span>
                ${hero.journalistScore ? `<span class="badge badge-success tabular" title="記者專業評分（五維專業工法，經篇數校正）">專業評分 ${hero.journalistScore}</span>` : ''}
              </button>
              <div style="display:flex;align-items:center;gap:8px;">
                <button class="btn btn-sm ${hFollowed ? 'btn-primary' : ''}" data-follow-id="${hero.journalistId}">
                  ${hFollowed ? '已追蹤記者' : '＋追蹤記者'}
                </button>
                <span style="color:var(--primary);font-weight:600;">閱讀詳情與照妖鏡 →</span>
              </div>
            ` : `
              <span class="time-label">${escapeHtml(hero.outlet)}</span>
              <span style="color:var(--primary);font-weight:600;">閱讀詳情與照妖鏡 →</span>
            `}
          </div>
        </article>

        <aside class="card rail-card">
          <div>
            <div class="rail-head">
              <h2>AI 每週優質專題精選</h2>
              <button class="text-link" style="color:var(--primary);font-weight:600;" data-jump-tab="weekly">查看全部 →</button>
            </div>
            <div id="weeklyRailItems">
              ${weeklyPreview.map(w => `
                <div class="rail-item" data-article-id="${w.id}">
                  <div class="card-meta">
                    <span class="cat-label">${escapeHtml(w.categoryLabel)}</span>
                    <span class="time-label tabular">深度評分 ${w.weeklyAiScore}・約 ${w.readMinutes} 分鐘</span>
                  </div>
                  <h3>${escapeHtml(w.calmTitle)}</h3>
                  <div class="time-label">${escapeHtml(w.outlet)}${!w.isAnonymous ? `｜${escapeHtml(w.journalistName)}` : ''}</div>
                </div>
              `).join('')}
            </div>
          </div>

          <div class="rail-cta">
            <strong style="font-size:13px;">長輩群組傳的新聞，先貼這裡看</strong>
            <span class="time-label">貼上 LINE / FB 轉傳的網址或文字，10 秒還原平實標題，看它有沒有查證。</span>
            <button class="btn btn-primary" data-jump-tab="analyzer">開啟「新聞卸妝室」即時分析</button>
          </div>
        </aside>
      </section>
    `;

    // 今日必讀 5: highest-value stories with a plain-language reason
    const mustReads = [...rest]
      .sort((x, y) => (y.scores.overall + (y.clusterOutletCount >= 2 ? 6 : 0)) - (x.scores.overall + (x.clusterOutletCount >= 2 ? 6 : 0)))
      .slice(0, 5);
    if (mustReads.length > 0) {
      html += `
        <section class="section-block">
          <div class="section-header">
            <div>
              <h2>今日必讀 5 則</h2>
              <p>依公共價值、查證程度與多家媒體同步報導選出，先看這五則就掌握今天</p>
            </div>
          </div>
          <div class="mustread-grid">
            ${mustReads.map((m, idx) => `
              <article class="card mustread-card" data-article-id="${m.id}">
                <span class="mustread-num tabular">${idx + 1}</span>
                ${thumbHtml(m, 'mustread-thumb')}
                <div class="mustread-body">
                  <h3>${escapeHtml(m.calmTitle)}</h3>
                  <p class="mustread-why">為什麼重要：${escapeHtml(m.whyItMatters || '')}</p>
                  <div class="time-label">${escapeHtml(m.outlet)}・${formatRelativeTime(m.publishedAt)}${m.clusterOutletCount >= 2 ? `・${m.clusterOutletCount} 家媒體對照` : ''}</div>
                </div>
              </article>
            `).join('')}
          </div>
        </section>
      `;
    }

    // Title-restoration demo: make the differentiator visible in five seconds
    const demoFeedItem = items.find(a => a.clickbaitTags && a.clickbaitTags.length > 0 && a.originalTitle !== a.calmTitle);
    const demoItem = demoFeedItem
      ? { originalTitle: demoFeedItem.originalTitle, calmTitle: demoFeedItem.calmTitle, tags: demoFeedItem.clickbaitTags, outlet: demoFeedItem.outlet }
      : state.demoExample;
    if (demoItem) {
      html += `
        <section class="section-block">
          <div class="card demo-strip">
            <div class="demo-text">
              <strong>標題還原示範：澄訊怎麼處理聳動標題？</strong>
              <p class="demo-orig">原標題（${escapeHtml(demoItem.outlet || '原媒體')}）：<s>${escapeHtml(demoItem.originalTitle)}</s></p>
              <p class="demo-calm">還原後：${escapeHtml(demoItem.calmTitle)}</p>
              <div class="tag-row">${(demoItem.tags || []).map(t => `<span class="badge badge-error">${escapeHtml(t)}</span>`).join('')}</div>
            </div>
            <button class="btn btn-primary" data-jump-tab="analyzer">分析我收到的新聞</button>
          </div>
        </section>
      `;
    }

    if (hardItems.length > 0) {
      html += `
        <section class="section-block">
          <div class="section-header">
            <div>
              <h2>公共與知性焦點</h2>
              <p>政治與政策、財經與產業、國際與地緣、科技與科學、交通與環境、教育與雙語</p>
            </div>
          </div>
          <div class="articles-grid">
            ${hardItems.slice(0, 9).map(renderArticleCard).join('')}
          </div>
        </section>
      `;
    }

    if (softItems.length > 0) {
      html += `
        <section class="section-block section-divider">
          <div class="section-header">
            <div>
              <h2>生活溫度、藝文與體育</h2>
              <p>賽事、藝文與在地故事，同樣以實地採訪與查證為準</p>
            </div>
            <div style="display:flex;gap:6px;">
              <button class="btn btn-sm" data-jump-tab="sports">國內外體育</button>
              <button class="btn btn-sm" data-jump-tab="culture">藝文與信仰</button>
              <button class="btn btn-sm" data-jump-tab="society">地方與社會</button>
            </div>
          </div>
          <div class="articles-grid">
            ${softItems.slice(0, 6).map(renderArticleCard).join('')}
          </div>
        </section>
      `;
    }

    html += '<div id="topJournalistsSlot"></div>';
  } else {
    html += `
      <div class="articles-grid cols-2" id="categoryGrid">
        ${items.map(renderArticleCard).join('')}
      </div>
    `;
  }

  if (rawItems.length >= 36) {
    html += `
      <div class="load-more-row">
        <button class="btn" id="btnLoadMore">載入更多報導</button>
      </div>
    `;
  }

  main.innerHTML = html;
  state.feedRawCount = rawItems.length;
  state.feedSeenIds = new Set(rawItems.map(a => a.id));
  bindFeedEvents();

  // Phase 2: fill morning card, service bar, weekly rail, journalist picks
  if (extrasPromise) {
    extrasPromise.then(([morningData, serviceData, weeklyData, journalistsData]) => {
      if (state.activeTab !== 'home' || state.searchQuery) return;
      const morningSlot = document.getElementById('morningSlot');
      if (morningSlot && morningData) morningSlot.innerHTML = renderMorningCard(morningData) + renderAnalyzerPromo();
      const serviceSlot = document.getElementById('serviceSlot');
      if (serviceSlot && serviceData) serviceSlot.innerHTML = renderServiceBar(serviceData);
      const rail = document.getElementById('weeklyRailItems');
      if (rail) {
        rail.innerHTML = (weeklyData.items || []).slice(0, 3).map(w => `
          <div class="rail-item" data-article-id="${w.id}">
            <div class="card-meta">
              <span class="cat-label">${escapeHtml(w.categoryLabel)}</span>
              <span class="time-label tabular">深度評分 ${w.weeklyAiScore}・約 ${w.readMinutes} 分鐘</span>
            </div>
            <h3>${escapeHtml(w.calmTitle)}</h3>
            <div class="time-label">${escapeHtml(w.outlet)}${!w.isAnonymous ? `｜${escapeHtml(w.journalistName)}` : ''}</div>
          </div>
        `).join('');
      }
      const jSlot = document.getElementById('topJournalistsSlot');
      const topJournalists = journalistsData.items || [];
      if (jSlot && topJournalists.length > 0) {
        jSlot.innerHTML = `
          <section class="section-block section-divider">
            <div class="section-header">
              <div>
                <h2>高專業權重記者推薦（實時從最新報導計算）</h2>
                <p>已自動排除「綜合報導／網搜小組」等無署名內容，追蹤具名負責的好記者</p>
              </div>
              <button class="text-link" style="color:var(--primary);font-weight:600;" data-jump-tab="journalists">查看全部 ${state.metaStats.journalistsCount} 位記者 →</button>
            </div>
            <div class="journalist-grid cols-4">
              ${topJournalists.map(j => {
                const followed = state.followedJournalists.has(j.id);
                return `
                  <div class="card journalist-card" data-journalist-id="${j.id}">
                    <div style="display:flex;flex-direction:column;gap:8px;">
                      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
                        <div style="display:flex;align-items:center;gap:8px;">
                          <span class="avatar">${escapeHtml(j.name.slice(0, 1))}</span>
                          <div>
                            <div style="font-weight:700;">${escapeHtml(j.name)}</div>
                            <div class="time-label">${escapeHtml(j.outlet)}</div>
                          </div>
                        </div>
                        <span class="badge badge-success tabular">${j.score}</span>
                      </div>
                      <div class="tag-row">
                        <span class="badge badge-neutral">${escapeHtml(j.primaryBeatLabel)}</span>
                        ${j.boostPct > 0 ? `<span class="badge badge-primary">本期推薦記者</span>` : ''}
                      </div>
                      <p style="margin:0;font-size:12px;color:var(--muted);">${escapeHtml(j.bio)}</p>
                    </div>
                    <div class="card-footer">
                      <span class="time-label tabular">入選 ${j.articlesCount} 篇</span>
                      <button class="btn btn-sm ${followed ? 'btn-primary' : ''}" data-follow-id="${j.id}">${followed ? '已追蹤' : '＋追蹤'}</button>
                    </div>
                  </div>
                `;
              }).join('')}
            </div>
          </section>
        `;
      }
      bindFeedEvents();
    }).catch(() => {});
  }
}

async function renderWeeklyView() {
  const main = document.getElementById('appMain');
  main.innerHTML = '<div class="loading-box">正在載入 AI 每週優質專題精選...</div>';

  const data = await api(`/api/weekly?onlySaved=${state.weeklyOnlySaved ? '1' : '0'}&savedIds=${state.weeklyOnlySaved ? [...state.bookmarkedArticles].join(',') : ''}`);
  const items = data.items || [];

  let html = `
    <section class="card" style="padding:22px;margin-bottom:20px;display:flex;flex-wrap:wrap;justify-content:space-between;align-items:flex-start;gap:14px;">
      <div style="max-width:680px;">
        <div class="tag-row" style="margin-bottom:8px;">
          <span class="badge badge-solid">AI 每週專題特刊</span>
          <span class="badge badge-neutral">實時篩選自報導者、公視、關鍵評論網、PanSci、Blow 與各線深度報導</span>
        </div>
        <h1 class="serif" style="margin:0 0 6px;font-size:22px;">把被演算法淹沒的深度專題，留給週末慢讀</h1>
        <p style="margin:0;font-size:13px;color:var(--muted);">系統依據調查深度、查證密度、標題誠實度與長尾公共價值自動篩選，附上 30 秒結構化導讀，並將完整閱讀導流回原媒體支持原創團隊。</p>
      </div>
      <div style="display:flex;gap:8px;">
        <button id="btnWeeklyAll" class="btn ${!state.weeklyOnlySaved ? 'btn-primary' : ''}">本週精選</button>
        <button id="btnWeeklySaved" class="btn ${state.weeklyOnlySaved ? 'btn-primary' : ''}">我的稍後讀 (${state.bookmarkedArticles.size})</button>
      </div>
    </section>
  `;

  if (items.length === 0) {
    html += `<div class="card loading-box">目前尚無收藏的稍後讀專題，點擊專題卡片上的「收藏稍後讀」即可加入。</div>`;
  } else {
    html += `
      <div class="articles-grid cols-2">
        ${items.map(w => {
          const isSaved = state.bookmarkedArticles.has(w.id);
          const b = w.weeklyBriefing || {};
          return `
            <article class="card article-card" data-article-id="${w.id}">
              ${thumbHtml(w)}
              <div style="display:flex;flex-direction:column;gap:11px;">
                <div class="card-meta">
                  <div class="card-meta-left">
                    <span class="cat-label">${escapeHtml(w.categoryLabel)}</span>
                    <span class="time-label">• ${escapeHtml(w.outlet)}</span>
                  </div>
                  <div class="card-meta-left">
                    <span class="badge badge-success tabular">深度評分 ${w.weeklyAiScore}</span>
                    <span class="time-label tabular">約 ${w.readMinutes} 分鐘</span>
                  </div>
                </div>

                <h2 class="serif" style="margin:0;font-size:18px;line-height:1.4;">${escapeHtml(w.calmTitle)}</h2>

                ${b.tags ? `<div class="tag-row">${b.tags.map(t => `<span class="badge badge-neutral">${escapeHtml(t)}</span>`).join('')}</div>` : ''}

                <div class="briefing-box">
                  <div>
                    <div style="font-size:12px;font-weight:700;color:var(--primary);margin-bottom:3px;">30 秒導讀摘要</div>
                    <div style="font-size:13px;">${escapeHtml(w.summary)}</div>
                  </div>
                  ${w.facts && w.facts.length > 0 ? `
                    <ul>${w.facts.slice(0, 3).map(f => `<li>${escapeHtml(f)}</li>`).join('')}</ul>
                  ` : ''}
                  <div style="padding-top:7px;border-top:1px solid var(--border);font-size:12px;color:var(--muted);">
                    <strong>來源屬性：</strong>${escapeHtml(b.sourcesSummary || '實地專訪與公開資料查證')}
                  </div>
                </div>
              </div>

              <div class="card-footer">
                <span class="time-label">
                  ${!w.isAnonymous ? `執筆：<strong>${escapeHtml(w.journalistName)}</strong>` : `${escapeHtml(w.outlet)} 專題團隊`}
                </span>
                <div style="display:flex;gap:8px;">
                  <button class="btn btn-sm ${isSaved ? 'btn-primary' : ''}" data-bookmark-id="${w.id}">
                    ${isSaved ? '✓ 已收錄稍後讀' : '收藏稍後讀'}
                  </button>
                  <a class="btn btn-primary btn-sm" href="${escapeHtml(w.url)}" target="_blank" rel="noopener noreferrer" data-stop-prop="1">
                    原媒體閱讀 ↗
                  </a>
                </div>
              </div>
            </article>
          `;
        }).join('')}
      </div>
    `;
  }

  main.innerHTML = html;
  document.getElementById('btnWeeklyAll')?.addEventListener('click', () => { state.weeklyOnlySaved = false; renderWeeklyView(); });
  document.getElementById('btnWeeklySaved')?.addEventListener('click', () => { state.weeklyOnlySaved = true; renderWeeklyView(); });
  bindFeedEvents();
}

async function renderJournalistsView() {
  const main = document.getElementById('appMain');
  main.innerHTML = '<div class="loading-box">正在載入優質記者評比與檔案庫...</div>';

  const data = await api(`/api/journalists?beat=${encodeURIComponent(state.journalistBeat)}&limit=60`);
  const items = data.items || [];
  const beatTabs = [{ id: 'all', label: '全部路線' }, ...state.categories.filter(c => c.id !== 'home')];

  let html = `
    <section class="card" style="padding:22px;margin-bottom:20px;display:flex;flex-direction:column;gap:12px;">
      <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px;">
        <h1 class="serif" style="margin:0;font-size:22px;">優質記者評比與檔案庫（即時統計）</h1>
        <span class="badge badge-warning">已排除「綜合報導／網搜小組／生活中心」等未具名文章</span>
      </div>
      <p style="margin:0;font-size:13px;color:var(--muted);max-width:780px;">
        從台灣公開新聞源自動識別具名記者，依所跑路線動態套用五維度專業工法權重（一手查證、標題誠實、平衡脈絡、公共價值、路線深耕），<strong>不評政治立場、不開放網軍按讚刷分</strong>。分數經入選篇數校正：篇數少者分數會趨近平均，避免單篇報導就登上高分。高分記者在首頁享有正向曝光加權。
      </p>
      <div class="tag-row">
        ${beatTabs.map(b => `
          <button class="btn btn-sm ${state.journalistBeat === b.id ? 'btn-primary' : ''}" data-beat-filter="${b.id}">${escapeHtml(b.label)}</button>
        `).join('')}
      </div>
    </section>
  `;

  if (items.length === 0) {
    html += `<div class="card loading-box">此路線目前尚未累積具名記者檔案，請切換其他路線或點擊右上角「同步新聞」。</div>`;
  } else {
    html += `
      <div class="journalist-grid">
        ${items.map(j => {
          const followed = state.followedJournalists.has(j.id);
          return `
            <div class="card journalist-card" data-journalist-id="${j.id}">
              <div style="display:flex;flex-direction:column;gap:11px;">
                <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px;">
                  <div style="display:flex;align-items:center;gap:10px;">
                    <span class="avatar lg">${escapeHtml(j.name.slice(0, 1))}</span>
                    <div>
                      <div style="display:flex;align-items:center;gap:7px;">
                        <strong style="font-size:16px;">${escapeHtml(j.name)}</strong>
                        <span class="badge badge-neutral">${escapeHtml(j.primaryBeatLabel)}</span>
                      </div>
                      <div class="time-label">${escapeHtml(j.outlet)}・入選 ${j.articlesCount} 篇・查證率 ${j.verifiedRate}%</div>
                    </div>
                  </div>
                  <div style="text-align:right;">
                    <div class="tabular" style="font-size:22px;font-weight:800;color:var(--primary);line-height:1;">${j.score}</div>
                    <div class="time-label" style="font-size:12px;">專業指數</div>
                  </div>
                </div>

                <p style="margin:0;font-size:13px;color:var(--muted);">${escapeHtml(j.bio)}</p>

                <div class="metrics-mini">
                  <div class="metric-cell"><span>查證</span><strong class="tabular">${j.metrics.verify}</strong></div>
                  <div class="metric-cell"><span>標題</span><strong class="tabular">${j.metrics.title}</strong></div>
                  <div class="metric-cell"><span>脈絡</span><strong class="tabular">${j.metrics.balance}</strong></div>
                  <div class="metric-cell"><span>公共</span><strong class="tabular">${j.metrics.publicVal}</strong></div>
                  <div class="metric-cell"><span>深耕</span><strong class="tabular">${j.metrics.depth}</strong></div>
                </div>

                <div class="tag-row">
                  ${j.boostPct > 0 ? `<span class="badge badge-primary tabular">首頁曝光加權 +${j.boostPct}%</span>` : ''}
                  ${j.badges.map(b => `<span class="badge badge-success">${escapeHtml(b)}</span>`).join('')}
                </div>
              </div>

              <div class="card-footer">
                <span style="color:var(--primary);font-weight:600;">展開五維雷達圖與代表作 →</span>
                <button class="btn btn-sm ${followed ? 'btn-primary' : ''}" data-follow-id="${j.id}">
                  ${followed ? '已追蹤記者' : '＋追蹤記者'}
                </button>
              </div>
            </div>
          `;
        }).join('')}
      </div>
    `;
  }

  main.innerHTML = html;
  main.querySelectorAll('[data-beat-filter]').forEach(btn => {
    btn.addEventListener('click', () => {
      state.journalistBeat = btn.dataset.beatFilter;
      renderJournalistsView();
    });
  });
  bindFeedEvents();
}

async function renderAnalyzerView() {
  const main = document.getElementById('appMain');
  const r = state.analyzerResult;
  const sb = r ? r.sourceBreakdown : { primary: 0, official: 0, expert: 0, social: 0 };
  const pass = r && !r.noise.isNoise && r.scores.overall >= 72;
  const isUrlMode = state.analyzerMode === 'url';

  main.innerHTML = `
    <section class="card" style="padding:22px;margin-bottom:20px;">
      <h1 class="serif" style="margin:0 0 6px;font-size:22px;">新聞卸妝室（貼上網址即自動抓取拆解）</h1>
      <p style="margin:0;font-size:13px;color:var(--muted);">
        直接貼上親友在 LINE、FB 或 Threads 轉傳的新聞網址（即使連同分享文字一起貼上也能自動辨識網址），系統會自動抓取原標題與內文段落，立即還原平實標題並進行 X 光標註。
      </p>
    </section>

    <div class="two-col-layout">
      <div class="card" style="padding:20px;display:flex;flex-direction:column;gap:14px;">
        <!-- Mode Switcher -->
        <div style="display:flex;gap:8px;padding-bottom:10px;border-bottom:1px solid var(--border);">
          <button type="button" id="btnModeUrl" class="btn ${isUrlMode ? 'btn-primary' : ''}" style="flex:1;">貼上新聞網址（自動抓取）</button>
          <button type="button" id="btnModeText" class="btn ${!isUrlMode ? 'btn-primary' : ''}" style="flex:1;">手動貼文字／範例測試</button>
        </div>

        <form id="analyzerForm" style="display:flex;flex-direction:column;gap:14px;">
          ${isUrlMode ? `
            <div class="field-group">
              <label for="anUrl">新聞網址（貼上後按 Enter 或點擊下方按鈕）</label>
              <input id="anUrl" type="text" inputmode="url" autocomplete="off"
                placeholder="https://news.pts.org.tw/article/... 或直接貼上 LINE 轉傳連結"
                value="${escapeHtml(state.analyzerPresetUrl)}" />
            </div>

            <button type="submit" id="btnDoAnalyze" class="btn btn-primary" style="padding:11px;font-size:14px;" ${state.analyzerLoading ? 'disabled' : ''}>
              ${state.analyzerLoading ? '正在自動抓取標題與內文...' : '自動抓取並卸妝分析'}
            </button>

            ${r && r.url ? `
              <div style="padding:12px;background:var(--surface);border:1px solid var(--border);border-radius:4px;font-size:12px;display:flex;flex-direction:column;gap:6px;">
                <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
                  <strong style="color:var(--primary);">已自動擷取來源：${escapeHtml(r.outlet)}</strong>
                  ${!r.isAnonymous && r.journalistName ? `<span class="badge badge-success">記者：${escapeHtml(r.journalistName)}</span>` : ''}
                </div>
                <div><strong>原標題：</strong><span class="time-label">${escapeHtml(r.originalTitle)}</span></div>
                <details>
                  <summary style="cursor:pointer;color:var(--primary);font-weight:600;">展開檢視系統抓到的內文</summary>
                  <p style="margin:6px 0 0;color:var(--muted);line-height:1.6;">${escapeHtml(r.summary)}</p>
                </details>
              </div>
            ` : `
              <div style="padding:12px;background:var(--surface);border:1px solid var(--border);border-radius:4px;font-size:12px;color:var(--muted);line-height:1.6;">
                提示：支援中央社、公視、報導者、自由時報、聯合報、關鍵評論網、科技新報等大多數台灣新聞網站；若遇到極少數阻擋外部讀取的媒體，可點上方「手動貼文字」分頁直接貼上內文。
              </div>
            `}
          ` : `
            <div>
              <div style="font-size:12px;font-weight:700;margin-bottom:7px;">一鍵套用台灣常見案例測試：</div>
              <div class="tag-row">
                ${ANALYZER_PRESETS.map(p => `<button type="button" class="btn btn-sm" data-preset="${p.id}">${escapeHtml(p.label)}</button>`).join('')}
              </div>
            </div>

            <div class="field-group">
              <label for="anTitle">新聞原標題</label>
              <input id="anTitle" type="text" value="${escapeHtml(state.analyzerTitle)}" />
            </div>

            <div class="field-group">
              <label for="anBody">新聞內文／摘要</label>
              <textarea id="anBody" rows="7">${escapeHtml(state.analyzerBody)}</textarea>
            </div>

            <button type="submit" id="btnDoAnalyze" class="btn btn-primary" style="padding:10px;" ${state.analyzerLoading ? 'disabled' : ''}>
              ${state.analyzerLoading ? '分析中...' : '立即卸妝拆解'}
            </button>
          `}
        </form>
      </div>

      <div class="card" style="padding:22px;display:flex;flex-direction:column;gap:16px;">
        ${state.analyzerLoading ? `
          <div class="loading-box" style="border:none;">
            <strong style="color:var(--primary);display:block;margin-bottom:6px;">正在讀取新聞網頁並進行卸妝分析...</strong>
            <span class="time-label">系統正在自動擷取原標題、正文段落與消息來源，請稍候 2–4 秒。</span>
          </div>
        ` : state.analyzerError ? `
          <div class="badge-error" style="padding:16px;border-radius:5px;display:flex;flex-direction:column;gap:10px;">
            <div style="font-size:14px;font-weight:700;">無法自動抓取此網址</div>
            <div style="font-size:13px;line-height:1.6;">${escapeHtml(state.analyzerError)}</div>
            <div>
              <button type="button" id="btnFallbackManual" class="btn btn-sm">改用手動貼文字分析 →</button>
            </div>
          </div>
        ` : r ? `
          <div class="${pass ? 'badge-success' : 'badge-error'}" style="padding:13px 15px;border-radius:5px;">
            <div style="font-size:14px;font-weight:700;">
              ${r.noise.isNoise
                ? `系統攔截：${escapeHtml(r.noise.reasonCategory)}`
                : (pass ? `通過入口網品質標準（綜合品質 ${r.scores.overall} 分）` : `品質偏低（綜合品質 ${r.scores.overall} 分，建議交叉查證）`)}
            </div>
            <div style="font-size:12px;margin-top:4px;opacity:0.92;">
              ${r.noise.isNoise ? escapeHtml(r.noise.reasonDetail) : escapeHtml(r.missingAngles)}
            </div>
          </div>

          <div>
            <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:6px;margin-bottom:5px;">
              <span class="time-label" style="font-weight:600;">平實標題還原（分類歸屬：${escapeHtml((state.categories.find(c => c.id === r.category) || {}).label || r.category)}）：</span>
              <span class="tag-row">
                ${r.llmUsed ? '<span class="badge badge-primary">Gemini AI 進階改寫</span>' : '<span class="badge badge-neutral">本地語意引擎</span>'}
                ${r.cacheHit ? '<span class="badge badge-success">快取命中（0 額度消耗）</span>' : ''}
                ${r.quotaFallback ? '<span class="badge badge-warning">已觸發免費額度保護・自動降級</span>' : ''}
              </span>
            </div>
            <div class="serif" style="font-size:18px;font-weight:700;padding:12px 14px;background:var(--surface);border:1px solid var(--border);border-radius:5px;">
              ${escapeHtml(r.calmTitle)}
            </div>
          </div>

          <div style="display:flex;flex-direction:column;gap:6px;">
            <div class="bar-row-head">
              <strong>消息來源含金量透視</strong>
              <span class="time-label tabular">一手查證 ${sb.primary}% ｜ 官方/報告 ${sb.official}% ｜ 專家 ${sb.expert}% ｜ 社群灌水 ${sb.social}%</span>
            </div>
            <div class="stacked-bar">
              <div style="width:${sb.primary}%;background:var(--success);"></div>
              <div style="width:${sb.official}%;background:var(--primary);"></div>
              <div style="width:${sb.expert}%;background:var(--warning);"></div>
              <div style="width:${sb.social}%;background:var(--error);"></div>
            </div>
          </div>

          <div>
            <div style="font-size:12px;font-weight:700;margin-bottom:6px;">偵測到的標題與敘事手法：</div>
            ${r.clickbaitTags.length > 0
              ? `<div class="tag-row">${r.clickbaitTags.map(t => `<span class="badge badge-error">${escapeHtml(t)}</span>`).join('')}</div>`
              : `<span class="badge badge-success">未偵測到明顯釣魚或情緒操弄手法</span>`}
          </div>

          <div style="padding-top:12px;border-top:1px solid var(--border);">
            <div class="bar-row-head" style="margin-bottom:8px;">
              <strong>內文 X 光標註</strong>
              <span style="display:flex;gap:10px;font-size:12px;">
                <span class="hl-fact">可查證線索</span>
                <span class="hl-vague">模糊／社群來源</span>
                <span class="hl-emotion">情緒誘導</span>
              </span>
            </div>
            <div style="padding:13px;background:var(--bg);border:1px solid var(--border);border-radius:5px;line-height:1.85;font-size:13px;">
              ${(r.xraySegments || []).map(s => {
                if (s.type === 'fact') return `<span class="hl-fact">${escapeHtml(s.text)}</span>`;
                if (s.type === 'emotion') return `<span class="hl-emotion">${escapeHtml(s.text)}</span>`;
                if (s.type === 'vague') return `<span class="hl-vague">${escapeHtml(s.text)}</span>`;
                return escapeHtml(s.text);
              }).join('')}
            </div>
          </div>
        ` : `
          <div class="loading-box" style="border:none;">
            <strong style="color:var(--fg);display:block;margin-bottom:6px;">請在左側貼上任意新聞網址</strong>
            <span class="time-label">系統會自動抓取該篇新聞的標題與內文段落，在此呈現去聳動化標題、消息來源含金量與 X 光標註結果。</span>
          </div>
        `}
      </div>
    </div>
  `;

  document.getElementById('btnModeUrl')?.addEventListener('click', () => {
    state.analyzerMode = 'url';
    state.analyzerError = '';
    renderAnalyzerView();
  });

  document.getElementById('btnModeText')?.addEventListener('click', () => {
    state.analyzerMode = 'text';
    state.analyzerError = '';
    renderAnalyzerView();
  });

  document.getElementById('btnFallbackManual')?.addEventListener('click', () => {
    state.analyzerMode = 'text';
    state.analyzerError = '';
    state.analyzerTitle = '';
    state.analyzerBody = '';
    renderAnalyzerView();
  });

  main.querySelectorAll('[data-preset]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const p = ANALYZER_PRESETS.find(x => x.id === btn.dataset.preset);
      if (!p) return;
      state.analyzerMode = 'text';
      state.analyzerPresetUrl = '';
      state.analyzerTitle = p.title;
      state.analyzerBody = p.body;
      state.analyzerError = '';
      state.analyzerLoading = true;
      renderAnalyzerView();
      try {
        const resp = await api('/api/analyze', {
          method: 'POST',
          body: JSON.stringify({ title: p.title, body: p.body })
        });
        state.analyzerResult = resp.result;
        showToast(`已完成「${p.label}」即時拆解`);
      } catch (err) {
        state.analyzerError = err.message;
      } finally {
        state.analyzerLoading = false;
        renderAnalyzerView();
      }
    });
  });

  document.getElementById('analyzerForm')?.addEventListener('submit', async e => {
    e.preventDefault();
    state.analyzerError = '';

    let payload;
    if (isUrlMode) {
      const url = document.getElementById('anUrl').value.trim();
      state.analyzerPresetUrl = url;
      if (!url) {
        state.analyzerError = '請先在左側輸入框貼上新聞網址。';
        renderAnalyzerView();
        return;
      }
      payload = { url };
    } else {
      const title = document.getElementById('anTitle').value.trim();
      const body = document.getElementById('anBody').value.trim();
      state.analyzerTitle = title;
      state.analyzerBody = body;
      if (!title && !body) {
        state.analyzerError = '請輸入新聞標題或內文。';
        renderAnalyzerView();
        return;
      }
      payload = { title, body };
    }

    state.analyzerLoading = true;
    renderAnalyzerView();

    try {
      const resp = await api('/api/analyze', {
        method: 'POST',
        body: JSON.stringify(payload)
      });
      state.analyzerResult = resp.result;
      if (isUrlMode) {
        state.analyzerTitle = resp.result.originalTitle;
        state.analyzerBody = resp.result.summary;
      }
      showToast(isUrlMode ? '已自動抓取新聞並完成卸妝分析' : '新聞卸妝分析完成');
    } catch (err) {
      state.analyzerError = err.message || '抓取失敗，請確認網址正確或改用手動貼文字。';
      showToast(state.analyzerError);
    } finally {
      state.analyzerLoading = false;
      renderAnalyzerView();
    }
  });
}

async function renderCharterView() {
  const main = document.getElementById('appMain');
  main.innerHTML = '<div class="loading-box">正在載入編輯憲章與即時過濾透明報告...</div>';

  const data = await api('/api/transparency');

  main.innerHTML = `
    <section class="card" style="padding:22px;margin-bottom:20px;">
      <h1 class="serif" style="margin:0 0 6px;font-size:22px;">編輯憲章、即時過濾透明統計與公開更正紀錄</h1>
      <p style="margin:0;font-size:13px;color:var(--muted);max-width:780px;">
        公信力來自「演算法可解釋、攔截紀錄可檢驗、錯誤公開更正」。以下所有攔截數據與名單皆來自本系統從台灣公開 RSS 實時過濾的真實紀錄。
      </p>
    </section>

    <div class="two-col-equal" style="margin-bottom:20px;">
      <section class="card" style="padding:20px;display:flex;flex-direction:column;gap:12px;">
        <h2 style="margin:0;font-size:16px;padding-bottom:10px;border-bottom:1px solid var(--border);">五大公信力編輯憲章</h2>
        <ol style="margin:0;padding-left:18px;font-size:13px;color:var(--muted);display:flex;flex-direction:column;gap:8px;">
          <li><strong style="color:var(--fg);">評專業不評立場</strong>：記者評分僅基於一手查證、標題誠實、平衡脈絡、公共價值與路線深耕，政治立場權重永遠為 0%。</li>
          <li><strong style="color:var(--fg);">反網軍人氣刷分</strong>：系統不開放情緒按讚影響排序或記者分數，僅受理附佐證依據的事實勘誤回報。</li>
          <li><strong style="color:var(--fg);">並排對照取代獨斷裁決</strong>：透過跨媒體事件聚類，並列不同光譜媒體切入點與一手公報連結。</li>
          <li><strong style="color:var(--fg);">尊重原創與流量導回</strong>：不全文爬取轉載，所有深度專題皆直接導回原媒體頁面。</li>
          <li><strong style="color:var(--fg);">公開更正日誌</strong>：任何誤判或權重調整皆留存於本頁公開日誌，供公眾長期檢驗。</li>
        </ol>
      </section>

      <section class="card" style="padding:20px;display:flex;flex-direction:column;gap:12px;">
        <div style="display:flex;justify-content:space-between;align-items:center;padding-bottom:10px;border-bottom:1px solid var(--border);">
          <h2 style="margin:0;font-size:16px;">實時噪音過濾透明統計</h2>
          <span class="badge badge-primary tabular">累計攔截 ${data.totalNoise} 則</span>
        </div>
        ${data.noiseBreakdown.length === 0
          ? '<p class="time-label">目前尚未有攔截紀錄。</p>'
          : data.noiseBreakdown.map(b => `
              <div class="bar-row">
                <div class="bar-row-head">
                  <span>${escapeHtml(b.label)}</span>
                  <span class="time-label tabular">${b.count} 則 (${b.pct}%)</span>
                </div>
                <div class="bar-track"><div class="bar-fill" style="width:${b.pct}%;"></div></div>
              </div>
            `).join('')}
      </section>
    </div>

    <!-- Real Intercepted Noise Sample Audit Table -->
    <section class="card" style="padding:20px;margin-bottom:20px;">
      <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;padding-bottom:10px;margin-bottom:12px;border-bottom:1px solid var(--border);">
        <h2 style="margin:0;font-size:16px;">最近自動攔截實證名單（透明稽核）</h2>
        <span class="time-label">這些真實新聞已被擋在首頁之外，確保您不被演算法與農場標題轟炸</span>
      </div>
      ${data.recentBlocked.length === 0 ? '<p class="time-label">尚無資料</p>' : `
        <div style="display:flex;flex-direction:column;gap:8px;">
          ${data.recentBlocked.slice(0, 10).map(item => `
            <div style="padding:10px 12px;background:var(--surface);border:1px solid var(--border);border-radius:4px;display:flex;flex-wrap:wrap;justify-content:space-between;gap:8px;font-size:12px;">
              <div style="display:flex;flex-direction:column;gap:4px;">
                <div><strong>${escapeHtml(item.outlet)}</strong>｜<span style="text-decoration:line-through;color:var(--muted);">${escapeHtml(item.original_title)}</span></div>
                <div class="tag-row">
                  <span class="badge badge-error">${escapeHtml(item.reason_category)}</span>
                  ${item.detectedKeywords.map(k => `<span class="badge badge-neutral">關鍵詞：${escapeHtml(k)}</span>`).join('')}
                </div>
              </div>
              <span class="time-label">${formatRelativeTime(item.filtered_at)}</span>
            </div>
          `).join('')}
        </div>
      `}
    </section>

    <!-- Public Correction Log + Real Submission Form -->
    <section class="card" style="padding:20px;display:flex;flex-direction:column;gap:16px;">
      <h2 style="margin:0;font-size:16px;padding-bottom:10px;border-bottom:1px solid var(--border);">公開更正與事實勘誤日誌（Correction Log）</h2>

      <form id="correctionForm" style="padding:14px;background:var(--surface);border:1px solid var(--border);border-radius:5px;display:grid;grid-template-columns:1fr 1fr;gap:10px;">
        <div class="field-group">
          <label for="corrType">回報類型</label>
          <select id="corrType">
            <option value="事實勘誤回報">事實勘誤回報</option>
            <option value="噪音誤擋申訴">噪音誤擋申訴</option>
            <option value="記者歸屬修正">記者歸屬修正</option>
            <option value="分類調整建議">分類調整建議</option>
          </select>
        </div>
        <div class="field-group">
          <label for="corrTarget">涉及新聞標題或記者（選填）</label>
          <input id="corrTarget" type="text" placeholder="例如：某篇財經報導或某位記者姓名" />
        </div>
        <div class="field-group" style="grid-column:1 / -1;">
          <label for="corrEvidence">佐證來源網址（官方公報、原始統計或原媒體連結，選填）</label>
          <input id="corrEvidence" type="url" placeholder="https://..." />
        </div>
        <div class="field-group" style="grid-column:1 / -1;">
          <label for="corrDetail">具體勘誤說明（至少 8 字，將公開記錄於日誌）</label>
          <textarea id="corrDetail" rows="2" placeholder="請描述具體事實誤差或分類誤判原因..." required></textarea>
        </div>
        <div style="grid-column:1 / -1;display:flex;justify-content:flex-end;">
          <button type="submit" class="btn btn-primary">提交公開勘誤紀錄</button>
        </div>
      </form>

      <div style="display:flex;flex-direction:column;gap:8px;">
        ${data.corrections.map(c => `
          <div style="padding:12px 14px;background:var(--surface);border:1px solid var(--border);border-radius:4px;font-size:13px;">
            <div style="display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin-bottom:5px;font-size:12px;">
              <strong class="tabular">${escapeHtml(c.created_at.slice(0, 10))}</strong>
              <span class="badge badge-primary">${escapeHtml(c.type)}</span>
              <span class="badge badge-success">${escapeHtml(c.status)}</span>
              ${c.target_title ? `<span class="time-label">對象：${escapeHtml(c.target_title)}</span>` : ''}
            </div>
            <p style="margin:0;color:var(--muted);">${escapeHtml(c.detail)}</p>
            ${c.evidence_url ? `<div style="margin-top:4px;font-size:12px;"><a href="${escapeHtml(c.evidence_url)}" target="_blank" rel="noopener noreferrer">檢視佐證連結 ↗</a></div>` : ''}
          </div>
        `).join('')}
      </div>
    </section>
  `;

  document.getElementById('correctionForm')?.addEventListener('submit', async e => {
    e.preventDefault();
    try {
      await api('/api/corrections', {
        method: 'POST',
        body: JSON.stringify({
          type: document.getElementById('corrType').value,
          targetTitle: document.getElementById('corrTarget').value,
          evidenceUrl: document.getElementById('corrEvidence').value,
          detail: document.getElementById('corrDetail').value
        })
      });
      showToast('已公開登錄您的事實勘誤回報');
      renderCharterView();
    } catch (err) {
      showToast(err.message);
    }
  });
}

// =========================================================================
// OVERLAYS: EVENT DETAIL (CROSS-SPECTRUM) & JOURNALIST PROFILE
// =========================================================================
function openOverlay(metaText, html) {
  document.getElementById('overlayHeaderMeta').textContent = metaText;
  document.getElementById('overlayContent').innerHTML = html;
  document.getElementById('overlayBackdrop').classList.remove('hidden');
  document.getElementById('overlayPanel').scrollTop = 0;
  document.body.style.overflow = 'hidden';
}

function hideOverlay() {
  document.getElementById('overlayBackdrop').classList.add('hidden');
  document.body.style.overflow = '';
  document.title = '澄訊 CHENG NEWS｜台灣公共利益新聞入口';
}

function closeOverlay() {
  if (state.overlayPushed) {
    state.overlayPushed = false;
    history.back(); // hashchange handler hides the overlay
    return;
  }
  hideOverlay();
  if (window.location.hash.startsWith('#/article/')) {
    history.replaceState(null, '', window.location.pathname + window.location.search);
  }
}

async function openArticleDetail(articleId, { push = true } = {}) {
  openOverlay('載入事件詳情...', '<div class="loading-box">正在載入報導詳情與跨媒體對照...</div>');
  try {
    const { article: a, journalist: j, clusterArticles } = await api(`/api/articles/${articleId}`);
    if (push) {
      history.pushState(null, '', `#/article/${a.id}`);
      state.overlayPushed = true;
    } else {
      history.replaceState(null, '', `#/article/${a.id}`);
    }
    document.title = `${a.calmTitle}｜澄訊 CHENG NEWS`;
    const isFollowed = j && state.followedJournalists.has(j.id);
    const isSaved = state.bookmarkedArticles.has(a.id);
    const sb = a.sourceBreakdown;

    const html = `
      <div style="display:flex;flex-direction:column;gap:14px;">
        <div class="tag-row">
          <span class="badge badge-solid">${escapeHtml(a.categoryLabel)}</span>
          <span class="badge badge-neutral">${escapeHtml(a.spectrumLabel)}</span>
          <span class="badge badge-success tabular">報導品質 ${a.scores.overall}</span>
          <span class="time-label">${formatRelativeTime(a.publishedAt)}</span>
        </div>

        <h1 class="serif" style="margin:0;font-size:23px;line-height:1.38;">${escapeHtml(a.calmTitle)}</h1>

        ${a.imageUrl ? `<img class="drawer-thumb" src="${escapeHtml(a.imageUrl)}" alt="" referrerpolicy="no-referrer" onerror="this.remove()" />` : ''}

        ${shareButtonsHtml(a)}

        ${a.clickbaitTags.length > 0 ? `
          <div class="clickbait-box">
            <div class="clickbait-label">原媒體標題對照（系統已自動去聳動化）：</div>
            <p class="clickbait-orig">${escapeHtml(a.originalTitle)}</p>
            <div class="tag-row">${a.clickbaitTags.map(t => `<span class="badge badge-error">${escapeHtml(t)}</span>`).join('')}</div>
          </div>
        ` : ''}

        <!-- Attribution & Original Redirect -->
        <div class="card" style="padding:15px;display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:12px;">
          ${j ? `
            <button class="journalist-chip" data-ov-journalist="${j.id}">
              <span class="avatar lg" style="width:38px;height:38px;font-size:15px;">${escapeHtml(j.name.slice(0, 1))}</span>
              <div>
                <div style="display:flex;align-items:center;gap:6px;">
                  <strong style="font-size:14px;">${escapeHtml(j.name)}</strong>
                  <span class="badge badge-success tabular">專業評分 ${j.score}</span>
                </div>
                <div class="time-label">${escapeHtml(a.outlet)}・點擊檢視記者五維雷達圖與代表作</div>
              </div>
            </button>
          ` : `
            <div>
              <strong>${escapeHtml(a.outlet)}</strong>
              <div class="time-label">此報導未標註具名記者（${escapeHtml(a.journalistName)}）</div>
            </div>
          `}
          <div style="display:flex;flex-wrap:wrap;gap:8px;">
            ${j ? `<button class="btn btn-sm ${isFollowed ? 'btn-primary' : ''}" data-ov-follow="${j.id}">${isFollowed ? '已追蹤記者' : '＋追蹤記者'}</button>` : ''}
            <button class="btn btn-sm ${isSaved ? 'btn-primary' : ''}" data-ov-bookmark="${a.id}">${isSaved ? '✓ 已收錄稍後讀' : '稍後讀'}</button>
            <a class="btn btn-primary btn-sm" href="${escapeHtml(a.url)}" target="_blank" rel="noopener noreferrer">前往原媒體讀全文 ↗</a>
          </div>
        </div>
      </div>

      <!-- 1. Fact Core -->
      <section class="card" style="padding:18px;">
        <h2 style="margin:0 0 10px;font-size:15px;">一、重點整理</h2>
        <ul style="margin:0;padding-left:18px;font-size:14px;line-height:1.7;">
          ${(a.facts || []).map(f => `<li style="margin-bottom:5px;">${escapeHtml(f)}</li>`).join('')}
        </ul>
        ${a.whyItMatters ? `<p style="margin:10px 0 0;font-size:13px;color:var(--muted);"><strong>為什麼重要：</strong>${escapeHtml(a.whyItMatters)}</p>` : ''}
      </section>

      <!-- 2. Cross-Spectrum Comparison -->
      <section class="card" style="padding:18px;">
        <div style="margin-bottom:12px;">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
            <h2 style="margin:0 0 4px;font-size:15px;">二、跨立場媒體照妖鏡（同事件多方對照）</h2>
            ${a.clusterId ? `<button class="btn btn-sm ${state.followedClusterIds.has(a.clusterId) ? 'btn-primary' : ''}" id="btnFollowEventDrawer">${state.followedClusterIds.has(a.clusterId) ? '已追蹤這件事' : '追蹤這件事'}</button>` : ''}
          </div>
          <p style="margin:0;font-size:12px;color:var(--muted);">
            ${clusterArticles.length >= 2
              ? `系統自動偵測到共有 ${clusterArticles.length} 篇跨來源報導追蹤同一事件，並排檢視各媒體下標與切入差異：`
              : '目前資料庫中僅收錄單一媒體報導此事件；下次同步若偵測到其他光譜媒體跟進，系統將自動並排對照。'}
          </p>
        </div>
        ${clusterArticles.length >= 2 ? `
          <div class="spectrum-grid">
            ${clusterArticles.map(peer => `
              <div class="spectrum-card">
                <div style="display:flex;justify-content:space-between;align-items:center;padding-bottom:7px;border-bottom:1px solid var(--border);">
                  <strong style="color:var(--primary);">${escapeHtml(peer.spectrumLabel)}</strong>
                  <span class="time-label">${escapeHtml(peer.outlet)}</span>
                </div>
                <div>
                  <div style="font-weight:700;margin-bottom:3px;">${(peer.originalTitle || '').length > 70 ? '原媒體導言：' : '原媒體標題：'}</div>
                  <div>${escapeHtml(peer.originalTitle || peer.calmTitle || '')}</div>
                </div>
                <div>
                  <div style="font-weight:700;margin-bottom:3px;">敘事摘要：</div>
                  <div style="color:var(--muted);">${escapeHtml(stripDateline(peer.summary).slice(0, 110))}...</div>
                </div>
                <div style="margin-top:auto;padding-top:8px;border-top:1px solid var(--border);display:flex;justify-content:space-between;align-items:center;">
                  <span class="badge ${peer.clickbaitTags.length === 0 ? 'badge-success' : 'badge-warning'}">
                    ${peer.clickbaitTags.length === 0 ? '平實標題' : `含 ${peer.clickbaitTags.length} 項釣魚特徵`}
                  </span>
                  <a href="${escapeHtml(peer.url)}" target="_blank" rel="noopener noreferrer">原文 ↗</a>
                </div>
              </div>
            `).join('')}
          </div>
        ` : ''}
      </section>

      <!-- 3. Primary Sources -->
      <section class="card" style="padding:18px;">
        <h2 style="margin:0 0 10px;font-size:15px;">三、一手公開資料與原媒體導流</h2>
        <div style="display:flex;flex-direction:column;gap:8px;">
          ${(a.primarySources || []).map(ps => `
            <a href="${escapeHtml(ps.url)}" target="_blank" rel="noopener noreferrer"
              style="padding:10px 12px;background:var(--surface);border:1px solid var(--border);border-radius:4px;display:flex;justify-content:space-between;align-items:center;gap:10px;text-decoration:none;color:var(--fg);">
              <span style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                <span class="badge badge-primary">${escapeHtml(ps.type)}</span>
                <span style="font-size:13px;font-weight:500;">${escapeHtml(ps.title)}</span>
              </span>
              <span style="color:var(--primary);font-size:12px;flex-shrink:0;">開啟 ↗</span>
            </a>
          `).join('')}
        </div>
      </section>

      <!-- 4. X-Ray Source Quality -->
      <section class="card" style="padding:18px;display:flex;flex-direction:column;gap:12px;">
        <h2 style="margin:0;font-size:15px;">四、來源組成檢視（這篇報導依據什麼）</h2>
        <div class="bar-row">
          <div class="bar-row-head">
            <strong>依據組成</strong>
            <span class="time-label tabular">一手採訪 ${sb.primary}% ｜ 官方/統計 ${sb.official}% ｜ 專家 ${sb.expert}% ｜ 社群抄文 ${sb.social}%</span>
          </div>
          <p style="margin:4px 0 0;font-size:12px;color:var(--muted);">一手採訪＝記者到場或專訪；官方/統計＝政府公開資料與文件；專家＝學者與專業人士意見；社群抄文＝未經查證的網路轉述。比例越高，代表依據越扎實。</p>
          <div class="stacked-bar">
            <div style="width:${sb.primary}%;background:var(--success);"></div>
            <div style="width:${sb.official}%;background:var(--primary);"></div>
            <div style="width:${sb.expert}%;background:var(--warning);"></div>
            <div style="width:${sb.social}%;background:var(--error);"></div>
          </div>
        </div>
        <div style="padding:12px 14px;background:var(--bg);border:1px solid var(--border);border-radius:5px;line-height:1.85;font-size:13px;">
          ${(a.xraySegments || []).map(s => {
            if (s.type === 'fact') return `<span class="hl-fact">${escapeHtml(s.text)}</span>`;
            if (s.type === 'emotion') return `<span class="hl-emotion">${escapeHtml(s.text)}</span>`;
            if (s.type === 'vague') return `<span class="hl-vague">${escapeHtml(s.text)}</span>`;
            return escapeHtml(s.text);
          }).join('')}
        </div>
        <p style="margin:0;font-size:13px;color:var(--muted);"><strong>識讀提醒：</strong>${escapeHtml(a.missingAngles)}</p>
      </section>
    `;

    openOverlay(`${a.categoryLabel}｜${a.outlet}`, html);

    const content = document.getElementById('overlayContent');
    content.querySelector('[data-ov-journalist]')?.addEventListener('click', e => {
      openJournalistDetail(e.currentTarget.dataset.ovJournalist);
    });
    content.querySelector('[data-ov-follow]')?.addEventListener('click', async e => {
      await toggleFollow(e.currentTarget.dataset.ovFollow);
      openArticleDetail(articleId);
    });
    content.querySelector('[data-ov-bookmark]')?.addEventListener('click', async e => {
      await toggleBookmark(e.currentTarget.dataset.ovBookmark);
      openArticleDetail(articleId);
    });
    content.querySelector('#btnFollowEventDrawer')?.addEventListener('click', async () => {
      try {
        await toggleEventFollow(a.clusterId);
        openArticleDetail(a.id, { push: false });
      } catch (err) { showToast(err.message); }
    });
    content.querySelector('[data-copy-link]')?.addEventListener('click', async e => {
      const url = articleShareUrl(e.currentTarget.dataset.copyLink);
      try {
        await navigator.clipboard.writeText(url);
        showToast('連結已複製，可貼到 LINE 或其他社群分享');
      } catch {
        showToast(url);
      }
    });
  } catch (err) {
    openOverlay('載入失敗', `<div class="loading-box">${escapeHtml(err.message)}</div>`);
  }
}

async function openJournalistDetail(jId) {
  openOverlay('載入記者檔案...', '<div class="loading-box">正在讀取記者五維度專業檔案...</div>');
  try {
    const { journalist: j, articles } = await api(`/api/journalists/${jId}`);
    const followed = state.followedJournalists.has(j.id);

    const html = `
      <div class="card" style="padding:20px;display:flex;flex-wrap:wrap;justify-content:space-between;align-items:flex-start;gap:14px;">
        <div style="display:flex;align-items:flex-start;gap:14px;">
          <span class="avatar lg">${escapeHtml(j.name.slice(0, 1))}</span>
          <div>
            <div style="display:flex;flex-wrap:wrap;align-items:center;gap:8px;">
              <h1 class="serif" style="margin:0;font-size:22px;">${escapeHtml(j.name)}</h1>
              <span class="badge badge-neutral">${escapeHtml(j.primaryBeatLabel)}</span>
              ${j.boostPct > 0 ? `<span class="badge badge-primary tabular">首頁曝光加權 +${j.boostPct}%</span>` : ''}
            </div>
            <div class="time-label" style="margin-top:4px;">${escapeHtml(j.outlet)}・本期入選 ${j.articlesCount} 篇高品質報導</div>
            <p style="margin:8px 0 0;font-size:13px;color:var(--muted);max-width:520px;">${escapeHtml(j.bio)}</p>
          </div>
        </div>

        <div style="display:flex;flex-direction:column;align-items:flex-end;gap:8px;">
          <div style="text-align:right;">
            <div class="tabular" style="font-size:28px;font-weight:800;color:var(--primary);line-height:1;">${j.score}</div>
            <div class="time-label">專業綜合指數</div>
          </div>
          <button id="btnProfileFollow" class="btn ${followed ? 'btn-primary' : ''}">
            ${followed ? '✓ 已追蹤此記者' : '＋ 追蹤此記者'}
          </button>
        </div>
      </div>

      <div class="two-col-equal">
        <div class="card" style="padding:18px;">
          <h2 style="margin:0 0 8px;font-size:14px;">五維度新聞專業工法雷達圖</h2>
          ${buildRadarSVG(j.metrics)}
        </div>
        <div class="card" style="padding:18px;display:flex;flex-direction:column;justify-content:space-between;gap:12px;">
          <div style="display:flex;flex-direction:column;gap:10px;">
            <h2 style="margin:0;font-size:14px;">公開計分權重與透明指標</h2>
            <p style="margin:0;padding:10px;background:var(--surface);border:1px solid var(--border);border-radius:4px;font-size:12px;color:var(--muted);">
              ${escapeHtml(j.weightNote)}
            </p>
            <div style="font-size:12px;display:flex;flex-direction:column;gap:7px;">
              <div style="display:flex;justify-content:space-between;padding-bottom:6px;border-bottom:1px solid var(--border);">
                <span class="time-label">一手採訪／官方數據查證率</span>
                <strong class="tabular">${j.verifiedRate}%</strong>
              </div>
              <div style="display:flex;justify-content:space-between;padding-bottom:6px;border-bottom:1px solid var(--border);">
                <span class="time-label">首頁曝光加權</span>
                <strong class="tabular" style="color:var(--primary);">+${j.boostPct}%</strong>
              </div>
              <div style="display:flex;justify-content:space-between;">
                <span class="time-label">政治立場加減分</span>
                <strong style="color:var(--success);">0%（嚴格隔離立場）</strong>
              </div>
            </div>
          </div>
          <div class="tag-row">
            ${j.badges.map(b => `<span class="badge badge-success">${escapeHtml(b)}</span>`).join('')}
          </div>
        </div>
      </div>

      <section style="display:flex;flex-direction:column;gap:10px;">
        <h2 style="margin:0;font-size:15px;">${escapeHtml(j.name)} 的入選報導（${articles.length} 篇）</h2>
        ${articles.map(a => `
          <div class="card article-card" data-ov-article="${a.id}" style="padding:14px;">
            <div class="card-meta">
              <span class="cat-label">${escapeHtml(a.categoryLabel)}</span>
              <span class="time-label">${formatRelativeTime(a.publishedAt)}</span>
            </div>
            <h3 class="article-title">${escapeHtml(a.calmTitle)}</h3>
            <p class="article-summary">${escapeHtml(a.summary)}</p>
          </div>
        `).join('')}
      </section>
    `;

    openOverlay(`優質記者檔案｜${j.name}（${j.outlet}）`, html);
    document.getElementById('btnProfileFollow')?.addEventListener('click', async () => {
      await toggleFollow(j.id);
      openJournalistDetail(j.id);
    });
    document.querySelectorAll('[data-ov-article]').forEach(el => {
      el.addEventListener('click', () => openArticleDetail(el.dataset.ovArticle));
    });
  } catch (err) {
    openOverlay('載入失敗', `<div class="loading-box">${escapeHtml(err.message)}</div>`);
  }
}

// =========================================================================
// MUTATIONS & EVENT BINDINGS
// =========================================================================
async function toggleFollow(jId) {
  const isFollowed = state.followedJournalists.has(jId);
  mutateSync(d => {
    if (isFollowed) {
      d.journalists = d.journalists.filter(j => j.id !== jId);
      d.removed.journalists[jId] = Date.now();
    } else {
      d.journalists.push({ id: jId, at: Date.now() });
      delete d.removed.journalists[jId];
    }
  });
  showToast(isFollowed ? '已取消追蹤此記者' : '已追蹤此記者（可從上方「追蹤記者」檢視專屬報導流）');
  renderCurrentView();
}

async function toggleBookmark(articleId) {
  const isSaved = state.bookmarkedArticles.has(articleId);
  mutateSync(d => {
    if (isSaved) {
      d.bookmarks = d.bookmarks.filter(b => b.id !== articleId);
      d.removed.bookmarks[articleId] = Date.now();
    } else {
      d.bookmarks.push({ id: articleId, at: Date.now() });
      delete d.removed.bookmarks[articleId];
    }
  });
  showToast(isSaved ? '已從稍後讀移除' : '已收錄至「稍後讀」週末閱讀清單');
  renderCurrentView();
}

function bindFeedEvents() {
  const main = document.getElementById('appMain');

  const gpsBtn = main.querySelector('#btnUseGps');
  if (gpsBtn) {
    gpsBtn.addEventListener('click', () => {
      try { localStorage.removeItem('cheng_geo'); } catch { /* ignore */ }
      geoPromise = null;
      getGeoCoords().then(g => {
        if (g) renderCurrentView();
        else showToast('無法取得定位，天氣將依網路位置推估', 'info');
      });
    });
  }

  // bindFeedEvents runs again after phase-2 slots fill; skip already-bound nodes
  const unbound = (sel) => [...main.querySelectorAll(sel)].filter(el => !el.dataset.bound && (el.dataset.bound = '1'));

  unbound('[data-stop-prop]').forEach(el => {
    el.addEventListener('click', e => e.stopPropagation());
  });

  unbound('[data-article-id]').forEach(el => {
    el.addEventListener('click', () => openArticleDetail(el.dataset.articleId));
  });

  unbound('[data-journalist-id]').forEach(el => {
    el.addEventListener('click', e => {
      e.stopPropagation();
      openJournalistDetail(el.dataset.journalistId);
    });
  });

  unbound('[data-follow-id]').forEach(el => {
    el.addEventListener('click', async e => {
      e.stopPropagation();
      try { await toggleFollow(el.dataset.followId); } catch (err) { showToast(err.message); }
    });
  });

  unbound('[data-follow-cluster]').forEach(el => {
    el.addEventListener('click', async e => {
      e.stopPropagation();
      try { await toggleEventFollow(el.dataset.followCluster); } catch (err) { showToast(err.message); }
    });
  });

  unbound('[data-topic-q]').forEach(el => {
    el.addEventListener('click', () => {
      // Topic chips are curated entry points: show every matching report,
      // not only the named-journalist subset. The reader's filter choices
      // are restored when the topic search is cleared.
      if (!state.topicMode) {
        state.topicPrevFilters = {
          onlyTopJournalists: state.onlyTopJournalists,
          onlyFollowed: state.onlyFollowed
        };
      }
      state.topicMode = true;
      state.onlyTopJournalists = false;
      state.onlyFollowed = false;
      state.searchQuery = el.dataset.topicQ;
      state.searchLabel = el.textContent.trim();
      const input = document.getElementById('searchInput');
      if (input) input.value = state.searchLabel;
      renderCurrentView();
    });
  });

  const loadMoreBtn = main.querySelector('#btnLoadMore');
  if (loadMoreBtn && !loadMoreBtn.dataset.bound) {
    loadMoreBtn.dataset.bound = '1';
    loadMoreBtn.addEventListener('click', async () => {
      loadMoreBtn.disabled = true;
      loadMoreBtn.textContent = '載入中...';
      try {
        const params = new URLSearchParams({
          category: state.activeTab,
          onlyTopJournalists: state.onlyTopJournalists ? '1' : '0',
          onlyFollowed: state.onlyFollowed ? '1' : '0',
          followedIds: state.onlyFollowed ? [...state.followedJournalists].join(',') : '',
          q: state.searchQuery,
          sort: state.sortMode,
          limit: '36',
          offset: String(state.feedRawCount || 0)
        });
        const data = await api(`/api/feed?${params.toString()}`);
        const fresh = (data.items || []).filter(a => !state.feedSeenIds.has(a.id));
        fresh.forEach(a => state.feedSeenIds.add(a.id));
        state.feedRawCount = (state.feedRawCount || 0) + (data.items || []).length;
        const grid = document.getElementById('categoryGrid') || (() => {
          const g = document.createElement('div');
          g.className = 'articles-grid';
          g.id = 'categoryGrid';
          loadMoreBtn.closest('.load-more-row').before(g);
          return g;
        })();
        grid.insertAdjacentHTML('beforeend', groupClusterItems(fresh).map(renderArticleCard).join(''));
        bindFeedEvents();
        if ((data.items || []).length < 36) loadMoreBtn.closest('.load-more-row').remove();
        else { loadMoreBtn.disabled = false; loadMoreBtn.textContent = '載入更多報導'; }
      } catch (err) {
        showToast(err.message);
        loadMoreBtn.disabled = false;
        loadMoreBtn.textContent = '載入更多報導';
      }
    });
  }

  document.getElementById('promoAnalyzeForm')?.addEventListener('submit', e => {
    e.preventDefault();
    const input = document.getElementById('promoAnInput');
    const text = (input?.value || '').trim();
    if (!text) { showToast('請先貼上新聞網址'); return; }
    runPromoAnalyze(text);
  });

  document.getElementById('btnCopyMorning')?.addEventListener('click', async () => {
    try {
      const m = await api(`/api/morning${await geoQuery()}`);
      await navigator.clipboard.writeText(m.shareText);
      showToast('晨間摘要已複製，可貼到 LINE 群組');
    } catch { showToast('複製失敗，請改用 LINE 分享'); }
  });

  document.getElementById('btnPushToggle')?.addEventListener('click', togglePush);

  main.querySelectorAll('[data-bookmark-id]').forEach(el => {
    el.addEventListener('click', async e => {
      e.stopPropagation();
      try { await toggleBookmark(el.dataset.bookmarkId); } catch (err) { showToast(err.message); }
    });
  });

  main.querySelectorAll('[data-jump-tab]').forEach(el => {
    el.addEventListener('click', e => {
      e.stopPropagation();
      state.activeTab = el.dataset.jumpTab;
      state.onlyFollowed = false;
      renderNav();
      renderCurrentView();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });
  });

  document.getElementById('toggleClickbait')?.addEventListener('change', e => {
    state.showClickbait = e.target.checked;
    renderCurrentView();
  });

  document.getElementById('toggleTopJ')?.addEventListener('change', e => {
    state.onlyTopJournalists = e.target.checked;
    renderCurrentView();
  });

  document.getElementById('btnClearFollowed')?.addEventListener('click', () => {
    state.onlyFollowed = false;
    document.getElementById('btnFollowedFeed').classList.remove('active');
    renderCurrentView();
  });

  document.querySelectorAll('[data-sort-mode]').forEach(btn => {
    btn.addEventListener('click', () => {
      state.sortMode = btn.dataset.sortMode;
      renderCurrentView();
    });
  });

  document.getElementById('btnClearSearch')?.addEventListener('click', () => {
    state.searchQuery = '';
    state.searchLabel = '';
    if (state.topicMode && state.topicPrevFilters) {
      state.onlyTopJournalists = state.topicPrevFilters.onlyTopJournalists;
      state.onlyFollowed = state.topicPrevFilters.onlyFollowed;
    }
    state.topicMode = false;
    state.topicPrevFilters = null;
    document.getElementById('searchInput').value = '';
    renderCurrentView();
  });
}

function renderAboutView() {
  const main = document.getElementById('appMain');
  const stats = state.metaStats || {};
  main.innerHTML = `
    <section class="card about-card">
      <h1>關於澄訊 CHENG NEWS</h1>
      <p>澄訊是一個台灣公共利益新聞入口，由一位台灣影音與教育工作者獨立維運的非營利實驗。我們相信，台灣不缺新聞，缺的是讓人安心讀新聞的環境：標題平實、依據清楚、不同立場並排呈現，讀完能自己判斷。</p>
      <h2>我們怎麼運作</h2>
      <ol class="about-steps">
        <li><strong>先篩選：</strong>自動同步 ${state.sourcesCount || 24} 個台灣公開新聞源，依編輯憲章攔截行車紀錄器畫面、八卦炒作、抄社群無查證等低公共價值內容，攔截紀錄全部公開。</li>
        <li><strong>再還原：</strong>聳動或釣魚標題會被還原成平實標題，原標題與釣魚手法同時標示，讓你看見差異。</li>
        <li><strong>並排對照：</strong>同一事件若有多家媒體報導，會聚合成一組，跨立場並排呈現各家標題與切入角度。</li>
        <li><strong>獎勵查證：</strong>具名記者依查證、標題誠實、平衡、公共價值與路線深耕五維評分（經篇數校正），分數高者獲得更多曝光；評分嚴格隔離政治立場。</li>
      </ol>
      <h2>目前規模</h2>
      <p>現存 ${stats.articlesCount || 0} 篇入選報導、${stats.journalistsCount || 0} 位具名記者、${stats.clustersCount || 0} 組跨媒體對照事件；已自動攔截 ${stats.noiseCount || 0} 則低公共價值內容。</p>
      <h2>編輯憲章與更正</h2>
      <p>所有篩選規則、排序權重與攔截紀錄都公開在編輯憲章頁。發現事實錯誤、分類誤判或記者歸屬問題，歡迎提交勘誤，紀錄會公開登錄並查核。</p>
      <div class="share-row">
        <button class="btn btn-primary" data-jump-tab="charter">查看編輯憲章與更正紀錄</button>
        <a class="btn" href="https://github.com/Jeremy0103/cheng-news/issues" target="_blank" rel="noopener noreferrer">GitHub 意見與勘誤回報</a>
        <button class="btn" data-jump-tab="analyzer">用新聞卸妝室分析轉傳新聞</button>
      </div>
      <h2>版權與導流</h2>
      <p>澄訊只呈現標題、摘要與分析，深度閱讀一律導回原媒體，支持原創採訪。文章圖片來自原媒體公開資訊，僅作新聞索引呈現。</p>
    </section>
  `;
  main.querySelectorAll('[data-jump-tab]').forEach(btn => {
    btn.addEventListener('click', () => {
      state.activeTab = btn.dataset.jumpTab;
      renderNav();
      renderCurrentView();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });
  });
}

function renderCurrentView() {
  if (state.activeTab === 'weekly') return renderWeeklyView();
  if (state.activeTab === 'journalists') return renderJournalistsView();
  if (state.activeTab === 'analyzer') return renderAnalyzerView();
  if (state.activeTab === 'charter') return renderCharterView();
  if (state.activeTab === 'about') return renderAboutView();
  return renderHomeOrCategory(state.activeTab);
}

// =========================================================================
// INITIALIZATION
// =========================================================================
async function init() {
  applyTheme();

  // Sync link (?sync=CODE): adopt the code, pull, then strip it from the URL.
  const syncParam = new URLSearchParams(location.search).get('sync');
  if (syncParam && normalizeSyncCode(syncParam).length >= 12) {
    localStorage.setItem(SYNC_CODE_KEY, normalizeSyncCode(syncParam));
    history.replaceState(null, '', location.pathname + location.hash);
    await pullSync();
    await pushSync();
    showToast('已透過同步連結接上你的追蹤名單');
  } else if (getSyncCode()) {
    pullSync().then(changed => {
      if (changed) {
        refreshEventFollows();
        renderCurrentView();
      }
      pruneSyncData();
      refreshPushFollows();
    });
  }
  applySyncToState();

  const now = new Date();
  document.getElementById('currentDateText').textContent = now.toLocaleDateString('zh-TW', {
    year: 'numeric', month: 'long', day: 'numeric', weekday: 'long'
  });

  // Global Header Actions
  document.getElementById('btnThemeToggle').addEventListener('click', () => {
    state.theme = state.theme === 'dark' ? 'light' : 'dark';
    localStorage.setItem('cheng_theme', state.theme);
    applyTheme();
  });

  document.getElementById('btnBrandHome').addEventListener('click', () => {
    state.activeTab = 'home';
    state.onlyFollowed = false;
    document.getElementById('btnFollowedFeed').classList.remove('active');
    renderNav();
    renderCurrentView();
  });

  document.getElementById('btnTopCharter').addEventListener('click', () => {
    state.activeTab = 'charter';
    renderNav();
    renderCurrentView();
  });

  document.getElementById('btnEventBell')?.addEventListener('click', openEventFollowsPanel);
  document.getElementById('btnSyncPanel')?.addEventListener('click', openSyncPanel);

  // Font scaling (persisted; head inline script applies it before paint)
  const FONT_STEPS = [0.9, 1, 1.125, 1.25, 1.4];
  let fontScale = parseFloat(localStorage.getItem('cheng_font_scale')) || 1;
  const applyFontScale = () => {
    document.documentElement.style.setProperty('--font-scale', fontScale);
    localStorage.setItem('cheng_font_scale', String(fontScale));
  };
  const stepFont = dir => {
    let idx = FONT_STEPS.findIndex(s => Math.abs(s - fontScale) < 0.01);
    if (idx < 0) idx = 1;
    idx = Math.min(FONT_STEPS.length - 1, Math.max(0, idx + dir));
    fontScale = FONT_STEPS[idx];
    applyFontScale();
    showToast(`字體大小：${Math.round(fontScale * 100)}%`);
  };
  document.getElementById('btnFontDec')?.addEventListener('click', () => stepFont(-1));
  document.getElementById('btnFontInc')?.addEventListener('click', () => stepFont(1));

  // PWA: service worker + install prompt + push state
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').then(async reg => {
      try {
        const sub = await reg.pushManager?.getSubscription();
        state.pushState = sub ? 'on' : 'off';
      } catch { state.pushState = 'off'; }
    }).catch(() => {});
  }
  let deferredInstall = null;
  window.addEventListener('beforeinstallprompt', e => {
    e.preventDefault();
    deferredInstall = e;
    const btn = document.getElementById('btnInstallApp');
    if (btn) btn.style.display = '';
  });
  document.getElementById('btnInstallApp')?.addEventListener('click', async () => {
    if (!deferredInstall) return;
    deferredInstall.prompt();
    await deferredInstall.userChoice.catch(() => {});
    deferredInstall = null;
    document.getElementById('btnInstallApp').style.display = 'none';
  });

  refreshEventFollows();

  // Fresh deploy: if the DB is still ingesting, poll until articles arrive, then re-render
  (async () => {
    for (let i = 0; i < 12; i++) {
      try {
        const h = await api('/api/health');
        if (h.articlesCount > 0) {
          if (state.metaStats.articlesCount === 0) {
            await loadMeta();
            renderCurrentView();
          }
          return;
        }
      } catch { /* retry */ }
      await new Promise(r => setTimeout(r, 6000));
    }
  })();

  document.getElementById('btnOpenNoiseLog').addEventListener('click', () => {
    state.activeTab = 'charter';
    renderNav();
    renderCurrentView();
  });

  document.getElementById('btnFooterAbout')?.addEventListener('click', () => {
    state.activeTab = 'about';
    renderNav();
    renderCurrentView();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  });

  document.getElementById('btnFooterCharter')?.addEventListener('click', () => {
    state.activeTab = 'charter';
    renderNav();
    renderCurrentView();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  });

  document.getElementById('btnFollowedFeed').addEventListener('click', () => {
    state.activeTab = 'home';
    state.onlyFollowed = !state.onlyFollowed;
    document.getElementById('btnFollowedFeed').classList.toggle('active', state.onlyFollowed);
    renderNav();
    renderCurrentView();
  });

  document.getElementById('btnSavedWeekly').addEventListener('click', () => {
    state.activeTab = 'weekly';
    state.weeklyOnlySaved = true;
    renderNav();
    renderCurrentView();
  });

  let searchTimer = null;
  document.getElementById('searchInput').addEventListener('input', e => {
    // Typing a custom search leaves topic mode and restores the
    // reader's own filter choices.
    if (state.topicMode && state.topicPrevFilters) {
      state.onlyTopJournalists = state.topicPrevFilters.onlyTopJournalists;
      state.onlyFollowed = state.topicPrevFilters.onlyFollowed;
    }
    state.topicMode = false;
    state.topicPrevFilters = null;
    state.searchQuery = e.target.value;
    state.searchLabel = '';
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      if (['weekly', 'journalists', 'analyzer', 'charter'].includes(state.activeTab)) {
        state.activeTab = 'home';
        renderNav();
      }
      renderCurrentView();
    }, 220);
  });

  document.getElementById('btnRefreshFeeds').addEventListener('click', async () => {
    const btn = document.getElementById('btnRefreshFeeds');
    const lbl = document.getElementById('syncLabel');
    btn.classList.add('spinning');
    btn.disabled = true;
    lbl.textContent = '同步 24 來源中...';
    try {
      const res = await api('/api/ingest/refresh', { method: 'POST' });
      await loadMeta();
      renderCurrentView();
      showToast(`同步完成：收錄 ${res.stats.passedCount} 篇、攔截噪音 ${res.stats.filteredCount} 則、聚類 ${res.stats.clustersCount} 組事件`);
    } catch (err) {
      showToast(err.message);
    } finally {
      btn.classList.remove('spinning');
      btn.disabled = false;
      lbl.textContent = '同步新聞';
    }
  });

  // Overlay close
  document.getElementById('btnCloseOverlay').addEventListener('click', closeOverlay);
  document.getElementById('overlayBackdrop').addEventListener('click', e => {
    if (e.target.id === 'overlayBackdrop') closeOverlay();
  });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') closeOverlay();
  });

  await loadMeta();
  renderNav();
  await renderCurrentView();

  // Deep link: /#/article/<id> (from shared /a/<id> pages)
  const articleHash = window.location.hash.match(/^#\/article\/(.+)$/);
  if (articleHash) {
    openArticleDetail(articleHash[1], { push: false });
  }

  // Browser back/forward: keep overlay in sync with the hash
  window.addEventListener('hashchange', () => {
    const m = window.location.hash.match(/^#\/article\/(.+)$/);
    if (m) {
      openArticleDetail(m[1], { push: false });
    } else {
      state.overlayPushed = false;
      hideOverlay();
    }
  });
}

init().catch(err => {
  document.getElementById('appMain').innerHTML = `<div class="card loading-box">初始化失敗：${escapeHtml(err.message)}</div>`;
});
