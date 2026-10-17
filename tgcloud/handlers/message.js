import { api } from 'sdk';
import { getEntries, getRecent, countEntries, getFirstSeen } from '../lib/history.js';
import { answerWord } from '../lib/respond.js';
import { buildWordsPdf } from '../lib/pdf.js';
import { say, sendPdf } from '../lib/telegram.js';
import { normalizeInput, shorten } from '../lib/util.js';

const START_TEXT =
  "Hi! Send me an English word and I'll give you its definition, " +
  'synonyms, antonyms, example sentences and a Hindi translation.\n\n' +
  "Send /pdf any time to get every word you've ever looked up as a downloadable table.\n\n" +
  'More: /recent, /stats, /clear (see /help).';

const HELP_TEXT =
  "Just type any single English word, e.g. 'ephemeral', and I'll look it up. " +
  'In a group, use /define <word> instead.\n\n' +
  "Send /pdf any time to get a PDF table of every word you've ever looked up " +
  '(word, definition, synonyms, antonyms).\n\n' +
  '/define <word> - look up a word\n' +
  '/recent - your 10 newest words\n' +
  '/stats - how many words you have looked up\n' +
  '/clear - delete your whole history (asks first)';

const NOT_A_WORD = 'Please send a single English word.';
const TOO_LONG = "That's too long to be a word. Please send a single English word.";
const DEFINE_USAGE = 'Usage: /define <word>, e.g. /define ephemeral';
const NO_WORDS_YET = "You haven't looked up any words yet";

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

// getMe() once per isolate; used to tell "/pdf@MyBot" from "/pdf@SomeOtherBot".
let cachedUsername = null;
async function botUsername() {
  if (cachedUsername === null) cachedUsername = ((await api.getMe()).username || '').toLowerCase();
  return cachedUsername;
}

export default async function (message) {
  const chatId = message.chat.id;
  const isPrivate = message.chat.type === 'private';
  let text = (message.text || '').trim();
  if (!text) return; // non-text messages are ignored

  if (text.startsWith('/')) return handleCommand(message, text);

  // In groups people can mention the bot: "@MyBot ephemeral" -> "ephemeral".
  if (!isPrivate) {
    const mention = /^@(\w+)\s+(\S.*)$/s.exec(text);
    if (mention && mention[1].toLowerCase() === await botUsername()) text = mention[2].trim();
  }

  // "define ephemeral?" -> "ephemeral"; rejects sentences and over-long input
  // before any network call.
  const parsed = normalizeInput(text);
  if (!parsed.ok) {
    if (!isPrivate) return; // stay quiet about ordinary group chatter
    return say(chatId, parsed.reason === 'long' ? TOO_LONG : NOT_A_WORD);
  }
  return answerWord(chatId, parsed.word);
}

async function handleCommand(message, text) {
  const chatId = message.chat.id;

  // "/pdf", "/pdf@MyBot", "/pdf extra args" -> command "pdf"
  const [head, ...rest] = text.split(/\s+/);
  const [cmdRaw, target] = head.slice(1).split('@');
  if (target && target.toLowerCase() !== await botUsername()) return; // addressed to another bot

  switch (cmdRaw.toLowerCase()) {
    case 'start':  return say(chatId, START_TEXT);
    case 'help':   return say(chatId, HELP_TEXT);
    case 'define': return define(chatId, rest.join(' '));
    case 'pdf':    return exportPdf(chatId);
    case 'recent': return showRecent(chatId);
    case 'stats':  return showStats(chatId);
    case 'clear':  return askClear(chatId, message.from?.id ?? 0);
    default:       return; // unknown commands are ignored
  }
}

async function define(chatId, arg) {
  if (!arg.trim()) return say(chatId, DEFINE_USAGE);
  const parsed = normalizeInput(arg);
  if (!parsed.ok) return say(chatId, parsed.reason === 'long' ? TOO_LONG : NOT_A_WORD);
  return answerWord(chatId, parsed.word);
}

async function exportPdf(chatId) {
  const entries = await getEntries(chatId);
  if (!entries.length) {
    return say(chatId, `${NO_WORDS_YET} \u2014 send me a word first, then try /pdf again.`);
  }

  let bytes;
  try {
    bytes = buildWordsPdf(entries);
  } catch (e) {
    console.error('PDF build failed', e);
    return say(chatId, 'Something went wrong building your PDF. Please try again.');
  }

  await sendPdf(chatId, bytes, 'word_wise_words.pdf',
    `Here's your table of ${plural(entries.length, 'word', 'words')}.`);
}

async function showRecent(chatId) {
  const [rows, total] = await Promise.all([getRecent(chatId, 10), countEntries(chatId)]);
  if (!rows.length) return say(chatId, `${NO_WORDS_YET}.`);

  const head = total > rows.length
    ? `Your ${rows.length} newest words (of ${total}):`
    : `Your ${plural(rows.length, 'word', 'words')}:`;
  const lines = rows.map((e, i) => `${i + 1}. ${e.word} \u2014 ${shorten(e.definition, 80)}`);
  return say(chatId, `${head}\n\n${lines.join('\n')}`);
}

async function showStats(chatId) {
  const [total, first] = await Promise.all([countEntries(chatId), getFirstSeen(chatId)]);
  if (!total) return say(chatId, `${NO_WORDS_YET} \u2014 send me one!`);

  const since = first ? ` since ${new Date(first * 1000).toISOString().slice(0, 10)}` : '';
  return say(chatId, `You've looked up ${plural(total, 'word', 'words')}${since}.`);
}

// Confirmation buttons carry the asker's user id, so in a group only the
// person who sent /clear can confirm it (see handlers/callback_query.js).
async function askClear(chatId, userId) {
  const n = await countEntries(chatId);
  if (!n) return say(chatId, 'Your history is already empty.');

  return say(chatId,
    `This will permanently delete all ${plural(n, 'word', 'words')} from your history. ` +
    'Your /pdf export will be empty afterwards.\n\nAre you sure?',
    { reply_markup: { inline_keyboard: [[
      { text: 'Yes, delete everything', callback_data: `clear:yes:${userId}` },
      { text: 'Cancel', callback_data: `clear:no:${userId}` },
    ]] } });
}
