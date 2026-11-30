// The Telegram bot (src/telegram): commands, buttons, replies to results, speed dial, keywords,
// asking with a Telegram-only account, linking, the notification channel and the HTTP routes.
// Telegram's API is replaced by a recorder and the repository by an in-memory one.
const express = require('express');
const request = require('supertest');
const { createTelegramBot, chatIp, handleCandidates } = require('../../src/telegram/bot');
const { createTelegramClient, startPolling } = require('../../src/telegram/client');
const { startTelegram } = require('../../src/telegram');
const { telegramRoutes } = require('../../src/telegram/routes');
const { ApiError } = require('../../src/errors');
const mail = require('../../src/q2a/mail');

const CHAT = 1001;
const OPTIONS = { site_url: 'http://site.test/', site_title: 'Site', neat_urls: '1', q_urls_title_length: '50', q_urls_remove_accents: '', block_bad_words: '', min_len_q_title: '12', min_len_q_content: '0', min_num_q_tags: '0' };
const options = { get: name => OPTIONS[name] ?? '' };

function question(postid, title, extra = {}) {
  return { postid, title, content: `Body of ${postid}`, format: '', acount: 0, netvotes: 0, selchildid: null, closedbyid: null, userid: 1, name: null, handle: 'alice', ...extra };
}

function fakeRepository() {
  const db = {
    chats: new Map(), questions: new Map(), answers: new Map(), results: new Map(), dial: new Map(), keywords: new Map(),
    tokens: new Map(), emails: new Map(), created: [], searchRows: [],
  };
  const dialOf = chatId => { const key = String(chatId); if (!db.dial.has(key)) db.dial.set(key, new Map()); return db.dial.get(key); };
  const repo = {
    db,
    async findChat(chatId) {
      const chat = db.chats.get(String(chatId));
      if (!chat) return null;
      return { chat_id: chatId, userid: chat.userid ?? null, telegram_only: chat.telegramOnly ? 1 : 0, handle: chat.handle ?? null, email: db.emails.get(chat.userid) ?? '', level: 0, flags: 1 };
    },
    async touchChat(chatId) { if (!db.chats.has(String(chatId))) db.chats.set(String(chatId), {}); },
    async chatForUser(userid) { return [...db.chats.entries()].find(([, chat]) => chat.userid === userid)?.[0] ?? null; },
    async linkChat(chatId, userid) { db.chats.set(String(chatId), { userid, handle: `user${userid}`, telegramOnly: false }); },
    async unlinkChat(chatId) { db.chats.set(String(chatId), {}); },
    async createTelegramUser(chatId, handles, ip) {
      const userid = 500 + db.created.length;
      db.created.push({ chatId, handles, ip });
      db.chats.set(String(chatId), { userid, handle: handles[0], telegramOnly: true });
      return { userid, handle: handles[0], created: true };
    },
    async emailInUse(email, exceptUserid = null) { return [...db.emails.entries()].some(([userid, value]) => value === email && userid !== exceptUserid); },
    async setEmail(userid, email) { if ([...db.emails.values()].includes(email)) return false; db.emails.set(userid, email); return true; },
    async createLinkToken(userid) { const token = 'a'.repeat(32); db.tokens.set(token, userid); return { token, ttl: 900 }; },
    async consumeLinkToken(token) { const userid = db.tokens.get(token) ?? null; db.tokens.delete(token); return userid; },
    async search(query, start, count) {
      const all = db.searchRows;
      return { rows: all.slice(start, start + count), more: all.length > start + count };
    },
    async findQuestion(postid) { return db.questions.get(Number(postid)) ?? null; },
    async findAnswers(questionid, offset, limit) { return (db.answers.get(Number(questionid)) ?? []).slice(offset, offset + limit); },
    async questionsByUser(userid) { return [...db.questions.values()].filter(q => q.userid === userid).map(q => ({ ...q, type: 'Q' })); },
    async saveResults(chatId, messageId, query, start, postids) { db.results.set(`${chatId}:${messageId}`, { messageId: String(messageId), query, start, postids, at: db.results.size }); },
    async findResults(chatId, messageId = null) {
      if (messageId !== null) return db.results.get(`${chatId}:${messageId}`) ?? null;
      return [...db.results.entries()].filter(([key]) => key.startsWith(`${chatId}:`)).map(([, value]) => value).sort((a, b) => b.at - a.at)[0] ?? null;
    },
    async listDial(chatId) {
      return [...dialOf(chatId).entries()].sort(([a], [b]) => a - b).map(([slot, row]) => ({ slot, postid: row.postid, seen_acount: row.seen, title: db.questions.get(row.postid)?.title ?? null, acount: db.questions.get(row.postid)?.acount ?? 0 }));
    },
    async addDial(chatId, postid, acount) {
      const dial = dialOf(chatId);
      for (const [slot, row] of dial) if (row.postid === postid) return { status: 'exists', slot };
      const slot = [1, 2, 3, 4, 5].find(n => !dial.has(n));
      if (!slot) return { status: 'full' };
      dial.set(slot, { postid, seen: acount });
      return { status: 'added', slot };
    },
    async setDialSlot(chatId, slot, postid, acount) { const dial = dialOf(chatId); for (const [s, row] of dial) if (row.postid === postid) dial.delete(s); dial.set(slot, { postid, seen: acount }); },
    async removeDial(chatId, slot) { return dialOf(chatId).delete(slot); },
    async markSeen(chatId, postid, acount) { for (const row of dialOf(chatId).values()) if (row.postid === postid) row.seen = acount; },
    async setKeyword(chatId, keyword, postid) { db.keywords.set(`${chatId}:${keyword}`, postid); },
    async removeKeyword(chatId, keyword) { return db.keywords.delete(`${chatId}:${keyword}`); },
    async findKeyword(chatId, keyword) { return db.keywords.get(`${chatId}:${keyword}`) ?? null; },
    async listKeywords(chatId) { return [...db.keywords.entries()].filter(([key]) => key.startsWith(`${chatId}:`)).map(([key, postid]) => ({ keyword: key.split(':')[1], postid, title: db.questions.get(postid)?.title })); },
    async loadOptions() { return options; },
  };
  return repo;
}

