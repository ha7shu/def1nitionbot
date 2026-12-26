import { fetch } from 'sdk';
import { escapeHtml, withTimeout } from './util.js';

const DEVANAGARI = /\p{Script=Devanagari}/u;
const MAX_HINDI_CHARS = 120;
const DEFAULT_TIMEOUT_MS = 2000;
const HEADERS = { 'User-Agent': 'Mozilla/5.0 (compatible; WordWiseDefinitionBot/1.0)' };

// Keep only genuine Devanagari translations that differ from the source term.
export function isValidHindi(text, sourceWord = '') {
  if (typeof text !== 'string') return false;
  const s = text.replace(/\s+/g, ' ').trim();
  if (!s || s.length > MAX_HINDI_CHARS) return false;
  if (sourceWord && s.toLowerCase() === sourceWord.trim().toLowerCase()) return false;
  return DEVANAGARI.test(s);
}

// Fallback translator using Google Translate's keyless gtx endpoint.
// Called only when freedictionaryapi.com does not include Hindi translations.
// Never throws: resolves to null on timeout, rate-limit, or invalid output.
export async function fetchHindi(word, timeoutMs = DEFAULT_TIMEOUT_MS) {
  const url =
    'https://translate.googleapis.com/translate_a/single' +
    `?client=gtx&sl=en&tl=hi&dt=t&q=${encodeURIComponent(word)}`;
  try {
    const res = await withTimeout(fetch(url, { headers: HEADERS }), timeoutMs);
    if (!res.ok) return null;
    const data = await withTimeout(res.json(), timeoutMs);
    const segments = Array.isArray(data?.[0]) ? data[0] : [];
    const text = segments
      .map((seg) => (Array.isArray(seg) && typeof seg[0] === 'string' ? seg[0] : ''))
      .join('')
      .replace(/\s+/g, ' ')
      .trim();
    return isValidHindi(text, word) ? text : null;
  } catch (e) {
    console.warn(`Google Translate Hindi failed for "${word}": ${e}`);
    return null;
  }
}

// Append the Hindi line at the bottom of the HTML card when available.
export function composeWithHindi(body, hindi) {
  return hindi ? `${body}\n\n<b>Hindi:</b> ${escapeHtml(hindi)}` : body;
}
