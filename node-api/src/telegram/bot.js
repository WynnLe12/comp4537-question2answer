// The Telegram bot: search questions, open them, pin up to five, ask questions
// (with a Telegram-only Q2A account when the chat has none) and give them shortcut names.
// Every write goes through the same services as the website, so permissions, limits, moderation,
// points and notifications all apply.
const { randomBytes } = require('node:crypto');
const text = require('../q2a/text');
const { phpBool } = require('../q2a/php');
const { qPathAbsolute } = require('../q2a/paths');
const { DIAL_SLOTS } = require('./repository');
const messages = require('../messages/telegram');

const PAGE_SIZE = 5;
const ANSWERS_PER_PAGE = 3;
const MAX_MESSAGE = 4000; // Telegram allows 4096 characters
const KEYWORD = /^[a-z][a-z0-9_]{0,19}$/;
const COMMANDS = ['start', 'help', 'search', 'q', 'next', 'prev', 'pins', 'pin', 'unpin', 'ask', 'name', 'unname', 'names', 'mine', 'setlogin', 'unlink', 'whoami'];
const MENU = [
  ['search', messages.menu.search],
  ['ask', messages.menu.ask],
  ['pins', messages.menu.pins],
  ['mine', messages.menu.mine],
  ['names', messages.menu.names],
  ['help', messages.menu.help],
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
  if (fields.title === 'min_length' || fields.title === 'required') lines.push(messages.posting.titleTooShort(options.get('min_len_q_title')));
  if (fields.title === 'max_length') lines.push(messages.posting.titleTooLong);
  if (fields.content === 'min_length' || fields.content === 'required') lines.push(messages.posting.detailsTooShort(options.get('min_len_q_content')));
  if (fields.content === 'max_length') lines.push(messages.posting.detailsTooLong);
  if (fields.tags === 'min_tags') lines.push(messages.posting.tagsTooFew(options.get('min_num_q_tags')));
  if (fields.tags === 'max_tags' || fields.tags === 'max_length') lines.push(messages.posting.tagsTooMany);
  if (fields.categoryid) lines.push(messages.posting.categoryRequired);
  if (lines.length) return lines.join('\n');
  switch (error.code) {
    case 'duplicate_content': return messages.posting.duplicate;
    case 'ask_limit': return messages.posting.rateLimited;
    case 'ask_must_confirm': return messages.posting.confirmEmail;
    case 'ask_must_be_approved': return messages.posting.awaitingApproval;
    case 'captcha_required': return messages.posting.captchaRequired;
    case 'no_permission': case 'unauthenticated': return messages.posting.notAllowed;
    default: return null;
  }
}