function fakeClient() {
  const sent = [];
  let nextId = 100;
  return {
    sent,
    last: () => sent[sent.length - 1],
    sendMessage: async (chatId, text, extra = {}) => { const message = { method: 'send', chatId, text, extra, message_id: nextId++ }; sent.push(message); return message; },
    editMessageText: async (chatId, messageId, text, extra = {}) => { sent.push({ method: 'edit', chatId, messageId, text, extra }); return true; },
    answerCallbackQuery: async () => true,
  };
}

function setup({ allowAccounts = true, postService, accountService, apiUsage } = {}) {
  const repository = fakeRepository();
  const client = fakeClient();
  const posted = [];
  const blocked = new Set();
  const viewChecks = [];
  postService ??= {
    createQuestion: async req => { posted.push(req); return { id: 530, type: 'Q', queued: false }; },
    canViewQuestion: async req => { viewChecks.push(req); return !blocked.has(req.questionid); },
  };
  const bot = createTelegramBot({ client, repository, postService, accountService, apiUsage, botUsername: 'q2aBuddyBot', allowAccounts, log: { error: () => {} } });
  const say = (text, extra = {}) => bot.handleUpdate({ message: { message_id: 1, chat: { id: CHAT, type: 'private' }, from: { id: CHAT, username: 'sam_dev', first_name: 'Sam' }, text, ...extra } });
  const press = (data, messageId) => bot.handleUpdate({ callback_query: { id: 'cb', data, from: { id: CHAT }, message: { message_id: messageId, chat: { id: CHAT, type: 'private' } } } });
  return { bot, repository, client, posted, blocked, viewChecks, say, press };
}
const buttons = message => message.extra.reply_markup?.inline_keyboard ?? [];
const results = n => Array.from({ length: n }, (_, i) => ({ postid: 400 + i, title: `Question ${i}`, acount: i, netvotes: 0, selected: i === 0 }));

test('meters a linked account once for each content operation and skips bot-only updates', async () => {
  const apiUsage = { recordTelegram: jest.fn(async () => {}) };
  const t = setup({ apiUsage });
  await t.repository.linkChat(CHAT, 27);
  await t.say('/help');
  await t.say('/whoami');
  await t.say('/search docker');
  await t.say('/ask My linked account question | details');
  await t.say('/mine');
  await t.say('/ask ignored', { chat: { id: 999, type: 'group' } });
  expect(apiUsage.recordTelegram.mock.calls).toEqual([[27], [27], [27]]);
  expect(t.posted).toHaveLength(1);
  expect(t.posted[0].identity).toEqual({ id: 27 });
});

