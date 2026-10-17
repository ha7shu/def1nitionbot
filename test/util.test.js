import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeInput, toPlain, utf8Length, shorten, MAX_WORD_LENGTH } from '../tgcloud/lib/util.js';

test('normalizeInput accepts plain words and strips noise', () => {
  const cases = {
    ephemeral: 'ephemeral',
    '  Ephemeral  ': 'Ephemeral',
    'define ephemeral?': 'ephemeral',
    'Definition of: ephemeral': 'ephemeral',
    'meaning of "ephemeral"!': 'ephemeral',
    '“ephemeral”': 'ephemeral',
    "don't": "don't",
    'well-known': 'well-known',
    'naïve': 'naïve',
    'привет': 'привет',
  };
  for (const [input, word] of Object.entries(cases)) {
    assert.deepEqual(normalizeInput(input), { ok: true, word }, input);
  }
});

test('normalizeInput rejects sentences, numbers, empties and long input', () => {
  for (const bad of ['', '   ', '???', '12345', 'two words', 'what is ephemeral', null, undefined]) {
    assert.deepEqual(normalizeInput(bad), { ok: false, reason: 'format' }, String(bad));
  }
  assert.deepEqual(normalizeInput('a'.repeat(MAX_WORD_LENGTH + 1)), { ok: false, reason: 'long' });
  assert.equal(normalizeInput('a'.repeat(MAX_WORD_LENGTH)).ok, true);
});

test('toPlain removes markdown markers and unescapes', () => {
  assert.equal(toPlain('*bold* and _it_ \\_keep\\_ \\*star\\*'), 'bold and it _keep_ *star*');
});

test('utf8Length counts bytes', () => {
  assert.equal(utf8Length('abc'), 3);
  assert.equal(utf8Length('é'), 2);
  assert.equal(utf8Length('क'), 3);
  assert.equal(utf8Length('😀'), 4);
});

test('shorten collapses whitespace and clips with an ellipsis', () => {
  assert.equal(shorten('a  b\n c', 50), 'a b c');
  assert.equal(shorten('abcdefghij', 5), 'abcd…');
  assert.equal(shorten(null, 5), '');
});
