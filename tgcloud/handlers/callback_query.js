import { clearHistory } from '../lib/history.js';
import { answerCallback, editMessage } from '../lib/telegram.js';
import { answerWord } from '../lib/respond.js';
import { normalizeInput } from '../lib/util.js';

// Button presses:
//   "retry:<word>"                  -> the "Try again" button on lookup errors
//   "clear:<yes|no>:<userId>"       -> the /clear confirmation buttons
export default async function (cq) {
  const data = String(cq.data || '');
  if (data.startsWith('retry:')) return handleRetry(cq, data.slice('retry:'.length));
  if (data.startsWith('clear:')) return handleClear(cq, data);
  return answerCallback(cq.id); // not ours: just stop the spinner
}

async function handleRetry(cq, rawWord) {
  const parsed = normalizeInput(rawWord);
  const chatId = cq.message?.chat?.id;
  const messageId = cq.message?.message_id;
  if (!parsed.ok || !chatId) return answerCallback(cq.id);

  await answerCallback(cq.id);
  try {
    // Replace the error text (this also removes its button, so it can't be spammed).
    if (messageId) await editMessage(chatId, messageId, `Trying "${parsed.word}" again\u2026`);
  } catch (e) {
    console.warn('editMessage failed', e);
  }
  return answerWord(chatId, parsed.word);
}

async function handleClear(cq, data) {
  const [, choice, ownerId] = data.split(':');
  const chatId = cq.message?.chat?.id;
  const messageId = cq.message?.message_id;
  if (!chatId || !messageId) {
    return answerCallback(cq.id, { text: 'This button has expired. Send /clear again.', show_alert: true });
  }

  // In a group chat anyone can press a button; only the asker may confirm.
  if (String(cq.from?.id) !== ownerId) {
    return answerCallback(cq.id, { text: 'Only the person who sent /clear can use these buttons.', show_alert: true });
  }

  await answerCallback(cq.id);

  let text;
  if (choice === 'yes') {
    try {
      const n = await clearHistory(chatId);
      text = n
        ? `Done. Deleted ${n} word${n === 1 ? '' : 's'} from your history.`
        : 'Your history was already empty.';
    } catch (e) {
      console.error('clearHistory failed', e);
      text = 'Something went wrong clearing your history. Please try again.';
    }
  } else {
    text = 'Cancelled. Your history is untouched.';
  }

  try {
    await editMessage(chatId, messageId, text); // also removes the buttons
  } catch (e) {
    console.warn('editMessage failed', e);
  }
}
