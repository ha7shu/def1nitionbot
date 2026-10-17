import { api, BotApiError } from 'sdk';
import { lookupWord } from '../lib/lookup.js';
import { normalizeInput, shorten, withTimeout } from '../lib/util.js';

// Inline mode: the user types "@MyBot ephemeral" in any chat, sees one result
// card (word + short definition) and taps it to send the full compact entry.
//
// Setup in @BotFather: /setinline (enable + placeholder text).

const MIN_CHARS = 2;              // don't hit the dictionary for 1-letter prefixes
const LOOKUP_TIMEOUT_MS = 7000;   // inline queries go stale quickly
const CACHE_OK_S = 3600;          // Telegram-side cache for good answers
const CACHE_HINT_S = 300;
const CACHE_ERR_S = 3;

// Zero results + a small button above the list; tapping it opens the bot's chat.
const hint = (text, cache_time = CACHE_HINT_S) => ({
  results: [],
  button: { text: shorten(text, 60), start_parameter: 'help' },
  cache_time,
});

async function buildAnswer(raw) {
  const q = String(raw || '').trim();
  if (!q) return hint('Type a word to look it up');

  const parsed = normalizeInput(q);
  if (!parsed.ok) {
    return hint(parsed.reason === 'long' ? 'Too long for a word' : 'Send a single English word');
  }
  if ([...parsed.word].length < MIN_CHARS) return hint('Keep typing\u2026', 0);

  let info;
  try {
    info = await withTimeout(lookupWord(parsed.word), LOOKUP_TIMEOUT_MS);
  } catch (e) {
    console.warn(`Inline lookup failed for ${parsed.word}: ${e}`);
    return hint('Dictionary is busy \u2014 try again', CACHE_ERR_S);
  }

  if (!info.word || !info.definition) {
    return hint(`No definition found for "${shorten(parsed.word, 30)}"`);
  }

  return {
    results: [{
      type: 'article',
      id: 'def', // one result per query; the chosen word is read from `query`
      title: info.word,
      description: shorten(info.definition, 120),
      input_message_content: { message_text: info.text, parse_mode: 'Markdown' },
    }],
    cache_time: CACHE_OK_S,
  };
}

export default async function (inlineQuery) {
  const answer = await buildAnswer(inlineQuery.query);
  try {
    await api.answerInlineQuery({ inline_query_id: inlineQuery.id, is_personal: false, ...answer });
  } catch (e) {
    // Typically "query is too old": the user already kept typing. Nothing to do.
    if (e instanceof BotApiError && e.code === 400) {
      console.warn(`answerInlineQuery rejected: ${e.description}`);
      return;
    }
    throw e;
  }
}
