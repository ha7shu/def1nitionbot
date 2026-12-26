import { getWordInfo } from './dictionary.js';
import { readCache, writeCache, updateCacheHindi } from './cache.js';
import { fetchHindi, composeWithHindi } from './hindi.js';

// Bump the prefix whenever the message format or limits change, so rows cached
// in the old format are ignored (they simply expire / stay unused).
// v7: multi-word phrases, 1-hop redirects, cleaner HTML structure, longer defs, Hindi at bottom.
const CACHE_VERSION = 'v7';
const HINDI_RETRY_AFTER_S = 10 * 60; // retry missing Hindi after 10 minutes

const nowS = () => Math.floor(Date.now() / 1000);

// Cache-first lookup. `onMiss` fires right before network calls start
// (used to show the typing indicator only when the user will actually wait).
export async function lookupWord(word, { onMiss, hindiTimeoutMs = 2000 } = {}) {
  const key = `${CACHE_VERSION}:${word.toLowerCase()}`;

  let cached = null;
  try {
    cached = await readCache(key);
  } catch (e) {
    console.warn('Cache read failed; falling back to network', e);
  }

  if (cached) {
    let hindi = cached.hindi || null;
    if (!hindi && nowS() - (cached.hindiTriedAt || 0) > HINDI_RETRY_AFTER_S) {
      hindi = await fetchHindi(cached.word, hindiTimeoutMs);
      try {
        await updateCacheHindi(key, hindi, nowS());
      } catch (e) {
        console.warn('Cache Hindi update failed', e);
      }
    }
    return {
      text: composeWithHindi(cached.body, hindi),
      word: cached.word,
      definition: cached.definition,
      synonyms: cached.synonyms,
      antonyms: cached.antonyms,
      hindi,
    };
  }

  if (onMiss) onMiss();
  const info = await getWordInfo(word);
  if (!info.word || !info.definition) return info;

  // freedictionaryapi.com?translations=true provides Hindi inline when available;
  // fall back to Google Translate gtx only when it did not.
  if (!info.hindi) {
    info.hindi = await fetchHindi(info.word, hindiTimeoutMs);
  }

  try {
    await writeCache(key, { ...info, hindiTriedAt: nowS() });
  } catch (e) {
    console.warn('Cache write failed', e);
  }
  return { ...info, text: composeWithHindi(info.text, info.hindi) };
}