describe('search', () => {
  test('plain words search and list five results with number and next buttons', async () => {
    const t = setup();
    t.repository.db.searchRows = results(7);
    await t.say('docker volumes');
    const message = t.client.last();
    expect(message.text).toContain('🔎 <b>docker volumes</b> · results 1–5');
    expect(message.text).toContain('1. <b>#400</b> Question 0 · 0 answers ✓');
    expect(buttons(message)[0].map(b => b.callback_data)).toEqual(['o:400', 'o:401', 'o:402', 'o:403', 'o:404']);
    expect(buttons(message)[1]).toEqual([{ text: 'Next ▶', callback_data: 'n' }]);
    expect(await t.repository.findResults(CHAT, message.message_id)).toMatchObject({ query: 'docker volumes', start: 0, postids: [400, 401, 402, 403, 404] });
  });

  test('no results suggests asking', async () => {
    const t = setup();
    await t.say('/search <nothing>');
    expect(t.client.last().text).toBe('No questions match <b>&lt;nothing&gt;</b>.\nTry other words, or ask it with /ask.');
  });

  test('preserves full result wording, HTML escaping and the question button', async () => {
    const t = setup();
    t.repository.db.searchRows = [{ postid: 412, title: 'Tabs < spaces & switches', acount: 1, selected: true }];
    await t.say('/search <tabs & spaces>');
    const message = t.client.last();
    expect(message.text).toBe([
      '🔎 <b>&lt;tabs &amp; spaces&gt;</b> · results 1–1', '',
      '1. <b>#412</b> Tabs &lt; spaces &amp; switches · 1 answer ✓', '',
      '<i>Tap a number, or reply to this message with one.</i>',
    ].join('\n'));
    expect(buttons(message)).toEqual([[{ text: '1', callback_data: 'o:412' }]]);
  });

  test('Next edits the results message in place and Prev goes back', async () => {
    const t = setup();
    t.repository.db.searchRows = results(7);
    await t.say('docker');
    const first = t.client.last();
    await t.press('n', first.message_id);
    const edit = t.client.last();
    expect(edit).toMatchObject({ method: 'edit', messageId: first.message_id });
    expect(edit.text).toContain('results 6–7');
    expect(buttons(edit)[1]).toEqual([{ text: '◀ Prev', callback_data: 'p' }]);
    await t.press('p', first.message_id);
    expect(t.client.last().text).toContain('results 1–5');
  });

  test('replying to an old results message with a number opens that result, and "next" pages it', async () => {
    const t = setup();
    t.repository.db.questions.set(401, question(401, 'Second result'));
    t.repository.db.searchRows = results(7);
    await t.say('docker');
    const old = t.client.last();
    t.repository.db.searchRows = results(2);
    await t.say('something else');
    await t.say('2', { reply_to_message: { message_id: old.message_id, from: { is_bot: true } } });
    expect(t.client.last().text).toContain('#401 Second result');
    t.repository.db.searchRows = results(7);
    await t.say('next', { reply_to_message: { message_id: old.message_id, from: { is_bot: true } } });
    expect(t.client.last()).toMatchObject({ method: 'send' });
    expect(t.client.last().text).toContain('results 6–7');
  });

  test('a bare digit picks from the latest results; out of range says so', async () => {
    const t = setup();
    t.repository.db.questions.set(400, question(400, 'First result'));
    t.repository.db.searchRows = results(3);
    await t.say('docker');
    await t.say('1');
    expect(t.client.last().text).toContain('#400 First result');
    await t.say('4');
    expect(t.client.last().text).toBe('Pick a number from 1 to 3.');
  });
});

describe('opening a question', () => {
  test('#id and /q<id> show the question, the best answer, escaped, with dial and more-answers buttons', async () => {
    const t = setup();
    t.repository.db.questions.set(412, question(412, 'Is <b> bold?', { acount: 3, netvotes: 2 }));
    t.repository.db.answers.set(412, [
      { postid: 1, content: 'Use <strong> & co', format: '', netvotes: 7, handle: 'bob', selected: true },
      { postid: 2, content: 'Second', format: '', netvotes: 1, handle: 'carol', selected: false },
    ]);
    await t.say('#412');
    const message = t.client.last();
    expect(message.text).toContain('❓ <b>#412 Is &lt;b&gt; bold?</b>');
    expect(message.text).toContain('✅ <b>Best answer</b> · bob · ▲7\nUse &lt;strong&gt; &amp; co');
    expect(message.text).toContain('<a href="http://site.test/412/is-b-bold">Open on the website</a>');
    expect(buttons(message)[0]).toEqual([{ text: 'More answers (2)', callback_data: 'a:412:1' }, { text: '📌 Pin', callback_data: 'd:412' }]);
    await t.say('/q412');
    expect(t.client.last().text).toContain('#412');
  });

  test('more answers pages through the rest', async () => {
    const t = setup();
    t.repository.db.questions.set(412, question(412, 'Many answers here', { acount: 5 }));
    t.repository.db.answers.set(412, Array.from({ length: 5 }, (_, i) => ({ postid: i, content: `Answer ${i}`, format: '', netvotes: 5 - i, handle: `u${i}`, selected: false })));
    await t.press('a:412:1', 9);
    expect(t.client.last().text).toContain('answers 2–4 of 5');
    expect(buttons(t.client.last())[0]).toEqual([{ text: 'More answers', callback_data: 'a:412:4' }]);
  });

  test('an unknown question says so', async () => {
    const t = setup();
    await t.say('/q 999');
    expect(t.client.last().text).toBe('There is no question #999.');
  });
});

