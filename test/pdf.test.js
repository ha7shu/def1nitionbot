import test from 'node:test';
import assert from 'node:assert/strict';
import { buildWordsPdf } from '../tgcloud/lib/pdf.js';

const latin1 = (bytes) => Buffer.from(bytes).toString('latin1');

// Structural check: every xref offset must point at "<n> 0 obj".
function assertValidPdf(bytes) {
  const s = latin1(bytes);
  assert.ok(s.startsWith('%PDF-1.4'));
  assert.ok(s.trimEnd().endsWith('%%EOF'));
  const start = Number(/startxref\n(\d+)\n%%EOF/.exec(s)[1]);
  assert.ok(s.startsWith('xref', start), 'startxref points at xref table');
  const lines = s.slice(start).split('\n');
  const count = Number(lines[1].split(' ')[1]);
  for (let i = 1; i < count; i++) {
    const off = Number(lines[2 + i].slice(0, 10));
    assert.ok(s.startsWith(`${i} 0 obj`, off), `object ${i} offset`);
  }
  return s;
}

const entry = (i, extra = {}) => ({
  word: `word${i}`, definition: `Definition number ${i} which is moderately long so it wraps onto more than one line in the table.`,
  synonyms: ['alpha', 'beta'], antonyms: [], firstSeen: 1_700_000_000 + i, ...extra,
});

test('single-page PDF is structurally valid', () => {
  const s = assertValidPdf(buildWordsPdf([entry(1)]));
  assert.match(s, /\/Count 1 /);
  assert.match(s, /word1/);
});

test('many rows paginate with a repeated header row', () => {
  const s = assertValidPdf(buildWordsPdf(Array.from({ length: 300 }, (_, i) => entry(i))));
  const pages = Number(/\/Count (\d+) /.exec(s)[1]);
  assert.ok(pages > 3);
  assert.equal(s.split('(Antonyms) Tj').length - 1, pages, 'header on every page');
});

test('special and non-Latin characters never break the file', () => {
  const s = assertValidPdf(buildWordsPdf([
    entry(1, { word: 'naïve', definition: 'Parens (like) back\\slash “quotes” — dash … और हिन्दी 😀' }),
  ]));
  assert.match(s, /\\\(like\\\)/);   // parentheses escaped
  assert.match(s, /\?/);              // non-Latin replaced
});

test('a single enormous unbroken word is wrapped inside its column', () => {
  assertValidPdf(buildWordsPdf([entry(1, { word: 'x'.repeat(45), definition: 'y'.repeat(900) })]));
});
