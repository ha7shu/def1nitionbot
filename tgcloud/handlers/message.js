import { api } from 'sdk';
import { getEntries, getRecent, countEntries, getFirstSeen } from '../lib/history.js';
import { answerWord } from '../lib/respond.js';
import { buildWordsPdf } from '../lib/pdf.js';
import { say, sendPdf } from '../lib/telegram.js';
import { normalizeInput } from '../lib/util.js';

const START_TEXT =
  "Hi! Send me an English word and I'll give you its definition, " +
  'synonyms, and example sentences.\n\n' +
  "Send /pdf any time to get every word you've ever looked up as a downloadable table.\n\n" +
  'More: /recent, /stats, /clear (see /help).';

const HELP_TEXT =
  "Just type any single English word, e.g. 'ephemeral', and I'll look it up.\n\n" +
  "Send /pdf any time to get a PDF table of every word you've ever looked up " +
  '(word, definition, synonyms, antonyms).\n\n' +
  '/recent - your 10 newest words\n' +
  '/stats - how many words you have looked up\n' +
  '/clear - delete your whole history (asks first)';

const NOT_A_WORD = 'Please send a single English word.';
const TOO_LONG = "That's too long to be a word. Please send a single English word.";

export default async function (message) {
  const chatId = message.chat.id;
  const text = (message.text || '').trim();
  if (!text) return; // non-text messages are ignored

  if (text.startsWith('/')) {
    // "/pdf", "/pdf@MyBot", "/pdf extra args" -> "pdf"
    const [cmdRaw, target] = text.slice(1).split(/\s/)[0].split('@');
    const cmd = cmdRaw.toLowerCase();
    if (target) {
      // Like CommandHandler: ignore commands addressed to a different bot in a group.
      const me = await api.getMe();
      if ((me.username || '').toLowerCase() !== target.toLowerCase()) return;
    }
    if (cmd === 'start') return say(chatId, START_TEXT);
    if (cmd === 'help') return say(chatId, HELP_TEXT);
    if (cmd === 'pdf') return exportPdf(chatId);
    if (cmd === 'recent') return showRecent(chatId);
    if (cmd === 'stats') return showStats(chatId);
    if (cmd === 'clear') return askClear(chatId, message.from?.id ?? 0);
    return; // unknown commands ignored
  }

  // "define ephemeral?" -> "ephemeral"; rejects sentences and over-long input
  // before any network call.
  const parsed = normalizeInput(text);
  if (!parsed.ok) return say(chatId, parsed.reason === 'long' ? TOO_LONG : NOT_A_WORD);

  return answerWord(chatId, parsed.word);
}

async function exportPdf(chatId) {
  const entries = await getEntries(chatId);
  if (!entries.length) {
    return say(chatId, "You haven't looked up any words yet \u2014 send me a word first, then try /pdf again.");
  }

  let bytes;
  try {
    bytes = buildWordsPdf(entries);
  } catch (e) {
    console.error('PDF build failed', e);
    return say(chatId, 'Something went wrong building your PDF. Please try again.');
  }

  const n = entries.length;
  await sendPdf(chatId, bytes, 'word_wise_words.pdf',
    `Here's your table of ${n} word${n !== 1 ? 's' : ''}.`);
}

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

function shorten(text, max) {
  const t = String(text || '').replace(/\s+/g, ' ').trim();
  return t.length > max ? t.slice(0, max - 1).trimEnd() + '\u2026' : t;
}

async function showRecent(chatId) {
  const [rows, total] = await Promise.all([getRecent(chatId, 10), countEntries(chatId)]);
  if (!rows.length) return say(chatId, "You haven't looked up any words yet.");

  const head = total > rows.length
    ? `Your ${rows.length} newest words (of ${total}):`
    : `Your ${plural(rows.length, 'word', 'words')}:`;
  const lines = rows.map((e, i) => `${i + 1}. ${e.word} \u2014 ${shorten(e.definition, 80)}`);
  return say(chatId, `${head}\n\n${lines.join('\n')}`);
}

async function showStats(chatId) {
  const total = await countEntries(chatId);
  if (!total) return say(chatId, "You haven't looked up any words yet \u2014 send me one!");

  const first = await getFirstSeen(chatId);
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