describe('questions the website would not show', () => {
  test('every way of reaching a question uses the website\'s question page rule and answers as if it did not exist', async () => {
    const t = setup();
    t.repository.db.questions.set(412, question(412, 'Restricted question', { acount: 3 }));
    t.blocked.add(412);
    const replies = [];
    for (const action of [() => t.say('#412'), () => t.say('/q412'), () => t.press('o:412'), () => t.press('a:412:1'), () => t.press('d:412'),
      () => t.say('/pin 412'), () => t.say('/pin 412 2'), () => t.press('r:412:1'), () => t.say('/name 412 secret')]) {
      await action();
      replies.push(t.client.last().text);
    }
    expect(replies.every(reply => reply.includes('There is no question #412.'))).toBe(true);
    expect(t.client.sent.some(message => message.text.includes('Restricted question'))).toBe(false);
    expect(await t.repository.listDial(CHAT)).toEqual([]);
    expect(await t.repository.findKeyword(CHAT, 'secret')).toBeNull();
  });
  test('a pin or shortcut saved earlier stops opening once the question is restricted', async () => {
    const t = setup();
    t.repository.db.questions.set(412, question(412, 'Was public'));
    await t.say('/pin 412');
    await t.say('/name 412 old');
    t.blocked.add(412);
    await t.say('/1');
    expect(t.client.last().text).toBe('There is no question #412.');
    await t.say('/old');
    expect(t.client.last().text).toBe('There is no question #412.');
  });
  test('the check runs as the chat\'s own account, or as a signed-out visitor, from the chat\'s address', async () => {
    const t = setup();
    t.repository.db.questions.set(412, question(412, 'Open question'));
    await t.say('#412');
    await t.repository.linkChat(CHAT, 27);
    await t.say('#412');
    expect(t.viewChecks).toEqual([
      { identity: null, ip: chatIp(CHAT), cookieid: null, questionid: 412 },
      { identity: { id: 27 }, ip: chatIp(CHAT), cookieid: null, questionid: 412 },
    ]);
  });
});

describe('pinned questions', () => {
  test('adds to the first free slot, opens by /slot, shows new answers, and frees slots', async () => {
    const t = setup();
    t.repository.db.questions.set(412, question(412, 'Dialled question', { acount: 1 }));
    await t.press('d:412', 1);
    expect(t.client.last().text).toBe('📌 Pinned #412 as /1.');
    await t.press('d:412', 1);
    expect(t.client.last().text).toBe('#412 is already pinned as /1.');
    t.repository.db.questions.get(412).acount = 3;
    await t.say('/pins');
    expect(t.client.last().text).toContain('/1 <b>#412</b> Dialled question · 🆕 2 new answers');
    expect(t.client.last().text).toContain('/2 <i>empty</i>');
    await t.say('/1');
    expect(t.client.last().text).toContain('#412 Dialled question');
    await t.say('/pins');
    expect(t.client.last().text).not.toContain('new answer');
    await t.say('/unpin 1');
    expect(t.client.last().text).toBe('Unpinned /1.');
    await t.say('/1');
    expect(t.client.last().text).toBe('Pin /1 is empty. See /pins.');
  });

  test('/pin adds by number, /pin <id> <slot> replaces a slot, and bad input explains how', async () => {
    const t = setup();
    t.repository.db.questions.set(412, question(412, 'First pin'));
    t.repository.db.questions.set(413, question(413, 'Second pin'));
    await t.say('/pin 412');
    expect(t.client.last().text).toBe('📌 Pinned #412 as /1.');
    await t.say('/pin #413 1');
    expect(t.client.last().text).toBe('📌 #413 is now pin /1.');
    expect((await t.repository.listDial(CHAT)).map(row => [row.slot, row.postid])).toEqual([[1, 413]]);
    await t.say('/pin 412 9');
    expect(t.client.last().text).toBe('Pins are numbered 1 to 5.');
    await t.say('/pin');
    expect(t.client.last().text).toContain('• Remove pin 2: <code>/unpin 2</code>');
    await t.say('/pin 999 2');
    expect(t.client.last().text).toBe('There is no question #999.');
  });

  test('help labels every example and explains pins', async () => {
    const t = setup();
    await t.say('/help');
    const help = t.client.last().text;
    expect(help).toContain('Send any words, for example: <code>docker volumes</code>');
    expect(help).toContain('• Make one: <code>/name 412 volumes</code> (412 is the question number, volumes is the name you pick)');
    expect(help).toContain('• Swap one: <code>/pin 412 2</code> puts question 412 in pin 2');
    expect(help).not.toMatch(/speed dial|link|keyword/i);
  });

  test('/whoami without an account does not mention linking', async () => {
    const t = setup();
    await t.say('/whoami');
    expect(t.client.last().text).toBe("You don't have an account yet. I'll make one for you the first time you ask a question with /ask.");
  });

  test('a full pin list offers to replace a slot', async () => {
    const t = setup();
    for (let id = 1; id <= 6; id++) t.repository.db.questions.set(id, question(id, `Q${id}`));
    for (let id = 1; id <= 5; id++) await t.press(`d:${id}`, 1);
    await t.press('d:6', 1);
    expect(t.client.last().text).toBe('You already have 5 pins. Replace which one with #6?');
    expect(buttons(t.client.last()).map(row => row[0].callback_data)).toEqual(['r:6:1', 'r:6:2', 'r:6:3', 'r:6:4', 'r:6:5']);
    await t.press('r:6:3', 1);
    expect(t.client.last().text).toBe('📌 #6 is now pin /3.');
    expect((await t.repository.listDial(CHAT)).find(row => row.slot === 3).postid).toBe(6);
  });
});

