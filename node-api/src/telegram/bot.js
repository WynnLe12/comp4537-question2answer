// The Telegram bot: search questions, open them, pin up to five, ask questions
// (with a Telegram-only Q2A account when the chat has none) and give them shortcut names.
// Every write goes through the same services as the website, so permissions, limits, moderation,
// points and notifications all apply.
const { randomBytes } = require('node:crypto');
const text = require('../q2a/text');
const { phpBool } = require('../q2a/php');
const { qPathAbsolute } = require('../q2a/paths');
const { DIAL_SLOTS } = require('./repository');

const PAGE_SIZE = 5;
const ANSWERS_PER_PAGE = 3;
const MAX_MESSAGE = 4000; // Telegram allows 4096 characters
const KEYWORD = /^[a-z][a-z0-9_]{0,19}$/;
const PIN_HELP = [
  '• Pin one: tap 📌 Pin under a question',
  '• See your pins: /pins',
  '• Open pin 1: /1 (and so on, up to /5)',
  '• Swap one: <code>/pin 412 2</code> puts question 412 in pin 2',
  '• Remove pin 2: <code>/unpin 2</code>',
].join('\n');
const SHORTCUT_HELP = [
  '• Make one: <code>/name 412 volumes</code> (412 is the question number, volumes is the name you pick)',
  '• Use it: send /volumes to open question 412',
  '• See yours: /names',
  '• Remove one: <code>/unname volumes</code>',
].join('\n');
const COMMANDS = ['start', 'help', 'search', 'q', 'next', 'prev', 'pins', 'pin', 'unpin', 'ask', 'name', 'unname', 'names', 'mine', 'setlogin', 'unlink', 'whoami'];
const MENU = [
  ['search', 'Search questions: /search docker volumes'],
  ['ask', 'Ask: /ask Title | details | tags'],
  ['pins', 'Your pinned questions (up to 5)'],
  ['mine', 'Questions you asked'],
  ['names', 'Your shortcuts'],
  ['help', 'How to use this bot'],
];

const esc = value => String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
function snippet(value, max) {
  const flat = String(value ?? '').replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat;
}
const plural = (n, word) => `${n} ${word}${Number(n) === 1 ? '' : 's'}`;

// Telegram requests all come from Telegram's servers, so Q2A's per-IP limits would count every chat
// as one visitor. Each chat gets its own address in a private (unique local) IPv6 range instead.
function chatIp(chatId) {
  const id = BigInt.asUintN(64, BigInt(chatId)).toString(16).padStart(16, '0');
  return `fd54:6c67:7261:0:${id.match(/.{4}/g).join(':')}`;
}

// Handles to try for a new Telegram-only account, following Q2A's handle rules (registrationInput()).
function handleCandidates(from, chatId) {
  const clean = value => [...String(value ?? '')].filter(c => c.codePointAt(0) <= 0xffff).join('')
    .replace(/\p{C}/gu, '').replace(/[@+/\s]/g, '').slice(0, 20);
  const valid = value => value && !['.', '..'].includes(value) && !/\banonymous\b/i.test(value);
  const username = clean(from?.username);
  const first = clean(from?.first_name);
  return [username, username && `${username.slice(0, 17)}_tg`, first, first && `${first.slice(0, 13)}_${String(chatId).slice(-6)}`,
    `tg_${String(chatId).slice(-17)}`, `tg_${randomBytes(6).toString('hex')}`].filter(valid);
}

