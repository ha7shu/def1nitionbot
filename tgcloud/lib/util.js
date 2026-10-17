// Small pure helpers shared across modules (no SDK imports, easy to test).

export const MAX_WORD_LENGTH = 45;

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

const PREFIX = /^(?:define|definition of|meaning of)[\s:]+(?=\S)/i;
const EDGE_PUNCT = /^[\s"'\u201C\u201D\u2018\u2019`([{<.,;:!?\u00BF\u00A1*_~-]+|[\s"'\u201C\u201D\u2018\u2019`)\]}>.,;:!?*_~-]+$/g;

// "define ephemeral?" -> ephemeral. Returns { ok, word } or { ok: false, reason }.
export function normalizeInput(raw) {
  let t = String(raw ?? '').trim();
  t = t.replace(PREFIX, '').replace(EDGE_PUNCT, '');
  if (!t || !/\p{L}/u.test(t) || /\s/.test(t)) return { ok: false, reason: 'format' };
  if (t.length > MAX_WORD_LENGTH) return { ok: false, reason: 'long' };
  return { ok: true, word: t };
}

// Turn our legacy-Markdown message into plain text: drop *bold*/_italic_
// markers and unescape \_ \* \` \[ .  Used when Telegram rejects the Markdown.
export function toPlain(md) {
  return String(md).replace(/\\([_*`\[])|[*_]/g, (_, escaped) => escaped ?? '');
}

// Collapse whitespace and clip to `max` characters, ending with an ellipsis.
export function shorten(text, max) {
  const t = String(text ?? '').replace(/\s+/g, ' ').trim();
  return t.length > max ? t.slice(0, max - 1).trimEnd() + '\u2026' : t;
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
