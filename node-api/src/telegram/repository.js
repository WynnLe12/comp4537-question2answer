// The Telegram bot's SQL: its own node_telegram_* tables, plus the few reads and the one kind of
// account it makes in Q2A's tables. Posting goes through the posts service, never through here.
const { randomBytes } = require('node:crypto');
const { builders } = require('../reads/selects');
const { runSelect } = require('../reads/execute');
const { stringToWords } = require('../q2a/text');
const { loadOptions } = require('../q2a/options');
const { phpBool } = require('../q2a/php');
const { prepareNotification, sendEmail, lang } = require('../q2a/mail');
const { pathAbsolute } = require('../q2a/paths');

const FLAGS = { EMAIL_CONFIRMED: 1, WELCOME_NOTICE: 64 };
const DIAL_SLOTS = 5;
const LINK_TOKEN_TTL = 15 * 60; // seconds

function createTelegramRepository(pool, readPool = pool) {
  // A chat, with the Q2A user it acts as (when it has one).
  async function findChat(chatId) {
    const [[row]] = await pool.execute(
      `SELECT c.chat_id, c.userid, c.telegram_only, u.handle, u.email, u.level, u.flags
       FROM node_telegram_chats c LEFT JOIN qa_users u ON u.userid = c.userid WHERE c.chat_id = ?`, [String(chatId)]);
    return row ?? null;
  }

  return {
    findChat,
    async touchChat(chatId, username) {
      await pool.execute(
        'INSERT INTO node_telegram_chats (chat_id, username) VALUES (?, ?) ON DUPLICATE KEY UPDATE username = VALUES(username)',
        [String(chatId), username ?? null]);
    },
    async chatForUser(userid) {
      const [[row]] = await pool.execute('SELECT chat_id FROM node_telegram_chats WHERE userid = ?', [userid]);
      return row ? String(row.chat_id) : null;
    },
    async linkChat(chatId, userid) {
      const connection = await pool.getConnection();
      try {
        await connection.beginTransaction();
        // A site account belongs to one chat: linking it here unlinks it anywhere else.
        await connection.execute('UPDATE node_telegram_chats SET userid = NULL, telegram_only = 0 WHERE userid = ? AND chat_id <> ?', [userid, String(chatId)]);
        await connection.execute(
          'INSERT INTO node_telegram_chats (chat_id, userid, telegram_only) VALUES (?, ?, 0) ON DUPLICATE KEY UPDATE userid = VALUES(userid), telegram_only = 0',
          [String(chatId), userid]);
        await connection.commit();
      } catch (error) {
        await connection.rollback();
        throw error;
      } finally {
        connection.release();
      }
    },
    async unlinkChat(chatId) {
      await pool.execute('UPDATE node_telegram_chats SET userid = NULL, telegram_only = 0 WHERE chat_id = ?', [String(chatId)]);
    },

    // A Q2A account for a chat that has none: no email and no password, marked as confirmed because
    // Telegram verified the person (every Telegram account needs a phone number). Serialized with
    // website registrations by the same lock, as Q2A's handle and email indexes are not unique.
    async createTelegramUser(chatId, handles, ip) {
      const connection = await pool.getConnection();
      let locked = false;
      try {
        const [[lock]] = await connection.query("SELECT GET_LOCK('node_auth_register', 10) AS acquired");
        locked = lock.acquired === 1;
        if (!locked) throw Object.assign(new Error('registration_busy'), { code: 'registration_busy' });
        await connection.beginTransaction();
        const [[existing]] = await connection.execute('SELECT userid FROM node_telegram_chats WHERE chat_id = ? AND userid IS NOT NULL FOR UPDATE', [String(chatId)]);
        if (existing) { await connection.commit(); return { userid: Number(existing.userid), created: false }; }
        let handle = null;
        for (const candidate of handles) {
          const [taken] = await connection.execute('SELECT userid FROM qa_users WHERE handle = ?', [candidate]);
          if (!taken.length) { handle = candidate; break; }
        }
        if (!handle) throw Object.assign(new Error('no_handle'), { code: 'no_handle' });
        const options = await loadOptions(connection);
        const flags = FLAGS.EMAIL_CONFIRMED | (phpBool(options.get('show_notice_welcome')) ? FLAGS.WELCOME_NOTICE : 0);
        const [result] = await connection.execute(
          "INSERT INTO qa_users (created,createip,email,handle,passhash,level,loggedin,loginip,flags) VALUES (UTC_TIMESTAMP(),INET6_ATON(?),'',?,NULL,0,UTC_TIMESTAMP(),INET6_ATON(?),?)",
          [ip, handle, ip, flags]);
        const userid = result.insertId;
        // The rest of what a website registration does (users repository createUser()).
        await connection.execute('INSERT INTO qa_userpoints (userid,points) VALUES (?,100)', [userid]);
        for (const [name, query] of [
          ['cache_userpointscount', 'SELECT COUNT(*) AS total FROM qa_userpoints'],
          ['cache_uapprovecount', 'SELECT COUNT(*) AS total FROM qa_users WHERE level<10 AND NOT(flags & 2)'],
        ]) {
          const [[{ total }]] = await connection.query(query);
          await connection.execute('INSERT INTO qa_options (title,content) VALUES (?,?) ON DUPLICATE KEY UPDATE content=?', [name, String(total), String(total)]);
        }
        await connection.execute(
          'INSERT INTO node_telegram_chats (chat_id, userid, telegram_only) VALUES (?, ?, 1) ON DUPLICATE KEY UPDATE userid = VALUES(userid), telegram_only = 1',
          [String(chatId), userid]);
        let adminEmail = null;
        if (phpBool(options.get('register_notify_admin'))) { // qa_event_notify, u_register
          const lookup = { findUserEmailHandle: async () => null };
          adminEmail = await prepareNotification(lookup, options, {
            userid: null, email: options.get('feedback_email'), handle: null, subject: lang.u_registered_subject,
            body: phpBool(options.get('moderate_users')) ? lang.u_to_approve_body : lang.u_registered_body,
            subs: { '^u_handle': handle, '^url': pathAbsolute(options, `user/${handle}`), '^a_url': pathAbsolute(options, 'admin/approve') },
          });
        }
        await connection.commit();
        if (adminEmail) sendEmail(options, adminEmail).catch(() => {});
        return { userid, handle, created: true };
      } catch (error) {
        await connection.rollback().catch(() => {});
        throw error;
      } finally {
        if (locked) await connection.query("SELECT RELEASE_LOCK('node_auth_register')").catch(() => {});
        connection.release();
      }
    },

    async emailInUse(email, exceptUserid = null) {
      const [rows] = await pool.execute('SELECT userid FROM qa_users WHERE email = ? AND userid <> ?', [email, exceptUserid ?? 0]);
      return rows.length > 0;
    },
    // /setlogin: gives a Telegram-only account an email, if no other account uses it.
    async setEmail(userid, email) {
      const [taken] = await pool.execute('SELECT userid FROM qa_users WHERE email = ? AND userid <> ?', [email, userid]);
      if (taken.length) return false;
      await pool.execute('UPDATE qa_users SET email = ? WHERE userid = ?', [email, userid]);
      return true;
    },

    async createLinkToken(userid) {
      const token = randomBytes(16).toString('hex');
      await pool.execute('DELETE FROM node_telegram_link_tokens WHERE userid = ? OR expires_at < UTC_TIMESTAMP()', [userid]);
      await pool.execute('INSERT INTO node_telegram_link_tokens (token, userid, expires_at) VALUES (?, ?, UTC_TIMESTAMP() + INTERVAL ? SECOND)', [token, userid, LINK_TOKEN_TTL]);
      return { token, ttl: LINK_TOKEN_TTL };
    },
    // The user a link code belongs to, used up whether or not it was still valid.
    async consumeLinkToken(token) {
      const [[row]] = await pool.execute('SELECT userid, expires_at >= UTC_TIMESTAMP() AS valid FROM node_telegram_link_tokens WHERE token = ?', [token]);
      if (!row) return null;
      await pool.execute('DELETE FROM node_telegram_link_tokens WHERE token = ?', [token]);
      return Number(row.valid) ? Number(row.userid) : null;
    },

    // The site's own search (qa_search_basic::process_search()), one page of questions plus one more
    // to tell whether there is a next page.
    async search(query, start, count) {
      const words = stringToWords(query);
      const spec = builders.qa_db_search_posts_selectspec(null, words, words, words, words, query.trim(), start, false, count + 1);
      const { entries } = await runSelect(readPool, spec);
      const rows = entries.map(([, row]) => ({
        postid: Number(row.postid), title: row.title, acount: Number(row.acount), netvotes: Number(row.netvotes), selected: row.selchildid !== null,
      }));
      return { rows: rows.slice(0, count), more: rows.length > count };
    },

    async findQuestion(postid) {
      const [[row]] = await pool.execute(
        `SELECT p.postid, p.title, p.content, p.format, p.acount, p.netvotes, p.selchildid, p.closedbyid, p.userid, p.name, u.handle
         FROM qa_posts p LEFT JOIN qa_users u ON u.userid = p.userid WHERE p.postid = ? AND p.type = 'Q'`, [postid]);
      return row ?? null;
    },
    // Visible answers, best first: the selected one, then by votes, then oldest.
    async findAnswers(questionid, offset, limit) {
      const [rows] = await pool.query(
        `SELECT a.postid, a.content, a.format, a.netvotes, a.userid, a.name, u.handle, (q.selchildid <=> a.postid) AS selected
         FROM qa_posts a JOIN qa_posts q ON q.postid = a.parentid LEFT JOIN qa_users u ON u.userid = a.userid
         WHERE a.parentid = ? AND a.type = 'A' ORDER BY selected DESC, a.netvotes DESC, a.created ASC LIMIT ?, ?`,
        [questionid, offset, limit]);
      return rows.map(row => ({ ...row, selected: Boolean(Number(row.selected)) }));
    },
    async questionsByUser(userid, limit) {
      const [rows] = await pool.query(
        "SELECT postid, title, acount, selchildid, type FROM qa_posts WHERE userid = ? AND type IN ('Q', 'Q_QUEUED') ORDER BY created DESC LIMIT ?",
        [userid, limit]);
      return rows;
    },

    async saveResults(chatId, messageId, query, start, postids) {
      await pool.execute('DELETE FROM node_telegram_results WHERE created_at < UTC_TIMESTAMP() - INTERVAL 30 DAY');
      await pool.execute(
        'REPLACE INTO node_telegram_results (chat_id, message_id, query, start, postids) VALUES (?, ?, ?, ?, ?)',
        [String(chatId), String(messageId), query.slice(0, 200), start, postids.join(',')]);
    },
    // The results message a reply or button points at, or the chat's latest one.
    async findResults(chatId, messageId = null) {
      const [[row]] = messageId === null
        ? await pool.execute('SELECT * FROM node_telegram_results WHERE chat_id = ? ORDER BY created_at DESC, message_id DESC LIMIT 1', [String(chatId)])
        : await pool.execute('SELECT * FROM node_telegram_results WHERE chat_id = ? AND message_id = ?', [String(chatId), String(messageId)]);
      return row ? { messageId: String(row.message_id), query: row.query, start: Number(row.start), postids: row.postids ? row.postids.split(',').map(Number) : [] } : null;
    },

    async listDial(chatId) {
      const [rows] = await pool.execute(
        `SELECT d.slot, d.postid, d.seen_acount, p.title, p.acount FROM node_telegram_dial d
         LEFT JOIN qa_posts p ON p.postid = d.postid AND p.type = 'Q' WHERE d.chat_id = ? ORDER BY d.slot`, [String(chatId)]);
      return rows.map(row => ({ ...row, slot: Number(row.slot), postid: Number(row.postid) }));
    },
    // Puts a question in the first free slot; says which slot, or why not.
    async addDial(chatId, postid, acount) {
      const dial = await this.listDial(chatId);
      const existing = dial.find(row => row.postid === postid);
      if (existing) return { status: 'exists', slot: existing.slot };
      const used = new Set(dial.map(row => row.slot));
      const slot = [...Array(DIAL_SLOTS).keys()].map(n => n + 1).find(n => !used.has(n));
      if (!slot) return { status: 'full' };
      await pool.execute('INSERT INTO node_telegram_dial (chat_id, slot, postid, seen_acount) VALUES (?, ?, ?, ?)', [String(chatId), slot, postid, acount]);
      return { status: 'added', slot };
    },
    async setDialSlot(chatId, slot, postid, acount) {
      await pool.execute('DELETE FROM node_telegram_dial WHERE chat_id = ? AND (slot = ? OR postid = ?)', [String(chatId), slot, postid]);
      await pool.execute('INSERT INTO node_telegram_dial (chat_id, slot, postid, seen_acount) VALUES (?, ?, ?, ?)', [String(chatId), slot, postid, acount]);
    },
    async removeDial(chatId, slot) {
      const [result] = await pool.execute('DELETE FROM node_telegram_dial WHERE chat_id = ? AND slot = ?', [String(chatId), slot]);
      return result.affectedRows > 0;
    },
    async markSeen(chatId, postid, acount) {
      await pool.execute('UPDATE node_telegram_dial SET seen_acount = ? WHERE chat_id = ? AND postid = ?', [acount, String(chatId), postid]);
    },

    async setKeyword(chatId, keyword, postid) {
      await pool.execute('REPLACE INTO node_telegram_keywords (chat_id, keyword, postid) VALUES (?, ?, ?)', [String(chatId), keyword, postid]);
    },
    async removeKeyword(chatId, keyword) {
      const [result] = await pool.execute('DELETE FROM node_telegram_keywords WHERE chat_id = ? AND keyword = ?', [String(chatId), keyword]);
      return result.affectedRows > 0;
    },
    async findKeyword(chatId, keyword) {
      const [[row]] = await pool.execute('SELECT postid FROM node_telegram_keywords WHERE chat_id = ? AND keyword = ?', [String(chatId), keyword]);
      return row ? Number(row.postid) : null;
    },
    async listKeywords(chatId) {
      const [rows] = await pool.execute(
        `SELECT k.keyword, k.postid, p.title FROM node_telegram_keywords k LEFT JOIN qa_posts p ON p.postid = k.postid
         WHERE k.chat_id = ? ORDER BY k.keyword`, [String(chatId)]);
      return rows.map(row => ({ ...row, postid: Number(row.postid) }));
    },
    async loadOptions() {
      return loadOptions(pool);
    },
  };
}

module.exports = { createTelegramRepository, DIAL_SLOTS };