// Friendly text for the posts service's errors.
function askError(error, options) {
  const fields = error.fields ?? {};
  const lines = [];
  if (fields.title === 'min_length' || fields.title === 'required') lines.push(`The title needs at least ${options.get('min_len_q_title')} characters.`);
  if (fields.title === 'max_length') lines.push('The title is too long.');
  if (fields.content === 'min_length' || fields.content === 'required') lines.push(`The details need at least ${options.get('min_len_q_content')} characters. Add them after a |.`);
  if (fields.content === 'max_length') lines.push('The details are too long.');
  if (fields.tags === 'min_tags') lines.push(`Add at least ${options.get('min_num_q_tags')} tags after a second |.`);
  if (fields.tags === 'max_tags' || fields.tags === 'max_length') lines.push('Too many tags.');
  if (fields.categoryid) lines.push('This site needs a category, which the bot cannot choose yet. Ask on the website instead.');
  if (lines.length) return lines.join('\n');
  switch (error.code) {
    case 'duplicate_content': return 'That question was just asked.';
    case 'ask_limit': return 'You have asked too many questions recently. Try again later.';
    case 'ask_must_confirm': return 'Your account needs a confirmed email before it can ask.';
    case 'ask_must_be_approved': return 'Your account is waiting for an administrator to approve it.';
    case 'captcha_required': return 'This site needs a captcha to ask, which Telegram cannot show. Ask on the website instead.';
    case 'no_permission': case 'unauthenticated': return 'Your account is not allowed to ask questions.';
    default: return null;
  }
}

