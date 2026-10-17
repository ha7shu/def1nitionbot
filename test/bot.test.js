// End-to-end: real handlers + real lib code, mocked platform (sdk, db, Telegram, HTTP).
import test from 'node:test';
import assert from 'node:assert/strict';
import { api, tg, net, BotApiError, InputFile } from './mocks/sdk.js';
import { db, dump } from './mocks/db.js';
import { fresh, routeNet, freeEntry, ok, down, priv, group } from './helpers.js';
import { history, cache } from '../tgcloud/schema.js';
import onMessage from '../tgcloud/handlers/message.js';
import onCallback from '../tgcloud/handlers/callback_query.js';
import { HINDI_RETRY_S } from '../tgcloud/lib/cache.js';

test.beforeEach(() => { fresh(); routeNet({ free: ok(freeEntry()) }); });

const lastText = () => tg.sent().at(-1)?.text ?? '';
const callbackOf = (msgParams, data, fromId = 100) => ({
  id: 'cb1', data, from: { id: fromId },
  message: { message_id: 55, chat: { id: msgParams.chat_id } },
});
const callsTo = (m) => tg.calls.filter((c) => c.method === m).map((c) => c.params);

test('/start and /help', async () => {
  await onMessage(priv('/start'));
  assert.match(lastText(), /Send me an English word/);
  await onMessage(priv('/help'));
  assert.match(lastText(), /\/define/);
});

test('looking up a word replies in Markdown with Hindi, records history and caches', async () => {
  await onMessage(priv('Ephemeral?'));
  const [msg] = tg.sent();
  assert.equal(msg.parse_mode, 'Markdown');
  assert.match(msg.text, /\*ephemeral\*/);
  assert.match(msg.text, /Hindi: \*क्षणभंगुर\*/);
  assert.equal(dump(history).length, 1);
  assert.equal(dump(cache).length, 1);
  assert.equal(callsTo('sendChatAction').length, 1, 'typing shown on cache miss');
});

test('repeat lookups are served from cache without network or typing indicator', async () => {
  await onMessage(priv('ephemeral'));
  const calls = net.calls.length;
  tg.reset();
  await onMessage(priv('EPHEMERAL'));
  assert.equal(net.calls.length, calls);
  assert.equal(callsTo('sendChatAction').length, 0);
  assert.match(lastText(), /\*ephemeral\*/);
  assert.equal(dump(history).length, 1, 'history upserts, no duplicate row');
});

test('re-looking up a word keeps its original first_seen', async () => {
  await onMessage(priv('ephemeral'));
  const first = dump(history)[0].firstSeen;
  dump(history); // no-op
  await new Promise((r) => setTimeout(r, 1100));
  await onMessage(priv('ephemeral'));
  assert.equal(dump(history)[0].firstSeen, first);
});

test('missing Hindi is retried once the retry window has passed', async () => {
  routeNet({ free: ok(freeEntry()), mymemory: { status: 500, body: {} } });
  await onMessage(priv('ephemeral'));
  assert.doesNotMatch(lastText(), /Hindi/);

  routeNet({ free: ok(freeEntry()) }); // Hindi works now
  await onMessage(priv('ephemeral'));
  assert.doesNotMatch(lastText(), /Hindi/, 'still inside the 6h window');

  await db.update(cache).set({ hindiTriedAt: Math.floor(Date.now() / 1000) - HINDI_RETRY_S - 5 }).where((r) => true).run();
  await onMessage(priv('ephemeral'));
  assert.match(lastText(), /Hindi: \*क्षणभंगुर\*/);
});

