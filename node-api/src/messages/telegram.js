// Default English copy for Telegram. Callers escape user-supplied values before formatting HTML.
const strings = require('../data/lang-strings.json');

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
const websiteLoginHint = 'To sign in on the website too, send /setlogin and your email, for example: <code>/setlogin you@example.com</code>';
const websiteLoginSteps = 'How it works:\n1. Send /setlogin and your email\n2. I email you a link\n3. Open it and choose a password on the website\nThen sign in on the website with that email and password.';

const help = maxPins => [
  "👋 <b>Here's what I can do</b>",
  '',
  '🔎 <b>Find questions</b>',
  'Send any words, for example: <code>docker volumes</code>',
  "I'll show 5 matching questions. Tap a number to open one, or Next ▶ for more.",
  '',
  '❓ <b>Open a question by its number</b>',
  'Every question has a number. Send it with #, for example: <code>#412</code>',
  '',
  `📌 <b>Pin questions</b> (up to ${maxPins}) to keep them one tap away`,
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
  websiteLoginHint,
].join('\n');

const menu = {
  search: 'Search questions: /search docker volumes',
  ask: 'Ask: /ask Title | details | tags',
  pins: 'Your pinned questions (up to 5)',
  mine: 'Questions you asked',
  names: 'Your shortcuts',
  help: 'How to use this bot',
};

const posting = {
  titleTooShort: (minimum) => `The title needs at least ${minimum} characters.`,
  titleTooLong: 'The title is too long.',
  detailsTooShort: (minimum) => `The details need at least ${minimum} characters. Add them after a |.`,
  detailsTooLong: 'The details are too long.',
  tagsTooFew: (minimum) => `Add at least ${minimum} tags after a second |.`,
  tagsTooMany: 'Too many tags.',
  categoryRequired: 'This site needs a category, which the bot cannot choose yet. Ask on the website instead.',
  duplicate: 'That question was just asked.',
  rateLimited: 'You have asked too many questions recently. Try again later.',
  confirmEmail: 'Your account needs a confirmed email before it can ask.',
  awaitingApproval: 'Your account is waiting for an administrator to approve it.',
  captchaRequired: 'This site needs a captcha to ask, which Telegram cannot show. Ask on the website instead.',
  notAllowed: 'Your account is not allowed to ask questions.',
  usage: 'Ask like this:\n<code>/ask Your question title | more details | tag1 tag2</code>\nOnly the title is required.',
  disabled: 'Asking from Telegram is turned off on this site. Ask on the website instead.',
  failed: (message) => `Not posted. ${message}`,
  accountCreated: (handle) => `\nI made you an account on the site called <b>${handle}</b>. /setlogin adds an email and password so you can sign in on the website too.\n`,
  queued: 'It is waiting for a moderator to approve it.',
  published: "I'll message you here when someone answers.",
  posted: (id, status, welcome) => `✅ Posted as <b>#${id}</b>. ${status}\n${welcome}\nTip: give it a shortcut so you don't need the number. For example, <code>/name ${id} docker</code> lets you open it later by sending /docker.`,
  noQuestions: 'You have not asked anything yet. Try /ask.',
  questionRow: (id, title, status) => `/q${id} ${title} · ${status}`,
  pending: 'waiting for approval',
  questions: (rows) => `🙋 <b>Your questions</b>\n\n${rows}`,
};

const search = {
  noMoreResults: 'No more results.',
  noMatches: (query) => `No questions match <b>${query}</b>.\nTry other words, or ask it with /ask.`,
  resultRow: ({ position, id, title, answerCount, selected }) => `${position}. <b>#${id}</b> ${title} · ${answerCount}${selected}`,
  results: ({ query, first, last, rows }) => `🔎 <b>${query}</b> · results ${first}–${last}\n\n${rows}\n\n<i>Tap a number, or reply to this message with one.</i>`,
  previous: '◀ Prev',
  next: 'Next ▶',
  prompt: 'What should I search for? For example: <code>/search docker volumes</code>',
  searchFirstExample: 'Search for something first, for example: <code>/search docker</code>',
  invalidPosition: (count) => `Pick a number from 1 to ${count}.`,
  searchFirst: 'Search for something first.',
};

const question = {
  answer: 'answer',
  selected: ' ✓',
  notFound: (id) => `There is no question #${id}.`,
  anonymous: strings['main/anonymous'],
  heading: ({ id, title, author, votes, answerCount, closed }) => `❓ <b>#${id} ${title}</b>\n<i>asked by ${author} · ▲${votes} · ${answerCount}${closed}</i>`,
  closed: ' · closed',
  websiteLink: (url) => `\n\n<a href="${url}">Open on the website</a>`,
  answerHeading: (label, author, votes) => `\n\n${label} · ${author} · ▲${votes}\n`,
  bestAnswer: '✅ <b>Best answer</b>',
  topAnswer: '💬 <b>Top answer</b>',
  noAnswers: '\n\n<i>No answers yet.</i>',
  moreAnswersCount: (count) => `More answers (${count})`,
  noMoreAnswers: 'No more answers.',
  answerRow: ({ author, votes, selected, body }) => `💬 <b>${author}</b> · ▲${votes}${selected}\n${body}`,
  best: ' · ✅ best',
  answersPage: ({ id, title, first, last, count, rows }) => `<b>#${id} ${title}</b> · answers ${first}–${last} of ${count}\n\n${rows}`,
  moreAnswers: 'More answers',
  openExample: 'Open a question like this: <code>/q 412</code>',
};

