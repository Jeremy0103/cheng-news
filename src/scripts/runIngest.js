import { getDb } from '../db/database.js';
import { runFullIngestion } from '../services/ingestionService.js';

const db = getDb();
console.log('[澄訊 CHENG NEWS] 開始同步台灣多光譜公開 RSS 新聞來源...');
const stats = await runFullIngestion(db);
console.log('[澄訊 CHENG NEWS] 同步完成：', JSON.stringify(stats, null, 2));
