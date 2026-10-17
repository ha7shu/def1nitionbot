import { DictionaryServiceUnavailable } from './dictionary.js';
import { lookupWord } from './lookup.js';
import { recordLookup } from './history.js';
import { say, sayMarkdown, showTyping } from './telegram.js';
import { utf8Length } from './util.js';

const MAX_CALLBACK_BYTES = 64;

// "Try again" button; callback_data = "retry:<word>". Omitted if the word
// wouldn't fit in Telegram's 64-byte limit.
function retryMarkup(word) {
  const data = `retry:${word}`;
  if (utf8Length(data) > MAX_CALLBACK_BYTES) return null;
  return { inline_keyboard: [[{ text: 'Try again', callback_data: data }]] };
}

// Look a (already normalised) word up and reply. Shared by normal messages
// and the "Try again" button.
export async function answerWord(chatId, word) {
  let info;
  try {
    // Typing indicator only on a cache miss, and never awaited.
    info = await lookupWord(word, { onMiss: () => showTyping(chatId) });
  } catch (e) {
    const markup = retryMarkup(word);
    const extra = markup ? { reply_markup: markup } : {};
    const hint = markup ? 'Tap the button to try again.' : 'Please try again in a minute.';

    if (e instanceof DictionaryServiceUnavailable) {
      console.warn(`Dictionary unavailable for ${word}: ${e}`);
      return say(chatId, `The dictionary service is having trouble right now. ${hint}`, extra);
    }
    console.error(`Lookup failed for ${word}`, e);
    return say(chatId, `Something went wrong looking that up. ${hint}`, extra);
  }

  await sayMarkdown(chatId, info.text);

  if (info.word && info.definition) {
    try {
      await recordLookup(chatId, info);
    } catch (e) {
      console.error('Failed to record lookup', e); // never break the reply over storage
    }
  }
}