const pins = {
  pinnedAs: (slot) => `📌 Pinned as /${slot}`,
  pin: '📌 Pin',
  emptyRow: (slot) => `/${slot} <i>empty</i>`,
  unavailableRow: (slot, id) => `/${slot} #${id} <i>no longer available</i>`,
  row: ({ slot, id, title, newAnswers }) => `/${slot} <b>#${id}</b> ${title}${newAnswers}`,
  newAnswers: (count) => ` · 🆕 ${count}`,
  newAnswer: 'new answer',
  list: (rows) => `📌 <b>Pinned questions</b>\n\n${rows}\n\n${PIN_HELP}`,
  alreadyPinned: (id, slot) => `#${id} is already pinned as /${slot}.`,
  added: (id, slot) => `📌 Pinned #${id} as /${slot}.`,
  full: (count, id) => `You already have ${count} pins. Replace which one with #${id}?`,
  usage: `Pin a question by its number, for example <code>/pin 412</code>, or <code>/pin 412 2</code> to put it in slot 2.\n\n${PIN_HELP}`,
  outOfRange: (count) => `Pins are numbered 1 to ${count}.`,
  updated: (id, slot) => `📌 #${id} is now pin /${slot}.`,
  empty: (slot) => `Pin /${slot} is empty. See /pins.`,
  unpinExample: 'Unpin by its number, for example <code>/unpin 2</code>. See /pins.',
  removed: (slot) => `Unpinned /${slot}.`,
  alreadyEmpty: (slot) => `Pin /${slot} was already empty.`,
  removeHint: (slot) => `Already pinned as /${slot}. <code>/unpin ${slot}</code> removes it.`,
};

const account = {
  linkExpired: 'That link has expired or was already used. Make a new one on the website.',
  linkConflict: (handle) => `This chat already has its own account, <b>${handle}</b>, with the questions you asked here. Use /setlogin to add a website login to it instead.`,
  linked: (handle) => `🔗 Linked to <b>${handle}</b>. Questions you ask here are posted as you, and I'll message you about answers.`,
  loginHelp: `${websiteLoginHint}\n\n${websiteLoginSteps}`,
  invalidEmail: 'That does not look like an email address.',
  loginUnavailable: 'Website logins cannot be set up right now.',
  alreadyLinked: (handle) => `You already use the website account <b>${handle}</b>, which has its own login.`,
  emailInUse: 'That email already has an account on the website. Sign in there with it, or use a different email here.',
  creationDisabled: 'Accounts cannot be made from Telegram on this site. Sign up on the website instead.',
  emailFailed: 'I saved your email but could not send the email. Try /setlogin again later.',
  created: (handle) => `I made you an account called <b>${handle}</b>. `,
  emailSent: (intro, email, handle) => `📧 ${intro}I sent a link to <b>${email}</b>.\nOpen it and choose a password. Then sign in on the website with that email (or the name <b>${handle}</b>) and your password.`,
  notLinked: 'This chat is not linked to any account.',
  unlinkRequiresLogin: (handle) => `Your account <b>${handle}</b> only exists here, so unlinking would lose it. Add a website login with /setlogin first.`,
  unlinked: (handle) => `Unlinked from <b>${handle}</b>. Your pins and shortcuts stay in this chat.`,
  noAccount: "You don't have an account yet. I'll make one for you the first time you ask a question with /ask.",
  identity: (handle, source) => `You are <b>${handle}</b>${source}.`,
  telegramSource: (login) => ` (made in Telegram${login})`,
  loginEmail: (email) => `, login email ${email}`,
  noWebsiteLogin: ', no website login yet: /setlogin',
  websiteSource: ' (linked website account)',
};

const shortcuts = {
  usage: "Send /name, the question's number, then the name you want. For example, <code>/name 412 volumes</code> lets you open question 412 by sending /volumes.",
  invalidName: 'A shortcut must start with a letter and use only letters, numbers and _ (up to 20 characters). For example: <code>volumes</code> or <code>docker_2</code>.',
  reservedName: (name) => `<code>${name}</code> is already one of my commands. Pick another name.`,
  saved: (name, id) => `🏷 Shortcut saved. Send /${name} to open question #${id}.`,
  empty: `You have no shortcuts yet.\n${SHORTCUT_HELP}`,
  list: (rows, example) => `🏷 <b>Your shortcuts</b>\n\n${rows}\n\nTo remove one, send /unname and its name, for example <code>/unname ${example}</code>.`,
  row: (name, id, title) => `/${name} opens #${id} ${title}`,
  unavailable: '(no longer available)',
  removed: (name) => `Removed the shortcut /${name}.`,
  missing: 'You have no shortcut with that name. See /names.',
};

const common = {
  unknownCommand: (command) => `I don't know /${command}. See /help.`,
  privateChat: 'Message me directly to search and ask questions.',
  searchHint: 'Send me words to search for. See /help.',
  failed: 'Something went wrong. Please try again.',
};

const notifications = {
  summary: (subject, content) => `🔔 <b>${subject}</b>${content}`,
  openQuestion: (id) => `Open #${id}`,
};

module.exports = { menu, posting, search, question, pins, account, shortcuts, common, notifications, help };