describe('asking', () => {
  test('the first question makes a Telegram-only account and posts as it from the chat\'s own address', async () => {
    const t = setup();
    await t.say('/ask How do I shrink a Docker image? | I use node:24 | docker images');
    expect(t.repository.db.created).toEqual([{ chatId: CHAT, handles: expect.arrayContaining(['sam_dev']), ip: chatIp(CHAT) }]);
    expect(t.posted).toEqual([{
      identity: { id: 500 }, ip: chatIp(CHAT), cookieid: null,
      body: { title: 'How do I shrink a Docker image?', content: 'I use node:24', format: '', tags: 'docker images', notify: true },
    }]);
    expect(t.client.last().text).toContain('✅ Posted as <b>#530</b>');
    expect(t.client.last().text).toContain('I made you an account on the site called <b>sam_dev</b>');
    await t.say('/ask Another question for the site');
    expect(t.repository.db.created).toHaveLength(1);
    expect(t.client.last().text).not.toContain('I made you an account');
  });

  test('validation and permission errors are explained, other errors are not swallowed', async () => {
    let failure = new ApiError(400, 'validation_failed', { title: 'min_length' });
    const t = setup({ postService: { createQuestion: async () => { throw failure; } } });
    await t.say('/ask Short');
    expect(t.client.last().text).toBe('Not posted. The title needs at least 12 characters.');
    failure = new ApiError(429, 'ask_limit');
    await t.say('/ask A long enough title');
    expect(t.client.last().text).toBe('Not posted. You have asked too many questions recently. Try again later.');
    failure = new Error('database down');
    await t.say('/ask A long enough title');
    expect(t.client.last().text).toBe('Something went wrong. Please try again.');
  });

  test('without a title it explains the format; with accounts off it asks to link', async () => {
    const t = setup({ allowAccounts: false });
    await t.say('/ask');
    expect(t.client.last().text).toContain('/ask Your question title | more details | tag1 tag2');
    await t.say('/ask A question needing an account');
    expect(t.client.last().text).toBe('Asking from Telegram is turned off on this site. Ask on the website instead.');
    expect(t.posted).toEqual([]);
  });

  test('/mine lists the account\'s questions', async () => {
    const t = setup();
    await t.say('/mine');
    expect(t.client.last().text).toBe('You have not asked anything yet. Try /ask.');
    await t.say('/ask My first question here');
    t.repository.db.questions.set(530, question(530, 'My first question here', { userid: 500, acount: 2 }));
    await t.say('/mine');
    expect(t.client.last().text).toContain('/q530 My first question here · 2 answers');
  });
});

describe('shortcuts', () => {
  test('name a question, open it by /shortcut, list and remove', async () => {
    const t = setup();
    t.repository.db.questions.set(530, question(530, 'Shrinking images'));
    await t.say('/name 530 Shrink');
    expect(t.client.last().text).toBe('🏷 Shortcut saved. Send /shrink to open question #530.');
    await t.say('/shrink');
    expect(t.client.last().text).toContain('#530 Shrinking images');
    await t.say('/names');
    expect(t.client.last().text).toContain('/shrink opens #530 Shrinking images');
    await t.say('/unname shrink');
    expect(t.client.last().text).toBe('Removed the shortcut /shrink.');
    await t.say('/shrink');
    expect(t.client.last().text).toBe("I don't know /shrink. See /help.");
  });

  test('shortcuts must be valid, not a command, and name a real question', async () => {
    const t = setup();
    t.repository.db.questions.set(530, question(530, 'Shrinking images'));
    await t.say('/name 530 my-word');
    expect(t.client.last().text).toContain('A shortcut must start with a letter');
    await t.say('/name 530 pins');
    expect(t.client.last().text).toContain('is already one of my commands');
    await t.say('/name 530 q12');
    expect(t.client.last().text).toContain('is already one of my commands');
    await t.say('/name 999 nope');
    expect(t.client.last().text).toBe('There is no question #999.');
  });
});