test('unknown word: friendly message, nothing recorded or cached', async () => {
  routeNet({}); // everything 404
  await onMessage(priv('asdfgh'));
  assert.match(lastText(), /couldn't find a definition/);
  assert.equal(dump(history).length, 0);
  assert.equal(dump(cache).length, 0);
});

test('invalid input is rejected before any network call (private chat)', async () => {
  await onMessage(priv('what is this'));
  assert.equal(lastText(), 'Please send a single English word.');
  await onMessage(priv('a'.repeat(60)));
  assert.match(lastText(), /too long/);
  assert.equal(net.calls.length, 0);
});

test('non-text messages are ignored', async () => {
  await onMessage({ chat: { id: 1, type: 'private' }, from: { id: 1 }, photo: [] });
  assert.equal(tg.calls.length, 0);
});

test('provider outage -> friendly message with a Try again button; button retries', async () => {
  routeNet({ free: down, dev: down });
  await onMessage(priv('ephemeral'));
  const err = tg.sent().at(-1);
  assert.match(err.text, /having trouble/);
  assert.equal(err.reply_markup.inline_keyboard[0][0].callback_data, 'retry:ephemeral');

  routeNet({ free: ok(freeEntry()) });
  tg.reset();
  await onMessage; // (no-op reference, keeps linter quiet)
  await onCallback(callbackOf({ chat_id: 100 }, 'retry:ephemeral'));
  assert.match(callsTo('editMessageText')[0].text, /Trying "ephemeral" again/);
  assert.match(lastText(), /\*ephemeral\*/);
  assert.equal(callsTo('answerCallbackQuery').length, 1);
});

test('very long word: no Try again button (callback_data would exceed 64 bytes)', async () => {
  routeNet({ free: down, dev: down });
  await onMessage(priv('é'.repeat(40)));
  assert.equal(tg.sent().at(-1).reply_markup, undefined);
  assert.match(lastText(), /try again in a minute/i);
});

test('Telegram rejecting the Markdown falls back to plain text', async () => {
  tg.failNext.push((m, p) => (m === 'sendMessage' && p.parse_mode === 'Markdown'
    ? new BotApiError(m, 400, "Bad Request: can't parse entities: ...") : undefined));
  await onMessage(priv('ephemeral'));
  const sent = tg.sent();
  assert.equal(sent.length, 2);
  assert.equal(sent[1].parse_mode, undefined);
  assert.doesNotMatch(sent[1].text, /[*_]\w/);
  assert.match(sent[1].text, /^ephemeral/);
});

test('429 from Telegram is retried once', async () => {
  tg.failNext.push((m) => (m === 'sendMessage' ? new BotApiError(m, 429, 'Too Many Requests', { retry_after: 0 }) : undefined));
  await onMessage(priv('/help'));
  assert.equal(tg.sent().length, 2);
});

test('/recent lists newest first with a total', async () => {
  for (const [i, w] of ['alpha', 'beta', 'gamma'].entries()) {
    routeNet({ free: ok(freeEntry(w)) });
    await onMessage(priv(w));
    await db.update(history).set({ firstSeen: 1000 + i }).where((r) => r.word === w).run();
  }
  await onMessage(priv('/recent'));
  const t = lastText();
  assert.match(t, /^Your 3 words:/);
  assert.ok(t.indexOf('gamma') < t.indexOf('beta') && t.indexOf('beta') < t.indexOf('alpha'));
});

test('/stats and empty states', async () => {
  await onMessage(priv('/stats'));
  assert.match(lastText(), /haven't looked up any words yet/);
  await onMessage(priv('/recent'));
  assert.match(lastText(), /haven't looked up any words yet/);
  await onMessage(priv('/pdf'));
  assert.match(lastText(), /haven't looked up any words yet/);

  await onMessage(priv('ephemeral'));
  await onMessage(priv('/stats'));
  assert.match(lastText(), /You've looked up 1 word since \d{4}-\d\d-\d\d\./);
});

test('/pdf sends a real PDF document', async () => {
  await onMessage(priv('ephemeral'));
  await onMessage(priv('/pdf'));
  const [doc] = callsTo('sendDocument');
  assert.ok(doc.document instanceof InputFile);
  assert.equal(doc.document.filename, 'word_wise_words.pdf');
  assert.equal(Buffer.from(doc.document.bytes.slice(0, 5)).toString(), '%PDF-');
  assert.equal(doc.caption, "Here's your table of 1 word.");
});

test('/clear flow: confirm deletes, other users are refused, cancel keeps data', async () => {
  await onMessage(priv('ephemeral'));
  await onMessage(priv('/clear'));
  const ask = tg.sent().at(-1);
  const [yes, no] = ask.reply_markup.inline_keyboard[0].map((b) => b.callback_data);
  assert.equal(yes, 'clear:yes:100');

  tg.reset();
  await onCallback(callbackOf(ask, yes, 999));                 // someone else
  assert.equal(callsTo('answerCallbackQuery')[0].show_alert, true);
  assert.equal(dump(history).length, 1);

  tg.reset();
  await onCallback(callbackOf(ask, no));                       // cancel
  assert.match(callsTo('editMessageText')[0].text, /Cancelled/);
  assert.equal(dump(history).length, 1);

  tg.reset();
  await onCallback(callbackOf(ask, yes));                      // confirm
  assert.match(callsTo('editMessageText')[0].text, /Deleted 1 word from your history/);
  assert.equal(dump(history).length, 0);
  assert.equal(dump(cache).length, 1, 'shared cache is left alone');
});

test('/clear on empty history, unknown buttons, expired buttons', async () => {
  await onMessage(priv('/clear'));
  assert.match(lastText(), /already empty/);

  tg.reset();
  await onCallback({ id: 'x', data: 'bogus', from: { id: 1 }, message: { message_id: 1, chat: { id: 1 } } });
  assert.equal(callsTo('answerCallbackQuery').length, 1);

  tg.reset();
  await onCallback({ id: 'x', data: 'clear:yes:1', from: { id: 1 } }); // no message
  assert.equal(callsTo('answerCallbackQuery')[0].show_alert, true);
});

test('/define works with and without an argument', async () => {
  await onMessage(priv('/define ephemeral'));
  assert.match(lastText(), /\*ephemeral\*/);
  await onMessage(priv('/define'));
  assert.match(lastText(), /Usage: \/define/);
});

test('groups: commands for other bots are ignored, chatter is ignored, /cmd@me works', async () => {
  await onMessage(group('/pdf@SomeOtherBot'));
  await onMessage(group('hello everyone, how are you'));
  await onMessage(group('/unknown'));
  assert.equal(tg.sent().length, 0);

  await onMessage(group('/start@WordWiseBot'));
  assert.equal(tg.sent().length, 1);

  await onMessage(group('/define@wordwisebot ephemeral'));
  assert.match(lastText(), /\*ephemeral\*/);
});

test('groups: "@bot word" mention works', async () => {
  await onMessage(group('@WordWiseBot ephemeral'));
  assert.match(lastText(), /\*ephemeral\*/);
});
