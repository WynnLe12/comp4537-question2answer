# Telegram bot

People can search the site, pin questions, ask their own and get answers pushed to them, all from
a Telegram chat. The bot is part of the Node API (`node-api/src/telegram/`) and runs only when
`TELEGRAM_BOT_TOKEN` is set. Q2A's own tables are unchanged: questions, answers and users stay in
`qa_posts` and `qa_users`, and the bot keeps its state in five `node_telegram_*` tables
(`node-api/migrations/002_telegram_tables.sql`, applied by the Node seed).

## Using it

| Send | Does |
| --- | --- |
| any words, or `/search docker volumes` | 5 matching questions, from the site's own search. Tap a number to open one, or reply to the results with a number. Next ▶ / ◀ Prev page in place. `next` / `prev`, typed or as a reply, also work. |
| `#412` or `/q412` | Opens question 412: the question, its best (selected, else top-voted) answer, a link to the site, More answers and 📌 Pin buttons |
| 📌 Pin on a question or `/pin 412`; `/pins`; `/1`…`/5`; `/pin 412 2`; `/unpin 2` | Pinned questions: up to 5 per chat. `/pins` shows how many answers are new since you last opened each, `/1`…`/5` open them, `/pin 412 2` puts 412 in place of pin 2, `/unpin 2` frees it. When all 5 are used, Pin asks which one to replace. (Stored in `node_telegram_dial`.) |
| `/ask Title \| details \| tag1 tag2` | Posts a question (only the title is required). You get a message here when it is answered. `/mine` lists your questions. |
| `/name 412 volumes`, then `/volumes`; `/names`; `/unname volumes` | Shortcuts: a chat's own name for a question, so nobody has to remember its number. Names start with a letter and use letters, numbers and `_` (up to 20), and can't be a command name. They belong to the chat, not the site. (Stored in `node_telegram_keywords`.) |
| `/whoami`, `/setlogin you@example.com`, `/unlink` | Account: see it, add a website login to an account made in Telegram, unlink a website account |

The bot only serves private chats. In a group it answers commands with "message me directly".

## Accounts

Searching, opening, pins and shortcuts need no account; they belong to the chat. Asking
needs a Q2A user, so the questions go through the normal posting service with its permissions,
limits, moderation, points and notifications:

- **Telegram-only accounts.** A chat with no account gets one on its first `/ask`. It is named
  after the Telegram username (or first name, or `tg_<id>`), following Q2A's handle rules, and has no
  email and no password. Telegram already verified the person with a phone number, so the account is
  marked email-confirmed (`flags` bit 1) and can post while `confirm_user_emails` is on.
  `node_telegram_chats.telegram_only = 1` is the label for these accounts. Set `TELEGRAM_ACCOUNTS=0`
  to stop the bot making them; chats must then link a website account to ask.
- **Adding a website login.** `/setlogin you@example.com` saves the email on the same account (if no
  other account uses it) and sends the normal password reset email, so the person chooses a password
  on the site. The account is upgraded, never merged, so questions and points stay together.
- **Linking a website account.** The bot does not mention this, since there is no website button for it yet. A signed-in user calls `POST /api/v1/telegram/link` and opens the
  `https://t.me/<bot>?start=<code>` URL it returns. Pressing Start links the chat. The code works once,
  for 15 minutes. A chat that already has its own Telegram account keeps it (it is told to use
  `/setlogin` instead): accounts are never combined. A Telegram-only account with no email cannot be unlinked, since nothing else
  could reach it.
- **IP limits.** Every update comes from Telegram's servers, so each chat posts from its own address
  in a private IPv6 range (`fd54:6c67:7261:0:<chat id>`). Q2A's per-IP limits then apply per chat
  instead of to all Telegram users together.
- **What a chat can see.** Before showing a question, its answers, or saving it as a pin or
  shortcut, the bot asks `postService.canViewQuestion()`. That is the website's own question page
  rule (`checkQuestionPage()` in `src/services/post-common.js`), so `permit_view_q_page`,
  category levels, hidden and queued posts, blocked users and blocked IPs all apply. It runs as the
  chat's account, or as a signed-out visitor when the chat has none. A question the chat may not
  see gets the same reply as a missing one. Search lists titles only, as the website's search page does.

## Notifications

`queueNotification()` in `src/q2a/mail.js` (every `qa_event_notify` email for a user: answers,
comments, selected answers, wall posts, private messages) also hands the notification to the bot when
it is running. The bot sends it to the user's linked chat with an "Open #id" button, after the
change commits. Users without an email (Telegram-only accounts) get these messages even though no
email goes out. Without a token, mail.js behaves exactly as before.

## Running it

1. Create a bot with `@BotFather` (`/newbot`) and put its token and username in `.env`:
   `TELEGRAM_BOT_TOKEN=...` and `TELEGRAM_BOT_USERNAME=...` (without `@`). Never commit the token;
   `/revoke` in BotFather replaces a leaked one.
2. `docker compose up -d --build`. The API log says `Telegram bot polling for updates`.

Locally the bot **long-polls** Telegram, so it needs no public URL.

**On the deployed server** it uses a **webhook**. `compose.demo.yaml` sets `TELEGRAM_WEBHOOK_URL`
to `https://$DEMO_API_HOST/api/v1/telegram/webhook`, Caddy forwards `/api/v1/telegram/*` to the API,
and the API registers the webhook (with `TELEGRAM_WEBHOOK_SECRET`) every time it starts. It refuses
requests without that secret in `X-Telegram-Bot-Api-Secret-Token`, and does not start at all if the
secret is missing. Step-by-step setup is in
[MILESTONE_DEPLOYMENT.md](../MILESTONE_DEPLOYMENT.md#turn-on-the-telegram-bot).

Telegram sends a bot's updates to one place. A local copy that finds a webhook set (the server's)
logs that and does not poll, rather than removing it. Give local development its own bot token.
Run one API instance per token.

## API

| Method and path | Needs | Returns |
| --- | --- | --- |
| POST `/api/v1/telegram/link` | signed-in session, `X-Q2A-Request: 1`, JSON body | 201 `{ url, expiresIn }` |
| GET `/api/v1/telegram/link` | signed-in session | `{ linked }` |
| POST `/api/v1/telegram/webhook` | webhook mode, Telegram's secret header | 200 |

## Tests

`node-api/tests/integration/telegram.test.js` covers the commands, buttons, replies, paging,
pins, shortcuts, asking (account creation, errors), linking, `/setlogin`, the notification
channel, the routes and the API client (which never puts the token in errors). Telegram's API and the
repository are fakes; the repository's SQL was checked against the Docker database.

## Not done yet

- The website has no button for linking yet; the link endpoint exists for the UI to call.
- Answering and commenting from Telegram.
- Sites that require a category or a captcha to ask: the bot explains that the website is needed.
