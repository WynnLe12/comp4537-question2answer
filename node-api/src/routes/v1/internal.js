const { Router } = require('express');
const { timingSafeEqual } = require('node:crypto');
const { builders, countSpec } = require('../../reads/selects');
const { runSelect } = require('../../reads/execute');
const { helpers, cacheSet } = require('../../reads/helpers');
const { countRequest } = require('../../http/api-usage');

// A bridge batch can mix content reads with session, layout and option queries.
// Count the batch once when it includes a primary application data read.
const functionalReads = new Set([
  'qa_db_qs_selectspec', 'qa_db_unanswered_qs_selectspec', 'qa_db_recent_a_qs_selectspec',
  'qa_db_recent_c_qs_selectspec', 'qa_db_recent_edit_qs_selectspec', 'qa_db_flagged_post_qs_selectspec',
  'qa_db_full_post_selectspec', 'qa_db_full_child_posts_selectspec', 'qa_db_full_a_child_posts_selectspec',
  'qa_db_search_posts_selectspec', 'qa_db_tag_recent_qs_selectspec', 'qa_db_popular_tags_selectspec',
  'qa_db_user_recent_qs_selectspec', 'qa_db_user_recent_a_qs_selectspec', 'qa_db_user_recent_c_qs_selectspec',
  'qa_db_user_recent_edit_qs_selectspec', 'qa_db_user_profile_selectspec', 'qa_db_top_users_selectspec',
  'qa_db_newest_users_selectspec', 'qa_db_users_from_level_selectspec', 'qa_db_users_with_flag_selectspec',
  'qa_db_recent_messages_selectspec', 'qa_db_messages_inbox_selectspec', 'qa_db_messages_outbox_selectspec',
  'qa_db_user_favorite_qs_selectspec', 'qa_db_user_favorite_non_qs_selectspec', 'qa_db_user_updates_selectspec',
  'qa_db_full_category_selectspec', 'qa_db_page_full_selectspec'
]);

// Page reads for the PHP bridge only: { reads: [{ name, args, count }] } names a builder from
// db/selects.php (or a read helper from another db/*.php file) and its arguments; the results are PHP's selectspec results. They include private
// columns (password hashes, emails), so the request must carry the shared bridge key.
function internalRoutes({ pool, bridgeSecret }) {
  const router = Router();
  const secret = Buffer.from(String(bridgeSecret ?? ''));
  router.use((req, res, next) => {
    const given = Buffer.from(String(req.get('X-Q2A-Bridge-Key') ?? ''));
    if (!secret.length || given.length !== secret.length || !timingSafeEqual(given, secret)) return res.status(404).json({ error: { code: 'not_found' } });
    next();
  });
  router.post('/reads', (req, res, next) => {
    const reads = req.body?.reads;
    if (!Array.isArray(reads) || reads.length > 100) return res.status(400).json({ error: { code: 'invalid_input' } });
    if (reads.some(read => functionalReads.has(read?.name) && Array.isArray(read.args))) return countRequest(req, res, next);
    next();
  }, async (req, res) => {
    const { reads } = req.body;
    const connection = await pool.getConnection();
    try {
      const results = [];
      for (const read of reads) {
        const builder = Object.hasOwn(builders, read?.name) ? builders[read.name] : null;
        const helper = Object.hasOwn(helpers, read?.name) ? helpers[read.name] : null;
        if ((!builder && !helper) || !Array.isArray(read.args)) return res.status(400).json({ error: { code: 'invalid_input', fields: { name: String(read?.name) } } });
        try {
          if (helper) {
            results.push(await helper(connection, ...read.args));
          } else {
            let spec = builder(...read.args);
            if (read.count) spec = countSpec(spec);
            results.push(await runSelect(connection, spec));
          }
        } catch (error) {
          error.message = `${read.name}: ${error.message}`;
          throw error;
        }
      }
      res.json({ results });
    } finally {
      connection.release();
    }
  });
  // qa_db_cache_set() for qa-image.php's scaled images: { type, cacheid, content } (content in base64).
  router.post('/cache', async (req, res) => {
    const { type, cacheid, content } = req.body ?? {};
    if (typeof type !== 'string' || !/^\d+$/.test(String(cacheid ?? '')) || typeof content !== 'string') return res.status(400).json({ error: { code: 'invalid_input' } });
    await cacheSet(pool, type, String(cacheid), Buffer.from(content, 'base64'));
    res.status(204).end();
  });
  return router;
}
module.exports = { internalRoutes };