function createTelegramBot({ client, repository, postService, accountService = null, apiUsage, botUsername = '', allowAccounts = true, log = console }) {
  async function meterChat(chatId) {
    if (apiUsage) await apiUsage.recordTelegram((await repository.findChat(chatId))?.userid);
  }
  const send = (chatId, body, extra) => client.sendMessage(chatId, body, extra);
  // A question this chat may see: the website's question page rule, applied to the chat's own
  // account (or to a signed-out visitor), so the bot never shows more than the site would.
  async function viewableQuestion(chatId, postid) {
    const chat = await repository.findChat(chatId);
    const visible = await postService.canViewQuestion({
      identity: chat?.userid ? { id: Number(chat.userid) } : null, ip: chatIp(chatId), cookieid: null, questionid: Number(postid),
    });
    return visible ? repository.findQuestion(postid) : null;
  }
  const keyboard = rows => ({ reply_markup: { inline_keyboard: rows.filter(row => row.length) } });

  // --- search results ---
  async function renderResults(query, start) {
    const { rows, more } = await repository.search(query, start, PAGE_SIZE);
    if (!rows.length) {
      return { postids: [], body: start ? messages.search.noMoreResults : messages.search.noMatches(esc(query)) };
    }
    const lines = rows.map((row, i) => messages.search.resultRow({
      position: i + 1,
      id: row.postid,
      title: esc(row.title),
      answerCount: plural(row.acount, messages.question.answer),
      selected: row.selected ? messages.question.selected : ''
    }));
    const body = messages.search.results({
      query: esc(query),
      first: start + 1,
      last: start + rows.length,
      rows: lines.join('\n')
    });
    const nav = [];
    if (start > 0) nav.push({ text: messages.search.previous, callback_data: 'p' });
    if (more) nav.push({ text: messages.search.next, callback_data: 'n' });
    return { postids: rows.map(row => row.postid), body, extra: keyboard([rows.map((row, i) => ({ text: String(i + 1), callback_data: `o:${row.postid}` })), nav]) };
  }
  async function search(chatId, query) {
    await meterChat(chatId);
    query = query.trim().slice(0, 200);
    if (!query) return send(chatId, messages.search.prompt);
    const page = await renderResults(query, 0);
    const message = await send(chatId, page.body, page.extra);
    if (page.postids.length) await repository.saveResults(chatId, message.message_id, query, 0, page.postids);
  }
  // Next or previous page. A button edits its own message; a typed "next" sends a new one.
  async function turnPage(chatId, results, step, { edit = false } = {}) {
    if (!results) return send(chatId, messages.search.searchFirstExample);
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
    if (!postid) return send(chatId, results ? messages.search.invalidPosition(results.postids.length) : messages.search.searchFirst);
    return openQuestion(chatId, postid);
  }

  // --- one question ---
  async function openQuestion(chatId, postid) {
    await meterChat(chatId);
    const [question, options] = await Promise.all([viewableQuestion(chatId, postid), repository.loadOptions()]);
    if (!question) return send(chatId, messages.question.notFound(esc(postid)));
    const censor = value => text.blockWordsReplace(value ?? '', options.get('block_bad_words'));
    const plain = (content, format) => censor(text.viewerText(content ?? '', format ?? ''));
    const author = question.handle ?? question.name ?? messages.question.anonymous;
    const [best] = await repository.findAnswers(postid, 0, 1);
    const dial = await repository.listDial(chatId);
    const inDial = dial.find(row => row.postid === Number(postid));
    if (inDial) await repository.markSeen(chatId, postid, question.acount);

    const head = messages.question.heading({
      id: question.postid,
      title: esc(censor(question.title)),
      author: esc(author),
      votes: question.netvotes,
      answerCount: plural(question.acount, messages.question.answer),
      closed: question.closedbyid ? messages.question.closed : ''
    });
    const link = messages.question.websiteLink(esc(qPathAbsolute(options, question.postid, question.title)));
    let answer = '';
    if (best) {
      answer = messages.question.answerHeading(
        best.selected ? messages.question.bestAnswer : messages.question.topAnswer,
        esc(best.handle ?? best.name ?? messages.question.anonymous),
        best.netvotes
      );
    }
    const room = MAX_MESSAGE - head.length - link.length - answer.length;
    const questionText = snippet(plain(question.content, question.format), Math.min(700, Math.floor(room / 3)));
    const answerText = best ? snippet(plain(best.content, best.format), room - questionText.length - 10) : '';
    const body = `${head}${questionText ? `\n\n${esc(questionText)}` : ''}${best ? `${answer}${esc(answerText)}` : messages.question.noAnswers}${link}`;
    const buttons = [];
    if (question.acount > 1) buttons.push({ text: messages.question.moreAnswersCount(question.acount - 1), callback_data: `a:${question.postid}:1` });
    buttons.push(inDial ? { text: messages.pins.pinnedAs(inDial.slot), callback_data: `x:${inDial.slot}` } : { text: messages.pins.pin, callback_data: `d:${question.postid}` });
    return send(chatId, body, keyboard([buttons]));
  }
  async function moreAnswers(chatId, postid, offset) {
    await meterChat(chatId);
    const [question, options] = await Promise.all([viewableQuestion(chatId, postid), repository.loadOptions()]);
    if (!question) return send(chatId, messages.question.notFound(esc(postid)));
    const answers = await repository.findAnswers(postid, offset, ANSWERS_PER_PAGE + 1);
    if (!answers.length) return send(chatId, messages.question.noMoreAnswers);
    const shown = answers.slice(0, ANSWERS_PER_PAGE);
    const each = Math.floor((MAX_MESSAGE - 200) / shown.length) - 80;
    const parts = shown.map(answer => messages.question.answerRow({
      author: esc(answer.handle ?? answer.name ?? messages.question.anonymous),
      votes: answer.netvotes,
      selected: answer.selected ? messages.question.best : '',
      body: esc(snippet(text.blockWordsReplace(text.viewerText(answer.content ?? '', answer.format ?? ''), options.get('block_bad_words')), each))
    }));
    const body = messages.question.answersPage({
      id: question.postid,
      title: esc(question.title),
      first: offset + 1,
      last: offset + shown.length,
      count: question.acount,
      rows: parts.join('\n\n')
    });
    const more = answers.length > ANSWERS_PER_PAGE ? [{ text: messages.question.moreAnswers, callback_data: `a:${postid}:${offset + ANSWERS_PER_PAGE}` }] : [];
    return send(chatId, body, keyboard([more]));
  }

  // --- pinned questions (stored as the chat's dial: slots 1 to 5) ---
  async function showDial(chatId) {
    const dial = await repository.listDial(chatId);
    const bySlot = new Map(dial.map(row => [row.slot, row]));
    const lines = [];
    for (let slot = 1; slot <= DIAL_SLOTS; slot++) {
      const row = bySlot.get(slot);
      if (!row) { lines.push(messages.pins.emptyRow(slot)); continue; }
      if (row.title === null) { lines.push(messages.pins.unavailableRow(slot, row.postid)); continue; }
      const fresh = Number(row.acount) - Number(row.seen_acount);
      lines.push(messages.pins.row({
        slot,
        id: row.postid,
        title: esc(row.title),
        newAnswers: fresh > 0 ? messages.pins.newAnswers(plural(fresh, messages.pins.newAnswer)) : ''
      }));
    }
    return send(chatId, messages.pins.list(lines.join('\n')));
  }
  async function addToDial(chatId, postid) {
    const question = await viewableQuestion(chatId, postid);
    if (!question) return send(chatId, messages.question.notFound(esc(postid)));
    const result = await repository.addDial(chatId, Number(postid), Number(question.acount));
    if (result.status === 'exists') return send(chatId, messages.pins.alreadyPinned(postid, result.slot));
    if (result.status === 'added') return send(chatId, messages.pins.added(postid, result.slot));
    const dial = await repository.listDial(chatId);
    return send(chatId, messages.pins.full(DIAL_SLOTS, postid), keyboard(
      dial.map(row => [{ text: `/${row.slot} ${snippet(row.title ?? `#${row.postid}`, 40)}`, callback_data: `r:${postid}:${row.slot}` }])));
  }

  // /pin 412 adds to the first free slot; /pin 412 3 puts it in slot 3, replacing what was there.
  async function pinCommand(chatId, args) {
    const [id, slotArg] = args.trim().replace(/^#/, '').split(/\s+/);
    if (!/^\d+$/.test(id ?? '')) return send(chatId, messages.pins.usage);
    if (slotArg === undefined) return addToDial(chatId, Number(id));
    const slot = Number(slotArg.replace('/', ''));
    if (!Number.isInteger(slot) || slot < 1 || slot > DIAL_SLOTS) return send(chatId, messages.pins.outOfRange(DIAL_SLOTS));
    const question = await viewableQuestion(chatId, Number(id));
    if (!question) return send(chatId, messages.question.notFound(esc(id)));
    await repository.setDialSlot(chatId, slot, Number(id), Number(question.acount));
    return send(chatId, messages.pins.updated(id, slot));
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
      return send(chatId, messages.posting.usage);
    }
    const account = await ensureAccount(chatId, from);
    if (!account) return send(chatId, messages.posting.disabled);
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
      return send(chatId, messages.posting.failed(esc(message)));
    }
    const welcome = account.created ? messages.posting.accountCreated(esc(account.handle)) : '';
    const status = result.queued ? messages.posting.queued : messages.posting.published;
    return send(chatId, messages.posting.posted(result.id, status, welcome));
  }
  async function mine(chatId) {
    const chat = await repository.findChat(chatId);
    if (!chat?.userid) return send(chatId, messages.posting.noQuestions);
    await apiUsage?.recordTelegram(chat.userid);
    const rows = await repository.questionsByUser(chat.userid, 10);
    if (!rows.length) return send(chatId, messages.posting.noQuestions);
    const lines = rows.map(row => messages.posting.questionRow(
      row.postid,
      esc(row.title),
      row.type === 'Q_QUEUED' ? messages.posting.pending : `${plural(row.acount, messages.question.answer)}${row.selchildid ? messages.question.selected : ''}`
    ));
    return send(chatId, messages.posting.questions(lines.join('\n')));
  }
  async function linkWithToken(chatId, token) {
    const userid = /^[a-f0-9]{32}$/.test(token) ? await repository.consumeLinkToken(token) : null;
    if (!userid) return send(chatId, messages.account.linkExpired);
    const chat = await repository.findChat(chatId);
    if (chat?.userid && Number(chat.userid) !== userid && Number(chat.telegram_only)) {
      return send(chatId, messages.account.linkConflict(esc(chat.handle)));
    }
    await repository.linkChat(chatId, userid);
    const linked = await repository.findChat(chatId);
    return send(chatId, messages.account.linked(esc(linked?.handle)));
  }
  // A website login for an account made in Telegram: save the email, then send Q2A's normal
  // "choose a password" email. The password is set on the website, never typed into the chat.
  async function setLogin(chatId, from, email) {
    email = email.trim();
    if (!email) return send(chatId, messages.account.loginHelp);
    if (email.length > 80 || !text.emailValidate(email)) return send(chatId, messages.account.invalidEmail);
    if (!accountService) return send(chatId, messages.account.loginUnavailable);
    let chat = await repository.findChat(chatId);
    if (chat?.userid && !Number(chat.telegram_only)) return send(chatId, messages.account.alreadyLinked(esc(chat.handle)));
    // Accounts are never combined, so an email that already has a website account cannot be used.
    if (await repository.emailInUse(email, chat?.userid ?? null)) {
      return send(chatId, messages.account.emailInUse);
    }
    const account = await ensureAccount(chatId, from);
    if (!account) return send(chatId, messages.account.creationDisabled);
    chat = await repository.findChat(chatId);
    if (!await repository.setEmail(account.userid, email)) {
      return send(chatId, messages.account.emailInUse);
    }
    try {
      await accountService.startPasswordReset({ ip: chatIp(chatId), body: { emailHandle: email } });
    } catch (error) {
      if (!error.status) throw error;
      return send(chatId, messages.account.emailFailed);
    }
    const made = account.created ? messages.account.created(esc(account.handle)) : '';
    return send(chatId, messages.account.emailSent(made, esc(email), esc(chat.handle)));
  }
  async function unlink(chatId) {
    const chat = await repository.findChat(chatId);
    if (!chat?.userid) return send(chatId, messages.account.notLinked);
    if (Number(chat.telegram_only) && !chat.email) {
      return send(chatId, messages.account.unlinkRequiresLogin(esc(chat.handle)));
    }
    await repository.unlinkChat(chatId);
    return send(chatId, messages.account.unlinked(esc(chat.handle)));
  }

  // --- shortcuts (a chat's own names for questions; stored as keywords) ---
  async function nameQuestion(chatId, args) {
    const [id, keyword] = args.trim().replace(/^#/, '').split(/\s+/);
    const word = String(keyword ?? '').toLowerCase().replace(/^\//, '');
    if (!/^\d+$/.test(id ?? '') || !word) return send(chatId, messages.shortcuts.usage);
    if (!KEYWORD.test(word)) return send(chatId, messages.shortcuts.invalidName);
    if (COMMANDS.includes(word) || /^q\d+$/.test(word)) return send(chatId, messages.shortcuts.reservedName(esc(word)));
    if (!await viewableQuestion(chatId, Number(id))) return send(chatId, messages.question.notFound(esc(id)));
    await repository.setKeyword(chatId, word, Number(id));
    return send(chatId, messages.shortcuts.saved(word, id));
  }
  async function listNames(chatId) {
    const rows = await repository.listKeywords(chatId);
    if (!rows.length) return send(chatId, messages.shortcuts.empty);
    const lines = rows.map(row => messages.shortcuts.row(row.keyword, row.postid, esc(row.title ?? messages.shortcuts.unavailable)));
    return send(chatId, messages.shortcuts.list(lines.join('\n'), esc(rows[0].keyword)));
  }

  function help(chatId) {
    return send(chatId, messages.help(DIAL_SLOTS));
  }
  async function whoami(chatId) {
    const chat = await repository.findChat(chatId);
    if (!chat?.userid) return send(chatId, messages.account.noAccount);
    const source = Number(chat.telegram_only)
      ? messages.account.telegramSource(chat.email ? messages.account.loginEmail(esc(chat.email)) : messages.account.noWebsiteLogin)
      : messages.account.websiteSource;
    return send(chatId, messages.account.identity(esc(chat.handle), source));
  }

  // --- dispatch ---
  async function handleCommand(chatId, from, command, args) {
    if (/^[1-9]$/.test(command)) {
      const row = (await repository.listDial(chatId)).find(entry => entry.slot === Number(command));
      return row ? openQuestion(chatId, row.postid) : send(chatId, messages.pins.empty(command));
    }
    const quick = /^q(\d+)$/.exec(command);
    if (quick) return openQuestion(chatId, Number(quick[1]));
    switch (command) {
      case 'start': return args ? linkWithToken(chatId, args.trim()) : help(chatId);
      case 'help': return help(chatId);
      case 'search': case 's': return search(chatId, args);
      case 'q': return /^#?\d+$/.test(args.trim()) ? openQuestion(chatId, Number(args.trim().replace('#', ''))) : send(chatId, messages.question.openExample);
      case 'next': return turnPage(chatId, await repository.findResults(chatId), 1);
      case 'prev': return turnPage(chatId, await repository.findResults(chatId), -1);
      case 'pins': return showDial(chatId);
      case 'pin': return pinCommand(chatId, args);
      case 'unpin': {
        const slot = Number(args.trim().replace('/', ''));
        if (!Number.isInteger(slot) || slot < 1 || slot > DIAL_SLOTS) return send(chatId, messages.pins.unpinExample);
        return send(chatId, await repository.removeDial(chatId, slot) ? messages.pins.removed(slot) : messages.pins.alreadyEmpty(slot));
      }
      case 'ask': return ask(chatId, from, args);
      case 'name': return nameQuestion(chatId, args);
      case 'unname': {
        const word = args.trim().toLowerCase().replace(/^\//, '');
        return send(chatId, word && await repository.removeKeyword(chatId, word) ? messages.shortcuts.removed(esc(word)) : messages.shortcuts.missing);
      }
      case 'names': return listNames(chatId);
      case 'mine': return mine(chatId);
      case 'setlogin': return setLogin(chatId, from, args);
      case 'unlink': return unlink(chatId);
      case 'whoami': return whoami(chatId);
      default: {
        const postid = KEYWORD.test(command) ? await repository.findKeyword(chatId, command) : null;
        return postid ? openQuestion(chatId, postid) : send(chatId, messages.common.unknownCommand(esc(command)));
      }
    }
  }

  async function handleMessage(message) {
    const chatId = message.chat.id;
    if (message.chat.type !== 'private') {
      if (/^\//.test(message.text ?? '')) await send(chatId, messages.common.privateChat);
      return;
    }
    const body = String(message.text ?? '').trim();
    if (!body) return send(chatId, messages.common.searchHint);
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
    if ((match = /^x:(\d)$/.exec(data))) return send(chatId, messages.pins.removeHint(match[1]));
    if ((match = /^r:(\d+):(\d)$/.exec(data))) {
      const question = await viewableQuestion(chatId, Number(match[1]));
      if (!question) return send(chatId, messages.question.notFound(match[1]));
      await repository.setDialSlot(chatId, Number(match[2]), Number(match[1]), Number(question.acount));
      return send(chatId, messages.pins.updated(match[1], match[2]));
    }
  }

  async function handleUpdate(update) {
    try {
      if (update.callback_query) return await handleCallback(update.callback_query);
      if (update.message) return await handleMessage(update.message);
    } catch (error) {
      log.error('Telegram update failed:', error.message);
      const chatId = update.message?.chat?.id ?? update.callback_query?.message?.chat?.id;
      if (chatId) await send(chatId, messages.common.failed).catch(() => {});
    }
  }

  // A notification for a user: the push version of the email Q2A sent (or would have sent, for
  // Telegram-only accounts, which have no email).
  async function notifyUser(userid, { subject, content, questionid }) {
    const chatId = await repository.chatForUser(userid);
    if (!chatId) return false;
    const body = messages.notifications.summary(esc(subject), content ? `\n\n${esc(snippet(content, 1500))}` : '');
    const extra = questionid ? keyboard([[{ text: messages.notifications.openQuestion(questionid), callback_data: `o:${questionid}` }]]) : {};
    await send(chatId, body, extra);
    return true;
  }

  return { handleUpdate, notifyUser, menu: MENU };
}

module.exports = { createTelegramBot, chatIp, handleCandidates, snippet, esc };
