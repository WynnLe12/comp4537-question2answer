-- The Telegram bot's own state. Q2A's tables are untouched: questions, answers and users stay in
-- qa_posts and qa_users, and these tables only say which Telegram chat belongs to which user and
-- what each chat has saved.

-- A private chat with the bot and the Q2A user it acts as. userid is NULL until the chat links a
-- site account or asks its first question. telegram_only marks accounts the bot created (no email,
-- no password, verified by Telegram instead of an email link).
CREATE TABLE IF NOT EXISTS node_telegram_chats (
    chat_id BIGINT NOT NULL PRIMARY KEY,
    userid INT UNSIGNED NULL,
    telegram_only TINYINT(1) NOT NULL DEFAULT 0,
    username VARCHAR(64) NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE KEY node_telegram_chats_userid (userid)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- One-time codes a signed-in site user opens as t.me/<bot>?start=<token> to link their chat.
CREATE TABLE IF NOT EXISTS node_telegram_link_tokens (
    token CHAR(32) CHARACTER SET ascii NOT NULL PRIMARY KEY,
    userid INT UNSIGNED NOT NULL,
    expires_at DATETIME NOT NULL,
    KEY node_telegram_link_tokens_expires (expires_at)
) ENGINE=InnoDB;

-- Each search results message the bot sent, so a reply ("2", "next") or a button press on any old
-- results message finds its query, page and questions.
CREATE TABLE IF NOT EXISTS node_telegram_results (
    chat_id BIGINT NOT NULL,
    message_id BIGINT NOT NULL,
    query VARCHAR(200) NOT NULL,
    start INT UNSIGNED NOT NULL,
    postids VARCHAR(200) CHARACTER SET ascii NOT NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (chat_id, message_id),
    KEY node_telegram_results_created (created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Speed dial: up to five followed questions per chat. seen_acount is the answer count the chat last
-- saw, so /dial can show how many answers are new.
CREATE TABLE IF NOT EXISTS node_telegram_dial (
    chat_id BIGINT NOT NULL,
    slot TINYINT UNSIGNED NOT NULL,
    postid INT UNSIGNED NOT NULL,
    seen_acount INT NOT NULL DEFAULT 0,
    PRIMARY KEY (chat_id, slot),
    UNIQUE KEY node_telegram_dial_post (chat_id, postid)
) ENGINE=InnoDB;

-- Keywords a chat gives questions (/name 530 shrink, then /shrink). Unique per chat, not site-wide.
CREATE TABLE IF NOT EXISTS node_telegram_keywords (
    chat_id BIGINT NOT NULL,
    keyword VARCHAR(20) CHARACTER SET ascii NOT NULL,
    postid INT UNSIGNED NOT NULL,
    PRIMARY KEY (chat_id, keyword)
) ENGINE=InnoDB;
