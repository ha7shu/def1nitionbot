// Small pure helpers shared across modules (no SDK imports, easy to test).

const MAX_WORD_LENGTH = 60;
const MAX_QUERY_WORDS = 4;

// Shared by dictionary.js (what the card shows), util.js, and history.js (what is stored).
export const MAX_DEFINITION_CHARS = 300;
export const MAX_SYNONYMS = 5;
export const MAX_ANTONYMS = 5;

// setTimeout may not exist in the sandbox; degrade gracefully instead of crashing.
export const sleep = (ms) =>
typeof setTimeout === 'function' ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve();

export function withTimeout(promise, ms) {
  if (typeof setTimeout !== 'function') return promise;
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`timed out after ${ms}ms`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

const PREFIX = /^(?:what\s+(?:does|is|are)|what's|explain|define|(?:the\s+)?(?:definition|meaning)\s+of)[\s:]+(?=\S)/i;
const SUFFIX = /[\s]+(?:mean|meaning(?:\s+in\s+hindi)?|in\s+hindi)$/i;
const EDGE_PUNCT = /^[\s"'\u201C\u201D\u2018\u2019`([{<.,;:!?\u00BF\u00A1*_~-]+|[\s"'\u201C\u201D\u2018\u2019`)\]}>.,;:!?*_~-]+$/g;
const LOOKS_LIKE_URL_OR_CMD = /^(?:\/|www\.|https?:\/\/)|:\/\/|@/i;

// "what does bona fide mean?" -> "bona fide". Returns { ok, word } or { ok: false, reason }.
// Allows single words and short phrases (up to MAX_QUERY_WORDS words) so open
// compounds and idioms like "bona fide" or "status quo" work cleanly.
export function normalizeInput(raw) {
  let t = String(raw ?? '').trim().replace(/\s+/g, ' ');
  // Strip outer punctuation first so inputs like '"define bona fide"?' match PREFIX/SUFFIX.
  t = t.replace(EDGE_PUNCT, '')
    .replace(PREFIX, '').replace(PREFIX, '')
    .replace(SUFFIX, '')
    .replace(EDGE_PUNCT, '');
  if (!t || !/\p{L}/u.test(t) || LOOKS_LIKE_URL_OR_CMD.test(t)) {
    return { ok: false, reason: 'format' };
  }
  if (t.split(' ').length > MAX_QUERY_WORDS) return { ok: false, reason: 'format' };
  if (t.length > MAX_WORD_LENGTH) return { ok: false, reason: 'long' };
  return { ok: true, word: t };
}

// Escape text for Telegram's HTML parse mode.
export function escapeHtml(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

// Turn our HTML message into plain text (strip tags and decode entities).
// Used when Telegram rejects formatted markup.
export function toPlain(html) {
  return String(html)
    .replace(/<[^>]+>/g, '')
    .replace(/&(lt|gt|amp);/g, (_, entity) => (
      entity === 'lt' ? '<' : entity === 'gt' ? '>' : '&'
    ));
}

// Collapse whitespace and clip to `max` characters, ending with an ellipsis.
export function shorten(text, max) {
  const t = String(text ?? '').replace(/\s+/g, ' ').trim();
  return t.length > max
    ? t.slice(0, max - 1).replace(/[\uD800-\uDBFF]$/, '').trimEnd() + '\u2026'
    : t;
}

// Telegram limits callback_data to 64 BYTES (not characters).
export function utf8Length(s) {
  let n = 0;
  for (const ch of String(s)) {
    const c = ch.codePointAt(0);
    n += c < 0x80 ? 1 : c < 0x800 ? 2 : c < 0x10000 ? 3 : 4;
  }
  return n;
}

const ABBREVIATIONS = /(?:^|[\s(])(?:mr|mrs|ms|dr|prof|st|jr|sr|vs|etc|esp|approx|fig|vol|ch|pp?|e\.g|i\.e|cf|[a-z](?:\.[a-z])*)\.$/i;

// Brief definition: keeps whole sentences while they fit under `max` characters
// (at most `maxSentences`). Sentence ends are ". " followed by a capital letter,
// ignoring anything inside parentheses and common abbreviations (e.g., U.S., Dr.).
// If even the first sentence is too long, it is cut at a word boundary with an
// ellipsis. Trailing punctuation is dropped.
export function briefDefinition(text, max = MAX_DEFINITION_CHARS, maxSentences = 2) {
  const t = String(text ?? '').replace(/\s+/g, ' ').trim();
  const strip = (s) => s.replace(/[\s.,;:]+$/, '');

  // Split into sentences.
  const sentences = [];
  let depth = 0, start = 0;
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (c === '(') depth++;
    else if (c === ')') depth = Math.max(0, depth - 1);
    else if (depth === 0 && c === '.' && i - start >= 12 &&
      t[i + 1] === ' ' && /[A-Z]/.test(t[i + 2] ?? '') &&
      !ABBREVIATIONS.test(t.slice(start, i + 1))) {
      sentences.push(t.slice(start, i + 1));
      start = i + 2;
    }
  }
  sentences.push(t.slice(start));

  // Greedily add sentences while they still fit.
  let out = '';
  for (const s of sentences.slice(0, maxSentences)) {
    const next = out ? `${out} ${s}` : s;
    if (strip(next).length > max) break;
    out = next;
  }
  if (out) return strip(out);

  // First sentence alone exceeds the cap: cut at a word boundary.
  const first = strip(sentences[0]);
  if (first.length <= max) return first;
  const cut = first.slice(0, max - 1).replace(/[\uD800-\uDBFF]$/, '');
  const sp = cut.lastIndexOf(' ');
  return strip(sp > max * 0.6 ? cut.slice(0, sp) : cut) + '\u2026';
}