describe('accounts', () => {
  test('a website link code links the chat once', async () => {
    const t = setup();
    const { token } = await t.repository.createLinkToken(42);
    await t.say(`/start ${token}`);
    expect(t.client.last().text).toBe('🔗 Linked to <b>user42</b>. Questions you ask here are posted as you, and I\'ll message you about answers.');
    await t.say(`/start ${token}`);
    expect(t.client.last().text).toContain('expired or was already used');
  });

  test('a chat with its own Telegram account is not switched to another account', async () => {
    const t = setup();
    await t.say('/ask A question made in Telegram');
    const { token } = await t.repository.createLinkToken(42);
    await t.say(`/start ${token}`);
    expect(t.client.last().text).toContain('This chat already has its own account, <b>sam_dev</b>');
    expect((await t.repository.findChat(CHAT)).userid).toBe(500);
  });

  test('/setlogin saves the email and sends the password email; unlink waits for a login', async () => {
    const resets = [];
    const t = setup({ accountService: { startPasswordReset: async req => { resets.push(req); return { sent: true }; } } });
    await t.say('/ask A question made in Telegram');
    await t.say('/unlink');
    expect(t.client.last().text).toContain('only exists here, so unlinking would lose it');
    await t.say('/setlogin not-an-email');
    expect(t.client.last().text).toBe('That does not look like an email address.');
    await t.say('/setlogin sam@example.test');
    expect(resets).toEqual([{ ip: chatIp(CHAT), body: { emailHandle: 'sam@example.test' } }]);
    expect(t.client.last().text).toBe('📧 I sent a link to <b>sam@example.test</b>.\nOpen it and choose a password. Then sign in on the website with that email (or the name <b>sam_dev</b>) and your password.');
    await t.say('/unlink');
    expect(t.client.last().text).toContain('Unlinked from <b>sam_dev</b>');
  });

  test('/setlogin works before asking anything: it makes the account first', async () => {
    const resets = [];
    const t = setup({ accountService: { startPasswordReset: async req => { resets.push(req); return { sent: true }; } } });
    await t.say('/setlogin');
    expect(t.client.last().text).toContain('2. I email you a link\n3. Open it and choose a password on the website');
    await t.say('/setlogin sam@example.test');
    expect(t.repository.db.created).toHaveLength(1);
    expect(resets).toHaveLength(1);
    expect(t.client.last().text).toContain('📧 I made you an account called <b>sam_dev</b>. I sent a link to <b>sam@example.test</b>.');
  });

  test('/setlogin refuses an email that already has a website account, without making an account', async () => {
    const resets = [];
    const t = setup({ accountService: { startPasswordReset: async req => { resets.push(req); return { sent: true }; } } });
    t.repository.db.emails.set(7, 'taken@example.test');
    await t.say('/setlogin taken@example.test');
    expect(t.client.last().text).toBe('That email already has an account on the website. Sign in there with it, or use a different email here.');
    expect(t.repository.db.created).toEqual([]);
    expect(resets).toEqual([]);
  });

  test('group chats are not served', async () => {
    const t = setup();
    await t.bot.handleUpdate({ message: { chat: { id: -5, type: 'group' }, from: { id: 1 }, text: 'docker' } });
    expect(t.client.sent).toEqual([]);
    await t.bot.handleUpdate({ message: { chat: { id: -5, type: 'group' }, from: { id: 1 }, text: '/search docker' } });
    expect(t.client.last().text).toBe('Message me directly to search and ask questions.');
  });

  test('commands for another bot are ignored', async () => {
    const t = setup();
    await t.say('/help@SomeOtherBot');
    expect(t.client.sent).toEqual([]);
    await t.say('/help@q2aBuddyBot');
    expect(t.client.last().text).toContain("Here's what I can do");
  });
});

describe('helpers', () => {
  test('each chat gets its own private IPv6 address', () => {
    expect(chatIp(1001)).toBe('fd54:6c67:7261:0:0000:0000:0000:03e9');
    expect(chatIp(1002)).not.toBe(chatIp(1001));
    expect(chatIp(-1)).toBe('fd54:6c67:7261:0:ffff:ffff:ffff:ffff');
  });

  test('handles follow Q2A\'s rules', () => {
    const handles = handleCandidates({ username: 'anonymous_fan', first_name: 'Ann 😀 Lee' }, 123456789);
    expect(handles.every(h => [...h].length <= 20 && !/[@+/\s]/.test(h) && !/\banonymous\b/i.test(h))).toBe(true);
    expect(handles).toContain('AnnLee');
    expect(handleCandidates({}, 77)[0]).toBe('tg_77');
  });
});

