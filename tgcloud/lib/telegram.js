import { api, BotApiError, InputFile } from 'sdk';
import { sleep, toPlain } from './util.js';

const MAX_RETRY_AFTER_S = 5; // never sleep longer than this inside a handler
const MAX_TEXT_CHARS = 4096; // Telegram's limit for a text message

// Retry once on 429 Too Many Requests, honouring Telegram's retry_after.
async function withRetry(fn) {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof BotApiError && e.code === 429) {
      const wait = Number(e.parameters?.retry_after ?? 1);
      if (wait >= 0 && wait <= MAX_RETRY_AFTER_S) {
        console.warn(`429 from ${e.method}; retrying after ${wait}s`);
        await sleep(wait * 1000);
        return await fn();
      }
    }
    throw e;
  }
}

// Safety net: Telegram rejects text over 4096 chars, so clip rather than send nothing.
// Strip any trailing lone high surrogate so slicing never breaks a UTF-16 pair.
export const clip = (text) => {
  const s = String(text);
  return s.length > MAX_TEXT_CHARS
    ? `${s.slice(0, MAX_TEXT_CHARS - 1).replace(/[\uD800-\uDBFF]$/, '')}\u2026`
    : s;
};

export const say = (chatId, text, extra = {}) =>
  withRetry(() => api.sendMessage({ chat_id: chatId, text: clip(text), ...extra }));

// Send Markdown; if Telegram can't parse it, resend as plain text so the
// user still gets their definition.
export async function sayMarkdown(chatId, text) {
  try {
    return await say(chatId, text, { parse_mode: 'Markdown' });
  } catch (e) {
    if (e instanceof BotApiError && e.code === 400 && /parse entities/i.test(e.description || '')) {
      console.warn(`Markdown rejected (${e.description}); resending as plain text`);
      return await say(chatId, toPlain(text));
    }
    throw e;
  }
}

// Fire-and-forget: the lookup must not wait on this.
export function showTyping(chatId) {
  Promise.resolve(api.sendChatAction({ chat_id: chatId, action: 'typing' }))
    .catch((e) => console.warn('sendChatAction failed', e));
}

export const sendPdf = (chatId, bytes, filename, caption) =>
  withRetry(() => api.sendDocument({
    chat_id: chatId,
    document: new InputFile(bytes, filename, { type: 'application/pdf' }),
    caption,
  }));

// Always answer a button press so Telegram stops showing the loading spinner.
export const answerCallback = (callbackQueryId, extra = {}) =>
  Promise.resolve(api.answerCallbackQuery({ callback_query_id: callbackQueryId, ...extra }))
    .catch((e) => console.warn('answerCallbackQuery failed', e));

// Replaces a message's text; omitting reply_markup also removes its buttons.
export const editMessage = (chatId, messageId, text) =>
  withRetry(() => api.editMessageText({ chat_id: chatId, message_id: messageId, text }));
