import test from 'node:test';
import assert from 'node:assert/strict';
import { net } from './mocks/sdk.js';
import { fresh, routeNet, freeEntry, devEntry, ok, missing, down } from './helpers.js';
import { getWordInfo, DictionaryServiceUnavailable, escapeMd } from '../tgcloud/lib/dictionary.js';

test.beforeEach(fresh);

test('formats definitions, merges repeated parts of speech, limits senses', async () => {
  routeNet({ free: ok(freeEntry()) });
  const info = await getWordInfo('ephemeral');
  assert.equal(info.word, 'ephemeral');
  assert.equal(info.definition, 'Lasting for a short time.');
  assert.deepEqual(info.synonyms, ['fleeting', 'transient']);
  assert.deepEqual(info.antonyms, ['permanent']);
  assert.equal(info.hindi, 'क्षणभंगुर');
  assert.match(info.text, /^\*ephemeral\*\n_\/ɪˈfɛm\.ə\.ɹəl\/_/);
  assert.equal(info.text.match(/\*adjective\*/g).length, 1, 'adjective block appears once');
  // The three adjective senses + the 2nd-etymology sense are merged, then capped at 2 per part of speech.
  assert.doesNotMatch(info.text, /third sense|second etymology/);
  assert.match(info.text, /2\. Living only a day\./);
  assert.match(info.text, /e\.g\. "Fame is ephemeral\."/);
});

test('falls back to the second provider when the first is down', async () => {
  routeNet({ free: down, dev: ok(devEntry()) });
  const info = await getWordInfo('ephemeral');
  assert.equal(info.definition, 'Short-lived.');
});

test('falls back when the first provider does not know the word', async () => {
  routeNet({ free: missing, dev: ok(devEntry()) });
  assert.equal((await getWordInfo('ephemeral')).definition, 'Short-lived.');
});

test('a word nobody knows gives a friendly not-found result, not an error', async () => {
  routeNet({ free: missing, dev: missing });
  const info = await getWordInfo('asdfgh');
  assert.equal(info.word, null);
  assert.match(info.text, /couldn't find a definition for \*asdfgh\*/);
});

test('all providers down throws DictionaryServiceUnavailable', async () => {
  routeNet({ free: down, dev: down });
  await assert.rejects(getWordInfo('ephemeral'), DictionaryServiceUnavailable);
});

test('Hindi falls back to Lingva and is optional', async () => {
  routeNet({
    free: ok(freeEntry()),
    mymemory: { status: 500, body: {} },
    lingva: ok({ translation: 'अल्पकालिक' }),
  });
  assert.equal((await getWordInfo('ephemeral')).hindi, 'अल्पकालिक');

  routeNet({ free: ok(freeEntry()), mymemory: { status: 500, body: {} }, lingva: down });
  assert.equal((await getWordInfo('ephemeral')).hindi, null);
});

test('MyMemory warnings and echoed words are not treated as translations', async () => {
  routeNet({ free: ok(freeEntry()), mymemory: ok({ responseStatus: 200, responseData: { translatedText: 'MYMEMORY WARNING: QUOTA' } }) });
  assert.equal((await getWordInfo('ephemeral')).hindi, null);
});

test('markdown-special characters in provider data are escaped', async () => {
  routeNet({ free: ok({ word: 'snake_case', entries: [{
    partOfSpeech: 'noun', pronunciations: [{ text: '/a_b/' }],
    senses: [{ definition: 'uses *stars* and _underscores_ and [brackets] and `ticks`' }] }] }) });
  const { text } = await getWordInfo('snake_case');
  assert.match(text, /\*snake\\_case\*/);
  assert.match(text, /_\/a\\_b\/_/);
  assert.match(text, /\\\*stars\\\*/);
  assert.equal(escapeMd('a_b*c`d[e'), 'a\\_b\\*c\\`d\\[e');
});

test('empty part of speech never produces a bare "**" heading', async () => {
  routeNet({ free: ok({ word: 'x', entries: [{ partOfSpeech: '', senses: [{ definition: 'A thing.' }] }] }) });
  assert.doesNotMatch((await getWordInfo('x')).text, /\*\*/);
});

test('output stays under the Telegram 4096-char limit even for huge entries', async () => {
  const long = 'word '.repeat(300);
  routeNet({ free: ok({ word: 'big', entries: ['noun', 'verb', 'adjective'].map((pos) => ({
    partOfSpeech: pos, senses: [{ definition: long, examples: [long] }, { definition: long, examples: [long] }] })) }) });
  const info = await getWordInfo('big');
  assert.ok(info.text.length < 4000, `length ${info.text.length}`);
  assert.ok(info.definition.length <= 400);
});

test('dictionaryapi.dev: multiple entries are merged and empty definitions dropped', async () => {
  routeNet({ free: missing, dev: ok([
    { word: 'run', phonetic: '', phonetics: [{ text: '/ɹʌn/' }],
      meanings: [{ partOfSpeech: 'verb', definitions: [{ definition: '' }, { definition: 'To move fast.' }], synonyms: ['sprint'], antonyms: [] }] },
    { word: 'run', meanings: [{ partOfSpeech: 'noun', definitions: [{ definition: 'An act of running.' }] }] },
  ]) });
  const info = await getWordInfo('run');
  assert.match(info.text, /\*verb\*/);
  assert.match(info.text, /\*noun\*/);
  assert.match(info.text, /\/ɹʌn\//);
  assert.doesNotMatch(info.text, /1\. \n/);
});

test('hedging: a slow first provider does not block the second', async () => {
  routeNet({
    free: () => new Promise((r) => setTimeout(() => r(ok(freeEntry())), 4000)),
    dev: ok(devEntry()),
  });
  const t = Date.now();
  const info = await getWordInfo('ephemeral');
  assert.equal(info.definition, 'Short-lived.');
  assert.ok(Date.now() - t < 3000, 'second provider answered after ~1.5s hedge delay');
  assert.equal(net.calls.filter((u) => u.includes('dictionaryapi.dev')).length, 1);
});