describe('notifications', () => {
  afterEach(() => mail.setNotificationChannel(null));

  test('queued notifications reach the channel after commit with the question to open', async () => {
    const delivered = [];
    mail.setNotificationChannel(async (userid, message) => { delivered.push({ userid, message }); });
    const tasks = [];
    const q = { afterCommit: { push: task => tasks.push(task) }, findUserEmailHandle: async () => ({ email: '', handle: 'sam_dev' }) };
    await mail.queueNotification(q, options, {
      userid: 500, email: '@', handle: 'sam_dev', subject: '[^site_title] Your question has a new answer', body: 'ignored',
      subs: { '^a_handle': 'bob', '^a_content': 'Use multi-stage builds.', '^url': 'http://site.test/530/how-do-i-shrink?show=531#a531' },
    });
    expect(tasks).toHaveLength(1); // no email for an account without one, only the channel
    await Promise.all(tasks.map(task => task()));
    expect(delivered).toEqual([{ userid: 500, message: { subject: '[Site] Your question has a new answer', content: 'Use multi-stage builds.', questionid: 530, url: 'http://site.test/530/how-do-i-shrink?show=531#a531' } }]);
  });

  test('without a channel, or for the admin (no userid), nothing extra is queued', async () => {
    const tasks = [];
    const q = { afterCommit: { push: task => tasks.push(task) }, findUserEmailHandle: async () => null };
    await mail.queueNotification(q, options, { userid: 500, email: null, subject: 's', body: 'b' });
    mail.setNotificationChannel(async () => {});
    await mail.queueNotification(q, options, { userid: null, email: null, subject: 's', body: 'b' });
    expect(tasks).toEqual([]);
  });

  test('question ids are found in query-string URLs too', () => {
    const plainUrls = { get: name => (name === 'site_url' ? 'http://site.test/' : '') };
    const id = url => mail.renderNotification(plainUrls, { subject: 's', subs: { '^url': url } }).questionid;
    expect(id('http://site.test/index.php?qa=77/title')).toBe(77);
    expect(id('http://site.test/?qa=77/title?show=80#a80')).toBe(77);
    expect(id('http://site.test/index.php?qa=954&qa_1=how-should-it-look&show=955#a955')).toBe(954);
    expect(id('http://site.test/index.php/954/how-should-it-look?show=955#a955')).toBe(954);
    expect(id('http://other.test/954/elsewhere')).toBe(null);
    expect(mail.renderNotification(plainUrls, { subject: 's', subs: { '^url': 'http://site.test/user/bob/wall' } }).questionid).toBe(null);
  });

  test('the bot sends the notification to the user\'s chat with an open button', async () => {
    const t = setup();
    t.repository.db.chats.set(String(CHAT), { userid: 500 });
    expect(await t.bot.notifyUser(500, { subject: 'New <answer>', content: 'Hi', questionid: 530 })).toBe(true);
    expect(t.client.last()).toMatchObject({ chatId: String(CHAT), text: '🔔 <b>New &lt;answer&gt;</b>\n\nHi' });
    expect(buttons(t.client.last())).toEqual([[{ text: 'Open #530', callback_data: 'o:530' }]]);
    expect(await t.bot.notifyUser(999, { subject: 'x' })).toBe(false);
  });
});

describe('routes', () => {
  function app({ identify = async () => null, webhookSecret = 'secret-secret-secret' } = {}) {
    const handled = [];
    const repository = fakeRepository();
    const router = telegramRoutes({ bot: { handleUpdate: async update => handled.push(update) }, repository, identify, botUsername: 'q2aBuddyBot', webhookSecret });
    const server = express();
    server.use(express.json());
    server.use('/api/v1/telegram', router);
    return { server, handled };
  }

  test('the webhook needs Telegram\'s secret header', async () => {
    const { server, handled } = app();
    await request(server).post('/api/v1/telegram/webhook').send({ update_id: 1 }).expect(403);
    await request(server).post('/api/v1/telegram/webhook').set('X-Telegram-Bot-Api-Secret-Token', 'wrong').send({ update_id: 1 }).expect(403);
    await request(server).post('/api/v1/telegram/webhook').set('X-Telegram-Bot-Api-Secret-Token', 'secret-secret-secret').send({ update_id: 2 }).expect(200);
    expect(handled).toEqual([{ update_id: 2 }]);
  });

  test('without a secret there is no webhook route', async () => {
    const { server } = app({ webhookSecret: null });
    await request(server).post('/api/v1/telegram/webhook').send({}).expect(404);
  });

  test('a signed-in user gets a one-time t.me link', async () => {
    await request(app().server).post('/api/v1/telegram/link').set('X-Q2A-Request', '1').send({}).expect(401);
    const { server } = app({ identify: async () => ({ id: 42 }) });
    const response = await request(server).post('/api/v1/telegram/link').set('X-Q2A-Request', '1').send({}).expect(201);
    expect(response.body).toEqual({ url: `https://t.me/q2aBuddyBot?start=${'a'.repeat(32)}`, expiresIn: 900 });
    await request(server).post('/api/v1/telegram/link').send({}).expect(403);
  });
});

