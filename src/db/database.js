import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const DEFAULT_DB_PATH = path.resolve(process.cwd(), 'data', 'cheng_news.db');

let dbInstance = null;

export function getDb(customPath = null) {
  if (dbInstance && !customPath) return dbInstance;
  const dbPath = customPath || process.env.CHENG_DB_PATH || DEFAULT_DB_PATH;
  const dir = path.dirname(dbPath);
  if (dbPath !== ':memory:' && !fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }

  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  initSchema(db);

  if (!customPath) dbInstance = db;
  return db;
}

export function initSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS articles (
      id TEXT PRIMARY KEY,
      source_id TEXT NOT NULL,
      outlet TEXT NOT NULL,
      spectrum TEXT NOT NULL,
      spectrum_label TEXT NOT NULL,
      category TEXT NOT NULL,
      original_title TEXT NOT NULL,
      calm_title TEXT NOT NULL,
      clickbait_tags TEXT NOT NULL DEFAULT '[]',
      summary TEXT NOT NULL,
      url TEXT NOT NULL UNIQUE,
      published_at TEXT NOT NULL,
      fetched_at TEXT NOT NULL,
      journalist_id TEXT,
      journalist_name TEXT,
      is_anonymous INTEGER NOT NULL DEFAULT 1,
      public_value_score INTEGER NOT NULL DEFAULT 70,
      verify_score INTEGER NOT NULL DEFAULT 70,
      title_honesty_score INTEGER NOT NULL DEFAULT 70,
      balance_score INTEGER NOT NULL DEFAULT 70,
      depth_score INTEGER NOT NULL DEFAULT 70,
      overall_quality_score INTEGER NOT NULL DEFAULT 70,
      source_breakdown TEXT NOT NULL DEFAULT '{}',
      xray_segments TEXT NOT NULL DEFAULT '[]',
      missing_angles TEXT NOT NULL DEFAULT '',
      facts TEXT NOT NULL DEFAULT '[]',
      primary_sources TEXT NOT NULL DEFAULT '[]',
      is_weekly_feature INTEGER NOT NULL DEFAULT 0,
      weekly_ai_score INTEGER NOT NULL DEFAULT 0,
      weekly_briefing TEXT NOT NULL DEFAULT '{}',
      read_minutes INTEGER NOT NULL DEFAULT 3,
      cluster_id TEXT,
      image_url TEXT NOT NULL DEFAULT '',
      source_section TEXT NOT NULL DEFAULT '',
      title_rewritten INTEGER NOT NULL DEFAULT 0
    );

    CREATE INDEX IF NOT EXISTS idx_articles_category ON articles(category);
    CREATE INDEX IF NOT EXISTS idx_articles_published ON articles(published_at DESC);
    CREATE INDEX IF NOT EXISTS idx_articles_journalist ON articles(journalist_id);
    CREATE INDEX IF NOT EXISTS idx_articles_cluster ON articles(cluster_id);
    CREATE INDEX IF NOT EXISTS idx_articles_weekly ON articles(is_weekly_feature, weekly_ai_score DESC);

    CREATE TABLE IF NOT EXISTS filtered_noise (
      id TEXT PRIMARY KEY,
      source_id TEXT NOT NULL,
      outlet TEXT NOT NULL,
      original_title TEXT NOT NULL,
      url TEXT NOT NULL UNIQUE,
      reason_category TEXT NOT NULL,
      reason_detail TEXT NOT NULL,
      detected_keywords TEXT NOT NULL DEFAULT '[]',
      filtered_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_noise_reason ON filtered_noise(reason_category);
    CREATE INDEX IF NOT EXISTS idx_noise_time ON filtered_noise(filtered_at DESC);

    CREATE TABLE IF NOT EXISTS journalists (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      outlet TEXT NOT NULL,
      primary_beat TEXT NOT NULL,
      articles_count INTEGER NOT NULL DEFAULT 1,
      score INTEGER NOT NULL DEFAULT 80,
      boost_pct INTEGER NOT NULL DEFAULT 0,
      verified_rate INTEGER NOT NULL DEFAULT 80,
      metric_verify INTEGER NOT NULL DEFAULT 80,
      metric_title INTEGER NOT NULL DEFAULT 80,
      metric_balance INTEGER NOT NULL DEFAULT 80,
      metric_public INTEGER NOT NULL DEFAULT 80,
      metric_depth INTEGER NOT NULL DEFAULT 80,
      badges TEXT NOT NULL DEFAULT '[]',
      weight_note TEXT NOT NULL DEFAULT '',
      bio TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_journalists_score ON journalists(score DESC);

    CREATE TABLE IF NOT EXISTS event_clusters (
      id TEXT PRIMARY KEY,
      canonical_title TEXT NOT NULL,
      category TEXT NOT NULL,
      outlet_count INTEGER NOT NULL DEFAULT 1,
      spectrum_count INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS user_follows (
      journalist_id TEXT PRIMARY KEY,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS user_bookmarks (
      article_id TEXT PRIMARY KEY,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS correction_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      type TEXT NOT NULL,
      target_title TEXT NOT NULL DEFAULT '',
      evidence_url TEXT NOT NULL DEFAULT '',
      detail TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT '已記錄並公開',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS ingest_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      started_at TEXT NOT NULL,
      finished_at TEXT NOT NULL,
      total_fetched INTEGER NOT NULL DEFAULT 0,
      passed_count INTEGER NOT NULL DEFAULT 0,
      filtered_count INTEGER NOT NULL DEFAULT 0,
      clusters_count INTEGER NOT NULL DEFAULT 0,
      journalists_count INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS analyze_cache (
      cache_key TEXT PRIMARY KEY,
      result_json TEXT NOT NULL,
      llm_used INTEGER NOT NULL DEFAULT 0,
      hit_count INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      last_hit_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS llm_daily_usage (
      day TEXT PRIMARY KEY,
      call_count INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS event_follows (
      id TEXT PRIMARY KEY,
      cluster_id TEXT NOT NULL DEFAULT '',
      canonical_title TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT '',
      known_article_ids TEXT NOT NULL DEFAULT '[]',
      followed_at TEXT NOT NULL,
      last_seen_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS push_subscriptions (
      endpoint TEXT PRIMARY KEY,
      subscription_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS pushed_events (
      cluster_key TEXT PRIMARY KEY,
      pushed_at TEXT NOT NULL
    );
  `);

  // Migration for existing databases: article cover image URL
  const articleColumns = db.prepare("PRAGMA table_info(articles)").all().map(c => c.name);
  if (!articleColumns.includes('image_url')) {
    db.exec("ALTER TABLE articles ADD COLUMN image_url TEXT NOT NULL DEFAULT ''");
  }
  if (!articleColumns.includes('source_section')) {
    db.exec("ALTER TABLE articles ADD COLUMN source_section TEXT NOT NULL DEFAULT ''");
  }
  if (!articleColumns.includes('title_rewritten')) {
    db.exec("ALTER TABLE articles ADD COLUMN title_rewritten INTEGER NOT NULL DEFAULT 0");
  }
  // Migration: push subscriptions carry the device's event-follow snapshot
  const pushColumns = db.prepare("PRAGMA table_info(push_subscriptions)").all().map(c => c.name);
  if (!pushColumns.includes('follows_json')) {
    db.exec("ALTER TABLE push_subscriptions ADD COLUMN follows_json TEXT NOT NULL DEFAULT '[]'");
  }

  // Seed initial public editorial transparency logs if empty
  const existingLogs = db.prepare('SELECT COUNT(*) as c FROM correction_logs').get();
  if (existingLogs.c === 0) {
    const insertLog = db.prepare(`
      INSERT INTO correction_logs (type, target_title, evidence_url, detail, status, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    insertLog.run(
      '制度公開',
      '澄訊編輯憲章 v1.0',
      '',
      '啟用 24 個跨光譜台灣公開 RSS 新聞源；所有記者評分嚴格隔離政治立場，僅計算一手查證、標題誠實、平衡脈絡、公共價值與路線深耕五維專業指標，並排除「綜合報導／網搜小組／生活中心」等無署名內容。',
      '生效中',
      new Date().toISOString()
    );
    insertLog.run(
      '權重校正',
      '軟性路線記者評分權重微調',
      '',
      '針對「地方與人文」「藝文與流行」「國內外體育」三大路線調降官方數據引用權重，改以現場實地採訪、非通稿獨立性與平實不煽情標題作為主要計分依據，避免優質人文與文化記者被低估。',
      '已套用',
      new Date().toISOString()
    );
  }
}
