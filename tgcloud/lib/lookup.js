import { getWordInfo } from './dictionary.js';
import { readCache, writeCache } from './cache.js';

// Bump the prefix whenever the message format or limits change, so rows cached
// in the old format are ignored (they simply expire / stay unused).
// v5: briefDefinition now keeps up to two sentences within the cap.
const CACHE_VERSION = 'v5';

// Cache-first lookup. `onMiss` fires right before network calls start
// (used to show the typing indicator only when the user will actually wait).
export async function lookupWord(word, { onMiss } = {}) {
  const key = `${CACHE_VERSION}:${word.toLowerCase()}`;

  let cached = null;
  try {
    cached = await readCache(key);
  } catch (e) {
    console.warn('Cache read failed; falling back to network', e);
  }

  if (cached) {
    return {
      text: cached.body,
      word: cached.word,
      definition: cached.definition,
      synonyms: cached.synonyms,
      antonyms: cached.antonyms,
      cached: true,
    };
  }

  if (onMiss) onMiss();
  const info = await getWordInfo(word);

  if (info.word && info.definition) {
    try { await writeCache(key, info); } catch (e) { console.warn('Cache write failed', e); }
  }
  return { ...info, cached: false };
}