describe('client', () => {
  test('errors name the method but never contain the token', async () => {
    const client = createTelegramClient({ token: '123:SECRET', fetchImpl: async () => ({ status: 400, json: async () => ({ ok: false, description: 'Bad Request: chat not found' }) }) });
    const error = await client.sendMessage(1, 'hi').catch(e => e);
    expect(error.message).toBe('Telegram sendMessage failed (400): Bad Request: chat not found');
    expect(error.message).not.toContain('SECRET');
    const offline = createTelegramClient({ token: '123:SECRET', fetchImpl: async () => { throw new Error('connect to https://api.telegram.org/bot123:SECRET failed'); } });
    expect((await offline.sendMessage(1, 'hi').catch(e => e)).message).toBe('Telegram sendMessage failed (0): network error');
  });

  test('messages are sent as HTML without link previews', async () => {
    const calls = [];
    const client = createTelegramClient({ token: 't', fetchImpl: async (url, init) => { calls.push({ url, body: JSON.parse(init.body) }); return { status: 200, json: async () => ({ ok: true, result: { message_id: 1 } }) }; } });
    await client.sendMessage(5, '<b>x</b>');
    expect(calls).toEqual([{ url: 'https://api.telegram.org/bott/sendMessage', body: { chat_id: 5, text: '<b>x</b>', parse_mode: 'HTML', link_preview_options: { is_disabled: true } } }]);
  });
});

describe('running modes', () => {
  // A fake Bot API: answers each method from a table and records the calls.
  function fakeApi(answers) {
    const calls = [];
    const fetchImpl = async (url, init) => {
      const method = url.split('/').pop();
      calls.push({ method, body: JSON.parse(init.body) });
      const result = typeof answers[method] === 'function' ? await answers[method](JSON.parse(init.body)) : answers[method] ?? true;
      return { status: 200, json: async () => ({ ok: true, result }) };
    };
    return { calls, fetchImpl };
  }

  test('local polling does not start, or remove the webhook, while the deployed server owns the bot', async () => {
    const api = fakeApi({ getWebhookInfo: { url: 'https://api.example.test/api/v1/telegram/webhook' } });
    const errors = [];
    const poller = startPolling(createTelegramClient({ token: 't', fetchImpl: api.fetchImpl }), async () => {}, { log: { error: m => errors.push(m) }, onError: () => {} });
    await poller.stop();
    expect(api.calls.map(c => c.method)).toEqual(['getWebhookInfo']);
    expect(errors[0]).toContain('already sends its updates to a webhook (api.example.test)');
  });

  test('without a webhook, polling hands each update to the bot in order', async () => {
    const handled = [];
    let secondPoll;
    const polledTwice = new Promise(resolve => { secondPoll = resolve; });
    const api = fakeApi({
      getWebhookInfo: { url: '' },
      getUpdates: async ({ offset }) => { if (offset === 0) return [{ update_id: 7, message: {} }, { update_id: 8, message: {} }]; secondPoll(); return []; },
    });
    const poller = startPolling(createTelegramClient({ token: 't', fetchImpl: api.fetchImpl }), async update => handled.push(update.update_id), { onError: () => {} });
    await polledTwice;
    await poller.stop();
    expect(handled).toEqual([7, 8]);
    expect(api.calls.filter(c => c.method === 'getUpdates').map(c => c.body.offset).slice(0, 2)).toEqual([0, 9]);
  });

  test('on a server, the bot registers its webhook with the secret and serves only that route', async () => {
    const realFetch = globalThis.fetch;
    const api = fakeApi({});
    globalThis.fetch = api.fetchImpl;
    try {
      const log = { log: () => {}, error: () => {} };
      const env = { TELEGRAM_BOT_TOKEN: 't', TELEGRAM_BOT_USERNAME: '@q2aBuddyBot', TELEGRAM_WEBHOOK_URL: 'https://api.example.test/api/v1/telegram/webhook', TELEGRAM_WEBHOOK_SECRET: 'a'.repeat(64) };
      const telegram = startTelegram({ pool: {}, readPool: {}, postService: {}, accountService: {}, identify: async () => null, env, log });
      await new Promise(resolve => setImmediate(resolve));
      expect(api.calls.find(c => c.method === 'setWebhook').body).toEqual({ url: env.TELEGRAM_WEBHOOK_URL, secret_token: 'a'.repeat(64), allowed_updates: ['message', 'callback_query'] });
      expect(api.calls.map(c => c.method)).not.toContain('getUpdates');
      const server = express();
      server.use(express.json());
      server.use('/api/v1/telegram', telegram.routes);
      await request(server).post('/api/v1/telegram/webhook').send({}).expect(403);
      await telegram.stop();
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  test('a webhook without a usable secret stops the server from starting, and no token means no bot', () => {
    const base = { pool: {}, readPool: {}, postService: {}, identify: async () => null };
    expect(() => startTelegram({ ...base, env: { TELEGRAM_BOT_TOKEN: 't', TELEGRAM_WEBHOOK_URL: 'https://api.example.test/hook', TELEGRAM_WEBHOOK_SECRET: '' } }))
      .toThrow('TELEGRAM_WEBHOOK_SECRET must be 16-256 letters, digits, _ or - when TELEGRAM_WEBHOOK_URL is set');
    expect(startTelegram({ ...base, env: { TELEGRAM_WEBHOOK_URL: 'https://api.example.test/hook' } })).toBe(null);
  });
});