function createTelegramBot({ client, repository, postService, accountService = null, apiUsage, botUsername = '', allowAccounts = true, log = console }) {
  async function meterChat(chatId) {
    if (apiUsage) await apiUsage.recordTelegram((await repository.findChat(chatId))?.userid);
  }
  const send = (chatId, body, extra) => client.sendMessage(chatId, body, extra);
  const keyboard = rows => ({ reply_markup: { inline_keyboard: rows.filter(row => row.length) } });

  // --- search results ---
  async function renderResults(query, start) {
    const { rows, more } = await repository.search(query, start, PAGE_SIZE);
    if (!rows.length) {
      return { postids: [], body: start ? 'No more results.' : `No questions match <b>${esc(query)}</b>.\nTry other words, or ask it with /ask.` };
    }
    const lines = rows.map((row, i) => `${i + 1}. <b>#${row.postid}</b> ${esc(row.title)} · ${plural(row.acount, 'answer')}${row.selected ? ' ✓' : ''}`);
    const body = `🔎 <b>${esc(query)}</b> · results ${start + 1}–${start + rows.length}\n\n${lines.join('\n')}\n\n<i>Tap a number, or reply to this message with one.</i>`;
    const nav = [];
    if (start > 0) nav.push({ text: '◀ Prev', callback_data: 'p' });
    if (more) nav.push({ text: 'Next ▶', callback_data: 'n' });
    return { postids: rows.map(row => row.postid), body, extra: keyboard([rows.map((row, i) => ({ text: String(i + 1), callback_data: `o:${row.postid}` })), nav]) };
  }
  async function search(chatId, query) {
    await meterChat(chatId);
    query = query.trim().slice(0, 200);
    if (!query) return send(chatId, 'What should I search for? For example: <code>/search docker volumes</code>');
    const page = await renderResults(query, 0);
    const message = await send(chatId, page.body, page.extra);
    if (page.postids.length) await repository.saveResults(chatId, message.message_id, query, 0, page.postids);
  }
  // Next or previous page. A button edits its own message; a typed "next" sends a new one.
  async function turnPage(chatId, results, step, { edit = false } = {}) {
    if (!results) return send(chatId, 'Search for something first, for example: <code>/search docker</code>');
    const start = Math.max(0, results.start + step * PAGE_SIZE);
    await meterChat(chatId);
    const page = await renderResults(results.query, start);
    if (!page.postids.length) return edit ? null : send(chatId, page.body);
    const message = edit
      ? await client.editMessageText(chatId, Number(results.messageId), page.body, page.extra).then(() => ({ message_id: results.messageId }))
      : await send(chatId, page.body, page.extra);
    await repository.saveResults(chatId, message.message_id, results.query, start, page.postids);
  }
  async function openPosition(chatId, results, position) {
    const postid = results?.postids[position - 1];
    if (!postid) return send(chatId, results ? `Pick a number from 1 to ${results.postids.length}.` : 'Search for something first.');
    return openQuestion(chatId, postid);
  }

  // --- one question ---
  async function openQuestion(chatId, postid) {
    await meterChat(chatId);
    const [question, options] = await Promise.all([repository.findQuestion(postid), repository.loadOptions()]);
    if (!question) return send(chatId, `There is no question #${esc(postid)}.`);
    const censor = value => text.blockWordsReplace(value ?? '', options.get('block_bad_words'));
    const plain = (content, format) => censor(text.viewerText(content ?? '', format ?? ''));
    const author = question.handle ?? question.name ?? 'anonymous';
    const [best] = await repository.findAnswers(postid, 0, 1);
    const dial = await repository.listDial(chatId);
    const inDial = dial.find(row => row.postid === Number(postid));
    if (inDial) await repository.markSeen(chatId, postid, question.acount);

    const head = `❓ <b>#${question.postid} ${esc(censor(question.title))}</b>\n<i>asked by ${esc(author)} · ▲${question.netvotes} · ${plural(question.acount, 'answer')}${question.closedbyid ? ' · closed' : ''}</i>`;
    const link = `\n\n<a href="${esc(qPathAbsolute(options, question.postid, question.title))}">Open on the website</a>`;
    let answer = '';
    if (best) answer = `\n\n${best.selected ? '✅ <b>Best answer</b>' : '💬 <b>Top answer</b>'} · ${esc(best.handle ?? best.name ?? 'anonymous')} · ▲${best.netvotes}\n`;
    const room = MAX_MESSAGE - head.length - link.length - answer.length;
    const questionText = snippet(plain(question.content, question.format), Math.min(700, Math.floor(room / 3)));
    const answerText = best ? snippet(plain(best.content, best.format), room - questionText.length - 10) : '';
    const body = `${head}${questionText ? `\n\n${esc(questionText)}` : ''}${best ? `${answer}${esc(answerText)}` : '\n\n<i>No answers yet.</i>'}${link}`;
    const buttons = [];
    if (question.acount > 1) buttons.push({ text: `More answers (${question.acount - 1})`, callback_data: `a:${question.postid}:1` });
    buttons.push(inDial ? { text: `📌 Pinned as /${inDial.slot}`, callback_data: `x:${inDial.slot}` } : { text: '📌 Pin', callback_data: `d:${question.postid}` });
    return send(chatId, body, keyboard([buttons]));
  }
  async function moreAnswers(chatId, postid, offset) {
    await meterChat(chatId);
    const [question, options] = await Promise.all([repository.findQuestion(postid), repository.loadOptions()]);
    if (!question) return send(chatId, `There is no question #${esc(postid)}.`);
    const answers = await repository.findAnswers(postid, offset, ANSWERS_PER_PAGE + 1);
    if (!answers.length) return send(chatId, 'No more answers.');
    const shown = answers.slice(0, ANSWERS_PER_PAGE);
    const each = Math.floor((MAX_MESSAGE - 200) / shown.length) - 80;
    const parts = shown.map(answer => `💬 <b>${esc(answer.handle ?? answer.name ?? 'anonymous')}</b> · ▲${answer.netvotes}${answer.selected ? ' · ✅ best' : ''}\n${esc(snippet(text.blockWordsReplace(text.viewerText(answer.content ?? '', answer.format ?? ''), options.get('block_bad_words')), each))}`);
    const body = `<b>#${question.postid} ${esc(question.title)}</b> · answers ${offset + 1}–${offset + shown.length} of ${question.acount}\n\n${parts.join('\n\n')}`;
    const more = answers.length > ANSWERS_PER_PAGE ? [{ text: 'More answers', callback_data: `a:${postid}:${offset + ANSWERS_PER_PAGE}` }] : [];
    return send(chatId, body, keyboard([more]));
  }

  // --- pinned questions (stored as the chat's dial: slots 1 to 5) ---
  async function showDial(chatId) {
    const dial = await repository.listDial(chatId);
    const bySlot = new Map(dial.map(row => [row.slot, row]));
    const lines = [];
    for (let slot = 1; slot <= DIAL_SLOTS; slot++) {
      const row = bySlot.get(slot);
      if (!row) { lines.push(`/${slot} <i>empty</i>`); continue; }
      if (row.title === null) { lines.push(`/${slot} #${row.postid} <i>no longer available</i>`); continue; }
      const fresh = Number(row.acount) - Number(row.seen_acount);
      lines.push(`/${slot} <b>#${row.postid}</b> ${esc(row.title)}${fresh > 0 ? ` · 🆕 ${plural(fresh, 'new answer')}` : ''}`);
    }
    return send(chatId, `📌 <b>Pinned questions</b>\n\n${lines.join('\n')}\n\n${PIN_HELP}`);
  }
  async function addToDial(chatId, postid) {
    const question = await repository.findQuestion(postid);
    if (!question) return send(chatId, `There is no question #${esc(postid)}.`);
    const result = await repository.addDial(chatId, Number(postid), Number(question.acount));
    if (result.status === 'exists') return send(chatId, `#${postid} is already pinned as /${result.slot}.`);
    if (result.status === 'added') return send(chatId, `📌 Pinned #${postid} as /${result.slot}.`);
    const dial = await repository.listDial(chatId);
    return send(chatId, `You already have ${DIAL_SLOTS} pins. Replace which one with #${postid}?`, keyboard(
      dial.map(row => [{ text: `/${row.slot} ${snippet(row.title ?? `#${row.postid}`, 40)}`, callback_data: `r:${postid}:${row.slot}` }])));
  }

  // /pin 412 adds to the first free slot; /pin 412 3 puts it in slot 3, replacing what was there.
  async function pinCommand(chatId, args) {
    const [id, slotArg] = args.trim().replace(/^#/, '').split(/\s+/);
    if (!/^\d+$/.test(id ?? '')) return send(chatId, `Pin a question by its number, for example <code>/pin 412</code>, or <code>/pin 412 2</code> to put it in slot 2.\n\n${PIN_HELP}`);
    if (slotArg === undefined) return addToDial(chatId, Number(id));
    const slot = Number(slotArg.replace('/', ''));
    if (!Number.isInteger(slot) || slot < 1 || slot > DIAL_SLOTS) return send(chatId, `Pins are numbered 1 to ${DIAL_SLOTS}.`);
    const question = await repository.findQuestion(Number(id));
    if (!question) return send(chatId, `There is no question #${esc(id)}.`);
    await repository.setDialSlot(chatId, slot, Number(id), Number(question.acount));
    return send(chatId, `📌 #${id} is now pin /${slot}.`);
  }

  // --- accounts ---
  async function ensureAccount(chatId, from) {
    const chat = await repository.findChat(chatId);
    if (chat?.userid) return { userid: Number(chat.userid), handle: chat.handle, created: false };
    if (!allowAccounts) return null;
    const result = await repository.createTelegramUser(chatId, handleCandidates(from, chatId), chatIp(chatId));
    return result;
  }
  async function ask(chatId, from, args) {
    const [title, details = '', tags = ''] = args.split('|').map(part => part.trim());
    if (!title) {
      return send(chatId, 'Ask like this:\n<code>/ask Your question title | more details | tag1 tag2</code>\nOnly the title is required.');
    }
    const account = await ensureAccount(chatId, from);
    if (!account) return send(chatId, 'Asking from Telegram is turned off on this site. Ask on the website instead.');
    const options = await repository.loadOptions();
    await apiUsage?.recordTelegram(account.userid);
    let result;
    try {
      result = await postService.createQuestion({
        identity: { id: account.userid }, ip: chatIp(chatId), cookieid: null,
        body: { title, content: details, format: '', tags: tags || undefined, notify: true },
      });
    } catch (error) {
      const message = error.status ? askError(error, options) : null;
      if (!message) throw error;
      return send(chatId, `Not posted. ${esc(message)}`);
    }
    const welcome = account.created ? `\nI made you an account on the site called <b>${esc(account.handle)}</b>. /setlogin adds an email and password so you can sign in on the website too.\n` : '';
    const status = result.queued ? 'It is waiting for a moderator to approve it.' : "I'll message you here when someone answers.";
    return send(chatId, `✅ Posted as <b>#${result.id}</b>. ${status}\n${welcome}\nTip: give it a shortcut so you don't need the number. For example, <code>/name ${result.id} docker</code> lets you open it later by sending /docker.`);
  }
  async function mine(chatId) {
    const chat = await repository.findChat(chatId);
    if (!chat?.userid) return send(chatId, 'You have not asked anything yet. Try /ask.');
    await apiUsage?.recordTelegram(chat.userid);
    const rows = await repository.questionsByUser(chat.userid, 10);
    if (!rows.length) return send(chatId, 'You have not asked anything yet. Try /ask.');
    const lines = rows.map(row => `/q${row.postid} ${esc(row.title)} · ${row.type === 'Q_QUEUED' ? 'waiting for approval' : `${plural(row.acount, 'answer')}${row.selchildid ? ' ✓' : ''}`}`);
    return send(chatId, `🙋 <b>Your questions</b>\n\n${lines.join('\n')}`);
  }
  async function linkWithToken(chatId, token) {
    const userid = /^[a-f0-9]{32}$/.test(token) ? await repository.consumeLinkToken(token) : null;
    if (!userid) return send(chatId, 'That link has expired or was already used. Make a new one on the website.');
    const chat = await repository.findChat(chatId);
    if (chat?.userid && Number(chat.userid) !== userid && Number(chat.telegram_only)) {
      return send(chatId, `This chat already has its own account, <b>${esc(chat.handle)}</b>, with the questions you asked here. Use /setlogin to add a website login to it instead.`);
    }
    await repository.linkChat(chatId, userid);
    const linked = await repository.findChat(chatId);
    return send(chatId, `🔗 Linked to <b>${esc(linked?.handle)}</b>. Questions you ask here are posted as you, and I'll message you about answers.`);
  }
  // A website login for an account made in Telegram: save the email, then send Q2A's normal
  // "choose a password" email. The password is set on the website, never typed into the chat.
  async function setLogin(chatId, from, email) {
    email = email.trim();
    const steps = 'How it works:\n1. Send /setlogin and your email\n2. I email you a link\n3. Open it and choose a password on the website\nThen sign in on the website with that email and password.';
    if (!email) return send(chatId, `To sign in on the website too, send /setlogin and your email, for example: <code>/setlogin you@example.com</code>\n\n${steps}`);
    if (email.length > 80 || !text.emailValidate(email)) return send(chatId, 'That does not look like an email address.');
    if (!accountService) return send(chatId, 'Website logins cannot be set up right now.');
    let chat = await repository.findChat(chatId);
    if (chat?.userid && !Number(chat.telegram_only)) return send(chatId, `You already use the website account <b>${esc(chat.handle)}</b>, which has its own login.`);
    // Accounts are never combined, so an email that already has a website account cannot be used.
    if (await repository.emailInUse(email, chat?.userid ?? null)) {
      return send(chatId, 'That email already has an account on the website. Sign in there with it, or use a different email here.');
    }
    const account = await ensureAccount(chatId, from);
    if (!account) return send(chatId, 'Accounts cannot be made from Telegram on this site. Sign up on the website instead.');
    chat = await repository.findChat(chatId);
    if (!await repository.setEmail(account.userid, email)) {
      return send(chatId, 'That email already has an account on the website. Sign in there with it, or use a different email here.');
    }
    try {
      await accountService.startPasswordReset({ ip: chatIp(chatId), body: { emailHandle: email } });
    } catch (error) {
      if (!error.status) throw error;
      return send(chatId, 'I saved your email but could not send the email. Try /setlogin again later.');
    }
    const made = account.created ? `I made you an account called <b>${esc(account.handle)}</b>. ` : '';
    return send(chatId, `📧 ${made}I sent a link to <b>${esc(email)}</b>.\nOpen it and choose a password. Then sign in on the website with that email (or the name <b>${esc(chat.handle)}</b>) and your password.`);
  }
  async function unlink(chatId) {
    const chat = await repository.findChat(chatId);
    if (!chat?.userid) return send(chatId, 'This chat is not linked to any account.');
    if (Number(chat.telegram_only) && !chat.email) {
      return send(chatId, `Your account <b>${esc(chat.handle)}</b> only exists here, so unlinking would lose it. Add a website login with /setlogin first.`);
    }
    await repository.unlinkChat(chatId);
    return send(chatId, `Unlinked from <b>${esc(chat.handle)}</b>. Your pins and shortcuts stay in this chat.`);
  }

  // --- shortcuts (a chat's own names for questions; stored as keywords) ---
  async function nameQuestion(chatId, args) {
    const [id, keyword] = args.trim().replace(/^#/, '').split(/\s+/);
    const word = String(keyword ?? '').toLowerCase().replace(/^\//, '');
    if (!/^\d+$/.test(id ?? '') || !word) return send(chatId, `Send /name, the question's number, then the name you want. For example, <code>/name 412 volumes</code> lets you open question 412 by sending /volumes.`);
    if (!KEYWORD.test(word)) return send(chatId, 'A shortcut must start with a letter and use only letters, numbers and _ (up to 20 characters). For example: <code>volumes</code> or <code>docker_2</code>.');
    if (COMMANDS.includes(word) || /^q\d+$/.test(word)) return send(chatId, `<code>${esc(word)}</code> is already one of my commands. Pick another name.`);
    if (!await repository.findQuestion(Number(id))) return send(chatId, `There is no question #${esc(id)}.`);
    await repository.setKeyword(chatId, word, Number(id));
    return send(chatId, `🏷 Shortcut saved. Send /${word} to open question #${id}.`);
  }
  async function listNames(chatId) {
    const rows = await repository.listKeywords(chatId);
    if (!rows.length) return send(chatId, `You have no shortcuts yet.\n${SHORTCUT_HELP}`);
    return send(chatId, `🏷 <b>Your shortcuts</b>\n\n${rows.map(row => `/${row.keyword} opens #${row.postid} ${esc(row.title ?? '(no longer available)')}`).join('\n')}\n\nTo remove one, send /unname and its name, for example <code>/unname ${esc(rows[0].keyword)}</code>.`);
  }

  function help(chatId) {
    return send(chatId, [
      "👋 <b>Here's what I can do</b>",
      '',
      '🔎 <b>Find questions</b>',
      'Send any words, for example: <code>docker volumes</code>',
      "I'll show 5 matching questions. Tap a number to open one, or Next ▶ for more.",
      '',
      '❓ <b>Open a question by its number</b>',
      'Every question has a number. Send it with #, for example: <code>#412</code>',
      '',
      `📌 <b>Pin questions</b> (up to ${DIAL_SLOTS}) to keep them one tap away`,
      PIN_HELP,
      '',
      '🙋 <b>Ask a question</b>',
      'Send /ask and your question, for example:',
      '<code>/ask How do I shrink a Docker image?</code>',
      'To add details or tags, put a | before each, for example:',
      '<code>/ask How do I shrink a Docker image? | I use node:24 | docker</code>',
      "I'll message you when someone answers. See your questions: /mine",
      '',
      "🏷 <b>Shortcuts</b>: your own name for a question, so you don't need its number",
      SHORTCUT_HELP,
      '',
      '👤 <b>Your account</b>: /whoami',
      'To sign in on the website too, send /setlogin and your email, for example: <code>/setlogin you@example.com</code>',
    ].join('\n'));
  }
  async function whoami(chatId) {
    const chat = await repository.findChat(chatId);
    if (!chat?.userid) return send(chatId, "You don't have an account yet. I'll make one for you the first time you ask a question with /ask.");
    return send(chatId, `You are <b>${esc(chat.handle)}</b>${Number(chat.telegram_only) ? ` (made in Telegram${chat.email ? `, login email ${esc(chat.email)}` : ', no website login yet: /setlogin'})` : ' (linked website account)'}.`);
  }

  // --- dispatch ---
  async function handleCommand(chatId, from, command, args) {
    if (/^[1-9]$/.test(command)) {
      const row = (await repository.listDial(chatId)).find(entry => entry.slot === Number(command));
      return row ? openQuestion(chatId, row.postid) : send(chatId, `Pin /${command} is empty. See /pins.`);
    }
    const quick = /^q(\d+)$/.exec(command);
    if (quick) return openQuestion(chatId, Number(quick[1]));
    switch (command) {
      case 'start': return args ? linkWithToken(chatId, args.trim()) : help(chatId);
      case 'help': return help(chatId);
      case 'search': case 's': return search(chatId, args);
      case 'q': return /^#?\d+$/.test(args.trim()) ? openQuestion(chatId, Number(args.trim().replace('#', ''))) : send(chatId, 'Open a question like this: <code>/q 412</code>');
      case 'next': return turnPage(chatId, await repository.findResults(chatId), 1);
      case 'prev': return turnPage(chatId, await repository.findResults(chatId), -1);
      case 'pins': return showDial(chatId);
      case 'pin': return pinCommand(chatId, args);
      case 'unpin': {
        const slot = Number(args.trim().replace('/', ''));
        if (!Number.isInteger(slot) || slot < 1 || slot > DIAL_SLOTS) return send(chatId, 'Unpin by its number, for example <code>/unpin 2</code>. See /pins.');
        return send(chatId, await repository.removeDial(chatId, slot) ? `Unpinned /${slot}.` : `Pin /${slot} was already empty.`);
      }
      case 'ask': return ask(chatId, from, args);
      case 'name': return nameQuestion(chatId, args);
      case 'unname': {
        const word = args.trim().toLowerCase().replace(/^\//, '');
        return send(chatId, word && await repository.removeKeyword(chatId, word) ? `Removed the shortcut /${esc(word)}.` : 'You have no shortcut with that name. See /names.');
      }
      case 'names': return listNames(chatId);
      case 'mine': return mine(chatId);
      case 'setlogin': return setLogin(chatId, from, args);
      case 'unlink': return unlink(chatId);
      case 'whoami': return whoami(chatId);
      default: {
        const postid = KEYWORD.test(command) ? await repository.findKeyword(chatId, command) : null;
        return postid ? openQuestion(chatId, postid) : send(chatId, `I don't know /${esc(command)}. See /help.`);
      }
    }
  }

  async function handleMessage(message) {
    const chatId = message.chat.id;
    if (message.chat.type !== 'private') {
      if (/^\//.test(message.text ?? '')) await send(chatId, 'Message me directly to search and ask questions.');
      return;
    }
    const body = String(message.text ?? '').trim();
    if (!body) return send(chatId, 'Send me words to search for. See /help.');
    await repository.touchChat(chatId, message.from?.username);

    // A reply to a results message: a number opens that result, "next"/"prev" turns its page.
    const replyTo = message.reply_to_message;
    if (replyTo?.from?.is_bot) {
      const results = await repository.findResults(chatId, replyTo.message_id);
      if (results) {
        if (/^\d+$/.test(body)) return openPosition(chatId, results, Number(body));
        if (/^(next|more|n)$/i.test(body)) return turnPage(chatId, results, 1);
        if (/^(prev|back|p)$/i.test(body)) return turnPage(chatId, results, -1);
      }
    }
    const command = /^\/([A-Za-z0-9_]+)(?:@(\w+))?(?:\s+([\s\S]*))?$/.exec(body);
    if (command) {
      if (command[2] && botUsername && command[2].toLowerCase() !== botUsername.toLowerCase()) return;
      return handleCommand(chatId, message.from, command[1].toLowerCase(), command[3] ?? '');
    }
    if (/^(next|more)$/i.test(body)) return turnPage(chatId, await repository.findResults(chatId), 1);
    if (/^(prev|back)$/i.test(body)) return turnPage(chatId, await repository.findResults(chatId), -1);
    const hash = /^#(\d{1,10})$/.exec(body);
    if (hash) return openQuestion(chatId, Number(hash[1]));
    // A bare small number picks from the latest results.
    if (/^\d$/.test(body)) return openPosition(chatId, await repository.findResults(chatId), Number(body));
    return search(chatId, body);
  }

  async function handleCallback(callback) {
    const chatId = callback.message?.chat?.id;
    const data = String(callback.data ?? '');
    await client.answerCallbackQuery(callback.id).catch(() => {});
    if (!chatId || callback.message.chat.type !== 'private') return;
    await repository.touchChat(chatId, callback.from?.username);
    let match;
    if (data === 'n' || data === 'p') {
      return turnPage(chatId, await repository.findResults(chatId, callback.message.message_id), data === 'n' ? 1 : -1, { edit: true });
    }
    if ((match = /^o:(\d+)$/.exec(data))) return openQuestion(chatId, Number(match[1]));
    if ((match = /^a:(\d+):(\d+)$/.exec(data))) return moreAnswers(chatId, Number(match[1]), Number(match[2]));
    if ((match = /^d:(\d+)$/.exec(data))) return addToDial(chatId, Number(match[1]));
    if ((match = /^x:(\d)$/.exec(data))) return send(chatId, `Already pinned as /${match[1]}. <code>/unpin ${match[1]}</code> removes it.`);
    if ((match = /^r:(\d+):(\d)$/.exec(data))) {
      const question = await repository.findQuestion(Number(match[1]));
      if (!question) return send(chatId, `There is no question #${match[1]}.`);
      await repository.setDialSlot(chatId, Number(match[2]), Number(match[1]), Number(question.acount));
      return send(chatId, `📌 #${match[1]} is now pin /${match[2]}.`);
    }
  }

  async function handleUpdate(update) {
    try {
      if (update.callback_query) return await handleCallback(update.callback_query);
      if (update.message) return await handleMessage(update.message);
    } catch (error) {
      log.error('Telegram update failed:', error.message);
      const chatId = update.message?.chat?.id ?? update.callback_query?.message?.chat?.id;
      if (chatId) await send(chatId, 'Something went wrong. Please try again.').catch(() => {});
    }
  }

  // A notification for a user: the push version of the email Q2A sent (or would have sent, for
  // Telegram-only accounts, which have no email).
  async function notifyUser(userid, { subject, content, questionid }) {
    const chatId = await repository.chatForUser(userid);
    if (!chatId) return false;
    const body = `🔔 <b>${esc(subject)}</b>${content ? `\n\n${esc(snippet(content, 1500))}` : ''}`;
    const extra = questionid ? keyboard([[{ text: `Open #${questionid}`, callback_data: `o:${questionid}` }]]) : {};
    await send(chatId, body, extra);
    return true;
  }

  return { handleUpdate, notifyUser, menu: MENU };
}

module.exports = { createTelegramBot, chatIp, handleCandidates, snippet, esc };
