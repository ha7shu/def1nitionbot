import { api, BotApiError } from 'sdk';
import { lookupWord } from '../lib/lookup.js';
import { clip } from '../lib/telegram.js';
import { normalizeInput, shorten, toPlain, withTimeout } from '../lib/util.js';

// Inline mode: the user types "@MyBot ephemeral" in any chat, sees one result
// card (word + short definition) and taps it to send the full compact entry.
//
// Setup in @BotFather: /setinline (enable + placeholder text).

const MIN_CHARS = 2;              // don't hit the dictionary for 1-letter prefixes
const LOOKUP_TIMEOUT_MS = 7000;   // inline queries go stale quickly
const INLINE_HINDI_TIMEOUT_MS = 1500;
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
    return hint(parsed.reason === 'long' ? 'Too long \u2014 send up to 4 words' : 'Send a word or short phrase');
  }
  if ([...parsed.word].length < MIN_CHARS) return hint('Keep typing\u2026', CACHE_HINT_S);

  let info;
  try {
    info = await withTimeout(
      lookupWord(parsed.word, { hindiTimeoutMs: INLINE_HINDI_TIMEOUT_MS }),
      LOOKUP_TIMEOUT_MS,
    );
  } catch (e) {
    console.warn(`Inline lookup failed for ${parsed.word}: ${e}`);
    return hint('Dictionary is busy \u2014 try again', CACHE_ERR_S);
  }

  if (!info.word || !info.definition) {
    return hint(`No definition found for "${shorten(parsed.word, 30)}"`);
  }

  const description = info.hindi
    ? shorten(`${info.hindi} \u2014 ${info.definition}`, 120)
    : shorten(info.definition, 120);

  return {
    results: [{
      type: 'article',
      id: 'def', // one result per query; the chosen word is read from `query`
      title: info.word,
      description,
      input_message_content: { message_text: clip(info.text), parse_mode: 'HTML' },
    }],
    cache_time: CACHE_OK_S,
  };
}

export default async function (inlineQuery) {
  const answer = await buildAnswer(inlineQuery.query);
  const send = (payload) =>
    api.answerInlineQuery({ inline_query_id: inlineQuery.id, is_personal: false, ...payload });
  try {
    await send(answer);
  } catch (e) {
    if (e instanceof BotApiError && e.code === 400) {
      // If Telegram rejected the HTML, retry once as plain text so the user still gets a card.
      if (answer.results.length && /parse entities/i.test(e.description || '')) {
        console.warn(`Inline HTML rejected (${e.description}); resending as plain text`);
        const plain = {
          ...answer,
          results: answer.results.map((r) => ({
            ...r,
            input_message_content: { message_text: clip(toPlain(r.input_message_content.message_text)) },
          })),
        };
        try {
          await send(plain);
        } catch (retryErr) {
          if (retryErr instanceof BotApiError && retryErr.code === 400) {
            console.warn(`answerInlineQuery retry rejected: ${retryErr.description}`);
            return;
          }
          throw retryErr;
        }
        return;
      }
      // Typically "query is too old": the user already kept typing. Nothing to do.
      console.warn(`answerInlineQuery rejected: ${e.description}`);
      return;
    }
    throw e;
  }
}
